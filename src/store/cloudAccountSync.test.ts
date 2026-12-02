/**
 * cloudAccountSync.test.ts — 官方雲端帳號端對端整合測試（對接真實 `localServer.ts` HTTP + WebSocket）。
 *
 * 驗證項目：
 *   1. 裝置 A 原本已有本機歷史紀錄（路線、車票、筆記、帳目、相片附件）→ 註冊信箱帳號後自動補戳加密上傳全庫
 *      ＋ 雲端快照上傳／列表／解密讀取；
 *   2. 裝置 A 修改帳號密碼 → 無損重包原本同一把 32-byte `dataKey`（絕不重產金鑰毀壞舊密文）；
 *   3. 裝置 B 以「新密碼」登入同一帳號 → 單次 `pullDelta` 拉回並成功解密還原裝置 A 的全部紀錄與雲端快照；
 *   4. 裝置 C 本機已有資料時登入同一帳號 → 觸發 `pendingLoginChoice` 二選一，選「兩邊都保留」無損雙向合併；
 *   5. 第三方登入（Google / Apple）未帶真憑證時誠實守門（絕不假造 `dev_xxx` 帳號），登出同步清乾淨 `ns.cloudAccount.v1` 與 `credstore`。
 *
 * 執行：`node --test src/store/cloudAccountSync.test.ts`
 */

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { startLocalSyncServer } from "../../cloud-sync/src/localServer.ts";

// 在 Node 測試環境提供記憶體版 localStorage
const lsMap = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (k: string) => (lsMap.has(k) ? lsMap.get(k)! : null),
    setItem: (k: string, v: string) => {
      lsMap.set(k, String(v));
    },
    removeItem: (k: string) => {
      lsMap.delete(k);
    },
    clear: () => {
      lsMap.clear();
    },
  },
});

const MINI_STORE = `
function mk(init) {
  let s = init;
  const ls = new Set();
  return {
    getState: () => s,
    setState: (p) => {
      const prev = s;
      s = { ...s, ...(typeof p === "function" ? p(s) : p) };
      for (const l of ls) l(s, prev);
    },
    subscribe: (l) => {
      ls.add(l);
      return () => ls.delete(l);
    },
  };
}
`;

const FAKE_CORE = `export async function invoke() { throw new Error("test no tauri invoke"); }`;
const FAKE_DB = `export function getDb() { return Promise.reject(new Error("test no sqlite")); }`;
const FAKE_PLATFORM = `
export const onIOS = () => false;
export const uiPlatform = () => "windows";
`;
const FAKE_NOTIFY = `
export async function askNotificationPermissionOnce() { return "granted"; }
export async function notifyOnce() { return false; }
export function rearmNotify() {}
`;
const FAKE_DATA = `
export const syncRepo = new Proxy({}, {
  get(_, k) {
    const target = globalThis.__cloudTestSyncRepo;
    const v = target[k];
    return typeof v === "function" ? v.bind(target) : v;
  },
});
`;
const FAKE_BACKUP = `${MINI_STORE}
export const useBackupStore = mk({
  lastError: null,
  backupCalls: 0,
  async backupNow() {
    useBackupStore.setState((s) => ({ backupCalls: s.backupCalls + 1, lastError: null }));
  },
});
`;
const FAKE_UI = `${MINI_STORE}
export const useUiStore = mk({
  dayStartHour: 6,
  toast: null,
  toasts: [],
  syncBanner: null,
  showToast(t) {
    useUiStore.setState((s) => ({ toast: t, toasts: [...s.toasts, t] }));
  },
  setSyncBanner(kind) {
    useUiStore.setState({ syncBanner: kind });
  },
  openSyncPage() {},
  select() {},
  setZoom() {},
  async loadSettings() {},
  askConfirm(c) {
    if (c && typeof c.onConfirm === "function") c.onConfirm();
  },
});
`;
const FAKE_NODE = `${MINI_STORE}
export const useNodeStore = mk({
  routeId: null,
  routes: [],
  liveRoutes: [],
  workLogs: {},
  calendar: { from: null, to: null },
  refreshCalls: 0,
  async refresh() {
    useNodeStore.setState((s) => ({ refreshCalls: s.refreshCalls + 1 }));
  },
  async loadSidebar() {},
  async loadToday() {},
  async reloadRoute() {},
  async loadCalendar() {},
  async loadWorkLogs() {},
  async openRoute() {},
});
`;
const FAKE_WEEK_AIM = `${MINI_STORE}
export const useWeekAimStore = mk({ async reloadAll() {}, async reloadSettings() {} });
`;
const FAKE_IDEAL = `${MINI_STORE}
export const useIdealStore = mk({ loaded: false, async reload() {} });
`;
const FAKE_ATTACHMENT = `${MINI_STORE}
export const useAttachmentStore = mk({ refreshCalls: 0, async refreshAll() { useAttachmentStore.setState((s) => ({ refreshCalls: s.refreshCalls + 1 })); } });
`;
const FAKE_REMINDER = `export async function reminderAllowed() { return false; }`;
const FAKE_LINES = `export const LINE_MANIFESTS = [];`;
const FAKE_LINES_RUNTIME = `
export const lineReloads = () => [];
export const lineAfterPulls = () => [];
`;
const FAKE_MERGE_LABELS = `
export async function renameResidueKeys() { return new Set(); }
export async function resolveMergeNow() { return { gone: new Set(), cells: new Map() }; }
export async function resolveToastParts() { return null; }
`;

