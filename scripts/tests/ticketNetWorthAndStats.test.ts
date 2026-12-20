/**
 * ticketNetWorthAndStats.test.ts —— 《回饋專卷二》第四梯 4B-1、4B-2、4B-3 售票口單元與整合測試。
 * 執行：`node --experimental-strip-types --test scripts/tests/ticketNetWorthAndStats.test.ts`
 *
 * 涵蓋：
 *   1. 4B-1 歷史餘額反推與期初期末對帳恆等式（opening + inflow - outflow + adjust === closing，含跨幣別轉帳、手續費、貸款還本、定存轉帳、精算調整、退款與未來日帳目）
 *   2. 4B-1 五段統計期間（日／週／月／年／自訂）之「資產與淨值」報表（外幣折算口徑對齊 accountTotals、封存帳戶歸組、單一帳戶聚焦）
 *   3. 4B-2 統計四大分頁（分類／帳戶／路線／荷札）統一原地手風琴明細擷取（含 NO_TAG_KEY、NO_ROUTE_KEY、UNCAT_*、UNSPLIT_KEY、GONE_KEY 筆數與金額 100% 吻合）
 *   4. 4B-3 Nice Y-Axis 座標軸刻度演算法與隱私遮罩（masked 時刻度恆為 ****）
 *   5. ticketStore 整合：loadStats 跨 FAR_DAY 反推歷史淨值、setStatsLens 持久化、NO_TAG_KEY 跨頁帳簿篩選、跨月統計帳目 openEntry 不污染當月 days
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AccountRow, CategoryRow, CurrencyRow, EntryRow } from "../../src/domain/ticket.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");

const FAKE_DB = `
export function getDb() { return Promise.reject(new Error("test no db")); }
export function uuid() { return crypto.randomUUID(); }
export function nowUtcIso() { return "2026-11-15T09:00:00.000Z"; }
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
export const useUiStore = mk({
  dayStartHour: 0, weekStart: 1, toasts: [], confirm: null,
  showToast() {},
  askConfirm(opts) { globalThis.__tk4bLastConfirm = opts; },
});
`;
const FAKE_NODE = `${MINI_STORE}
export const useNodeStore = mk({ routes: [] });
`;
const FAKE_REPO = `export const ticketRepo = new Proxy({}, { get: (_, k) => typeof globalThis.__tk4bTestRepo?.[k] === "function" ? (...a) => globalThis.__tk4bTestRepo[k](...a) : undefined });`;
const FAKE_DATA = `
globalThis.__tk4bSettings = globalThis.__tk4bSettings ?? new Map();
export const nodeRepo = { async getNode() { return null; } };
export const settingsRepo = {
  async get(k) { return globalThis.__tk4bSettings.has(k) ? globalThis.__tk4bSettings.get(k) : null; },
  async set(k, v) { globalThis.__tk4bSettings.set(k, v); },
};
`;
const FAKE_TAG_REPO = `
globalThis.__tk4bTags = globalThis.__tk4bTags ?? new Map();
const empty = () => ({ createdTagIds: [], createdTaggingIds: [], tagsBefore: [], taggingsBefore: [], notesBefore: [] });
export const tagRepo = {
  async listTagsOf(type, id) {
    const arr = globalThis.__tk4bTags.get(type + ":" + id) ?? [];
    return arr.map((name, i) => ({ id: "tag-" + i, name }));
  },
  async setTags(type, id, names) {
    globalThis.__tk4bTags.set(type + ":" + id, Array.from(names));
    return { receipt: empty(), created: [] };
  },
};
`;
const FAKE_TAG_STORE = `${MINI_STORE}
export const useTagStore = mk({
  index: null,
  async loadIndex() {},
});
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

const T = await import("../../src/domain/ticket.ts");
const V = await import("../../src/domain/ticketView.ts");
const NW = await import("../../src/domain/ticketNetWorth.ts");
const Prefs = await import("../../src/domain/ticketPrefs.ts");

const NOW = "2026-11-15T09:00:00.000Z";
const SYNC = { device_id: "dev1", created_at: NOW, updated_at: NOW, synced_at: null, deleted_at: null };

const CURRENCIES: CurrencyRow[] = [
  { id: T.ticketId("currency:TWD"), code: "TWD", name: "新台幣", decimals: 2, rate_to_main: "1", is_main: 1, position: 0, ...SYNC },
  { id: T.ticketId("currency:USD"), code: "USD", name: "美金", decimals: 2, rate_to_main: "32", is_main: 0, position: 1, ...SYNC },
  { id: T.ticketId("currency:JPY"), code: "JPY", name: "日圓", decimals: 0, rate_to_main: "0.22", is_main: 0, position: 2, ...SYNC },
];
const CUR_BY_CODE = Object.fromEntries(CURRENCIES.map((c) => [c.code, c]));

const ACCOUNTS: AccountRow[] = [
  { id: "acc_bank", name: "台銀活存", group_key: "bank", currency: "TWD", position: 0, archived_at: null, statement_day: null, payment_due_day: null, auto_pay_account_id: null, ...SYNC },
  { id: "acc_usd", name: "美金外幣戶", group_key: "bank", currency: "USD", position: 1, archived_at: null, statement_day: null, payment_due_day: null, auto_pay_account_id: null, ...SYNC },
  { id: "acc_jpy", name: "西瓜卡", group_key: "emoney", currency: "JPY", position: 0, archived_at: null, statement_day: null, payment_due_day: null, auto_pay_account_id: null, ...SYNC },
  { id: "acc_dep", name: "一年期定存", group_key: "deposit", currency: "TWD", position: 0, archived_at: null, statement_day: null, payment_due_day: null, auto_pay_account_id: null, ...SYNC },
  { id: "acc_card", name: "玉山信用卡", group_key: "card", currency: "TWD", position: 0, archived_at: null, statement_day: 15, payment_due_day: 2, auto_pay_account_id: "acc_bank", ...SYNC },
  { id: "acc_loan", name: "就學貸款", group_key: "loan", currency: "TWD", position: 0, archived_at: null, statement_day: null, payment_due_day: null, auto_pay_account_id: null, ...SYNC },
  { id: "acc_arch_active", name: "舊郵局（封存有餘額）", group_key: "bank", currency: "TWD", position: 2, archived_at: "2026-08-01T00:00:00.000Z", statement_day: null, payment_due_day: null, auto_pay_account_id: null, ...SYNC },
  { id: "acc_arch_zero", name: "舊錢包（封存歸零）", group_key: "cash", currency: "TWD", position: 3, archived_at: "2026-06-01T00:00:00.000Z", statement_day: null, payment_due_day: null, auto_pay_account_id: null, ...SYNC },
];
const ACC_BY_ID = Object.fromEntries(ACCOUNTS.map((a) => [a.id, a]));

const CATEGORIES: CategoryRow[] = [
  { id: T.UNCAT_EXPENSE_ID, kind: "expense", name: "未分類", parent_id: null, position: 999, archived_at: null, ...SYNC },
  { id: T.UNCAT_INCOME_ID, kind: "income", name: "未分類", parent_id: null, position: 999, archived_at: null, ...SYNC },
  { id: "cat_food", kind: "expense", name: "飲食", parent_id: null, position: 0, archived_at: null, ...SYNC },
  { id: "cat_eat_out", kind: "expense", name: "外食", parent_id: "cat_food", position: 0, archived_at: null, ...SYNC },
  { id: "cat_ramen", kind: "expense", name: "拉麵", parent_id: "cat_eat_out", position: 0, archived_at: null, ...SYNC },
  { id: "cat_coffee", kind: "expense", name: "咖啡", parent_id: "cat_food", position: 1, archived_at: null, ...SYNC },
  { id: "cat_book", kind: "expense", name: "書籍", parent_id: null, position: 1, archived_at: null, ...SYNC },
  { id: "cat_salary", kind: "income", name: "薪資", parent_id: null, position: 0, archived_at: null, ...SYNC },
  { id: "cat_interest", kind: "income", name: "利息", parent_id: null, position: 1, archived_at: null, ...SYNC },
];
const CAT_BY_ID = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));

function mkEntry(p: Partial<EntryRow> & { id: string; occurred_on: string; account_id: string }): EntryRow {
  const acc = ACC_BY_ID[p.account_id];
  const cur = p.currency ?? acc?.currency ?? "TWD";
  const amt = p.amount_minor ?? 10_000;
  const accMinor = p.account_minor ?? amt;
  const mainMinor =
    p.main_minor ??
    (cur === "TWD" ? amt : T.convertMinor(amt, CUR_BY_CODE[cur], CUR_BY_CODE.TWD));
  return {
    kind: "expense",
    occurred_at: `${p.occurred_on}T12:00:00.000Z`,
    to_account_id: null,
    category_id: p.kind === "transfer" || p.kind === "adjust" ? null : (p.category_id ?? "cat_food"),
    amount_minor: amt,
    currency: cur,
    main_minor: mainMinor,
    account_minor: accMinor,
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

// 建立橫跨「期前（2026-08、09）→ 目標期（2026-10）→ 期後與未來日（2026-11、2027-02）」的全情境帳本
const LEDGER_ENTRIES: EntryRow[] = [
  // ── 期前基底（2026-08 ~ 2026-09）──
  // 台銀期初存入 NT$ 100,000.00
  mkEntry({ id: "pre_bank_init", kind: "adjust", occurred_on: "2026-08-01", account_id: "acc_bank", amount_minor: 10_000_000, account_minor: 10_000_000, main_minor: 10_000_000 }),
  // 就學貸款初始欠款 -NT$ 50,000.00
  mkEntry({ id: "pre_loan_init", kind: "adjust", occurred_on: "2026-08-01", account_id: "acc_loan", amount_minor: -5_000_000, account_minor: -5_000_000, main_minor: -5_000_000 }),
  // 舊郵局（封存有餘額）NT$ 3,000.00
  mkEntry({ id: "pre_arch_init", kind: "adjust", occurred_on: "2026-07-15", account_id: "acc_arch_active", amount_minor: 300_000, account_minor: 300_000, main_minor: 300_000 }),
  // 9 月信用卡刷卡 NT$ 4,000.00
  mkEntry({ id: "sep_card_exp", kind: "expense", occurred_on: "2026-09-18", account_id: "acc_card", category_id: "cat_book", amount_minor: 400_000, account_minor: 400_000, main_minor: 400_000 }),
  // 9 月台銀買美金：轉出 NT$ 32,000.00 + 手續費 NT$ 100.00 → 美金戶轉入 US$ 1,000.00
  mkEntry({
    id: "sep_fx_usd",
    kind: "transfer",
    occurred_on: "2026-09-20",
    account_id: "acc_bank",
    to_account_id: "acc_usd",
    amount_minor: 3_200_000,
    account_minor: 3_200_000,
    main_minor: 3_200_000,
    to_amount_minor: 100_000, // US$ 1,000.00
    fee_minor: 10_000, // NT$ 100.00
    fee_main_minor: 10_000,
  }),

  // ── 目標期（2026-10）全型態帳目 ──
  // 1) 收入含收入方手續費：薪資入帳 NT$ 45,000.00，扣匯費 NT$ 30.00 → 實收 44,970.00
  mkEntry({
    id: "oct_income_fee",
    kind: "income",
    occurred_on: "2026-10-05",
    account_id: "acc_bank",
    category_id: "cat_salary",
    amount_minor: 4_500_000,
    account_minor: 4_500_000,
    main_minor: 4_500_000,
    fee_minor: 3_000,
    fee_main_minor: 3_000,
    item: "十月助教薪資",
  }),
  // 2) 一般支出含手續費：台銀扣海外書款 NT$ 1,200.00 + 手續費 NT$ 18.00
  mkEntry({
    id: "oct_exp_fee",
    kind: "expense",
    occurred_on: "2026-10-08",
    account_id: "acc_bank",
    category_id: "cat_book",
    amount_minor: 120_000,
    account_minor: 120_000,
    main_minor: 120_000,
    fee_minor: 1_800,
    fee_main_minor: 1_800,
    route_id: "route_jp",
    item: "日文文法書",
  }),
  // 3) 負數支出（退貨退款）：信用卡退刷 -NT$ 500.00
  mkEntry({
    id: "oct_card_refund",
    kind: "expense",
    occurred_on: "2026-10-10",
    account_id: "acc_card",
    category_id: "cat_book",
    amount_minor: -50_000,
    account_minor: -50_000,
    main_minor: -50_000,
    route_id: "route_jp",
    item: "重複下單退刷",
  }),
  // 4) 信用卡一般消費（三層子分類：飲食/外食/拉麵）NT$ 260.00
  mkEntry({
    id: "oct_card_ramen",
    kind: "expense",
    occurred_on: "2026-10-11",
    account_id: "acc_card",
    category_id: "cat_ramen",
    amount_minor: 26_000,
    account_minor: 26_000,
    main_minor: 26_000,
    item: "豚骨拉麵",
  }),
  // 5) 貸款還本轉帳：台銀轉出 NT$ 5,000.00 + 跨行手續費 NT$ 15.00 → 就學貸款轉入 NT$ 5,000.00（欠款由 -50,000 縮小為 -45,000）
  mkEntry({
    id: "oct_loan_repay",
    kind: "transfer",
    occurred_on: "2026-10-15",
    account_id: "acc_bank",
    to_account_id: "acc_loan",
    amount_minor: 500_000,
    account_minor: 500_000,
    main_minor: 500_000,
    to_amount_minor: 500_000,
    fee_minor: 1_500,
    fee_main_minor: 1_500,
    item: "學貸十月還本",
  }),
  // 6) 定存轉帳：台銀轉入一年期定存 NT$ 20,000.00
  mkEntry({
    id: "oct_deposit_in",
    kind: "transfer",
    occurred_on: "2026-10-18",
    account_id: "acc_bank",
    to_account_id: "acc_dep",
    amount_minor: 2_000_000,
    account_minor: 2_000_000,
    main_minor: 2_000_000,
    to_amount_minor: 2_000_000,
    item: "零存整付",
  }),
  // 7) 跨幣別轉帳（USD → JPY）：美金戶轉出 US$ 100.00 + 手續費 US$ 2.00 → 西瓜卡儲值 ¥14,500
  mkEntry({
    id: "oct_usd_to_jpy",
    kind: "transfer",
    occurred_on: "2026-10-21",
    account_id: "acc_usd",
    to_account_id: "acc_jpy",
    currency: "USD",
    amount_minor: 10_000, // US$ 100.00
    account_minor: 10_000,
    main_minor: 320_000,
    to_amount_minor: 14_500, // ¥14,500 (decimals=0)
    fee_minor: 200, // US$ 2.00
    fee_main_minor: 6_400,
    item: "外幣換匯儲值西瓜卡",
  }),
  // 8) 日圓支出：西瓜卡買咖啡 ¥550
  mkEntry({
    id: "oct_jpy_coffee",
    kind: "expense",
    occurred_on: "2026-10-22",
    account_id: "acc_jpy",
    category_id: "cat_coffee",
    currency: "JPY",
    amount_minor: 550,
    account_minor: 550,
    main_minor: 12_100, // NT$ 121.00
    route_id: "route_deleted_ghost",
    item: "東京車站咖啡",
  }),
  // 9) 精算調整（正數與負數）：台銀盤點補差 -NT$ 50.00、美金戶利息微調 +US$ 5.00
  mkEntry({
    id: "oct_bank_adj",
    kind: "adjust",
    occurred_on: "2026-10-28",
    account_id: "acc_bank",
    amount_minor: -5_000,
    account_minor: -5_000,
    main_minor: -5_000,
    note: "零錢盤點差額",
  }),
  mkEntry({
    id: "oct_usd_adj",
    kind: "adjust",
    occurred_on: "2026-10-29",
    account_id: "acc_usd",
    currency: "USD",
    amount_minor: 500,
    account_minor: 500,
    main_minor: 16_000,
  }),
  // 10) 已軟刪帳目（必須完全不影響任何餘額與對帳）
  mkEntry({
    id: "oct_deleted_noise",
    kind: "expense",
    occurred_on: "2026-10-25",
    account_id: "acc_bank",
    amount_minor: 999_900,
    account_minor: 999_900,
    main_minor: 999_900,
    deleted_at: "2026-10-26T00:00:00.000Z",
  }),

  // ── 期後與未來日帳目（2026-11 與 2027-02）──
  // 用來嚴格驗證：就算 store.balances 已經包含 11 月與 2027 年未來帳，反推 2026-10 的期初與期末依然分毫不差！
  mkEntry({
    id: "nov_card_payoff",
    kind: "transfer",
    occurred_on: "2026-11-02",
    account_id: "acc_bank",
    to_account_id: "acc_card",
    amount_minor: 376_000,
    account_minor: 376_000,
    main_minor: 376_000,
    to_amount_minor: 376_000,
  }),
  mkEntry({
    id: "nov_exp_uncat",
    kind: "expense",
    occurred_on: "2026-11-10",
    account_id: "acc_bank",
    category_id: T.UNCAT_EXPENSE_ID,
    amount_minor: 35_000,
    account_minor: 35_000,
    main_minor: 35_000,
    item: "便利商店雜支",
  }),
  mkEntry({
    id: "future_2027_bonus",
    kind: "income",
    occurred_on: "2027-02-10",
    account_id: "acc_bank",
    category_id: "cat_salary",
    amount_minor: 8_000_000,
    account_minor: 8_000_000,
    main_minor: 8_000_000,
    item: "預排年終獎金",
  }),
  mkEntry({
    id: "future_2027_usd",
    kind: "expense",
    occurred_on: "2027-02-15",
    account_id: "acc_usd",
    category_id: "cat_book",
    currency: "USD",
    amount_minor: 5_000,
    account_minor: 5_000,
    main_minor: 160_000,
    item: "未來訂閱扣款",
  }),
];

/** 直接由某時間點之前的帳目正向累加餘額（作為黃金真值 Oracle，用來交叉驗證由最新餘額反推的結果） */
function forwardBalanceOracle(entries: readonly EntryRow[], accountId: string, beforeExcl: string): number {
  const slice = entries.filter((e) => e.deleted_at === null && e.occurred_on < beforeExcl);
  return T.balancesOf(slice)[accountId] ?? 0;
}

