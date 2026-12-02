/**
 * ticketSyncLabel——同步頁「最近兩台撞到的」清單列：售票口的定期帳（tk_repeats）叫什麼、欄名、值怎麼印（同步引擎班順手）。
 *
 * 為什麼只做定期帳：它的 `skipped_days`（刪掉的班次日集合）是整欄一格，兩台各刪一班會互蓋，提示原本印成
 * 「一筆資料（a1b2）的 skipped_days」——欄名、列名都不是人話。售票口其餘的表照舊印泛稱（`ticket.mount.tsx` 回
 * `SYNC_LABEL_FALLBACK`）。售票口④ 加願望（tk_wishes）與常用票種（tk_templates）：兩張都有名字欄，列名直接用名字。
 *
 * **純函式**：只准 import 型別（`scripts/tests/sync-engine-labels.test.ts` 以 node 直接載入）；查列、查名字由呼叫端注入。
 */
import { ruleValueText } from "../domain/repeat.ts";
import { WISH_ACTION_LABEL } from "../domain/ticket.ts";
import {
  AMORTIZATION_KIND_LABEL,
  CONTRACT_KIND_LABEL,
  CONTRACT_STATUS_LABEL,
  DEPOSIT_RENEWAL_LABEL,
  cycleMonthsLabel,
  type AmortizationKind,
  type ContractKind,
  type ContractRow,
  type ContractStatus,
  type DepositRenewalMode,
} from "../domain/ticketContract.ts";
import type { EntryRow, RepeatRow, TemplateRow, WishAction, WishKindRow, WishRow } from "../domain/ticket.ts";
import type { SyncRowLabel } from "./types.ts";

/** 呼叫端注入的查名字（查不到回 null） */
export interface TicketLabelLookup {
  accountName(id: string): string | null;
  categoryName(id: string): string | null;
  /** 候車室種類名（wr_kinds；壬 0019）。沒注入或查不到＝印「？」 */
  wishKindName?(id: string): string | null;
  /** 路線名（routes；v1.43 合約反查用） */
  routeName?(id: string): string | null;
  /** 售票口是否處於隱私遮罩或密碼鎖定狀態（省略時自動查詢執行期 store 狀態） */
  amountMasked?: boolean;
}

/** 同步競合與離線佇列需受金額隱私遮罩保護的所有欄位 */
export const TICKET_AMOUNT_COLS: ReadonlySet<string> = new Set([
  "amount_minor",
  "main_minor",
  "account_minor",
  "to_amount_minor",
  "principal_minor",
  "remaining_principal_minor",
  "payment_minor",
  "fee_minor",
  "fee_main_minor",
  "initial_minor",
  "limit_minor",
]);

export function isTicketAmountCol(col: string): boolean {
  return TICKET_AMOUNT_COLS.has(col);
}

const TICKET_STORE_SYM = Symbol.for("ns.ticketStore");

function resolveAmountMasked(look?: TicketLabelLookup): boolean {
  if (look?.amountMasked !== undefined) return look.amountMasked;
  const store = (
    globalThis as Record<
      symbol,
      { getState(): { privacyMasked: boolean; hasLockPin: boolean; lockUnlocked: boolean } } | undefined
    >
  )[TICKET_STORE_SYM];
  if (!store) return false;
  const s = store.getState();
  return s.privacyMasked || (s.hasLockPin && !s.lockUnlocked);
}

/** 帳目的欄名 */
export const ENTRY_COLS: Readonly<Record<string, string>> = {
  kind: "種類",
  occurred_on: "日期",
  occurred_at: "記帳時刻",
  account_id: "帳戶",
  to_account_id: "轉入帳戶",
  category_id: "分類",
  amount_minor: "金額",
  currency: "幣別",
  main_minor: "折算主幣別金額",
  account_minor: "帳戶金額",
  to_amount_minor: "轉入金額",
  item: "品項／來源",
  note: "隨筆備註",
  fee_minor: "手續費",
  fee_main_minor: "手續費（主幣別）",
  installment_group_id: "分期群組",
  installment_index: "分期期數",
  installment_total: "分期總期數",
  route_id: "路線",
};