const dataUrl = (src: string) => "data:text/javascript," + encodeURIComponent(src);

registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL ?? "";
    if (parent.includes("/src/")) {
      if (specifier === "@tauri-apps/api/core") return { url: dataUrl(FAKE_CORE), shortCircuit: true };
      if (specifier === "../lib/db") return { url: dataUrl(FAKE_DB), shortCircuit: true };
      if (specifier === "../lib/platform") return { url: dataUrl(FAKE_PLATFORM), shortCircuit: true };
      if (specifier === "../lib/notify") return { url: dataUrl(FAKE_NOTIFY), shortCircuit: true };
      if (specifier === "../data") return { url: dataUrl(FAKE_DATA), shortCircuit: true };
      if (parent.includes("/src/store/")) {
        if (specifier === "./backupStore") return { url: dataUrl(FAKE_BACKUP), shortCircuit: true };
        if (specifier === "./uiStore") return { url: dataUrl(FAKE_UI), shortCircuit: true };
        if (specifier === "./nodeStore") return { url: dataUrl(FAKE_NODE), shortCircuit: true };
        if (specifier === "./weekAimStore") return { url: dataUrl(FAKE_WEEK_AIM), shortCircuit: true };
        if (specifier === "./idealStore") return { url: dataUrl(FAKE_IDEAL), shortCircuit: true };
        if (specifier === "./attachmentStore") return { url: dataUrl(FAKE_ATTACHMENT), shortCircuit: true };
        if (specifier === "./reminderStore") return { url: dataUrl(FAKE_REMINDER), shortCircuit: true };
        if (specifier === "../lines") return { url: dataUrl(FAKE_LINES), shortCircuit: true };
        if (specifier === "../lines/runtime") return { url: dataUrl(FAKE_LINES_RUNTIME), shortCircuit: true };
        if (specifier === "./syncMergeLabels") return { url: dataUrl(FAKE_MERGE_LABELS), shortCircuit: true };
      }
      if (specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) {
        return nextResolve(specifier + ".ts", context);
      }
    }
    return nextResolve(specifier, context);
  },
});

const { MemorySyncRepository } = await import("../data/syncRepository.ts");
const { useSyncStore } = await import("./syncStore.ts");
const { useCloudAccountStore, CLOUD_ACCOUNT_STORAGE_KEY } = await import("./cloudAccountStore.ts");

declare global {
  // eslint-disable-next-line no-var
  var __cloudTestSyncRepo: InstanceType<typeof MemorySyncRepository>;
}