describe("4B-1 · 歷史餘額反推與期初期末對帳恆等式（opening + inflow - outflow + adjust === closing）", () => {
  const latestBalances = T.balancesOf(LEDGER_ENTRIES);
  const octRange = { from: "2026-10-01", toExcl: "2026-11-01" };
  // 模擬 loadStats / loadAccountCards 只撈 occurred_on >= range.from 至 FAR_DAY 的帳目
  const entriesFromOctToFar = LEDGER_ENTRIES.filter((e) => e.occurred_on >= octRange.from);

  test("單筆 accountBalanceDelta 與 balancesOf 對所有帳型（收支手續費、跨幣別轉帳、退款、精算、軟刪）100% 同公式", () => {
    for (const acc of ACCOUNTS) {
      let sum = 0;
      for (const e of LEDGER_ENTRIES) sum += NW.accountBalanceDelta(e, acc.id);
      assert.equal(sum, latestBalances[acc.id] ?? 0, `帳戶 ${acc.id} delta 總和須嚴格等於 balancesOf`);
    }
  });

  test("所有帳戶在 2026-10 嚴格滿足恆等式，且與正向累加真值（Oracle）分毫不差（不受 11 月與 2027 未來日帳目干擾）", () => {
    const statements = NW.buildAllAccountStatements(
      ACCOUNTS,
      latestBalances,
      entriesFromOctToFar,
      octRange,
      CUR_BY_CODE,
    );

    for (const acc of ACCOUNTS) {
      const st = statements[acc.id];
      assert.ok(st, `缺少帳戶 ${acc.id} 對帳單`);

      const expectedOpening = forwardBalanceOracle(LEDGER_ENTRIES, acc.id, octRange.from);
      const expectedClosing = forwardBalanceOracle(LEDGER_ENTRIES, acc.id, octRange.toExcl);

      assert.equal(st.opening, expectedOpening, `${acc.id} 期初餘額須等於正向真值`);
      assert.equal(st.closing, expectedClosing, `${acc.id} 期末餘額須等於正向真值`);
      assert.equal(
        st.opening,
        NW.balanceAtCutoff(latestBalances[acc.id] ?? 0, entriesFromOctToFar, acc.id, octRange.from),
        `${acc.id} opening 須嚴格等於 balanceAtCutoff(from)`,
      );
      assert.equal(
        st.closing,
        NW.balanceAtCutoff(latestBalances[acc.id] ?? 0, entriesFromOctToFar, acc.id, octRange.toExcl),
        `${acc.id} closing 須嚴格等於 balanceAtCutoff(toExcl)`,
      );

      // 核心對帳恆等式
      assert.equal(st.inflow, st.income + st.transferIn, `${acc.id} inflow === income + transferIn`);
      assert.equal(st.outflow, st.expense + st.transferOut, `${acc.id} outflow === expense + transferOut`);
      assert.equal(
        st.opening + st.inflow - st.outflow + st.adjust,
        st.closing,
        `${acc.id} 恆等式 opening + inflow - outflow + adjust === closing`,
      );
      assert.equal(st.closing - st.opening, st.netChange, `${acc.id} netChange === closing - opening`);
    }

    // 抽驗各特殊帳型精確數字：
    // 1) 台銀活存：期初 100,000 - 32,100 = 67,900 (6,790,000)
    //    流入 = 45,000 - 30 = 44,970 (4,497,000)
    //    流出 = (1,200 + 18) + (5,000 + 15) + 20,000 = 26,233 (2,623,300)
    //    精算 = -50 (-5,000)
    //    期末 = 67,900 + 44,970 - 26,233 - 50 = 86,587 (8,658,700)
    const bankSt = statements.acc_bank;
    assert.equal(bankSt.opening, 6_790_000);
    assert.equal(bankSt.inflow, 4_497_000);
    assert.equal(bankSt.outflow, 2_623_300);
    assert.equal(bankSt.adjust, -5_000);
    assert.equal(bankSt.closing, 8_658_700);
    assert.equal(bankSt.netChange, 1_868_700);

    // 2) 美金外幣戶（跨幣別轉出含手續費 + 精算）：期初 US$ 1,000 (100,000) → 流出 US$ 102 (10,200) → 精算 +US$ 5 (500) → 期末 US$ 903 (90,300)
    const usdSt = statements.acc_usd;
    assert.equal(usdSt.opening, 100_000);
    assert.equal(usdSt.outflow, 10_200);
    assert.equal(usdSt.adjust, 500);
    assert.equal(usdSt.closing, 90_300);
    assert.equal(usdSt.closingMain, 90_300 * 32);

    // 3) 西瓜卡 JPY（跨幣別 to_amount_minor 轉入 + 日圓支出）：期初 ¥0 → 流入 ¥14,500 → 流出 ¥550 → 期末 ¥13,950
    const jpySt = statements.acc_jpy;
    assert.equal(jpySt.opening, 0);
    assert.equal(jpySt.transferIn, 14_500);
    assert.equal(jpySt.inflow, 14_500);
    assert.equal(jpySt.outflow, 550);
    assert.equal(jpySt.closing, 13_950);

    // 4) 就學貸款（負債還本轉入）：期初 -50,000 (-5,000,000) → 轉入 +5,000 (500,000) → 期末 -45,000 (-4,500,000)，淨變化 +5,000（▲ 欠款減少）
    const loanSt = statements.acc_loan;
    assert.equal(loanSt.liability, true);
    assert.equal(loanSt.opening, -5_000_000);
    assert.equal(loanSt.transferIn, 500_000);
    assert.equal(loanSt.closing, -4_500_000);
    assert.equal(loanSt.netChange, 500_000);
    assert.deepEqual(NW.describeNetChange(loanSt.netChange, true), {
      arrow: "▲",
      absMinor: 500_000,
      liabilityHint: "欠款減少",
    });

    // 5) 玉山信用卡（退款抵銷支出）：期初 -4,000 (-400,000) → 支出 (-500 + 260 = -240) → 期末 -3,760 (-376,000)
    const cardSt = statements.acc_card;
    assert.equal(cardSt.opening, -400_000);
    assert.equal(cardSt.outflow, -24_000);
    assert.equal(cardSt.closing, -376_000);
    assert.equal(cardSt.netChange, 24_000);

    // 若負債帳戶新增刷卡導致欠款變多（netChange < 0），語意提示為「欠款增加」
    assert.deepEqual(NW.describeNetChange(-150_000, true), {
      arrow: "▼",
      absMinor: 150_000,
      liabilityHint: "欠款增加",
    });
    assert.deepEqual(NW.describeNetChange(0, true), {
      arrow: "—",
      absMinor: 0,
      liabilityHint: null,
    });

    // 6) 一年期定存：期初 0 → 轉入 20,000 → 期末 20,000
    const depSt = statements.acc_dep;
    assert.equal(depSt.opening, 0);
    assert.equal(depSt.transferIn, 2_000_000);
    assert.equal(depSt.closing, 2_000_000);

    // 7) accountPeriodEntries 包含該帳戶的收支、轉出與「作為轉入方的還本／定存轉帳」，不含軟刪
    const loanEntries = NW.accountPeriodEntries(entriesFromOctToFar, octRange, "acc_loan");
    assert.deepEqual(loanEntries.map((e) => e.id), ["oct_loan_repay"]);
  });

  test("buildAccountMonthTrend 近 6 個帳務月月底餘額（支援自訂帳期起始日 startDay=15）逐點吻合正向真值", () => {
    const startDay = 15;
    const anchorMonth = "2026-11";
    const r = V.accountsRange(anchorMonth, startDay);
    const entries = LEDGER_ENTRIES.filter((e) => e.occurred_on >= r.from);
    const pts = NW.buildAccountMonthTrend(
      "acc_bank",
      latestBalances.acc_bank,
      entries,
      anchorMonth,
      startDay,
    );
    assert.equal(pts.length, 6);
    assert.equal(pts[pts.length - 1].month, "2026-11");
    for (const pt of pts) {
      assert.equal(pt.balance, forwardBalanceOracle(LEDGER_ENTRIES, "acc_bank", pt.toExcl));
    }
  });
});

