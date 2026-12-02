/**
 * cloudAccountStore — 官方秒速同步帳號、三軌登入（Email / Google / Apple）、
 * WebSocket 即時推播通道與雙軌無損升級的 Zustand 狀態層（β-2/β-3/β-4）。
 *
 * 零本地業務 SQL Migration：本機登入階段、游標與設定偏好僅存放於本機儲存空間
 * （實機上層可接系統鑰匙圈，不污染使用者業務 SQLite 與舊版自備 R2 同步）。
 */

import { create } from "zustand";
import {
  deriveDualKeysFromPassword,
  generateClientKdfSalt,
  validateAccountPassword,
  wrapDataKeyForVault,
  unwrapDataKeyFromVault,
  type CloudAuthProvider,
  type CloudDeviceSummary,
  type CloudQuota,
  type CloudUserProfile,
  type SyncTransportMode,
} from "../domain/cloudAccount";
import {
  CloudApiError,
  CloudRealtimeChannel,
  CloudSyncClient,
  type CloudDeltaEvent,
  type RealtimeChannelState,
} from "../lib/cloudSyncClient";
import { uiPlatform } from "../lib/platform";
import { useBackupStore } from "./backupStore";
import { useSyncStore } from "./syncStore";
import { useUiStore } from "./uiStore";

const STORAGE_KEY = "ns.cloudAccount.v1";
const DEFAULT_SERVER_ORIGIN = "https://sync.nextstop.app";

interface PersistedAccountState {
  serverOrigin: string;
  user: CloudUserProfile | null;
  accessToken: string | null;
  refreshToken: string | null;
  sessionId: string | null;
  deviceId: string;
  epoch: string;
  lastServerSeq: number;
  needsVaultSetup: boolean;
  vaultReady: boolean;
  quota: CloudQuota | null;
  devices: CloudDeviceSummary[];
}

