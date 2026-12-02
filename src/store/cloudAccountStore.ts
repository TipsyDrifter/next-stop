/**
 * cloudAccountStore — 官方雲端帳號（Email / Google / Apple）、零知識雙重金鑰派生、
 * WebSocket 毫秒即時推播通道與 SQLite 同步引擎真接線的 Zustand 狀態層。
 *
 * 核心保證：
 *   1. 註冊／登入解開的 32-byte `dataKey` 一律經 `syncRepo.cloudActivate(...)` 寫入系統鑰匙圈 `credstore`，
 *      並自動為現有全部 30 張 SQLite 業務表補戳快照（舊資料庫零遺失無損加密遷移）。
 *   2. 修改密碼（`changePassword`）先從 `/v1/vault` 取回現有金鑰保險箱、以舊密碼解出**原本那把 32-byte `dataKey`**，
 *      再以新密碼重包上傳——嚴禁隨機重產金鑰導致雲端歷史密文與跨裝置無法解開。
 *   3. 與 `syncStore.ts` 雙向整合：日常 `SYNC_WRITE_EVENT` 2 秒防抖、開機／切前景拉取、WebSocket `delta` 秒拉、
 *      書封 `SyncDot`、`PendingOutboxList`、`MergeNotices` 與雲端備份快照（`/v1/blobs/snapshot/<key>`）全數統一運作。
 */

import { create } from "zustand";
import { syncRepo } from "../data";
import {
  registerOfficialSnapshotBridge,
  resetSyncTablesProbe,
  type CloudActivateMode,
  type PullReport,
  type PushReport,
  type RestoreChoice,
  type SnapshotEntry,
  type SnapshotKind,
} from "../data/syncRepository";
import {
  deriveDualKeysFromPassword,
  fromAnyBase64,
  generateClientKdfSalt,
  parseOfficialSnapshotKey,
  toBase64Url,
  unwrapDataKeyFromVault,
  validateAccountPassword,
  wrapDataKeyForVault,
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
  type CloudAuthResult,
  type CloudDeltaEvent,
  type RealtimeChannelState,
} from "../lib/cloudSyncClient";
import { uiPlatform } from "../lib/platform";
import { useBackupStore } from "./backupStore";
import {
  currentSyncShell,
  reattachSyncSchedule,
  refreshAfterWipe,
  registerOfficialSyncDriver,
  useSyncStore,
} from "./syncStore";
import { useUiStore } from "./uiStore";

export const CLOUD_ACCOUNT_STORAGE_KEY = "ns.cloudAccount.v1";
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

export interface PendingLoginChoice {
  email: string;
  localAlive: number;
  remoteLatestSeq: number;
}

interface PendingLoginSession {
  email: string;
  authResult: CloudAuthResult;
  epoch: string;
  dataKeyB64: string;
  hadLegacyR2: boolean;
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
    const raw = localStorage.getItem(CLOUD_ACCOUNT_STORAGE_KEY);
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
    localStorage.setItem(CLOUD_ACCOUNT_STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* 忽略私密瀏覽配額限制 */
  }
}