describe("4B-1 · 統計頁「資產與淨值」五段期間報表（buildNetWorthReport）", () => {
  const latestBalances = T.balancesOf(LEDGER_ENTRIES);
  const today = "2026-11-15";

  test("五段期間（日／週／月／年／自訂短中長）時間桶期末資產負債恆滿足 net === asset + liability 且對齊 accountTotals 口徑", () => {
    const specs: V.TicketStatsSpec[] = [
      { mode: "day", day: "2026-10-22", week: "2026-10-19", month: "2026-10", year: "2026", customFrom: "2026-10-01", customTo: "2026-10-15" },
      { mode: "week", day: "2026-10-22", week: "2026-10-19", month: "2026-10", year: "2026", customFrom: "2026-10-01", customTo: "2026-10-15" },
      { mode: "month", day: "2026-10-22", week: "2026-10-19", month: "2026-10", year: "2026", customFrom: "2026-10-01", customTo: "2026-10-15" },
      { mode: "year", day: "2026-10-22", week: "2026-10-19", month: "2026-10", year: "2026", customFrom: "2026-10-01", customTo: "2026-10-15" },
      { mode: "custom", day: "2026-10-22", week: "2026-10-19", month: "2026-10", year: "2026", customFrom: "2026-10-05", customTo: "2026-10-25" }, // <= 31 天按日
      { mode: "custom", day: "2026-10-22", week: "2026-10-19", month: "2026-10", year: "2026", customFrom: "2026-09-01", customTo: "2026-11-15" }, // <= 120 天按週
      { mode: "custom", day: "2026-10-22", week: "2026-10-19", month: "2026-10", year: "2026", customFrom: "2026-07-01", customTo: "2027-02-28" }, // > 120 天按月
    ];

    for (const spec of specs) {
      const fetchR = V.ticketStatsFetchRange(spec, today, 1, 1);
      const entries = LEDGER_ENTRIES.filter((e) => e.occurred_on >= fetchR.from);
      const rep = NW.buildNetWorthReport(ACCOUNTS, latestBalances, entries, spec, today, 1, 1, CUR_BY_CODE, null);

      assert.equal(rep.currency, "TWD");
      assert.equal(rep.focusedAccount, null);
      assert.equal(rep.openingAsset + rep.openingLiability, rep.openingNet);
      assert.equal(rep.closingAsset + rep.closingLiability, rep.closingNet);
      assert.equal(rep.closingNet - rep.openingNet, rep.netChange);
      assert.ok(rep.buckets.length > 0);

      for (const b of rep.buckets) {
        assert.equal(b.asset + b.liability, b.net);
      }

      // 封存但有餘額的 acc_arch_active 必須列入「已封存帳戶」群組；封存且全程為 0 的 acc_arch_zero 不佔版面
      const archGroup = rep.groups.find((g) => g.groupKey === "archived");
      assert.ok(archGroup, "有餘額的封存帳戶應出現於已封存群組");
      assert.deepEqual(archGroup.rows.map((r) => r.account.id), ["acc_arch_active"]);
    }

    // 驗證涵蓋最新未來日（2027-02）期末時，buildNetWorthReport 的總資產／總負債／淨資產與既有 accountTotals 100% 同口徑
    const farSpec: V.TicketStatsSpec = {
      mode: "month",
      day: "2027-02-20",
      week: "2027-02-15",
      month: "2027-02",
      year: "2027",
      customFrom: "2027-02-01",
      customTo: "2027-02-28",
    };
    const farRep = NW.buildNetWorthReport(ACCOUNTS, latestBalances, LEDGER_ENTRIES, farSpec, today, 1, 1, CUR_BY_CODE, null);
    const totals = T.accountTotals(ACCOUNTS, latestBalances, CUR_BY_CODE);
    assert.equal(farRep.closingAsset, totals.asset);
    assert.equal(farRep.closingLiability, totals.liability);
    assert.equal(farRep.closingNet, totals.net);
  });

  test("側欄指定單一外幣帳戶（filterAccountId = acc_usd）時，資產視角聚焦該帳戶並以原幣（USD）呈現", () => {
    const spec: V.TicketStatsSpec = {
      mode: "month",
      day: "2026-10-22",
      week: "2026-10-19",
      month: "2026-10",
      year: "2026",
      customFrom: "2026-10-01",
      customTo: "2026-10-31",
    };
    const fetchR = V.ticketStatsFetchRange(spec, today, 1, 1);
    const entries = LEDGER_ENTRIES.filter((e) => e.occurred_on >= fetchR.from);
    const rep = NW.buildNetWorthReport(ACCOUNTS, latestBalances, entries, spec, today, 1, 1, CUR_BY_CODE, "acc_usd");

    assert.equal(rep.focusedAccount?.id, "acc_usd");
    assert.equal(rep.currency, "USD");
    assert.equal(rep.decimals, 2);
    assert.equal(rep.openingNet, 100_000); // US$ 1,000.00
    assert.equal(rep.closingNet, 90_300); // US$ 903.00
    assert.equal(rep.netChange, -9_700); // -US$ 97.00
    assert.equal(rep.groups.length, 1);
    assert.equal(rep.groups[0].rows.length, 1);
    assert.equal(rep.groups[0].rows[0].account.id, "acc_usd");
  });
});