/** 定期帳的欄名（白名單全集裡主人看得到、改得到的那些；匯入記帳欄不列＝印原文） */
export const REPEAT_COLS: Readonly<Record<string, string>> = {
  kind: "種類",
  account_id: "帳戶",
  to_account_id: "轉入帳戶",
  category_id: "分類",
  amount_minor: "金額",
  currency: "幣別",
  item: "品項／來源",
  note: "隨筆備註",
  fee_minor: "手續費",
  route_id: "路線",
  rule: "重複規則",
  hhmm: "記帳時刻",
  next_on: "下一班",
  paused_at: "暫停",
  skipped_days: "刪掉或跳過的班次",
  position: "排序",
};

const KIND_WORD: Readonly<Record<string, string>> = { income: "收入", expense: "支出", transfer: "轉帳" };

/** 'YYYY-MM-DD' → 'M/D'；形狀不對 ⇒ null */
function md(key: unknown): string | null {
  if (typeof key !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return null;
  const [, m, d] = key.split("-").map(Number);
  return `${m}/${d}`;
}

/** 班次日集合（JSON 陣列）→「10/19、10/20、10/21 等 5 天」；空＝「（沒有）」；解不開 ⇒ null */
export function skippedDaysText(v: unknown, max = 3): string | null {
  if (typeof v !== "string") return null;
  let arr: unknown;
  try {
    arr = JSON.parse(v);
  } catch {
    return null;
  }
  if (!Array.isArray(arr)) return null;
  const days = arr.map(md).filter((x): x is string => x !== null);
  if (!days.length) return "（沒有）";
  return days.slice(0, max).join("、") + (days.length > max ? ` 等 ${days.length} 天` : "");
}

/** 列名：品項／來源＞備註＞分類＞帳戶（定期帳沒有名字欄，主人在清單上認它就是靠這幾個） */
export function repeatLabel(row: Pick<RepeatRow, "note" | "category_id" | "account_id"> & { item?: string | null }, look: TicketLabelLookup): string {
  const name =
    (row.item ?? "").trim() ||
    row.note.trim() ||
    (row.category_id ? look.categoryName(row.category_id) : null) ||
    look.accountName(row.account_id) ||
    "沒有名字";
  return `定期帳「${name}」`;
}

export function entryLabel(row: Pick<EntryRow, "item" | "note" | "category_id" | "account_id">, look: TicketLabelLookup): string {
  const name =
    (row.item ?? "").trim() ||
    row.note.trim() ||
    (row.category_id ? look.categoryName(row.category_id) : null) ||
    look.accountName(row.account_id) ||
    "一筆帳";
  return `帳目「${name}」`;
}

export function entrySyncLabel(row: EntryRow, look: TicketLabelLookup): SyncRowLabel {
  return {
    label: entryLabel(row, look),
    cols: ENTRY_COLS,
    fmt: (col, v) => {
      if (isTicketAmountCol(col) && resolveAmountMasked(look)) return "****";
      switch (col) {
        case "kind":
          return typeof v === "string" && Object.prototype.hasOwnProperty.call(KIND_WORD, v) ? KIND_WORD[v] : null;
        case "account_id":
        case "to_account_id":
          if (v === null || v === undefined) return "（沒有）";
          return typeof v === "string" ? (look.accountName(v) ?? "已刪除的帳戶") : null;
        case "category_id":
          if (v === null || v === undefined) return "未分類";
          return typeof v === "string" ? (look.categoryName(v) ?? "已刪除的分類") : null;
        case "occurred_on":
          return md(v);
        default:
          return null;
      }
    },
  };
}

export function repeatSyncLabel(row: RepeatRow, look: TicketLabelLookup): SyncRowLabel {
  return {
    label: repeatLabel(row, look),
    cols: REPEAT_COLS,
    fmt: (col, v) => {
      if (isTicketAmountCol(col) && resolveAmountMasked(look)) return "****";
      switch (col) {
        case "rule":
          return ruleValueText(v);
        case "skipped_days":
          return skippedDaysText(v);
        case "kind":
          return typeof v === "string" && Object.prototype.hasOwnProperty.call(KIND_WORD, v) ? KIND_WORD[v] : null;
        case "account_id":
        case "to_account_id":
          if (v === null || v === undefined) return "（沒有）";
          return typeof v === "string" ? (look.accountName(v) ?? "已刪除的帳戶") : null;
        case "category_id":
          if (v === null || v === undefined) return "未分類";
          return typeof v === "string" ? (look.categoryName(v) ?? "已刪除的分類") : null;
        case "next_on":
          return v === null || v === undefined ? "沒有下一班" : md(v);
        case "paused_at":
          return v === null || v === undefined ? "進行中" : "暫停";
        default:
          return null;
      }
    },
  };
}

/* ── 售票口④：願望與常用票種（兩張都有名字欄，列名直接用它） ── */

export const WISH_COLS: Readonly<Record<string, string>> = {
  name: "名稱",
  amount_minor: "預估金額",
  note: "備註",
  category_id: "分類",
  position: "順序",
  entry_id: "買了那筆",
  bought_at: "實現時刻",
  kind_id: "種類",
  target_id: "實現成…",
};

/** 候車室種類（wr_kinds；壬 0019） */
export const WISH_KIND_COLS: Readonly<Record<string, string>> = {
  name: "名稱",
  action: "實現動作",
  position: "番線",
};

/** 種類「買」 */
export function wishKindSyncLabel(row: Pick<WishKindRow, "name">): SyncRowLabel {
  return {
    label: `種類「${row.name.trim() || "沒有名字"}」`,
    cols: WISH_KIND_COLS,
    fmt: (col, v) => {
      if (col === "action") return typeof v === "string" ? (WISH_ACTION_LABEL[v as WishAction] ?? v) : null;
      return null;
    },
  };
}

export const TEMPLATE_COLS: Readonly<Record<string, string>> = {
  name: "名稱",
  kind: "種類",
  amount_minor: "金額",
  currency: "幣別",
  account_id: "帳戶",
  to_account_id: "轉入帳戶",
  category_id: "分類",
  item: "品項／來源",
  note: "隨筆備註",
  fee_minor: "手續費",
  route_id: "路線",
  position: "順序",
};

/** 願望「降噪耳機」 */
export function wishSyncLabel(row: Pick<WishRow, "name" | "category_id">, look: TicketLabelLookup): SyncRowLabel {
  return {
    label: `願望「${row.name.trim() || "沒有名字"}」`,
    cols: WISH_COLS,
    fmt: (col, v) => {
      if (isTicketAmountCol(col) && resolveAmountMasked(look)) return "****";
      if (col === "category_id") return v === null || v === undefined ? "（沒選）" : typeof v === "string" ? (look.categoryName(v) ?? "已刪除的分類") : null;
      if (col === "entry_id") return v === null || v === undefined ? "還沒買" : "已買";
      if (col === "bought_at") return v === null || v === undefined ? "還在等" : null;
      if (col === "kind_id") return typeof v === "string" ? (look.wishKindName?.(v) ?? "？") : null;
      if (col === "target_id") return v === null || v === undefined ? "還在等" : "已實現";
      return null;
    },
  };
}

/** 常用票種「午餐」 */
export function templateSyncLabel(row: Pick<TemplateRow, "name">, look: TicketLabelLookup): SyncRowLabel {
  return {
    label: `常用票種「${row.name.trim() || "沒有名字"}」`,
    cols: TEMPLATE_COLS,
    fmt: (col, v) => {
      if (isTicketAmountCol(col) && resolveAmountMasked(look)) return "****";
      switch (col) {
        case "kind":
          return typeof v === "string" && Object.prototype.hasOwnProperty.call(KIND_WORD, v) ? KIND_WORD[v] : null;
        case "account_id":
        case "to_account_id":
          if (v === null || v === undefined) return "（沒有）";
          return typeof v === "string" ? (look.accountName(v) ?? "已刪除的帳戶") : null;
        case "category_id":
          if (v === null || v === undefined) return "（沒選）";
          return typeof v === "string" ? (look.categoryName(v) ?? "已刪除的分類") : null;
        default:
          return null;
      }
    },
  };
}

/* ── v1.43 · 4A：長線金融合約（定存／保單／貸款） ── */

export const CONTRACT_COLS: Readonly<Record<string, string>> = {
  kind: "合約類型",
  name: "名稱",
  status: "狀態",
  currency: "幣別",
  contract_account_id: "合約帳戶",
  linked_account_id: "連動收付帳戶",
  category_id: "分類",
  route_id: "路線",
  principal_minor: "本金",
  remaining_principal_minor: "剩餘本金",
  payment_minor: "每期金額",
  rate_text: "年利率",
  cycle_months: "繳納／計息週期",
  amortization_kind: "攤還方式",
  renewal_mode: "續存方式",
  start_on: "起算日",
  maturity_on: "到期日",
  next_on: "下次到期／扣款日",
  payment_day: "每月扣款日",
  total_periods: "總期數",
  paid_periods: "已繳期數",
  last_settled_on: "上次入帳日",
  note: "備註",
  position: "順序",
};

/** 定存「台銀一年期定存」／保單「醫療險」／貸款「青年信貸」 */
export function contractSyncLabel(
  row: Pick<ContractRow, "kind" | "name">,
  look: TicketLabelLookup,
): SyncRowLabel {
  const prefix = CONTRACT_KIND_LABEL[row.kind] ?? "合約";
  return {
    label: `${prefix}「${row.name.trim() || "沒有名字"}」`,
    cols: CONTRACT_COLS,
    fmt: (col, v) => {
      if (isTicketAmountCol(col) && resolveAmountMasked(look)) return "****";
      switch (col) {
        case "kind":
          return typeof v === "string" ? (CONTRACT_KIND_LABEL[v as ContractKind] ?? v) : null;
        case "status":
          return typeof v === "string" ? (CONTRACT_STATUS_LABEL[v as ContractStatus] ?? v) : null;
        case "contract_account_id":
        case "linked_account_id":
          if (v === null || v === undefined) return "（未綁定）";
          return typeof v === "string" ? (look.accountName(v) ?? "已刪除的帳戶") : null;
        case "category_id":
          if (v === null || v === undefined) return "（沒選）";
          return typeof v === "string" ? (look.categoryName(v) ?? "已刪除的分類") : null;
        case "route_id":
          if (v === null || v === undefined) return "（沒掛路線）";
          return typeof v === "string" ? (look.routeName?.(v) ?? "已刪除的路線") : null;
        case "amortization_kind":
          return typeof v === "string" ? (AMORTIZATION_KIND_LABEL[v as AmortizationKind] ?? v) : null;
        case "renewal_mode":
          return typeof v === "string" ? (DEPOSIT_RENEWAL_LABEL[v as DepositRenewalMode] ?? v) : null;
        case "cycle_months":
          return typeof v === "number" ? cycleMonthsLabel(v) : null;
        case "rate_text":
          return typeof v === "string" ? (v.trim() ? `${v.trim()}%` : "（未填）") : null;
        case "maturity_on":
        case "next_on":
        case "last_settled_on":
          return v === null || v === undefined ? "（無）" : md(v);
        default:
          return null;
      }
    },
  };
}