function removePersistedAccount(): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.removeItem(CLOUD_ACCOUNT_STORAGE_KEY);
  } catch {
    /* ignore */
  }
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
  providers: { email: boolean; google: boolean; apple: boolean } | null;
  wsState: RealtimeChannelState;
  lastRealtimeAt: number | null;
  busy: boolean;
  error: string | null;
  /** 本機模擬開發模式收到的 6 位數測試驗證碼提示 */
  devVerificationCode: string | null;
  /** 登入時偵測到雲端與本機兩邊皆有活資料時的二選一狀態 */
  pendingLoginChoice: PendingLoginChoice | null;

  getTransportMode: () => SyncTransportMode;
  setServerOrigin: (origin: string) => void;
  /** 供自動化多裝置整合測試切換獨立裝置身分 */
  resetClientForDevice: (nextDeviceId?: string) => void;
  clearError: () => void;
  probeProviders: () => Promise<{ email: boolean; google: boolean; apple: boolean } | null>;

  /** 啟動／停止 WebSocket 即時推播長連線（隨前景狀態自動休眠與重連） */
  startRealtime: () => void;
  stopRealtime: () => void;

  /** 執行一趟官方帳號雙向同步（先 pullDelta -> cloudApplyPull，再 cloudPreparePush -> pushOplogs -> cloudAckPush） */
  syncCycle: () => Promise<{ pushed: PushReport; pulled: PullReport }>;

  /** Email 流程：寄驗證碼、註冊、登入（含兩邊有資料二選一）、忘記密碼重設、修改密碼 */
  sendEmailCode: (email: string, purpose: "register" | "reset_password") => Promise<boolean>;
  registerEmail: (email: string, code: string, password: string, displayName?: string) => Promise<boolean>;
  loginEmail: (email: string, password: string, mode?: CloudActivateMode) => Promise<boolean>;
  resolveLoginChoice: (mode: CloudActivateMode) => Promise<boolean>;
  cancelLoginChoice: () => void;
  resetPasswordEmail: (email: string, code: string, newPassword: string) => Promise<boolean>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<boolean>;

  /** Google / Sign in with Apple 快速登入（誠實守門）＋ 首次資料保護密碼設定 */
  loginWithOAuth: (
    provider: Exclude<CloudAuthProvider, "email">,
    opts?: { email?: string; displayName?: string; idToken?: string; providerSub?: string },
  ) => Promise<boolean>;
  completeOAuthVaultSetup: (vaultPassword: string) => Promise<boolean>;

  /** 刷新帳號概覽、配額與裝置清單；遠端移除裝置；登出；雙商店合規永久刪帳 */
  refreshAccount: () => Promise<void>;
  revokeDevice: (sessionId: string) => Promise<void>;
  signOut: () => Promise<void>;
  deleteAccountPermanently: (keepLocalData: boolean) => Promise<boolean>;
}

const initial = loadPersisted();
let activeClient: CloudSyncClient | null = null;
let activeChannel: CloudRealtimeChannel | null = null;
let visListener: (() => void) | null = null;
/** 僅在登入兩邊都有資料待選擇時暫存記憶體，絕不進 Zustand state 或 devtools */
let pendingLoginSession: PendingLoginSession | null = null;

function ensureClient(): CloudSyncClient {
  const s = loadPersisted();
  const origin = useCloudAccountStore.getState().serverOrigin || s.serverOrigin || DEFAULT_SERVER_ORIGIN;
  if (!activeClient) {
    activeClient = new CloudSyncClient({
      baseUrl: origin,
      accessToken: s.accessToken,
      refreshToken: s.refreshToken,
      onTokensUpdated: (nextToken) => {
        const cur = loadPersisted();
        savePersisted({ ...cur, serverOrigin: origin, accessToken: nextToken });
      },
    });
  } else if (s.accessToken && activeClient.getAccessToken() !== s.accessToken) {
    activeClient.setTokens(s.accessToken, s.refreshToken);
  }
  return activeClient;
}

function persistSnapshot(patch: Partial<PersistedAccountState>): void {
  const cur = loadPersisted();
  const store = useCloudAccountStore.getState();
  savePersisted({
    ...cur,
    serverOrigin: store.serverOrigin || cur.serverOrigin,
    deviceId: store.deviceId || cur.deviceId,
    ...patch,
  });
}

function friendlyErr(e: unknown): string {
  if (e instanceof CloudApiError) return e.message;
  if (e instanceof Error) {
    if (/Failed to fetch|NetworkError|fetch failed|ECONNREFUSED/i.test(e.message)) {
      return "目前連不上私鐵手帳雲端同步服務——請確認網路連線後稍候再試。";
    }
    return e.message;
  }
  return String(e);
}