describe("4B-2 · 統計四大分頁（分類・帳戶・路線・荷札）原地手風琴明細擷取與 NO_TAG_KEY 篩選", () => {
  const range = { from: "2026-10-01", toExcl: "2026-11-01" };

  // 建立涵蓋所有特殊列（NO_TAG_KEY、NO_ROUTE_KEY、UNCAT_EXPENSE_ID、UNSPLIT_KEY、GONE_KEY）的十月統計資料集
  const statsSet: EntryRow[] = [
    // 父分類直接記帳（產生飲食下的 UNSPLIT_KEY）+ 掛父荷札本身（產生 #旅行 下的 UNSPLIT_KEY）
    mkEntry({ id: "s_food_direct", kind: "expense", occurred_on: "2026-10-03", account_id: "acc_bank", category_id: "cat_food", main_minor: 15_000, route_id: "route_jp" }),
    // 深層子分類（飲食/外食/拉麵）+ 雙荷札（#旅行/京都、#美食）
    mkEntry({ id: "s_food_ramen", kind: "expense", occurred_on: "2026-10-12", account_id: "acc_card", category_id: "cat_ramen", main_minor: 28_000, fee_main_minor: 2_000, route_id: "route_jp" }),
    // 另一子分類（飲食/咖啡）+ 子荷札（#旅行/東京）+ 已刪除路線（GONE_KEY）
    mkEntry({ id: "s_food_coffee", kind: "expense", occurred_on: "2026-10-18", account_id: "acc_jpy", category_id: "cat_coffee", main_minor: 12_000, route_id: "route_gone" }),
    // 未分類支出（UNCAT_EXPENSE_ID）+ 沒掛荷札（NO_TAG_KEY）+ 無路線（NO_ROUTE_KEY）
    mkEntry({ id: "s_uncat_notag", kind: "expense", occurred_on: "2026-10-20", account_id: "acc_bank", category_id: T.UNCAT_EXPENSE_ID, main_minor: 9_000, route_id: null }),
    // 已刪除分類 & 已刪除帳戶（GONE_KEY）+ 沒掛荷札（NO_TAG_KEY）
    mkEntry({ id: "s_gone_acc_cat", kind: "expense", occurred_on: "2026-10-25", account_id: "acc_deleted", category_id: "cat_deleted", main_minor: 7_500, route_id: null }),
    // 收入（測試 income 口徑）
    mkEntry({ id: "s_inc_salary", kind: "income", occurred_on: "2026-10-05", account_id: "acc_bank", category_id: "cat_salary", main_minor: 300_000 }),
    mkEntry({ id: "s_inc_uncat", kind: "income", occurred_on: "2026-10-26", account_id: "acc_bank", category_id: T.UNCAT_INCOME_ID, main_minor: 5_000 }),
  ];

  const entryTags: Record<string, string[]> = {
    s_food_direct: ["旅行"],
    s_food_ramen: ["旅行/京都", "美食"],
    s_food_coffee: ["旅行/東京"],
    // s_uncat_notag 與 s_gone_acc_cat 無荷札 -> 落入 NO_TAG_KEY
  };

  const viewCtx: V.ViewCtx = {
    accById: ACC_BY_ID,
    catById: CAT_BY_ID,
    curByCode: CUR_BY_CODE,
    routeById: { route_jp: { id: "route_jp", name: "日本關西線", code: null, color: null } },
    routeOrder: ["route_jp"],
    entryTags,
    tagName: (k) => k,
  };

  const entryMetric = (e: EntryRow, kind: "expense" | "income") =>
    kind === "expense" ? e.main_minor + (e.fee_main_minor ?? 0) : e.main_minor;

  test("四大分頁（category / account / route / tag）每一主列與子列的 breakdownRowEntries 筆數、金額總和與新到舊排序 100% 吻合 BreakdownRow", () => {
    const facets: V.Facet[] = ["category", "account", "route", "tag"];
    const kinds: ("expense" | "income")[] = ["expense", "income"];

    for (const kind of kinds) {
      for (const facet of facets) {
        const bd = V.breakdown(statsSet, range, facet, kind, viewCtx);
        for (const row of bd.rows) {
          const list = V.breakdownRowEntries(statsSet, range, facet, row.key, null, kind, viewCtx);
          assert.equal(list.length, row.count, `[${kind}/${facet}] 主列 ${row.key} 筆數須吻合`);
          const sum = list.reduce((acc, e) => acc + entryMetric(e, kind), 0);
          assert.equal(sum, row.minor, `[${kind}/${facet}] 主列 ${row.key} 金額加總須吻合`);
          for (let i = 1; i < list.length; i++) {
            assert.ok(list[i - 1].occurred_on >= list[i].occurred_on, "明細須依日期新到舊排序");
          }

          if (row.children) {
            for (const kid of row.children) {
              const kidList = V.breakdownRowEntries(statsSet, range, facet, kid.key, row.key, kind, viewCtx);
              assert.equal(kidList.length, kid.count, `[${kind}/${facet}] 子列 ${row.key}->${kid.key} 筆數須吻合`);
              const kidSum = kidList.reduce((acc, e) => acc + entryMetric(e, kind), 0);
              assert.equal(kidSum, kid.minor, `[${kind}/${facet}] 子列 ${row.key}->${kid.key} 金額加總須吻合`);
            }
          }
        }
      }
    }

    // 明確點名驗證所有特殊 key 皆可展開取得明細（絕不禁點！）
    assert.deepEqual(
      V.breakdownRowEntries(statsSet, range, "tag", V.NO_TAG_KEY, null, "expense", viewCtx).map((e) => e.id),
      ["s_gone_acc_cat", "s_uncat_notag"],
    );
    assert.deepEqual(
      V.breakdownRowEntries(statsSet, range, "tag", V.UNSPLIT_KEY, "旅行", "expense", viewCtx).map((e) => e.id),
      ["s_food_direct"],
    );
    assert.deepEqual(
      V.breakdownRowEntries(statsSet, range, "route", V.NO_ROUTE_KEY, null, "expense", viewCtx).map((e) => e.id),
      ["s_gone_acc_cat", "s_uncat_notag"],
    );
    assert.deepEqual(
      V.breakdownRowEntries(statsSet, range, "route", V.GONE_KEY, null, "expense", viewCtx).map((e) => e.id),
      ["s_food_coffee"],
    );
    assert.deepEqual(
      V.breakdownRowEntries(statsSet, range, "account", V.GONE_KEY, null, "expense", viewCtx).map((e) => e.id),
      ["s_gone_acc_cat"],
    );
    assert.deepEqual(
      V.breakdownRowEntries(statsSet, range, "category", T.UNCAT_EXPENSE_ID, null, "expense", viewCtx).map((e) => e.id),
      ["s_uncat_notag"],
    );
    assert.deepEqual(
      V.breakdownRowEntries(statsSet, range, "category", V.GONE_KEY, null, "expense", viewCtx).map((e) => e.id),
      ["s_gone_acc_cat"],
    );

    // 驗證以子樹為根（catRoot = "cat_food"）下鑽後的手風琴展開同樣精準吻合
    const subBd = V.breakdown(statsSet, range, "category", "expense", viewCtx, { catRoot: "cat_food" });
    for (const row of subBd.rows) {
      const list = V.breakdownRowEntries(statsSet, range, "category", row.key, null, "expense", viewCtx, { catRoot: "cat_food" });
      assert.equal(list.length, row.count);
      assert.equal(list.reduce((s, e) => s + entryMetric(e, "expense"), 0), row.minor);
    }
  });

  test("NO_TAG_KEY 支援帳簿篩選（filterEntries / filterChips）顯示「沒掛荷札」", () => {
    const filter: V.EntryFilter = { ...V.EMPTY_FILTER, tagKeys: [V.NO_TAG_KEY] };
    const matched = V.filterEntries(statsSet, filter, viewCtx);
    assert.deepEqual(
      matched.map((e) => e.id),
      ["s_inc_uncat", "s_gone_acc_cat", "s_uncat_notag", "s_inc_salary"],
    );
    const chips = V.filterChips(filter, viewCtx);
    assert.equal(chips.some((c) => c.label.includes("沒掛荷札")), true);
  });
});