describe("官方雲端帳號同步底層真接線與改密碼無損金鑰保護", () => {
  let server: Awaited<ReturnType<typeof startLocalSyncServer>>;

  before(async () => {
    server = await startLocalSyncServer({ port: 0 });
  });

  after(async () => {
    useCloudAccountStore.getState().stopRealtime();
    useSyncStore.getState().stop();
    await server.close();
  });

  test("① 裝置 A 帶舊資料註冊加密上傳 → ② 修改帳號密碼重包同一把金鑰 → ③ 裝置 B 用新密碼登入拉回並解密全部紀錄", async () => {
    const email = "traveler@shitetsu.example";
    const passV1 = "InitialPass#2026";
    const passV2 = "UpdatedPass#9988";

    // ── 步驟 ①：裝置 A 在註冊前本機已有歷史路線、車票、筆記、帳目與相片附件 ──
    const repoA = new MemorySyncRepository();
    repoA.seedLocalRecord("nodes", "route-kyoto", {
      kind: "route",
      name: "京都私鐵巡禮",
      scheduled_on: "2026-12-02",
    });
    repoA.seedLocalRecord("nodes", "ticket-arashiyama", {
      kind: "ticket",
      name: "搭乘嵐電前往嵐山站",
      route_id: "route-kyoto",
      scheduled_on: "2026-12-02",
    });
    repoA.seedLocalRecord("notes", "note-journal-1", {
      title: "冬日車窗隨筆",
      body: "陽光灑在木質車廂地板上 #旅行",
    });
    repoA.seedLocalRecord("tk_entries", "entry-ekiben", {
      kind: "expense",
      item: "幕之內鐵路便當",
      amount_minor: 115000,
      currency: "JPY",
      occurred_on: "2026-12-02",
    });
    repoA.seedLocalRecord("attachments", "att-ticket-stub", {
      entity_type: "ticket",
      entity_id: "ticket-arashiyama",
      caption: "嵐山紀念硬券",
    });

    globalThis.__cloudTestSyncRepo = repoA;
    lsMap.clear();
    useCloudAccountStore.getState().resetClientForDevice("dev_alpha_001");
    useCloudAccountStore.getState().setServerOrigin(server.baseUrl);
    await useSyncStore.getState().refreshStatus();

    const sent = await useCloudAccountStore.getState().sendEmailCode(email, "register");
    assert.equal(sent, true);
    const code = useCloudAccountStore.getState().devVerificationCode;
    assert.ok(code && code.length === 6, "應取得 6 位數驗證碼");

    const registered = await useCloudAccountStore.getState().registerEmail(email, code!, passV1, "小鐵");
    assert.equal(registered, true, useCloudAccountStore.getState().error ?? "");

    const stAfterReg = useSyncStore.getState().status;
    assert.ok(stAfterReg?.configured, "credstore 應已寫入官方帳號金鑰");
    assert.equal(stAfterReg?.official_cloud, true);
    assert.equal(stAfterReg?.pending_ops, 0, "註冊後應自動將舊庫全部紀錄加密推送完畢（outbox 歸零）");
    assert.ok((useCloudAccountStore.getState().quota?.oplog_bytes ?? 0) > 0, "雲端應已存有加密 oplog");

    // 順手在裝置 A 拍一份雲端備份快照（驗證 `/v1/blobs/snapshot/<key>` 加密直傳）
    await useSyncStore.getState().cloudSnapshotNow();
    const snapsA = useSyncStore.getState().cloudSnapshots ?? [];
    const manualSnapA = snapsA.find((s) => s.kind === "manual");
    assert.ok(manualSnapA, "應成功上傳手動加密雲端快照");

    // ── 步驟 ②：裝置 A 修改帳號密碼（必須無損重包原本那把 32-byte dataKey，不可隨機重產！） ──
    const changed = await useCloudAccountStore.getState().changePassword(passV1, passV2);
    assert.equal(changed, true, useCloudAccountStore.getState().error ?? "");

    // 驗證舊密碼已不可登入
    useCloudAccountStore.getState().stopRealtime();
    useSyncStore.getState().stop();

    // ── 步驟 ③：全新裝置 B（空資料庫）以「新密碼 passV2」登入，單次 pullDelta 拉回並成功解密還原全部紀錄 ──
    const repoB = new MemorySyncRepository();
    assert.equal(repoB.getLocalRecordsSnapshot().length, 0, "裝置 B 登入前本機為空");

    globalThis.__cloudTestSyncRepo = repoB;
    lsMap.clear();
    useCloudAccountStore.getState().resetClientForDevice("dev_beta_002");
    useCloudAccountStore.getState().setServerOrigin(server.baseUrl);
    await useSyncStore.getState().refreshStatus();

    const wrongLogin = await useCloudAccountStore.getState().loginEmail(email, passV1);
    assert.equal(wrongLogin, false, "舊密碼應無法再登入");

    const okLoginB = await useCloudAccountStore.getState().loginEmail(email, passV2);
    assert.equal(okLoginB, true, useCloudAccountStore.getState().error ?? "");
    assert.equal(useCloudAccountStore.getState().pendingLoginChoice, null, "裝置 B 本機全空不應彈二選一");

    const restoredB = repoB.getLocalRecordsSnapshot();
    assert.equal(restoredB.length, 5, "裝置 B 應完整解密還原裝置 A 的全部 5 筆跨表紀錄");

    const byKey = new Map(restoredB.map((r) => [`${r.tbl}:${r.row_id}`, r.cols]));
    assert.equal(byKey.get("nodes:route-kyoto")?.name, "京都私鐵巡禮");
    assert.equal(byKey.get("nodes:ticket-arashiyama")?.name, "搭乘嵐電前往嵐山站");
    assert.equal(byKey.get("notes:note-journal-1")?.title, "冬日車窗隨筆");
    assert.equal(byKey.get("tk_entries:entry-ekiben")?.item, "幕之內鐵路便當");
    assert.equal(byKey.get("attachments:att-ticket-stub")?.caption, "嵐山紀念硬券");

    // 驗證裝置 B 也能用新密碼解開那把 dataKey 順利讀取裝置 A 先前拍的雲端備份快照！
    await useSyncStore.getState().refreshCloudSnapshots();
    const snapsB = useSyncStore.getState().cloudSnapshots ?? [];
    const manualSnapB = snapsB.find((s) => s.kind === "manual");
    assert.ok(manualSnapB, "裝置 B 應能列出雲端快照");
    const snapContent = await repoB.cloudSnapshotRead(manualSnapB!.key);
    assert.equal(snapContent.tables.nodes?.length, 2, "裝置 B 應能以同一把重包後的 dataKey 解開舊雲端快照");
  });

  test("④ 裝置 C 本機已有資料時登入同一帳號 → 觸發二選一，選「兩邊都保留」自動合併並上傳", async () => {
    const email = "traveler@shitetsu.example";
    const passV2 = "UpdatedPass#9988";

    const repoC = new MemorySyncRepository();
    repoC.seedLocalRecord("nodes", "ticket-c-local", {
      kind: "ticket",
      name: "裝置 C 離線先寫的車票",
      scheduled_on: "2026-12-03",
    });

    globalThis.__cloudTestSyncRepo = repoC;
    lsMap.clear();
    useCloudAccountStore.getState().resetClientForDevice("dev_gamma_003");
    useCloudAccountStore.getState().setServerOrigin(server.baseUrl);
    await useSyncStore.getState().refreshStatus();

    const step1 = await useCloudAccountStore.getState().loginEmail(email, passV2);
    assert.equal(step1, true);
    const choice = useCloudAccountStore.getState().pendingLoginChoice;
    assert.ok(choice, "兩邊都有資料時應先暫停並呈現 pendingLoginChoice");
    assert.equal(choice?.localAlive, 1);

    const merged = await useCloudAccountStore.getState().resolveLoginChoice("seed_or_merge");
    assert.equal(merged, true, useCloudAccountStore.getState().error ?? "");
    assert.equal(useCloudAccountStore.getState().pendingLoginChoice, null);

    const allC = repoC.getLocalRecordsSnapshot();
    assert.equal(allC.length, 6, "合併後應同時保有雲端 5 筆與裝置 C 本機 1 筆共 6 筆紀錄");
    assert.equal(useSyncStore.getState().status?.pending_ops, 0, "合併後新紀錄也應自動加密推上雲端");
  });

  test("⑤ Google/Apple 未帶真憑證時誠實守門不假造帳號，且登出時同步清乾淨 localStorage 與 credstore", async () => {
    const oauthOk = await useCloudAccountStore.getState().loginWithOAuth("google");
    assert.equal(oauthOk, false, "未設定公開 OAuth 憑證且無真 idToken 時應誠實攔截");
    assert.match(useCloudAccountStore.getState().error ?? "", /電子信箱/);

    assert.ok(localStorage.getItem(CLOUD_ACCOUNT_STORAGE_KEY) !== null);
    await useCloudAccountStore.getState().signOut();
    assert.equal(localStorage.getItem(CLOUD_ACCOUNT_STORAGE_KEY), null, "登出後 ns.cloudAccount.v1 應清除");
    assert.equal(useSyncStore.getState().status?.configured, false, "登出後 credstore 應同步重置");
    assert.equal(
      globalThis.__cloudTestSyncRepo.getLocalRecordsSnapshot().length,
      6,
      "登出後本機手帳資料應完整保留",
    );
  });

  test("⑥ WebSocket 毫秒即時推播：另一台裝置推送變更時，在線裝置收到 delta 事件自動秒拉解密套用", async () => {
    const email = "traveler@shitetsu.example";
    const passV2 = "UpdatedPass#9988";

    // 先在「遠端裝置 D」準備一筆加密封包，稍後直接經 CloudSyncClient 推送觸發伺服器 WS 廣播
    const repoRemote = new MemorySyncRepository();
    globalThis.__cloudTestSyncRepo = repoRemote;
    lsMap.clear();
    useCloudAccountStore.getState().resetClientForDevice("dev_delta_004");
    useCloudAccountStore.getState().setServerOrigin(server.baseUrl);
    await useSyncStore.getState().refreshStatus();
    assert.equal(await useCloudAccountStore.getState().loginEmail(email, passV2), true);

    repoRemote.seedLocalRecord("nodes", "ticket-ws-live", {
      kind: "ticket",
      name: "WebSocket 毫秒推播即時車票",
      scheduled_on: "2026-12-04",
    });
    const preparedFromD = await repoRemote.cloudPreparePush(5);
    assert.equal(preparedFromD.items.length, 1);

    // 記下裝置 D 的獨立推送客戶端憑證
    const rawPersistedD = JSON.parse(localStorage.getItem(CLOUD_ACCOUNT_STORAGE_KEY)!);
    const { CloudSyncClient } = await import("../lib/cloudSyncClient.ts");
    const senderD = new CloudSyncClient({
      baseUrl: server.baseUrl,
      accessToken: rawPersistedD.accessToken,
      refreshToken: rawPersistedD.refreshToken,
    });
    useCloudAccountStore.getState().stopRealtime();
    useSyncStore.getState().stop();

    // 切到「前景待命中的裝置 E」，連線 WebSocket 等待即時推播
    const repoWatcher = new MemorySyncRepository();
    globalThis.__cloudTestSyncRepo = repoWatcher;
    lsMap.clear();
    useCloudAccountStore.getState().resetClientForDevice("dev_echo_005");
    useCloudAccountStore.getState().setServerOrigin(server.baseUrl);
    await useSyncStore.getState().refreshStatus();
    assert.equal(await useCloudAccountStore.getState().loginEmail(email, passV2), true);

    // 等待 WebSocket 握手進入 connected
    const t0 = Date.now();
    while (useCloudAccountStore.getState().wsState !== "connected" && Date.now() - t0 < 3000) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(useCloudAccountStore.getState().wsState, "connected", "裝置 E WebSocket 應已連通");

    // 裝置 D 推送新封包 → 伺服器透過 WebSocket 廣播 delta → 裝置 E 自動觸發 syncNow() 秒拉解密
    await senderD.pushOplogs(preparedFromD.epoch, preparedFromD.items);

    const tWait = Date.now();
    while (
      !repoWatcher.getLocalRecordsSnapshot().some((r) => r.row_id === "ticket-ws-live") &&
      Date.now() - tWait < 3000
    ) {
      await new Promise((r) => setTimeout(r, 25));
    }

    const hit = repoWatcher.getLocalRecordsSnapshot().find((r) => r.row_id === "ticket-ws-live");
    assert.ok(hit, "裝置 E 應透過 WebSocket delta 自動秒拉並解密新車票");
    assert.equal(hit?.cols.name, "WebSocket 毫秒推播即時車票");

    useCloudAccountStore.getState().stopRealtime();
    useSyncStore.getState().stop();
  });
});