/** 階梯清理多餘的舊雲端快照（14 天內全留、90 天內每週留最新、365 天內每月留最新），保護 100 MB 免費額度 */
async function pruneSnapshotLadder(client: CloudSyncClient, protectKey: string): Promise<void> {
  try {
    const { blobs } = await client.listSnapshots();
    const parsed = blobs
      .map((b) => {
        const meta = parseOfficialSnapshotKey(b.blob_key);
        return meta ? { blobKey: b.blob_key, ts: Date.parse(meta.at), ...meta } : null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => b.ts - a.ts);

    if (parsed.length <= 16) return;
    const now = Date.now();
    const dayMs = 86_400_000;
    const keptWeeks = new Set<number>();
    const keptMonths = new Set<string>();
    const toDelete: string[] = [];

    for (const item of parsed) {
      if (item.blobKey === protectKey) continue;
      const ageDays = (now - item.ts) / dayMs;
      if (ageDays <= 14) continue;
      if (ageDays <= 90) {
        const weekBucket = Math.floor(item.ts / (7 * dayMs));
        if (!keptWeeks.has(weekBucket)) {
          keptWeeks.add(weekBucket);
          continue;
        }
        toDelete.push(item.blobKey);
        continue;
      }
      if (ageDays <= 365) {
        const d = new Date(item.ts);
        const monthBucket = `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}`;
        if (!keptMonths.has(monthBucket)) {
          keptMonths.add(monthBucket);
          continue;
        }
        toDelete.push(item.blobKey);
        continue;
      }
      toDelete.push(item.blobKey);
    }

    for (const key of toDelete) {
      const delRes = await client.deleteSnapshotBlob(key).catch(() => null);
      if (delRes?.quota) {
        persistSnapshot({ quota: delRes.quota });
        useCloudAccountStore.setState({ quota: delRes.quota });
      }
    }
  } catch {
    /* 清理失敗不影響本次備份成功 */
  }
}

async function uploadOfficialSnapshotInternal(
  kind: SnapshotKind,
  autoOnly: boolean,
): Promise<SnapshotEntry | null> {
  const sealed = await syncRepo.cloudSealSnapshot(kind, autoOnly);
  if (!sealed) return null;
  const client = ensureClient();
  const bytes = fromAnyBase64(sealed.ciphertext_b64);
  const putRes = await client.putSnapshotBlob(sealed.key, bytes);
  await syncRepo.cloudMarkSnapshot(sealed.at);
  persistSnapshot({ quota: putRes.quota });
  useCloudAccountStore.setState({ quota: putRes.quota });
  void pruneSnapshotLadder(client, sealed.key);
  return {
    key: sealed.key,
    at: sealed.at,
    device_id: sealed.device_id,
    kind: sealed.kind,
    size: putRes.meta?.size_bytes ?? bytes.byteLength,
  };
}

async function finalizeLoginActivation(
  session: PendingLoginSession,
  mode: CloudActivateMode,
): Promise<boolean> {
  const store = useCloudAccountStore.getState();
  const { authResult: res, epoch, dataKeyB64, hadLegacyR2 } = session;

  // 桌機在「改用雲端那份」或「從舊版同步首次搬家」前，先自動留一份本機備份確保歷史正本零風險
  if ((mode === "adopt_remote" || hadLegacyR2) && currentSyncShell() === "desktop") {
    await useBackupStore.getState().backupNow().catch(() => undefined);
    const backupErr = useBackupStore.getState().lastError;
    if (mode === "adopt_remote" && backupErr) {
      useCloudAccountStore.setState({
        error: `切換為雲端資料前先留本機備份未成功（${backupErr}），已暫停覆蓋本機資料。`,
      });
      return false;
    }
  }

  const client = ensureClient();
  client.setTokens(res.access_token, res.refresh_token);

  const actReport = await syncRepo.cloudActivate(epoch, store.deviceId, dataKeyB64, mode);

  persistSnapshot({
    user: res.user,
    accessToken: res.access_token,
    refreshToken: res.refresh_token,
    sessionId: res.session_id,
    epoch,
    lastServerSeq: actReport.cloud_last_seq,
    needsVaultSetup: false,
    vaultReady: true,
    quota: res.quota,
  });
  useCloudAccountStore.setState({
    user: res.user,
    sessionId: res.session_id,
    epoch,
    lastServerSeq: actReport.cloud_last_seq,
    needsVaultSetup: false,
    vaultReady: true,
    quota: res.quota,
    pendingLoginChoice: null,
    error: null,
  });

  resetSyncTablesProbe();
  await useSyncStore.getState().refreshStatus();
  reattachSyncSchedule();
  useCloudAccountStore.getState().startRealtime();
  void useCloudAccountStore.getState().refreshAccount();

  const syncOut = await useSyncStore.getState().syncNow();
  if (mode === "adopt_remote") {
    const pulled = syncOut && "changed_tables" in syncOut ? syncOut : null;
    await refreshAfterWipe(pulled);
  }

  const msg =
    mode === "adopt_remote"
      ? actReport.export_path
        ? `已改用雲端帳號的手帳資料（原本機紀錄已另存於 ${actReport.export_path}）`
        : "已先留妥本機備份，並切換為雲端帳號的手帳資料"
      : hadLegacyR2
        ? "已先留妥本機備份，並將全部手帳紀錄無損加密遷移至雲端帳號"
        : "歡迎回來！雲端加密同步已連線";
  useUiStore.getState().showToast({ message: msg });
  return true;
}

function clearLocalAccountStateOnly(): void {
  const cur = useCloudAccountStore.getState();
  cur.stopRealtime();
  activeClient = null;
  pendingLoginSession = null;
  removePersistedAccount();
  useCloudAccountStore.setState({
    user: null,
    sessionId: null,
    lastServerSeq: 0,
    needsVaultSetup: false,
    vaultReady: false,
    quota: null,
    devices: [],
    pendingLoginChoice: null,
    error: null,
    devVerificationCode: null,
  });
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
  providers: null,
  wsState: "disconnected",
  lastRealtimeAt: null,
  busy: false,
  error: null,
  devVerificationCode: null,
  pendingLoginChoice: null,

  getTransportMode() {
    if (get().user && get().vaultReady) return "official";
    if (useSyncStore.getState().status?.official_cloud) return "official";
    if (useSyncStore.getState().status?.configured) return "custom_r2";
    return "off";
  },

  setServerOrigin(origin) {
    const clean = origin.trim().replace(/\/+$/, "") || DEFAULT_SERVER_ORIGIN;
    activeClient = null;
    persistSnapshot({ serverOrigin: clean });
    set({ serverOrigin: clean, providers: null, error: null });
  },

  resetClientForDevice(nextDeviceId) {
    get().stopRealtime();
    activeClient = null;
    pendingLoginSession = null;
    removePersistedAccount();
    const deviceId = nextDeviceId || randomDeviceId();
    set({
      user: null,
      sessionId: null,
      deviceId,
      epoch: String(Date.now()),
      lastServerSeq: 0,
      needsVaultSetup: false,
      vaultReady: false,
      quota: null,
      devices: [],
      pendingLoginChoice: null,
      error: null,
      devVerificationCode: null,
    });
  },

  clearError() {
    if (get().error) set({ error: null });
  },

  async probeProviders() {
    try {
      const info = await ensureClient().health();
      set({ providers: info.providers });
      return info.providers;
    } catch {
      return get().providers;
    }
  },

  startRealtime() {
    const s = get();
    if (!s.user || !s.vaultReady) return;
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
        set({ lastRealtimeAt: ev.ts });
        if (ev.from_device_id === get().deviceId) return;
        // 絕不預先把游標推過尚未拉取的 latest_seq；直接觸發 syncNow() 秒拉增量並刷新畫面
        void useSyncStore.getState().syncNow();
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

  async syncCycle() {
    const s = get();
    if (!s.user || !s.vaultReady) {
      throw new Error("請先登入私鐵手帳雲端帳號。");
    }
    const client = ensureClient();
    const localSt = await syncRepo.status();
    const epoch = localSt.epoch || s.epoch;
    let cursor = localSt.cloud_last_seq ?? 0;

    const aggPull: PullReport = {
      objects: 0,
      applied_ops: 0,
      skipped_ops: 0,
      gated: false,
      changed_tables: [],
      busy: false,
      conflicts: 0,
      max_hlc: null,
      skipped_missing: 0,
      notices: [],
    };
    const changedSet = new Set<string>();
    let latestQuota: CloudQuota | null = s.quota;

    // ① 先單一游標增量拉取並交由 SQLite HLC LWW 引擎解密套用
    for (let page = 0; page < 50; page++) {
      const pullRes = await client.pullDelta(epoch, cursor, 200);
      latestQuota = pullRes.quota;
      if (pullRes.items.length === 0 && pullRes.latest_seq <= cursor) {
        break;
      }
      const part = await syncRepo.cloudApplyPull(
        pullRes.items.map((it) => ({
          server_seq: it.server_seq,
          epoch: it.epoch,
          device_id: it.device_id,
          client_key: it.client_key,
          hlc_from: it.hlc_from,
          hlc_to: it.hlc_to,
          schema_version: it.schema_version,
          ciphertext_b64: it.ciphertext_b64,
        })),
        pullRes.latest_seq,
        new Date().toISOString(),
      );
      aggPull.objects += part.objects;
      aggPull.applied_ops += part.applied_ops;
      aggPull.skipped_ops += part.skipped_ops;
      aggPull.skipped_missing += part.skipped_missing;
      aggPull.conflicts += part.conflicts;
      if (part.max_hlc && (!aggPull.max_hlc || part.max_hlc > aggPull.max_hlc)) {
        aggPull.max_hlc = part.max_hlc;
      }
      for (const tbl of part.changed_tables) changedSet.add(tbl);
      if (part.notices.length > 0) aggPull.notices.push(...part.notices);

      if (part.busy) {
        aggPull.busy = true;
        break;
      }
      if (part.gated) {
        aggPull.gated = true;
        break;
      }
      cursor = Math.max(cursor, pullRes.latest_seq);
      if (!pullRes.has_more) break;
    }
    aggPull.changed_tables = Array.from(changedSet);

    // ② 再將本機 sync_outbox 待送變更封裝加密、推送至雲端並刪除已確認之 outbox 列
    let pushedOps = 0;
    let lastObjectKey: string | null = null;
    if (!aggPull.busy && !aggPull.gated) {
      for (let round = 0; round < 40; round++) {
        const prepared = await syncRepo.cloudPreparePush(25);
        if (prepared.items.length === 0) break;
        const pushRes = await client.pushOplogs(prepared.epoch, prepared.items);
        await syncRepo.cloudAckPush(prepared.max_seq, new Date().toISOString());
        pushedOps += prepared.total_ops;
        lastObjectKey = prepared.items[prepared.items.length - 1]?.client_key ?? null;
        cursor = Math.max(cursor, pushRes.latest_seq);
        latestQuota = pushRes.quota;
        if (!prepared.has_more) break;
      }
    }

    const nextSeq = Math.max(get().lastServerSeq, cursor);
    persistSnapshot({
      epoch,
      lastServerSeq: nextSeq,
      quota: latestQuota ?? get().quota,
    });
    set({
      epoch,
      lastServerSeq: nextSeq,
      quota: latestQuota ?? get().quota,
    });

    return {
      pushed: { pushed_ops: pushedOps, object_key: lastObjectKey, busy: aggPull.busy },
      pulled: aggPull,
    };
  },

  async sendEmailCode(email, purpose) {
    set({ busy: true, error: null, devVerificationCode: null });
    try {
      const client = ensureClient();
      const res = await client.sendEmailCode(email.trim().toLowerCase(), purpose);
      set({ devVerificationCode: res.dev_code ?? null });
      useUiStore.getState().showToast({
        message: res.dev_code
          ? `驗證碼已寄出（本機測試驗證碼：${res.dev_code}）`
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
    set({ busy: true, error: null, pendingLoginChoice: null });
    pendingLoginSession = null;
    try {
      const localInfo = await syncRepo.cloudInspectLocal();
      if (localInfo.had_legacy_r2 && currentSyncShell() === "desktop") {
        await useBackupStore.getState().backupNow().catch(() => undefined);
      }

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
      const actReport = await syncRepo.cloudActivate(
        epoch,
        get().deviceId,
        toBase64Url(dataKey),
        "seed_or_merge",
      );

      persistSnapshot({
        user: res.user,
        accessToken: res.access_token,
        refreshToken: res.refresh_token,
        sessionId: res.session_id,
        epoch,
        lastServerSeq: actReport.cloud_last_seq,
        needsVaultSetup: false,
        vaultReady: true,
        quota: res.quota,
      });
      set({
        user: res.user,
        sessionId: res.session_id,
        epoch,
        lastServerSeq: actReport.cloud_last_seq,
        needsVaultSetup: false,
        vaultReady: true,
        quota: res.quota,
        devVerificationCode: null,
      });

      resetSyncTablesProbe();
      await useSyncStore.getState().refreshStatus();
      reattachSyncSchedule();
      get().startRealtime();
      void get().refreshAccount();
      await useSyncStore.getState().syncNow();

      useUiStore.getState().showToast({
        message:
          actReport.snapshot_ops > 0
            ? "註冊成功！這台現有的手帳紀錄已自動加密同步至雲端帳號"
            : "註冊成功！已啟用端對端加密同步",
      });
      return true;
    } catch (e) {
      set({ error: friendlyErr(e) });
      return false;
    } finally {
      set({ busy: false });
    }
  },

  async loginEmail(email, password, mode) {
    if (!email.trim() || !password) {
      set({ error: "請輸入電子信箱與密碼。" });
      return false;
    }
    set({ busy: true, error: null, pendingLoginChoice: null });
    pendingLoginSession = null;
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

      client.setTokens(res.access_token, res.refresh_token);

      let epoch: string;
      let dataKey: Uint8Array;
      if (res.vault) {
        epoch = res.vault.epoch;
        try {
          dataKey = await unwrapDataKeyFromVault(res.vault.wrapped_data_key_b64, wrappingKeyBytes, epoch);
        } catch {
          throw new Error("無法解開雲端加密金鑰保險箱，請確認輸入的帳號密碼是否正確。");
        }
      } else {
        epoch = String(Date.now());
        dataKey = new Uint8Array(32);
        crypto.getRandomValues(dataKey);
        const wrapped = await wrapDataKeyForVault(dataKey, wrappingKeyBytes, epoch);
        await client.putVault({
          epoch,
          kdf_salt_b64: client_kdf_salt,
          wrapped_data_key_b64: wrapped,
        });
      }

      const [localInfo, remoteProbe] = await Promise.all([
        syncRepo.cloudInspectLocal(),
        client.pullDelta(epoch, 0, 1),
      ]);
      const remoteHasData = remoteProbe.latest_seq > 0 || remoteProbe.items.length > 0;
      const sameOfficialEpoch =
        localInfo.current_epoch === epoch &&
        !localInfo.had_legacy_r2 &&
        Boolean(useSyncStore.getState().status?.official_cloud);

      const session: PendingLoginSession = {
        email: normEmail,
        authResult: res,
        epoch,
        dataKeyB64: toBase64Url(dataKey),
        hadLegacyR2: localInfo.had_legacy_r2,
      };

      if (!mode && !sameOfficialEpoch && remoteHasData && localInfo.local_alive > 0) {
        pendingLoginSession = session;
        set({
          pendingLoginChoice: {
            email: normEmail,
            localAlive: localInfo.local_alive,
            remoteLatestSeq: remoteProbe.latest_seq,
          },
        });
        return true;
      }

      return await finalizeLoginActivation(session, mode ?? "seed_or_merge");
    } catch (e) {
      set({ error: friendlyErr(e) });
      return false;
    } finally {
      set({ busy: false });
    }
  },

  async resolveLoginChoice(mode) {
    const session = pendingLoginSession;
    if (!session || get().busy) return false;
    set({ busy: true, error: null });
    try {
      const ok = await finalizeLoginActivation(session, mode);
      if (ok) pendingLoginSession = null;
      return ok;
    } catch (e) {
      set({ error: friendlyErr(e) });
      return false;
    } finally {
      set({ busy: false });
    }
  },

  cancelLoginChoice() {
    pendingLoginSession = null;
    activeClient = null;
    set({ pendingLoginChoice: null, error: null });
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
      useUiStore.getState().showToast({
        message: "密碼已重設並開啟新加密金鑰紀元——請用新密碼登入，本機現有資料將自動重新加密同步",
      });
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
      set({ error: "第三方登入帳號無須變更信箱登入密碼。" });
      return false;
    }
    set({ busy: true, error: null });
    try {
      const client = ensureClient();
      const [{ client_kdf_salt }, { vault: curVault }] = await Promise.all([
        client.fetchEmailSalt(email),
        client.getVault(),
      ]);
      if (!curVault) {
        throw new Error("找不到雲端加密金鑰保險箱，請重新登入後再試。");
      }

      const curDerived = await deriveDualKeysFromPassword(currentPassword, client_kdf_salt);
      let existingDataKey: Uint8Array;
      try {
        existingDataKey = await unwrapDataKeyFromVault(
          curVault.wrapped_data_key_b64,
          curDerived.wrappingKeyBytes,
          curVault.epoch,
        );
      } catch {
        throw new Error("目前的密碼不正確。");
      }

      const nextSalt = generateClientKdfSalt();
      const nextDerived = await deriveDualKeysFromPassword(newPassword, nextSalt);
      const epoch = curVault.epoch;
      // 關鍵保護：以新密碼包裝原本同一把 32-byte dataKey，絕不重新隨機產生金鑰！
      const rewrapped = await wrapDataKeyForVault(existingDataKey, nextDerived.wrappingKeyBytes, epoch);

      await client.changePassword({
        current_auth_verifier: curDerived.authVerifier,
        new_auth_verifier: nextDerived.authVerifier,
        new_client_kdf_salt: nextSalt,
        vault: {
          epoch,
          kdf_salt_b64: nextSalt,
          wrapped_data_key_b64: rewrapped,
          recovery_wrapped_key_b64: curVault.recovery_wrapped_key_b64 ?? null,
        },
      });
      useUiStore.getState().showToast({ message: "帳號密碼已更新，原有資料加密金鑰已無損重新保護" });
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
      const providers = await get().probeProviders();
      const hasRealCredential = Boolean(opts?.idToken?.trim() || opts?.providerSub?.trim());

      // 誠實守門：嚴禁在缺少真實第三方憑證或伺服器未開通 OAuth 時以假隨機 sub 冒充登入
      if (!hasRealCredential || (providers && !providers[provider] && !opts?.providerSub)) {
        const msg = "Google／Apple 快速登入將於公開伺服器憑證開通後開放，測試期間請先使用電子信箱註冊登入。";
        set({ error: msg });
        useUiStore.getState().showToast({ message: msg });
        return false;
      }

      const res = await client.loginWithOAuth({
        provider,
        provider_sub: opts?.providerSub?.trim() || undefined,
        id_token: opts?.idToken?.trim() || undefined,
        email: opts?.email ?? null,
        display_name: opts?.displayName ?? null,
        device_id: get().deviceId,
        device_name: defaultDeviceName(),
        platform: detectDevicePlatform(),
      });
      client.setTokens(res.access_token, res.refresh_token);
      const needsSetup = Boolean(res.needs_vault_setup || !res.vault);
      const epoch = res.vault?.epoch ?? get().epoch;
      persistSnapshot({
        user: res.user,
        accessToken: res.access_token,
        refreshToken: res.refresh_token,
        sessionId: res.session_id,
        epoch,
        needsVaultSetup: needsSetup,
        vaultReady: false,
        quota: res.quota,
      });
      set({
        user: res.user,
        sessionId: res.session_id,
        epoch,
        needsVaultSetup: true,
        vaultReady: false,
        quota: res.quota,
      });
      void get().refreshAccount();
      useUiStore.getState().showToast({
        message: needsSetup
          ? `已使用 ${provider === "apple" ? "Apple" : "Google"} 登入，請設定一組資料保護密碼以啟用端對端加密`
          : `已使用 ${provider === "apple" ? "Apple" : "Google"} 登入，請輸入資料保護密碼解鎖同步金鑰`,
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
      const client = ensureClient();
      const { vault: existingVault } = await client.getVault();
      let epoch: string;
      let dataKey: Uint8Array;

      if (existingVault) {
        epoch = existingVault.epoch;
        const { wrappingKeyBytes } = await deriveDualKeysFromPassword(vaultPassword, existingVault.kdf_salt_b64);
        try {
          dataKey = await unwrapDataKeyFromVault(
            existingVault.wrapped_data_key_b64,
            wrappingKeyBytes,
            epoch,
          );
        } catch {
          throw new Error("資料保護密碼不正確，無法解開雲端加密金鑰。");
        }
      } else {
        const salt = generateClientKdfSalt();
        const { wrappingKeyBytes } = await deriveDualKeysFromPassword(vaultPassword, salt);
        dataKey = new Uint8Array(32);
        crypto.getRandomValues(dataKey);
        epoch = String(Date.now());
        const wrapped = await wrapDataKeyForVault(dataKey, wrappingKeyBytes, epoch);
        await client.putVault({
          epoch,
          kdf_salt_b64: salt,
          wrapped_data_key_b64: wrapped,
        });
      }

      const actReport = await syncRepo.cloudActivate(
        epoch,
        get().deviceId,
        toBase64Url(dataKey),
        "seed_or_merge",
      );
      persistSnapshot({
        epoch,
        lastServerSeq: actReport.cloud_last_seq,
        needsVaultSetup: false,
        vaultReady: true,
      });
      set({
        epoch,
        lastServerSeq: actReport.cloud_last_seq,
        needsVaultSetup: false,
        vaultReady: true,
      });

      resetSyncTablesProbe();
      await useSyncStore.getState().refreshStatus();
      reattachSyncSchedule();
      get().startRealtime();
      await useSyncStore.getState().syncNow();
      useUiStore.getState().showToast({ message: "資料保護密碼已驗證完成，端對端加密同步已啟動" });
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
        vaultReady: get().vaultReady && overview.vault_ready,
        needsVaultSetup: !overview.vault_ready,
      });
      set({
        quota: overview.quota,
        devices: overview.devices,
        vaultReady: get().vaultReady && overview.vault_ready,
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

  async signOut() {
    clearLocalAccountStateOnly();
    await syncRepo.resetLocal().catch(() => undefined);
    await useSyncStore.getState().refreshStatus();
    useSyncStore.getState().stop();
    useUiStore.getState().showToast({ message: "已登出雲端帳號，本機手帳資料完整保留" });
  },

  async deleteAccountPermanently(keepLocalData) {
    set({ busy: true, error: null });
    try {
      await ensureClient().deleteAccountPermanently();
      clearLocalAccountStateOnly();
      await syncRepo.resetLocal().catch(() => undefined);
      await useSyncStore.getState().refreshStatus();
      useSyncStore.getState().stop();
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
}));

// ── 註冊官方雲端同步驅動與雲端快照橋接，讓 syncStore / BackupTab / MobileSync / lostFoundRepo 零循環依賴無縫運作 ──

registerOfficialSyncDriver({
  isReady: () => {
    const s = useCloudAccountStore.getState();
    return Boolean(s.user && s.vaultReady);
  },
  runSyncCycle: () => useCloudAccountStore.getState().syncCycle(),
  clearAccountStorage: () => clearLocalAccountStateOnly(),
  uploadSafetySnapshot: async () => {
    await uploadOfficialSnapshotInternal("safety", false);
  },
});

registerOfficialSnapshotBridge({
  isActive: () => {
    const s = useCloudAccountStore.getState();
    return Boolean(s.user && s.vaultReady);
  },
  snapshotNow: async (kind) => {
    const entry = await uploadOfficialSnapshotInternal(kind, false);
    if (!entry) throw new Error("目前無法建立雲端備份，請稍後再試。");
    return entry;
  },
  snapshotAuto: () => uploadOfficialSnapshotInternal("auto", true),
  snapshotList: async () => {
    const res = await ensureClient().listSnapshots();
    persistSnapshot({ quota: res.quota });
    useCloudAccountStore.setState({ quota: res.quota });
    return res.blobs
      .map((b): SnapshotEntry | null => {
        const parsed = parseOfficialSnapshotKey(b.blob_key);
        if (!parsed) return null;
        return {
          key: b.blob_key,
          at: parsed.at,
          device_id: parsed.device_id,
          kind: parsed.kind,
          size: b.size_bytes,
        };
      })
      .filter((x): x is SnapshotEntry => x !== null)
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.key.localeCompare(a.key)));
  },
  snapshotRead: async (key) => {
    const cleanKey = key.split("/").pop() ?? key;
    const bytes = await ensureClient().getSnapshotBlob(cleanKey);
    return syncRepo.cloudOpenSnapshot(cleanKey, toBase64Url(bytes));
  },
  snapshotRestore: async (key, choice: RestoreChoice, label?: string) => {
    if (currentSyncShell() === "mobile") {
      await uploadOfficialSnapshotInternal("safety", false).catch(() => undefined);
    }
    const cleanKey = key.split("/").pop() ?? key;
    const bytes = await ensureClient().getSnapshotBlob(cleanKey);
    return syncRepo.cloudRestoreSnapshot(cleanKey, toBase64Url(bytes), choice, label);
  },
});