describe("4B-3 · Nice Y-Axis 刻度計算、精簡金額格式化與隱私遮罩（ticketNetWorth §3 & ticketPrefs）", () => {
  test("computePositiveMoneyAxis 產出含 0 基準線的整潔正數刻度", () => {
    const zeroAxis = NW.computePositiveMoneyAxis(0, 2);
    assert.equal(zeroAxis.min, 0);
    assert.ok(zeroAxis.max > 0);
    assert.equal(zeroAxis.ticks[0], 0);

    // 最大值 NT$ 13,400.00 (1,340,000 minor) → 應挑出如 0 / 5,000 / 10,000 / 15,000 的整潔刻度
    const axis = NW.computePositiveMoneyAxis(1_340_000, 2, 3);
    assert.equal(axis.min, 0);
    assert.ok(axis.max >= 1_340_000);
    assert.equal(axis.ticks[0], 0);
    assert.equal(axis.ticks[axis.ticks.length - 1], axis.max);
    assert.ok(axis.ticks.length >= 3 && axis.ticks.length <= 5);
  });

  test("computeSignedMoneyAxis 處理高資產區間聚焦、正負橫跨必含 0 線、純負債與水平常數序列", () => {
    // 1) 高水位微幅波動（NT$ 520,000 ~ NT$ 545,000）：不硬拉回 0，讓月度消長清晰可辨
    const plateau = NW.computeSignedMoneyAxis([52_000_000, 53_200_000, 54_500_000], 2, 3);
    assert.ok(plateau.min > 0, "高水位資產走勢下界應貼近變化區間而非從 0 起算");
    assert.ok(plateau.min <= 52_000_000 && plateau.max >= 54_500_000);

    // 2) 橫跨正負（-NT$ 18,000 ~ +NT$ 35,000）：刻度必包含精確 0 基準線
    const mixed = NW.computeSignedMoneyAxis([-1_800_000, 1_200_000, 3_500_000], 2, 4);
    assert.ok(mixed.min <= -1_800_000 && mixed.max >= 3_500_000);
    assert.equal(mixed.ticks.includes(0), true, "橫跨正負時必含 0 刻度");

    // 3) 純負債（-NT$ 50,000 ~ -NT$ 42,000）
    const debt = NW.computeSignedMoneyAxis([-5_000_000, -4_500_000, -4_200_000], 2, 3);
    assert.ok(debt.min <= -5_000_000 && debt.max >= -4_200_000);
    assert.ok(debt.max <= 0);

    // 4) 全平直線（所有點同值 NT$ 10,000）
    const flat = NW.computeSignedMoneyAxis([1_000_000, 1_000_000, 1_000_000], 2, 3);
    assert.ok(flat.min < 1_000_000 && flat.max > 1_000_000);
  });

  test("axisTickMoneyText 精簡單位與隱私遮罩鐵律（masked 時任何金額含 0 一律回 ****）", () => {
    assert.equal(NW.axisTickMoneyText(0, 2, false), "0");
    assert.equal(NW.axisTickMoneyText(50_000, 2, false), "500");
    assert.equal(NW.axisTickMoneyText(250_000, 2, false), "2.5千");
    assert.equal(NW.axisTickMoneyText(500_000, 2, false), "5千");
    assert.equal(NW.axisTickMoneyText(1_000_000, 2, false), "1萬");
    assert.equal(NW.axisTickMoneyText(12_500_000, 2, false), "12.5萬");
    assert.equal(NW.axisTickMoneyText(12_000_000_000, 2, false), "1.2億");
    assert.equal(NW.axisTickMoneyText(-2_500_000, 2, false), "−2.5萬");

    // 隱私遮罩開啟時絕不透露數量級或正負號
    assert.equal(NW.axisTickMoneyText(0, 2, true), "****");
    assert.equal(NW.axisTickMoneyText(12_500_000, 2, true), "****");
    assert.equal(NW.axisTickMoneyText(-2_500_000, 2, true), "****");

    assert.equal(Prefs.parseStatsLens("networth"), "networth");
    assert.equal(Prefs.parseStatsLens("cashflow"), "cashflow");
    assert.equal(Prefs.parseStatsLens("unknown"), "cashflow");
    assert.equal(Prefs.parseStatsLens(null), "cashflow");
  });
});