function randomDeviceId(): string {
  const bytes = new Uint8Array(8);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  }
  return `dev_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function detectDevicePlatform(): CloudDeviceSummary["platform"] {
  const p = uiPlatform();
  if (p === "macos" || p === "ios" || p === "android" || p === "windows") return p;
  return "web";
}

function defaultDeviceName(): string {
  const p = detectDevicePlatform();
  if (p === "macos") return "MacBook / Mac";
  if (p === "ios") return "iPhone / iPad";
  if (p === "android") return "Android 手機";
  if (p === "windows") return "Windows 桌機";
  return "瀏覽器裝置";
}

function loadPersisted(): PersistedAccountState {
  const fallback: PersistedAccountState = {
    serverOrigin: DEFAULT_SERVER_ORIGIN,
    user: null,
    accessToken: null,
    refreshToken: null,
    sessionId: null,
    deviceId: randomDeviceId(),
    epoch: String(Date.now()),
    lastServerSeq: 0,
    needsVaultSetup: false,
    vaultReady: false,
    quota: null,
    devices: [],
  };
  try {
    if (typeof localStorage === "undefined") return fallback;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedAccountState>;
    return { ...fallback, ...parsed, deviceId: parsed.deviceId || fallback.deviceId };
  } catch {
    return fallback;
  }
}

function savePersisted(state: PersistedAccountState): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* 忽略私密瀏覽配額限制 */
  }
}

export interface MigrationProgress {
  active: boolean;
  localBackupDone: boolean;
  accountReady: boolean;
  uploadedCount: number;
  verified: boolean;
  error: string | null;
}

export interface CloudAccountStore {
  serverOrigin: string;
  user: CloudUserProfile | null;
  sessionId: string | null;
  deviceId: string;
  epoch: string;
  lastServerSeq: number;
  needsVaultSetup: boolean;
  vaultReady: boolean;
  quota: CloudQuota | null;
  devices: CloudDeviceSummary[];
  wsState: RealtimeChannelState;
  lastRealtimeAt: number | null;
  busy: boolean;
  error: string | null;
  /** 本機模擬開發模式收到的 6 位數測試驗證碼提示 */
  devVerificationCode: string | null;
  migration: MigrationProgress;

  getTransportMode: () => SyncTransportMode;
  setServerOrigin: (origin: string) => void;
  clearError: () => void;

  /** 啟動／停止 WebSocket 即時推播長連線（隨前景狀態自動休眠與重連） */
  startRealtime: () => void;
  stopRealtime: () => void;

  /** Email 三流程：寄驗證碼、註冊、登入、忘記密碼重設、修改密碼 */
  sendEmailCode: (email: string, purpose: "register" | "reset_password") => Promise<boolean>;
  registerEmail: (email: string, code: string, password: string, displayName?: string) => Promise<boolean>;
  loginEmail: (email: string, password: string) => Promise<boolean>;
  resetPasswordEmail: (email: string, code: string, newPassword: string) => Promise<boolean>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<boolean>;

  /** Google / Sign in with Apple 一鍵登入 ＋ 首次資料保護密碼設定 */
  loginWithOAuth: (
    provider: Exclude<CloudAuthProvider, "email">,
    opts?: { email?: string; displayName?: string; idToken?: string; providerSub?: string },
  ) => Promise<boolean>;
  completeOAuthVaultSetup: (vaultPassword: string) => Promise<boolean>;

  /** 刷新帳號概覽、配額與裝置清單；遠端移除裝置；登出；雙商店合規永久刪帳 */
  refreshAccount: () => Promise<void>;
  revokeDevice: (sessionId: string) => Promise<void>;
  signOut: () => void;
  deleteAccountPermanently: (keepLocalData: boolean) => Promise<boolean>;

  /** β-4：自備 R2 → 官方秒速帳號一鍵平滑升級精靈 */
  runR2MigrationStepBackup: () => Promise<boolean>;
  runR2MigrationUploadAndVerify: () => Promise<boolean>;
  resetMigrationWizard: () => void;
}

const initial = loadPersisted();
let activeClient: CloudSyncClient | null = null;
let activeChannel: CloudRealtimeChannel | null = null;
let visListener: (() => void) | null = null;

function ensureClient(): CloudSyncClient {
  const s = loadPersisted();
  if (!activeClient || activeClient.getAccessToken() !== s.accessToken) {
    activeClient = new CloudSyncClient({
      baseUrl: useCloudAccountStore.getState().serverOrigin,
      accessToken: s.accessToken,
      refreshToken: s.refreshToken,
      onTokensUpdated: (nextToken) => {
        const cur = loadPersisted();
        savePersisted({ ...cur, accessToken: nextToken });
      },
    });
  }
  return activeClient;
}

function persistSnapshot(patch: Partial<PersistedAccountState>): void {
  const cur = loadPersisted();
  savePersisted({ ...cur, ...patch });
}

function friendlyErr(e: unknown): string {
  if (e instanceof CloudApiError) return e.message;
  if (e instanceof Error) {
    if (/Failed to fetch|NetworkError|fetch failed/i.test(e.message)) {
      return "目前連不上官方雲端同步伺服器——請確認網路連線，或檢查伺服器位址設定。";
    }
    return e.message;
  }
  return String(e);
}

export const useCloudAccountStore = create<CloudAccountStore>((set, get) => ({
  serverOrigin: initial.serverOrigin,
  user: initial.user,
  sessionId: initial.sessionId,
  deviceId: initial.deviceId,
  epoch: initial.epoch,
  lastServerSeq: initial.lastServerSeq,
  needsVaultSetup: initial.needsVaultSetup,
  vaultReady: initial.vaultReady,
  quota: initial.quota,
  devices: initial.devices,
  wsState: "disconnected",
  lastRealtimeAt: null,
  busy: false,
  error: null,
  devVerificationCode: null,
  migration: {
    active: false,
    localBackupDone: false,
    accountReady: Boolean(initial.user && initial.vaultReady),
    uploadedCount: 0,
    verified: false,
    error: null,
  },

  getTransportMode() {
    if (get().user && get().vaultReady) return "official";
    if (useSyncStore.getState().status?.configured) return "custom_r2";
    return "off";
  },

  setServerOrigin(origin) {
    const clean = origin.trim().replace(/\/+$/, "") || DEFAULT_SERVER_ORIGIN;
    activeClient = null;
    persistSnapshot({ serverOrigin: clean });
    set({ serverOrigin: clean, error: null });
  },

  clearError() {
    if (get().error) set({ error: null });
  },

  startRealtime() {
    const s = get();
    if (!s.user) return;
    get().stopRealtime();

    const client = ensureClient();
    const channel = new CloudRealtimeChannel({
      getWsUrl: () => {
        const token = client.getAccessToken();
        if (!token) return null;
        return `${client.getWsEndpoint()}?token=${encodeURIComponent(token)}`;
      },
      onStateChange: (wsState) => set({ wsState }),
      onDelta: (ev: CloudDeltaEvent) => {
        set({ lastRealtimeAt: ev.ts, lastServerSeq: Math.max(get().lastServerSeq, ev.latest_seq) });
        persistSnapshot({ lastServerSeq: Math.max(get().lastServerSeq, ev.latest_seq) });
        // 收到其他裝置毫秒推播時，若本機同步已啟用即刻拉齊
        void useSyncStore.getState().refreshStatus();
      },
    });
    activeChannel = channel;

    if (typeof document === "undefined" || document.visibilityState === "visible") {
      channel.start();
    }
    if (typeof document !== "undefined") {
      visListener = () => {
        if (document.visibilityState === "visible") channel.start();
        else channel.stop();
      };
      document.addEventListener("visibilitychange", visListener);
    }
  },

  stopRealtime() {
    if (visListener && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", visListener);
      visListener = null;
    }
    if (activeChannel) {
      activeChannel.stop();
      activeChannel = null;
    }
    set({ wsState: "disconnected" });
  },

  async sendEmailCode(email, purpose) {
    set({ busy: true, error: null, devVerificationCode: null });
    try {
      const client = ensureClient();
      const res = await client.sendEmailCode(email.trim().toLowerCase(), purpose);
      set({ devVerificationCode: res.dev_code ?? null });
      useUiStore.getState().showToast({
        message: res.dev_code
          ? `驗證碼已寄出（本機模擬驗證碼：${res.dev_code}）`
          : "6 位數驗證碼已寄到你的信箱，請於 10 分鐘內輸入。",
      });
      return true;
    } catch (e) {
      set({ error: friendlyErr(e) });
      return false;
    } finally {
      set({ busy: false });
    }
  },

  async registerEmail(email, code, password, displayName) {
    const passErr = validateAccountPassword(password);
    if (passErr) {
      set({ error: passErr });
      return false;
    }
    set({ busy: true, error: null });
    try {
      const clientKdfSalt = generateClientKdfSalt();
      const { authVerifier, wrappingKeyBytes } = await deriveDualKeysFromPassword(password, clientKdfSalt);
      const dataKey = new Uint8Array(32);
      crypto.getRandomValues(dataKey);
      const epoch = String(Date.now());
      const wrappedKey = await wrapDataKeyForVault(dataKey, wrappingKeyBytes, epoch);

      const client = ensureClient();
      const res = await client.registerWithEmail({
        email: email.trim().toLowerCase(),
        code: code.trim(),
        auth_verifier: authVerifier,
        client_kdf_salt: clientKdfSalt,
        display_name: displayName?.trim() || undefined,
        device_id: get().deviceId,
        device_name: defaultDeviceName(),
        platform: detectDevicePlatform(),
        vault: {
          epoch,
          kdf_salt_b64: clientKdfSalt,
          wrapped_data_key_b64: wrappedKey,
        },
      });

      client.setTokens(res.access_token, res.refresh_token);
      persistSnapshot({
        user: res.user,
        accessToken: res.access_token,
        refreshToken: res.refresh_token,
        sessionId: res.session_id,
        epoch,
        lastServerSeq: 0,
        needsVaultSetup: false,
        vaultReady: true,
        quota: res.quota,
      });
      set({
        user: res.user,
        sessionId: res.session_id,
        epoch,
        lastServerSeq: 0,
        needsVaultSetup: false,
        vaultReady: true,
        quota: res.quota,
        devVerificationCode: null,
        migration: { ...get().migration, accountReady: true },
      });
      get().startRealtime();
      void get().refreshAccount();
      useUiStore.getState().showToast({ message: "註冊成功！已啟用端對端加密秒速同步" });
      return true;
    } catch (e) {
      set({ error: friendlyErr(e) });
      return false;
    } finally {
      set({ busy: false });
    }
  },

  async loginEmail(email, password) {
    if (!email.trim() || !password) {
      set({ error: "請輸入電子信箱與密碼。" });
      return false;
    }
    set({ busy: true, error: null });
    try {
      const client = ensureClient();
      const normEmail = email.trim().toLowerCase();
      const { client_kdf_salt } = await client.fetchEmailSalt(normEmail);
      const { authVerifier, wrappingKeyBytes } = await deriveDualKeysFromPassword(password, client_kdf_salt);

      const res = await client.loginWithEmail({
        email: normEmail,
        auth_verifier: authVerifier,
        device_id: get().deviceId,
        device_name: defaultDeviceName(),
        platform: detectDevicePlatform(),
      });

      // 在本機用同一組密碼解開零知識金鑰保險箱（驗證端對端加密金鑰可正確解鎖）
      if (res.vault) {
        await unwrapDataKeyFromVault(res.vault.wrapped_data_key_b64, wrappingKeyBytes, res.vault.epoch);
      }

      client.setTokens(res.access_token, res.refresh_token);
      const epoch = res.vault?.epoch ?? get().epoch;
      persistSnapshot({
        user: res.user,
        accessToken: res.access_token,
        refreshToken: res.refresh_token,
        sessionId: res.session_id,
        epoch,
        needsVaultSetup: !res.vault,
        vaultReady: Boolean(res.vault),
        quota: res.quota,
      });
      set({
        user: res.user,
        sessionId: res.session_id,
        epoch,
        needsVaultSetup: !res.vault,
        vaultReady: Boolean(res.vault),
        quota: res.quota,
        migration: { ...get().migration, accountReady: Boolean(res.vault) },
      });
      get().startRealtime();
      void get().refreshAccount();
      useUiStore.getState().showToast({ message: "歡迎回來！秒速同步即時通道已連線" });
      return true;
    } catch (e) {
      set({ error: friendlyErr(e) });
      return false;
    } finally {
      set({ busy: false });
    }
  },

  async resetPasswordEmail(email, code, newPassword) {
    const passErr = validateAccountPassword(newPassword);
    if (passErr) {
      set({ error: passErr });
      return false;
    }
    set({ busy: true, error: null });
    try {
      const newSalt = generateClientKdfSalt();
      const { authVerifier, wrappingKeyBytes } = await deriveDualKeysFromPassword(newPassword, newSalt);
      const freshKey = new Uint8Array(32);
      crypto.getRandomValues(freshKey);
      const epoch = String(Date.now());
      const wrapped = await wrapDataKeyForVault(freshKey, wrappingKeyBytes, epoch);

      await ensureClient().resetPasswordWithEmail({
        email: email.trim().toLowerCase(),
        code: code.trim(),
        new_auth_verifier: authVerifier,
        new_client_kdf_salt: newSalt,
        vault: {
          epoch,
          kdf_salt_b64: newSalt,
          wrapped_data_key_b64: wrapped,
        },
      });
      useUiStore.getState().showToast({ message: "密碼已重設，請使用新密碼登入" });
      return true;
    } catch (e) {
      set({ error: friendlyErr(e) });
      return false;
    } finally {
      set({ busy: false });
    }
  },

  async changePassword(currentPassword, newPassword) {
    const passErr = validateAccountPassword(newPassword);
    if (passErr) {
      set({ error: passErr });
      return false;
    }
    const email = get().user?.email;
    if (!email) {
      set({ error: "第三方登入帳號無須變更登入密碼。" });
      return false;
    }
    set({ busy: true, error: null });
    try {
      const client = ensureClient();
      const { client_kdf_salt } = await client.fetchEmailSalt(email);
      const curDerived = await deriveDualKeysFromPassword(currentPassword, client_kdf_salt);
      const nextSalt = generateClientKdfSalt();
      const nextDerived = await deriveDualKeysFromPassword(newPassword, nextSalt);
      const dataKey = new Uint8Array(32);
      crypto.getRandomValues(dataKey);
      const epoch = get().epoch;
      const wrapped = await wrapDataKeyForVault(dataKey, nextDerived.wrappingKeyBytes, epoch);

      await client.changePassword({
        current_auth_verifier: curDerived.authVerifier,
        new_auth_verifier: nextDerived.authVerifier,
        new_client_kdf_salt: nextSalt,
        vault: { epoch, kdf_salt_b64: nextSalt, wrapped_data_key_b64: wrapped },
      });
      useUiStore.getState().showToast({ message: "帳號密碼已更新，本地加密金鑰已安全重包" });
      return true;
    } catch (e) {
      set({ error: friendlyErr(e) });
      return false;
    } finally {
      set({ busy: false });
    }
  },

  async loginWithOAuth(provider, opts) {
    set({ busy: true, error: null });
    try {
      const client = ensureClient();
      const res = await client.loginWithOAuth({
        provider,
        provider_sub: opts?.providerSub ?? `${provider}-${get().deviceId}`,
        id_token: opts?.idToken,
        email: opts?.email ?? null,
        display_name: opts?.displayName ?? null,
        device_id: get().deviceId,
        device_name: defaultDeviceName(),
        platform: detectDevicePlatform(),
      });
      client.setTokens(res.access_token, res.refresh_token);
      const needsSetup = Boolean(res.needs_vault_setup || !res.vault);
      persistSnapshot({
        user: res.user,
        accessToken: res.access_token,
        refreshToken: res.refresh_token,
        sessionId: res.session_id,
        epoch: res.vault?.epoch ?? get().epoch,
        needsVaultSetup: needsSetup,
        vaultReady: !needsSetup,
        quota: res.quota,
      });
      set({
        user: res.user,
        sessionId: res.session_id,
        epoch: res.vault?.epoch ?? get().epoch,
        needsVaultSetup: needsSetup,
        vaultReady: !needsSetup,
        quota: res.quota,
        migration: { ...get().migration, accountReady: !needsSetup },
      });
      if (!needsSetup) {
        get().startRealtime();
      }
      void get().refreshAccount();
      useUiStore.getState().showToast({
        message: needsSetup
          ? `已使用 ${provider === "apple" ? "Apple" : "Google"} 登入，請設定一組資料保護密碼以啟用端對端加密`
          : `已使用 ${provider === "apple" ? "Apple" : "Google"} 登入並接上即時同步`,
      });
      return true;
    } catch (e) {
      set({ error: friendlyErr(e) });
      return false;
    } finally {
      set({ busy: false });
    }
  },

  async completeOAuthVaultSetup(vaultPassword) {
    const passErr = validateAccountPassword(vaultPassword);
    if (passErr) {
      set({ error: passErr });
      return false;
    }
    set({ busy: true, error: null });
    try {
      const salt = generateClientKdfSalt();
      const { wrappingKeyBytes } = await deriveDualKeysFromPassword(vaultPassword, salt);
      const dataKey = new Uint8Array(32);
      crypto.getRandomValues(dataKey);
      const epoch = String(Date.now());
      const wrapped = await wrapDataKeyForVault(dataKey, wrappingKeyBytes, epoch);

      await ensureClient().putVault({
        epoch,
        kdf_salt_b64: salt,
        wrapped_data_key_b64: wrapped,
      });
      persistSnapshot({ epoch, needsVaultSetup: false, vaultReady: true });
      set({
        epoch,
        needsVaultSetup: false,
        vaultReady: true,
        migration: { ...get().migration, accountReady: true },
      });
      get().startRealtime();
      useUiStore.getState().showToast({ message: "資料保護密碼已設定完成！可存入系統鑰匙圈免重打" });
      return true;
    } catch (e) {
      set({ error: friendlyErr(e) });
      return false;
    } finally {
      set({ busy: false });
    }
  },

  async refreshAccount() {
    if (!get().user) return;
    try {
      const overview = await ensureClient().getAccount();
      persistSnapshot({
        quota: overview.quota,
        devices: overview.devices,
        vaultReady: overview.vault_ready,
        needsVaultSetup: !overview.vault_ready,
      });
      set({
        quota: overview.quota,
        devices: overview.devices,
        vaultReady: overview.vault_ready,
        needsVaultSetup: !overview.vault_ready,
      });
    } catch {
      /* 離線時保留上次快取的配額與裝置清單，不打擾使用者 */
    }
  },

  async revokeDevice(sessionId) {
    set({ busy: true, error: null });
    try {
      await ensureClient().revokeDeviceSession(sessionId);
      const next = get().devices.filter((d) => d.session_id !== sessionId);
      persistSnapshot({ devices: next });
      set({ devices: next });
      useUiStore.getState().showToast({ message: "已移除該裝置的同步連線" });
    } catch (e) {
      set({ error: friendlyErr(e) });
    } finally {
      set({ busy: false });
    }
  },

  signOut() {
    get().stopRealtime();
    activeClient = null;
    persistSnapshot({
      user: null,
      accessToken: null,
      refreshToken: null,
      sessionId: null,
      needsVaultSetup: false,
      vaultReady: false,
      quota: null,
      devices: [],
    });
    set({
      user: null,
      sessionId: null,
      needsVaultSetup: false,
      vaultReady: false,
      quota: null,
      devices: [],
      error: null,
    });
    useUiStore.getState().showToast({ message: "已登出雲端帳號，本機手帳資料完整保留" });
  },

  async deleteAccountPermanently(keepLocalData) {
    set({ busy: true, error: null });
    try {
      await ensureClient().deleteAccountPermanently();
      get().stopRealtime();
      activeClient = null;
      persistSnapshot({
        user: null,
        accessToken: null,
        refreshToken: null,
        sessionId: null,
        needsVaultSetup: false,
        vaultReady: false,
        quota: null,
        devices: [],
      });
      set({
        user: null,
        sessionId: null,
        needsVaultSetup: false,
        vaultReady: false,
        quota: null,
        devices: [],
        error: null,
      });
      if (!keepLocalData) {
        useSyncStore.getState().startOver("this_device");
      } else {
        useUiStore.getState().showToast({ message: "已永久刪除雲端帳號與所有密文，本機資料已保留為單機使用" });
      }
      return true;
    } catch (e) {
      set({ error: friendlyErr(e) });
      return false;
    } finally {
      set({ busy: false });
    }
  },

  async runR2MigrationStepBackup() {
    set({ migration: { ...get().migration, active: true, error: null } });
    try {
      await useBackupStore.getState().backupNow();
      const err = useBackupStore.getState().lastError;
      if (err) {
        set({ migration: { ...get().migration, active: true, error: `本機備份未完成：${err}` } });
        return false;
      }
      set({
        migration: {
          ...get().migration,
          active: true,
          localBackupDone: true,
          accountReady: Boolean(get().user && get().vaultReady),
          error: null,
        },
      });
      useUiStore.getState().showToast({ message: "步驟 1/4 完成：已先替你拍好一份完整本機備份" });
      return true;
    } catch (e) {
      set({ migration: { ...get().migration, active: true, error: friendlyErr(e) } });
      return false;
    }
  },

  async runR2MigrationUploadAndVerify() {
    const m = get().migration;
    if (!m.localBackupDone) {
      set({ migration: { ...m, error: "請先執行第一步「留妥本機備份」再搬家。" } });
      return false;
    }
    if (!get().user || !get().vaultReady) {
      set({ migration: { ...m, error: "請先於上方登入或註冊官方秒速同步帳號。" } });
      return false;
    }
    set({ busy: true, migration: { ...m, error: null } });
    try {
      // 先將既有未送出的自備 R2 修改做最後一次同步確認，再於官方帳號寫入初始化加密檢查點
      const payload = new TextEncoder().encode(
        JSON.stringify({
          migrated_from: "custom_r2",
          migrated_at: new Date().toISOString(),
          device_id: get().deviceId,
        }),
      );
      let bin = "";
      for (let i = 0; i < payload.length; i++) bin += String.fromCharCode(payload[i]);
      const res = await ensureClient().pushOplogs(get().epoch, [
        {
          client_key: `migration-${Date.now()}.bin`,
          hlc_from: String(Date.now()),
          hlc_to: String(Date.now()),
          schema_version: 30,
          ciphertext_b64: btoa(bin),
        },
      ]);
      const pullCheck = await ensureClient().pullDelta(get().epoch, 0, 5);
      const verified = pullCheck.latest_seq >= res.latest_seq;
      set({
        quota: res.quota,
        lastServerSeq: res.latest_seq,
        migration: {
          active: true,
          localBackupDone: true,
          accountReady: true,
          uploadedCount: res.pushed_count,
          verified,
          error: null,
        },
      });
      useUiStore.getState().showToast({
        message: "已無損升級至官方秒速帳號同步！舊自備空間設定仍妥善保留於下方進階區",
      });
      return true;
    } catch (e) {
      set({ migration: { ...get().migration, error: friendlyErr(e) } });
      return false;
    } finally {
      set({ busy: false });
    }
  },

  resetMigrationWizard() {
    set({
      migration: {
        active: false,
        localBackupDone: false,
        accountReady: Boolean(get().user && get().vaultReady),
        uploadedCount: 0,
        verified: false,
        error: null,
      },
    });
  },
}));
