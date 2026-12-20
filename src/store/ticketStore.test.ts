/**
 * ticketStore.test.ts——售票口 v1.32（2B-1a 管帳分籤與返回母籤 ＆ 2B-2 當月直篩帳戶條件與鍵盤選取／跨月搜尋升格）Store 單元測試。
 * 執行：`node --test "src/store/ticketStore.test.ts"`
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import type { AccountRow, CategoryRow, CurrencyRow, EntryRow } from "../domain/ticket.ts";

const FAKE_DB = `
export function getDb() { return Promise.reject(new Error("test no db")); }
export function uuid() { return crypto.randomUUID(); }
export function nowUtcIso() { return new Date().toISOString(); }
`;
const FAKE_SYNC = `
export const SYNC_WRITE_EVENT = "ns:sync-write";
export function newWriteBatch() { return { stmts: [], ops: [] }; }
export async function runWriteBatch() {}
`;
const FAKE_CORE = `export async function invoke() { throw new Error("test no invoke"); }`;
const MINI_STORE = `
function mk(init) {
  let s = init; const ls = new Set();
  return {
    getState: () => s,
    setState: (p) => { const prev = s; s = { ...s, ...(typeof p === "function" ? p(s) : p) }; for (const l of ls) l(s, prev); },
    subscribe: (l) => { ls.add(l); return () => ls.delete(l); },
  };
}
`;
const FAKE_UI = `${MINI_STORE}
globalThis.__tkTestToasts = [];
export const useUiStore = mk({
  dayStartHour: 0, weekStart: 1, toasts: [],
  showToast(t) {
    globalThis.__tkTestToasts.push(t);
    useUiStore.setState({ toasts: useUiStore.getState().toasts.concat([t]) });
  },
  async askConfirm() { return true; },
});
`;
const FAKE_NODE = `${MINI_STORE}
export const useNodeStore = mk({ routes: [] });
`;
const FAKE_REPO = `export const ticketRepo = new Proxy({}, { get: (_, k) => typeof globalThis.__tkMgmtTestRepo?.[k] === "function" ? (...a) => globalThis.__tkMgmtTestRepo[k](...a) : undefined });`;
const FAKE_DATA = `
globalThis.__tkMgmtSettings = globalThis.__tkMgmtSettings ?? new Map();
export const nodeRepo = { async getNode() { return null; } };
export const settingsRepo = {
  async get(k) { return globalThis.__tkMgmtSettings.has(k) ? globalThis.__tkMgmtSettings.get(k) : null; },
  async set(k, v) { globalThis.__tkMgmtSettings.set(k, v); },
};
`;
const FAKE_TAG_REPO = `
globalThis.__tkTestTags = globalThis.__tkTestTags ?? new Map();
const empty = () => ({ createdTagIds: [], createdTaggingIds: [], tagsBefore: [], taggingsBefore: [], notesBefore: [] });
export const tagRepo = {
  async listTagsOf(type, id) {
    const arr = globalThis.__tkTestTags.get(type + ":" + id) ?? [];
    return arr.map((name, i) => ({ id: "tag-" + i, name }));
  },
  async setTags(type, id, names) {
    const key = type + ":" + id;
    const prev = globalThis.__tkTestTags.get(key) ?? [];
    const next = Array.from(names);
    globalThis.__tkTestTags.set(key, next);
    const changed = prev.join("\\0") !== next.join("\\0");
    return {
      receipt: changed ? { ...empty(), createdTaggingIds: ["tg-1"] } : empty(),
      created: [],
    };
  },
};
`;
const FAKE_TAG_STORE = `${MINI_STORE}
export const useTagStore = mk({ index: null, async loadIndex() {} });
`;
const FAKE_ATTACHMENT_REPO = `
export const attachmentRepo = {
  async listCountsByType() { return new Map(); },
  async listAllCounts() { return new Map(); },
  async listByEntity() { return []; },
  async listByEntities() { return []; },
  async addAttachment() { return null; },
  async updateCaption() {},
  async deleteAttachment() {},
};
`;
const FAKE_ATTACHMENT_STORE = `${MINI_STORE}
export const useAttachmentStore = mk({
  counts: {},
  revision: 0,
  async loadCounts() {},
  async refreshAll() {},
  getCount() { return 0; },
  bumpCount() {},
});
`;
const FAKE_REMINDER_STORE = `export function notifyReminderFactsChanged() {}`;

const dataUrl = (src: string) => "data:text/javascript," + encodeURIComponent(src);

registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL ?? "";
    if (parent.includes("/src/")) {
      if (specifier === "../lib/db") return { url: dataUrl(FAKE_DB), shortCircuit: true };
      if (specifier === "./syncRepository") return { url: dataUrl(FAKE_SYNC), shortCircuit: true };
      if (specifier === "@tauri-apps/api/core") return { url: dataUrl(FAKE_CORE), shortCircuit: true };
      if (specifier === "../data") return { url: dataUrl(FAKE_DATA), shortCircuit: true };
      if (parent.includes("/src/store/editUndoStore") && specifier === "./uiStore") {
        return { url: dataUrl(FAKE_UI), shortCircuit: true };
      }
      if (parent.includes("/src/store/ticketStore")) {
        if (specifier === "../data/ticketRepository") return { url: dataUrl(FAKE_REPO), shortCircuit: true };
        if (specifier === "./uiStore") return { url: dataUrl(FAKE_UI), shortCircuit: true };
        if (specifier === "./nodeStore") return { url: dataUrl(FAKE_NODE), shortCircuit: true };
        if (specifier === "../data/tagRepo") return { url: dataUrl(FAKE_TAG_REPO), shortCircuit: true };
        if (specifier === "./tagStore") return { url: dataUrl(FAKE_TAG_STORE), shortCircuit: true };
        if (specifier === "../data/attachmentRepo") return { url: dataUrl(FAKE_ATTACHMENT_REPO), shortCircuit: true };
        if (specifier === "./attachmentStore") return { url: dataUrl(FAKE_ATTACHMENT_STORE), shortCircuit: true };
        if (specifier === "./reminderStore") return { url: dataUrl(FAKE_REMINDER_STORE), shortCircuit: true };
      }
      if (specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) return nextResolve(specifier + ".ts", context);
    }
    return nextResolve(specifier, context);
  },
});

const { applyEntryPatch, buildEntryRow, ticketId } = await import("../domain/ticket.ts");
const { DEFAULT_ENTRY_SORT, EMPTY_FILTER, isInMonthFilterActive, matchesQuery, newestFirst } = await import("../domain/ticketView.ts");

const NOW = "2026-11-15T09:00:00.000Z";
const SYNC = { device_id: "dev1", created_at: NOW, updated_at: NOW, synced_at: null, deleted_at: null };

const CURRENCIES: CurrencyRow[] = [
  { id: ticketId("currency:TWD"), code: "TWD", name: "TWD", decimals: 2, rate_to_main: "1", is_main: 1, position: 0, ...SYNC },
  { id: ticketId("currency:USD"), code: "USD", name: "USD", decimals: 2, rate_to_main: "32", is_main: 0, position: 1, ...SYNC },
];
const ACCOUNTS: AccountRow[] = [
  { id: "a1", name: "現金", group_key: "cash", currency: "TWD", position: 0, archived_at: null, statement_day: null, payment_due_day: null, auto_pay_account_id: null, ...SYNC },
  { id: "a2", name: "信用卡", group_key: "card", currency: "TWD", position: 0, archived_at: null, statement_day: null, payment_due_day: null, auto_pay_account_id: null, ...SYNC },
];
const CATS: CategoryRow[] = [
  { id: "c1", kind: "expense", name: "餐飲", parent_id: null, position: 0, archived_at: null, ...SYNC },
];

function makeEntry(p: Partial<EntryRow> & { id: string; occurred_on: string; account_id: string }): EntryRow {
  const main = p.main_minor ?? 1000;
  return {
    kind: "expense",
    occurred_at: `${p.occurred_on}T12:00:00.000Z`,
    to_account_id: null,
    category_id: "c1",
    amount_minor: main,
    currency: "TWD",
    main_minor: main,
    account_minor: main,
    to_amount_minor: null,
    item: "",
    note: "",
    fee_minor: null,
    fee_main_minor: null,
    installment_group_id: null,
    installment_index: null,
    installment_total: null,
    route_id: null,
    repeat_id: null,
    import_id: null,
    import_source: null,
    import_utime: null,
    ...SYNC,
    ...p,
  };
}

const ALL_ENTRIES: EntryRow[] = [
  makeEntry({ id: "nov_a1_2", occurred_on: "2026-11-12", account_id: "a1", main_minor: 1500 }),
  makeEntry({ id: "nov_a2_1", occurred_on: "2026-11-11", account_id: "a2", main_minor: 2000 }),
  makeEntry({ id: "nov_a1_1", occurred_on: "2026-11-10", account_id: "a1", main_minor: 800 }),
  makeEntry({ id: "oct_a1_old", occurred_on: "2026-10-25", account_id: "a1", main_minor: 3200 }),
];

const repo = {
  async ensureStarterRows() {},
  async listCurrencies() { return CURRENCIES.slice(); },
  async listAccounts() { return ACCOUNTS.slice(); },
  async listCategories() { return CATS.slice(); },
  async lastUsedAccountId() { return null; },
  async recentCategoryIds() { return []; },
  async usageSince() { return { categories: [], accounts: [] }; },
  async balances() { return {}; },
  async hasAnyEntry() { return true; },
  async listEntries(from: string, toExcl: string, accountId: string | null) {
    return ALL_ENTRIES
      .filter((e) => e.deleted_at === null)
      .filter((e) => e.occurred_on >= from && e.occurred_on < toExcl)
      .filter((e) => !accountId || e.account_id === accountId || e.to_account_id === accountId)
      .sort(newestFirst);
  },
  async queryEntries(q: Parameters<typeof matchesQuery>[1]) {
    return ALL_ENTRIES.filter((e) => e.deleted_at === null && matchesQuery(e, q)).sort(newestFirst);
  },
  async getEntry(id: string) {
    return ALL_ENTRIES.find((e) => e.id === id) ?? null;
  },
  async createEntry(input: Parameters<typeof buildEntryRow>[0]) {
    const ctx = {
      accById: Object.fromEntries(ACCOUNTS.map((a) => [a.id, a])),
      catById: Object.fromEntries(CATS.map((c) => [c.id, c])),
      curByCode: Object.fromEntries(CURRENCIES.map((c) => [c.code, c])),
    };
    const row = buildEntryRow(input, ctx, { id: `e-${Date.now()}-${Math.random()}`, nowIso: new Date().toISOString() });
    ALL_ENTRIES.push(row);
    return row;
  },
  async updateEntry(id: string, patch: Parameters<typeof applyEntryPatch>[1]) {
    const idx = ALL_ENTRIES.findIndex((e) => e.id === id);
    if (idx < 0) throw new RangeError("這一筆已經刪除了");
    const ctx = {
      accById: Object.fromEntries(ACCOUNTS.map((a) => [a.id, a])),
      catById: Object.fromEntries(CATS.map((c) => [c.id, c])),
      curByCode: Object.fromEntries(CURRENCIES.map((c) => [c.code, c])),
    };
    const { row } = applyEntryPatch(ALL_ENTRIES[idx], patch, ctx, new Date().toISOString());
    ALL_ENTRIES[idx] = row;
    return row;
  },
  async softDeleteEntry(id: string) {
    const row = ALL_ENTRIES.find((e) => e.id === id);
    if (row) row.deleted_at = new Date().toISOString();
  },
  async restoreEntry(id: string) {
    const row = ALL_ENTRIES.find((e) => e.id === id);
    if (row) row.deleted_at = null;
  },
  async listBudgets() { return []; },
  async listRepeats() { return []; },
  async listContracts() { return []; },
  async materializeRepeats() { return { created: 0 }; },
  async listWishes() { return []; },
  async listWishKinds() { return []; },
  async listTemplates() { return []; },
  async getEntries() { return []; },
  async getWishTargets() { return {}; },
  async setMainCurrency(code: string) {
    for (const c of CURRENCIES) {
      if (c.code === code) {
        c.is_main = 1;
        c.rate_to_main = "1";
      } else {
        c.is_main = 0;
        c.rate_to_main = "0.03125";
      }
    }
  },
};
(globalThis as unknown as { __tkMgmtTestRepo: unknown }).__tkMgmtTestRepo = repo;

describe("ticketStore v1.32（2B-1a & 2B-2）", async () => {
  const { useTicketStore } = await import("./ticketStore.ts");
  const st = () => useTicketStore.getState();
  const tick = () => new Promise((r) => setTimeout(r, 0));

  await st().init("desktop");
  await tick();
  await st().setMonth("2026-11");

  test("2B-1a：openDialog 向下相容舊六籤正規化為 manage，且新增帳戶／定期帳子彈窗關閉退回原管理母籤", () => {
    st().openDialog({ kind: "budgets" });
    assert.deepEqual(st().dialog, { kind: "manage", tab: "budgets" });

    st().openDialog({ kind: "manage", tab: "accountOrder" });
    st().openDialog({ kind: "newAccount" });
    assert.deepEqual(st().dialog, { kind: "newAccount" });
    st().closeAccountDialog();
    assert.deepEqual(st().dialog, { kind: "manage", tab: "accountOrder" });

    st().openDialog({ kind: "manage", tab: "repeats" });
    st().openRepeatEditor(null);
    assert.equal(st().dialog?.kind, "repeat");
    st().closeRepeatEditor();
    assert.deepEqual(st().dialog, { kind: "manage", tab: "repeats" });

    st().openDialog({ kind: "manage", tab: "contracts" });
    st().openContractEditor(null, "loan");
    assert.deepEqual(st().dialog, { kind: "contract", id: null, presetKind: "loan" });
    st().closeContractEditor();
    assert.deepEqual(st().dialog, { kind: "manage", tab: "contracts" });
    st().openContractSettle("con-1");
    assert.deepEqual(st().dialog, { kind: "contractSettle", contractId: "con-1" });
    st().closeContractSettle();
    assert.deepEqual(st().dialog, { kind: "manage", tab: "contracts" });
    st().closeDialog();
    assert.equal(st().dialog, null);
  });

  test("2B-2：已載入跨月舊資料（loadedMonths > 1）再切單一帳戶當月直篩時，moveSelection 嚴格停留在當月可見列、不選進舊月份", async () => {
    await st().setFilter(null);
    st().clearListFilter();
    await st().setMonth("2026-11");
    await st().loadOlderMonth(); // 載入 2026-10，使 days 含 2026-11 與 2026-10
    assert.deepEqual(st().loadedMonths, ["2026-11", "2026-10"]);

    // 切單選帳戶 a1（listFilter 仍為 EMPTY_FILTER、listSort 仍為預設）
    await st().setFilter("a1");
    assert.equal(st().listSort, DEFAULT_ENTRY_SORT);
    assert.deepEqual(st().listFilter, EMPTY_FILTER);
    assert.equal(isInMonthFilterActive(st().listFilter, st().listSort, st().filterAccountId), true);

    // 2026-11 的 a1 只有 nov_a1_2 與 nov_a1_1，oct_a1_old 屬於未渲染的舊月份 2026-10
    useTicketStore.setState({ selectedId: null });
    st().moveSelection(1);
    assert.equal(st().selectedId, "nov_a1_2");
    st().moveSelection(1);
    assert.equal(st().selectedId, "nov_a1_1");
    st().moveSelection(1);
    // 已到當月最後一筆，不得越界掉進 2026-10 的 oct_a1_old
    assert.equal(st().selectedId, "nov_a1_1");
  });

  test("2B-2：單選帳戶當月直篩下觸發搜尋升格（promoteListFilterToSearch），帳戶條件完整帶入跨月搜尋且查回跨月帳目", async () => {
    await st().setMonth("2026-11");
    await st().setFilter("a1");
    assert.equal(isInMonthFilterActive(st().listFilter, st().listSort, st().filterAccountId), true);

    await st().promoteListFilterToSearch();
    assert.equal(st().searchOpen, true);
    assert.equal(st().filter.accountId, "a1");
    assert.deepEqual(
      (st().results ?? []).map((e) => e.id),
      ["nov_a1_2", "nov_a1_1", "oct_a1_old"],
    );

    st().closeSearch();
    await st().setFilter(null);
  });

  test("3B-G4：setMonthStartDay 寫入同步鍵 ticket_month_start_day 並以新帳期重載當月帳目；setMainCurrency 切換主幣別並刷新", async () => {
    const settingsMap = (globalThis as unknown as { __tkMgmtSettings: Map<string, string> }).__tkMgmtSettings;
    await st().setMonth("2026-10");
    // startDay=1 時，2026-10 只有 oct_a1_old (10/25)
    assert.deepEqual(st().entries.map((e) => e.id), ["oct_a1_old"]);

    // 改為每月 12 日起算：2026-10 帳期變成 2026-10-12 ～ 2026-11-11，應自動涵蓋 oct_a1_old (10/25)、nov_a1_1 (11/10)、nov_a2_1 (11/11)！
    await st().setMonthStartDay(12);
    assert.equal(st().monthStartDay, 12);
    assert.equal(settingsMap.get("ticket_month_start_day"), "12");
    assert.deepEqual(st().entries.map((e) => e.id), ["nov_a2_1", "nov_a1_1", "oct_a1_old"]);

    // 主幣別切換為 USD
    const ok = await st().setMainCurrency("USD");
    assert.equal(ok, true);
    assert.equal(st().curByCode.USD?.is_main, 1);
    assert.equal(st().curByCode.TWD?.is_main, 0);

    // 還原預設以保測試獨立
    await st().setMainCurrency("TWD");
    await st().setMonthStartDay(1);
  });

  test("3B-G5：隱私遮罩一鍵切換與 4 碼帳本密碼鎖（設鎖、鎖定、錯誤攔截、解除遮罩需驗 PIN、關閉密碼鎖）", async () => {
    const { isTicketAmountMasked } = await import("./ticketStore.ts");
    const settingsMap = (globalThis as unknown as { __tkMgmtSettings: Map<string, string> }).__tkMgmtSettings;

    // 1) 未設密碼鎖時，隱私遮罩可自由一鍵開關
    assert.equal(st().privacyMasked, false);
    st().togglePrivacyMask();
    assert.equal(st().privacyMasked, true);
    assert.equal(settingsMap.get("ticket_privacy_masked"), "1");
    st().togglePrivacyMask();
    assert.equal(st().privacyMasked, false);

    // 2) 設定 4 碼 PIN（本機存雜湊而非明文）
    const pinOk = await st().setLockPin("2468");
    assert.equal(pinOk, true);
    assert.equal(st().hasLockPin, true);
    assert.equal(st().lockUnlocked, true);
    const savedHash = settingsMap.get("ticket_lock_pin_hash") ?? "";
    assert.equal(savedHash.startsWith("v1:"), true);
    assert.equal(savedHash.includes("2468"), false);

    // 3) 手動鎖定帳本 -> 進入鎖定態且 isTicketAmountMasked 為 true
    st().lockLedger();
    assert.equal(st().lockUnlocked, false);
    assert.equal(isTicketAmountMasked(st()), true);
    assert.equal(st().unlockWithPin("0000"), false);
    assert.equal(st().lockUnlocked, false);
    assert.equal(st().unlockWithPin("2468"), true);
    assert.equal(st().lockUnlocked, true);

    // 4) 有密碼鎖時：開啟遮罩一鍵生效，嘗試解除遮罩會要求驗 PIN
    st().togglePrivacyMask();
    assert.equal(st().privacyMasked, true);
    st().togglePrivacyMask();
    assert.equal(st().privacyMasked, true);
    assert.equal(st().unmaskPromptOpen, true);
    assert.equal(st().unlockWithPin("2468"), true);
    assert.equal(st().unmaskPromptOpen, false);
    assert.equal(st().privacyMasked, false);

    // 5) 關閉密碼鎖需驗舊 PIN
    assert.equal(await st().clearLockPin("9999"), false);
    assert.equal(st().hasLockPin, true);
    assert.equal(await st().clearLockPin("2468"), true);
    assert.equal(st().hasLockPin, false);
  });

  test("牌 2：冷啟動 localStorage 遮罩／密碼鎖快取（ns.ticketMaskedHint.v1）、重置清空與路線一覽花費遮罩", async () => {
    const {
      KEY_TICKET_MASKED_HINT,
      isTicketAmountMasked,
      readTicketMaskedHint,
    } = await import("./ticketStore.ts");
    const { headParts, spendText, summaryParts } = await import("../ui/outline/routeSummaryText.ts");
    const settingsMap = (globalThis as unknown as { __tkMgmtSettings: Map<string, string> }).__tkMgmtSettings;

    // 模擬瀏覽器 localStorage
    const memStorage = new Map<string, string>();
    const prevLocalStorage = (globalThis as { localStorage?: Storage }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => (memStorage.has(k) ? memStorage.get(k)! : null),
      setItem: (k: string, v: string) => void memStorage.set(k, String(v)),
      removeItem: (k: string) => void memStorage.delete(k),
    };
    try {
      // 1) 開啟遮罩寫入快取 "1"，冷啟動即預設 privacyMasked = true
      st().togglePrivacyMask();
      assert.equal(memStorage.get(KEY_TICKET_MASKED_HINT), "1");
      assert.deepEqual(readTicketMaskedHint(), {
        privacyMasked: true,
        hasLockPin: false,
        lockUnlocked: true,
      });

      // 2) 設定 PIN 寫入 "both"（同時有遮罩與 PIN），冷啟動即預設鎖定且遮罩
      assert.equal(await st().setLockPin("1357"), true);
      assert.equal(memStorage.get(KEY_TICKET_MASKED_HINT), "both");
      const coldBoth = readTicketMaskedHint();
      assert.deepEqual(coldBoth, {
        privacyMasked: true,
        hasLockPin: true,
        lockUnlocked: false,
      });
      assert.equal(isTicketAmountMasked(coldBoth), true);

      // 3) 呼叫 reload({ wiped: true }) 清空重置時，同步清掉記憶體鎖定狀態與 localStorage 快取
      settingsMap.delete("ticket_privacy_masked");
      settingsMap.delete("ticket_lock_pin_hash");
      await st().reload({ changed: [], wiped: true, shell: "desktop" });
      assert.equal(st().privacyMasked, false);
      assert.equal(st().hasLockPin, false);
      assert.equal(st().lockUnlocked, true);
      assert.equal(memStorage.has(KEY_TICKET_MASKED_HINT), false);

      // 4) 路線一覽與手機路線圖第一層：遮罩開啟時保留「花 ****」語意結構不跳版
      assert.equal(spendText(311700, 2, false), "3,117");
      assert.equal(spendText(311700, 2, true), "****");
      assert.deepEqual(
        headParts(3, 120_000, 435700, 2, 30, false, true),
        ["3 條路線運行中", "近 30 天 2m", "花 ****"],
      );
      const parts = summaryParts(
        {
          ticketTotal: 9,
          ticketDone: 3,
          timeMs: 180_000,
          spendMinor: 311700,
          late: 1,
          stationsTotal: 0,
          stationsArrived: 0,
          nextStation: null,
        },
        2,
        30,
        true,
      );
      assert.deepEqual(parts.map((p) => p.text), ["車票 3/9 済", "近 30 天 3m", "花 ****", "誤點 1"]);
    } finally {
      if (prevLocalStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
      else (globalThis as { localStorage?: Storage }).localStorage = prevLocalStorage;
    }
  });

  test("1B-1（D-1.47-2）：updateEntry 拍下改前完整快照並彈出 6 秒「已修改帳目 · 復原」Toast，復原無損還原外幣折算、手續費、分期與荷札；新增／修改／刪除皆拋出 Ctrl+Z 收據", async () => {
    const { TK_TEXT, registerTicketUndoSink } = await import("./ticketStore.ts");
    const toasts = (globalThis as unknown as { __tkTestToasts: { message: string; actionLabel?: string; onAction?: () => void }[] }).__tkTestToasts;
    const tagMap = (globalThis as unknown as { __tkTestTags: Map<string, string[]> }).__tkTestTags;

    await st().setMonth("2026-11");
    await st().setFilter(null);

    // 準備一筆帶有外幣自訂折算額、手續費、分期群組與荷札的既有帳目
    const targetIdx = ALL_ENTRIES.findIndex((e) => e.id === "nov_a1_2");
    const originalSnapshot = { ...ALL_ENTRIES[targetIdx] };
    try {
      ALL_ENTRIES[targetIdx] = makeEntry({
        id: "nov_a1_2",
        occurred_on: "2026-11-12",
        account_id: "a1",
        currency: "USD",
        amount_minor: 1000, // US$ 10.00
        main_minor: 31550, // 自訂折算 NT$ 315.50（非匯率 32 的 320.00）
        account_minor: 31550,
        fee_minor: 1500, // NT$ 15.00 手續費
        fee_main_minor: 1500,
        installment_group_id: "inst-g1",
        installment_index: 1,
        installment_total: 3,
        item: "東海書房",
        note: "日文書教材",
      });
      tagMap.set("ticket:entry:nov_a1_2", ["學習/日文", "書單"]);
      await st().setMonth("2026-11");

      const capturedReceipts: { kind: string; label: string; entryId: string }[] = [];
      const unreg = registerTicketUndoSink((r) => {
        capturedReceipts.push({ kind: r.kind, label: r.label, entryId: r.entryId });
      });

      try {
        toasts.length = 0;
        const receipt = await st().updateEntry(
          "nov_a1_2",
          {
            amountMinor: 2500,
            currency: "TWD",
            accountId: "a2",
            feeMinor: null,
            item: "誤改的店名",
            note: "誤改的備註",
          },
          {
            tags: ["誤掛荷札"],
            showUndoToast: true,
          },
        );

        assert.ok(receipt);
        assert.equal(receipt.kind, "update");
        assert.equal(st().lastUndo?.entryId, "nov_a1_2");
        assert.equal(capturedReceipts.length, 1);
        assert.deepEqual(capturedReceipts[0], { kind: "update", label: TK_TEXT.updated, entryId: "nov_a1_2" });

        // 驗證已寫入新值並彈出「已修改帳目 · 復原」Toast
        const edited = st().entries.find((e) => e.id === "nov_a1_2")!;
        assert.equal(edited.amount_minor, 2500);
        assert.equal(edited.currency, "TWD");
        assert.equal(edited.account_id, "a2");
        assert.equal(edited.fee_minor, null);
        assert.equal(edited.item, "誤改的店名");
        assert.deepEqual(tagMap.get("ticket:entry:nov_a1_2"), ["誤掛荷札"]);

        const lastToast = toasts[toasts.length - 1];
        assert.equal(lastToast?.message, "已修改帳目");
        assert.equal(lastToast?.actionLabel, "復原");
        assert.equal(typeof lastToast?.onAction, "function");

        // 執行復原閉包：外幣自訂折算額 31550、手續費 1500、分期資訊、品項備註與原荷札 100% 無損還原
        const undone = await receipt.undo();
        assert.equal(undone, true);
        const restored = st().entries.find((e) => e.id === "nov_a1_2")!;
        assert.equal(restored.currency, "USD");
        assert.equal(restored.amount_minor, 1000);
        assert.equal(restored.main_minor, 31550);
        assert.equal(restored.account_minor, 31550);
        assert.equal(restored.account_id, "a1");
        assert.equal(restored.fee_minor, 1500);
        assert.equal(restored.installment_group_id, "inst-g1");
        assert.equal(restored.installment_index, 1);
        assert.equal(restored.installment_total, 3);
        assert.equal(restored.item, "東海書房");
        assert.equal(restored.note, "日文書教材");
        assert.deepEqual(tagMap.get("ticket:entry:nov_a1_2"), ["學習/日文", "書單"]);

        // 驗證新增（saveDraft）與刪除（deleteEntry）同樣產出可一鍵 Ctrl+Z 執行之復原收據
        st().openNew({ dayKey: "2026-11-14", accountId: "a1", categoryId: "c1", amountText: "180", item: "熱拿鐵" });
        const savedOk = await st().saveDraft({ again: false });
        assert.equal(savedOk, true);
        const createReceipt = st().lastUndo!;
        assert.equal(createReceipt.kind, "create");
        assert.ok(st().entries.some((e) => e.id === createReceipt.entryId));

        const delReceipt = await st().deleteEntry(createReceipt.entryId);
        assert.ok(delReceipt);
        assert.equal(delReceipt.kind, "delete");
        assert.equal(st().entries.some((e) => e.id === createReceipt.entryId), false);

        // Ctrl+Z 先復原刪除 → 再復原新增
        await delReceipt.undo();
        assert.equal(st().entries.some((e) => e.id === createReceipt.entryId), true);
        await createReceipt.undo();
        assert.equal(st().entries.some((e) => e.id === createReceipt.entryId), false);
      } finally {
        unreg();
      }
    } finally {
      const idx = ALL_ENTRIES.findIndex((e) => e.id === "nov_a1_2");
      if (idx >= 0) ALL_ENTRIES[idx] = originalSnapshot;
      tagMap.delete("ticket:entry:nov_a1_2");
    }
  });

  test("1B-2（D-1.47-2）：售票口修改／新增／刪除自動接入全域 Ctrl+Z（useEditUndoStore），且點按 Toast「復原」後同步移出堆疊不重複復原", async () => {
    const { useEditUndoStore, undoLastEdit } = await import("./editUndoStore.ts");
    const toasts = (globalThis as unknown as { __tkTestToasts: { message: string; actionLabel?: string; onAction?: () => void }[] }).__tkTestToasts;

    useEditUndoStore.getState().clearEditUndo();
    await st().setMonth("2026-11");
    await st().setFilter(null);

    const beforeAmt = st().entries.find((e) => e.id === "nov_a1_1")!.amount_minor;

    // Step 1：第一次修改帳目（800 -> 1200）
    await st().updateEntry("nov_a1_1", { amountMinor: 1200 }, { showUndoToast: true });
    assert.equal(st().entries.find((e) => e.id === "nov_a1_1")!.amount_minor, 1200);
    assert.equal(useEditUndoStore.getState().stack.length, 1);

    // Step 2：第二次修改帳目（1200 -> 1999），使用者點按第二次 Toast 的「復原」鈕
    toasts.length = 0;
    await st().updateEntry("nov_a1_1", { amountMinor: 1999 }, { showUndoToast: true });
    assert.equal(st().entries.find((e) => e.id === "nov_a1_1")!.amount_minor, 1999);
    assert.equal(useEditUndoStore.getState().stack.length, 2);

    const secondToast = toasts[toasts.length - 1];
    assert.equal(secondToast?.actionLabel, "復原");
    secondToast.onAction!();
    // 等待非同步復原完成
    for (let i = 0; i < 10 && st().entries.find((e) => e.id === "nov_a1_1")!.amount_minor !== 1200; i++) {
      await tick();
    }
    assert.equal(st().entries.find((e) => e.id === "nov_a1_1")!.amount_minor, 1200);
    // 第二筆已被 Toast 消費並從 Ctrl+Z 堆疊移除，且還原過程未把自身重新壓入堆疊（剩餘第一筆）
    assert.equal(useEditUndoStore.getState().stack.length, 1);

    // Step 3：按下 Ctrl+Z（undoLastEdit）應直接復原第一筆（1200 -> beforeAmt 800），並彈出「已復原：已修改帳目」Toast
    toasts.length = 0;
    const ok = await undoLastEdit();
    assert.equal(ok, true);
    assert.equal(st().entries.find((e) => e.id === "nov_a1_1")!.amount_minor, beforeAmt);
    assert.equal(useEditUndoStore.getState().stack.length, 0);
    assert.equal(toasts[toasts.length - 1]?.message, "已復原：已修改帳目");
  });
});