describe("ticketStore 整合 · FAR_DAY 歷史淨值反推、視角偏好、NO_TAG_KEY 跨頁鑽取與跨月統計 openEntry", async () => {
  const repo = {
    async ensureStarterRows() {},
    async listCurrencies() { return CURRENCIES.slice(); },
    async listAccounts() { return ACCOUNTS.slice(); },
    async listCategories() { return CATEGORIES.slice(); },
    async lastUsedAccountId() { return "acc_bank"; },
    async recentCategoryIds() { return []; },
    async usageSince() { return { categories: [], accounts: [] }; },
    async balances() { return T.balancesOf(LEDGER_ENTRIES); },
    async hasAnyEntry() { return true; },
    async listEntries(from: string, toExcl: string, accountId: string | null) {
      return LEDGER_ENTRIES
        .filter((e) => e.deleted_at === null)
        .filter((e) => e.occurred_on >= from && e.occurred_on < toExcl)
        .filter((e) => !accountId || e.account_id === accountId || e.to_account_id === accountId)
        .sort(V.newestFirst);
    },
    async queryEntries(q: Parameters<typeof V.matchesQuery>[1]) {
      return LEDGER_ENTRIES.filter((e) => e.deleted_at === null && V.matchesQuery(e, q)).sort(V.newestFirst);
    },
    async getEntry(id: string) {
      return LEDGER_ENTRIES.find((e) => e.id === id) ?? null;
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
  };
  (globalThis as unknown as { __tk4bTestRepo: unknown }).__tk4bTestRepo = repo;

  const { useTicketStore } = await import("../../src/store/ticketStore.ts");
  const st = () => useTicketStore.getState();
  const tick = () => new Promise((r) => setTimeout(r, 0));

  await st().init("desktop");
  await tick();
  await st().setMonth("2026-11");

  test("loadStats 檢視過去月份（2026-10）時自動涵蓋 FAR_DAY 帳目反推精確歷史淨值，且 statsEntries 嚴格限制於當期", async () => {
    await st().setView("stats");
    await st().setStatsMode("month");
    await st().setMonth("2026-10");
    await tick();

    // statsEntries 不得混入 2026-11 或 2027-02 的未來帳目
    assert.equal(st().statsEntries.every((e) => e.occurred_on < "2026-11-01"), true);
    // 但 statsNetWorthEntries 必須涵蓋 2026-11 與 2027-02 才能從 store.balances 精確反推 2026-10 歷史餘額
    assert.equal(st().statsNetWorthEntries.some((e) => e.id === "future_2027_bonus"), true);

    const nw = st().statsNetWorth;
    assert.ok(nw);
    const bankSt = nw.statementsById.acc_bank;
    assert.equal(bankSt.opening, 6_790_000);
    assert.equal(bankSt.closing, 8_658_700);
  });

  test("setStatsLens 切換『收支統計 ｜ 資產與淨值』並寫入本機偏好；ensureAccountStatements 按當前帳務月載入對帳單", async () => {
    const settingsMap = (globalThis as unknown as { __tk4bSettings: Map<string, string> }).__tk4bSettings;
    assert.equal(st().statsLens, "cashflow");
    st().setStatsLens("networth");
    assert.equal(st().statsLens, "networth");
    assert.equal(settingsMap.get("ticket_stats_lens"), "networth");

    await st().setMonth("2026-10");
    await st().ensureAccountStatements();
    assert.equal(st().accountStatementMonth, "2026-10");
    assert.equal(st().accountStatements?.acc_loan?.closing, -4_500_000);
    assert.equal(st().accountTrendPoints?.acc_bank?.length, 6);
  });

  test("統計頁原地展開點開跨月歷史帳目 openEntry(id) 時，側板可由 store.entries 讀到該筆且不污染當前帳務月 days", async () => {
    // 當前帳務月切到 2026-11，統計期間切到年模式（2026 全年）以在統計頁展開 2026-09 的 sep_card_exp
    await st().setMonth("2026-11");
    await st().setView("stats");
    await st().setStatsMode("year");
    await tick();

    const beforeDayKeys = st().days.map((d) => d.dayKey);
    assert.equal(beforeDayKeys.every((d) => d.startsWith("2026-11")), true);

    st().openEntry("sep_card_exp");
    assert.deepEqual(st().panel, { kind: "entry", id: "sep_card_exp" });
    assert.equal(st().entries.some((e) => e.id === "sep_card_exp"), true, "TicketPanel / MobileEntryForm 須能從 entries 找到跨月帳目");
    assert.deepEqual(
      st().days.map((d) => d.dayKey),
      beforeDayKeys,
      "2026-11 的當月日分組 days 不得被 2026-09 跨月預覽帳目污染",
    );
  });

  test("drillToList({ tagKeys: [NO_TAG_KEY] }) 不再被擋下，可順利帶『沒掛荷札』條件跳至帳簿搜尋清單", async () => {
    await st().setMonth("2026-10");
    await st().setView("stats");
    await st().setStatsMode("month");
    await st().drillToList({ tagKeys: [V.NO_TAG_KEY] });
    assert.equal(st().view, "list");
    assert.equal(st().searchOpen, true);
    assert.deepEqual(st().filter.tagKeys, [V.NO_TAG_KEY]);
    assert.ok((st().results ?? []).length > 0);
    st().closeSearch();
  });

  test("[P1-1] 非帳戶頁改帳／重刷後無條件使同月 accountStatements 與 accountTrendPoints 快取失效，再點開帳戶詳情時與最新餘額一致", async () => {
    await st().setFilter(null);
    await st().setMonth("2026-10");
    await st().setView("list");
    await st().ensureAccountStatements();
    const beforeClosing = st().accountStatements?.acc_bank?.closing;
    assert.equal(beforeClosing, 8_658_700);
    assert.equal(st().accountStatementMonth, "2026-10");

    // 模擬仍在同一帳務月（2026-10）於清單或月曆頁新增一筆台銀支出 NT$ 500.00 並觸發 refresh()
    const added = mkEntry({
      id: "oct_added_in_list",
      kind: "expense",
      occurred_on: "2026-10-20",
      account_id: "acc_bank",
      category_id: "cat_food",
      amount_minor: 50_000,
      account_minor: 50_000,
      main_minor: 50_000,
      item: "清單改帳快取失效測試",
    });
    LEDGER_ENTRIES.push(added);
    try {
      await st().refresh();
      // 非帳戶頁且未開帳戶詳情時，同月快取必須立即作廢
      assert.equal(st().accountStatements, null);
      assert.equal(st().accountTrendPoints, null);
      assert.equal(st().accountStatementMonth, null);

      // 從書封點開帳戶詳情 openAccount 時自動重算最新對帳單，不再殘留舊期末餘額
      st().openAccount("acc_bank");
      await tick();
      await st().ensureAccountStatements();
      assert.equal(st().accountStatements?.acc_bank?.closing, 8_658_700 - 50_000);
      st().closePanel();
    } finally {
      const idx = LEDGER_ENTRIES.findIndex((e) => e.id === "oct_added_in_list");
      if (idx >= 0) LEDGER_ENTRIES.splice(idx, 1);
      await st().refresh();
    }
  });

  test("[P1-3] 非清單頁開著單筆詳情切換 filterAccountId 時不強釘他戶 pinnedEntry，且跨視圖切月曆絕不洩漏他戶金額", async () => {
    try {
      await st().setFilter(null);
      await st().setMonth("2026-10");
      await st().setView("calendar");
      // 1) 在月曆未篩帳戶時點開屬於台銀（acc_bank）的 10/08 支出
      st().openEntry("oct_exp_fee");
      assert.deepEqual(st().panel, { kind: "entry", id: "oct_exp_fee" });

      // 切換篩選為信用卡（acc_card，10/08 無帳目）：台銀帳目不得被 pinnedEntry 強釘進 entries，側板應自然收起
      await st().setFilter("acc_card");
      assert.deepEqual(st().panel, { kind: "none" });
      assert.equal(st().selectedId, null);
      assert.equal(st().entries.some((e) => e.id === "oct_exp_fee"), false);

      // 2) 在統計頁（篩選 acc_card）若經資產淨值總表點開台銀 10/08 帳目，再切往月曆時 computeCalendar 亦嚴格過濾 filterAccountId
      await st().setView("stats");
      st().openEntry("oct_exp_fee");
      assert.equal(st().entries.some((e) => e.id === "oct_exp_fee"), true);
      await st().setView("calendar");
      const oct08 = st().calendar?.flat().find((c) => c.dayKey === "2026-10-08");
      assert.ok(oct08);
      assert.equal(oct08.expense, 0, "信用卡月曆格不得混入台銀帳目金額");
      assert.equal(oct08.count, 0, "信用卡月曆格不得混入台銀帳目筆數");
    } finally {
      st().closePanel();
      await st().setFilter(null);
    }
  });

  test("[P2-2] requestEscape(onClosed) 支援選填完成回呼：舊票／空白新票立即觸發，有內容新票草稿於確認『放棄』後才觸發", () => {
    const g = globalThis as unknown as { __tk4bLastConfirm?: { onConfirm?: () => void } | null };
    g.__tk4bLastConfirm = null;

    // 1) 空白新票：直接收起並立即執行 onClosed
    st().openNew({ dayKey: "2026-10-12" });
    let closedCount = 0;
    st().requestEscape(() => {
      closedCount++;
    });
    assert.equal(st().panel.kind, "none");
    assert.equal(closedCount, 1);
    assert.equal(g.__tk4bLastConfirm, null);

    // 2) 已填內容的新票草稿：先彈確認窗不觸發回呼；點「放棄」（onConfirm）後收起並觸發 onClosed
    st().openNew({ dayKey: "2026-10-12" });
    st().setDraft({ amountText: "350", item: "拿鐵" });
    let switchedToDay: string | null = null;
    st().requestEscape(() => {
      switchedToDay = "2026-10-15";
    });
    assert.equal(st().panel.kind, "new", "確認前草稿保持開啟");
    assert.equal(switchedToDay, null, "確認前不提前切日");
    assert.equal(typeof g.__tk4bLastConfirm?.onConfirm, "function");

    g.__tk4bLastConfirm!.onConfirm!();
    assert.equal(st().panel.kind, "none", "點放棄後關閉草稿");
    assert.equal(st().draft, null);
    assert.equal(switchedToDay, "2026-10-15", "點放棄後自動執行換日回呼");
  });

  test("[P1-2 & P2-3] 桌機鍵盤 Esc 側板優先守門與隱私遮罩零正負號／零細項標籤洩漏靜態守門", () => {
    const kbSrc = readFileSync(path.join(ROOT, "src/ui/ticket/useTicketKeyboard.ts"), "utf8");
    const nonListEscIdx = kbSrc.indexOf('s.view !== "list" && s.panel.kind !== "none"');
    const statsRootIdx = kbSrc.indexOf('s.view === "stats" && s.statsRoot !== null');
    const backToListIdx = kbSrc.indexOf('void s.setView("list")');
    assert.ok(nonListEscIdx > 0, "useTicketKeyboard 統一攔截非清單頁開啟 TicketPanel 時的 Esc");
    assert.ok(
      nonListEscIdx < statsRootIdx && nonListEscIdx < backToListIdx,
      "統計／帳戶／月曆開啟側板時按 Esc 必須早於退分類層級與踢回清單頁",
    );

    const stmtSrc = readFileSync(path.join(ROOT, "src/ui/ticket/parts/AccountBalanceStatement.tsx"), "utf8");
    const deskStatsSrc = readFileSync(path.join(ROOT, "src/ui/ticket/view/TicketStats.tsx"), "utf8");
    const mobStatsSrc = readFileSync(path.join(ROOT, "src/ui/ticket/mobile/MobileTicketStats.tsx"), "utf8");

    assert.equal(stmtSrc.includes("`收 ${MASK_STARS}`"), false, "masked 時不得印出『收 ****』細項標籤");
    assert.equal(stmtSrc.includes("`轉入 ${MASK_STARS}`"), false, "masked 時不得印出『轉入 ****』細項標籤");
    assert.equal(stmtSrc.includes("`${prefix ?? \"\"}${MASK_STARS}`"), false, "對帳列 masked 時不得帶正負號前綴");
    assert.equal(stmtSrc.includes("maskedMoneyText(acc.currency, { prefix })"), false, "詳情對帳表 masked 時不得帶正負號前綴");
    assert.equal(deskStatsSrc.includes("maskedMoneyText(foreign ? st.currency : undefined, { prefix"), false, "桌機淨值總表 masked 時不得帶正負號前綴");
    assert.equal(mobStatsSrc.includes("maskedMoneyText(cur, { prefix })"), false, "手機淨值總覽 masked 時不得帶正負號前綴");
    assert.equal(mobStatsSrc.includes("maskedMoneyText(foreign ? st.currency : undefined, { prefix"), false, "手機淨值總表 masked 時不得帶正負號前綴");

    // 純符號極簡化契約與隱私遮罩零洩漏守門
    assert.equal(stmtSrc.includes("<em>期初</em>"), false, "帳戶卡內嵌列已退掉期初／流入／流出／期末中文字");
    assert.equal(stmtSrc.includes("· 月底餘額"), false, "帳戶小走勢未選中時僅留月份區間");
    assert.equal(stmtSrc.includes("`欠 ${"), false, "帳戶小走勢讀數移除『欠 』中文字，負數自然以 − 呈現");
    assert.ok(stmtSrc.includes("<dt>期初</dt>") && stmtSrc.includes("＋ 流入") && stmtSrc.includes("− 流出") && stmtSrc.includes("<dt>期末</dt>"), "帳戶詳情對帳表採用精簡標籤");
    assert.ok(stmtSrc.includes("Δ {MASK_STARS}") && stmtSrc.includes("`Δ ${MASK_STARS}`"), "帳戶卡與詳情遮罩態統一顯示 Δ ****");

    // 桌機與手機〈統計 › 資產與淨值〉對帳總表純符號表頭與列內零冗詞契約
    assert.ok(
      deskStatsSrc.includes('<span className="c-num">期初</span>') &&
        deskStatsSrc.includes('<span className="c-num">＋</span>') &&
        deskStatsSrc.includes('<span className="c-num">−</span>') &&
        deskStatsSrc.includes('<span className="c-num">期末</span>') &&
        deskStatsSrc.includes('<span className="c-delta">Δ</span>'),
      "桌機淨值總表頂端採用純符號表頭（帳戶｜期初｜＋｜−｜期末｜Δ）",
    );
    const deskNwSlice = deskStatsSrc.slice(deskStatsSrc.indexOf("function NetWorthAccountsTable"));
    assert.equal(deskNwSlice.includes("st.entryCount} 筆"), false, "桌機淨值總表列內移除『N 筆』");
    assert.equal(deskNwSlice.includes("lia-hint"), false, "桌機淨值總表列內移除『負債減少／增加』碎字");
    assert.equal(deskNwSlice.includes("調整 "), false, "桌機淨值總表精算改以 ± 符號呈現");
    assert.ok(deskNwSlice.includes("!masked && st.adjust !== 0"), "桌機淨值總表開啟遮罩時不洩漏是否有精算調整");
    assert.ok(deskNwSlice.includes("`Δ ${MASK_STARS}`"), "桌機淨值總表開啟遮罩時 c-delta 顯示 Δ ****");

    const mobNwSlice = mobStatsSrc.slice(mobStatsSrc.indexOf("function MobileNetWorthAccountsTable"));
    assert.equal(mobNwSlice.includes("st.entryCount} 筆"), false, "手機淨值總表列內移除『N 筆』");
    assert.equal(mobNwSlice.includes("期初 {"), false, "手機淨值總表第二列移除『期初』中文前綴");
    assert.equal(mobNwSlice.includes("流入 {"), false, "手機淨值總表第二列移除『流入』中文前綴");
    assert.equal(mobNwSlice.includes("流出 {"), false, "手機淨值總表第二列移除『流出』中文前綴");
    assert.equal(mobNwSlice.includes("調整 {"), false, "手機淨值總表第二列移除『調整』中文前綴");
    assert.equal(mobNwSlice.includes("delta.liabilityHint"), false, "手機淨值總表移除括號負債提示字");
    assert.ok(mobNwSlice.includes("`Δ ${MASK_STARS}`"), "手機淨值總表開啟遮罩時顯示 Δ ****");
  });
});
