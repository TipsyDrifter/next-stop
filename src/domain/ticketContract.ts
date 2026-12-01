/**
 * 售票口線・長線金融合約匣純函式與本息試算引擎（v1.43 · 4A，0030_ticket_contracts）。
 *
 * 鐵則：零 React／零 Zustand／零 Tauri 執行期依賴；相對匯入一律帶 `.ts` 副檔名供 `node --test` 直接執行。
 * 涵蓋三種長年期金融合約：
 *   1. `deposit`（定期存款）：起迄天數／整月存期利息試算、到期轉回活存／本利續存／本金續存
 *   2. `insurance`（保險合約）：月繳(1)／季繳(3)／半年繳(6)／年繳(12) 保費扣款或儲蓄險轉帳、期數推進
 *   3. `loan`（分期貸款）：本息平均(PMT)／本金平均／自訂月付拆算，支援預覽微調尾差與負債戶本金轉帳＋利息支出分離
 */

import {
  buildEntryRow,
  convertMinor,
  currencyCode,
  maskedMoneyText,
  MAX_MINOR,
  UNCAT_EXPENSE_ID,
  UNCAT_INCOME_ID,
  type AccountRow,
  type AmountOverride,
  type EntryCtx,
  type EntryRow,
  type TkSyncCols,
} from "./ticket.ts";

export { maskedMoneyText };

/* ───────────────────────── 型別與常數 ───────────────────────── */

export type ContractKind = "deposit" | "insurance" | "loan";
export type ContractStatus = "active" | "settled" | "archived";
export type AmortizationKind = "equal_payment" | "equal_principal" | "manual";
export type DepositRenewalMode = "return" | "rollover_all" | "rollover_principal";
export type InsuranceSettleMode = "expense" | "transfer";
export type StandaloneLoanEntryMode = "interest_only" | "total_expense" | "none";

export const CONTRACT_KINDS: readonly ContractKind[] = ["deposit", "insurance", "loan"];
export const CONTRACT_STATUSES: readonly ContractStatus[] = ["active", "settled", "archived"];
export const AMORTIZATION_KINDS: readonly AmortizationKind[] = ["equal_payment", "equal_principal", "manual"];
export const DEPOSIT_RENEWAL_MODES: readonly DepositRenewalMode[] = ["return", "rollover_all", "rollover_principal"];
export const INSURANCE_CYCLE_OPTIONS: readonly { months: number; label: string }[] = [
  { months: 1, label: "月繳" },
  { months: 3, label: "季繳" },
  { months: 6, label: "半年繳" },
  { months: 12, label: "年繳" },
];

export const CONTRACT_KIND_LABEL: Readonly<Record<ContractKind, string>> = {
  deposit: "定存",
  insurance: "保單",
  loan: "貸款",
};

export const CONTRACT_KIND_FULL_LABEL: Readonly<Record<ContractKind, string>> = {
  deposit: "定期存款",
  insurance: "保險合約",
  loan: "分期貸款",
};

export const CONTRACT_STATUS_LABEL: Readonly<Record<ContractStatus, string>> = {
  active: "進行中",
  settled: "已結清",
  archived: "已封存",
};

export const AMORTIZATION_KIND_LABEL: Readonly<Record<AmortizationKind, string>> = {
  equal_payment: "本息平均攤還",
  equal_principal: "本金平均攤還",
  manual: "自訂月付拆算",
};

export const DEPOSIT_RENEWAL_LABEL: Readonly<Record<DepositRenewalMode, string>> = {
  return: "到期轉回活存",
  rollover_all: "本利續存",
  rollover_principal: "本金續存（領息）",
};

/** 與 SQLite `tk_contracts` 資料表逐欄對齊（不含同步用 `account_id`） */
export interface ContractRow extends TkSyncCols {
  id: string;
  kind: ContractKind;
  name: string;
  status: ContractStatus;
  currency: string;
  contract_account_id: string | null;
  linked_account_id: string | null;
  category_id: string | null;
  route_id: string | null;
  principal_minor: number;
  remaining_principal_minor: number;
  payment_minor: number;
  rate_text: string;
  cycle_months: number;
  amortization_kind: AmortizationKind;
  renewal_mode: DepositRenewalMode;
  start_on: string;
  maturity_on: string | null;
  next_on: string | null;
  payment_day: number | null;
  total_periods: number | null;
  paid_periods: number;
  last_settled_on: string | null;
  note: string;
  position: number;
}

export interface NewContractInput {
  kind: ContractKind;
  name: string;
  status?: ContractStatus;
  currency: string;
  contractAccountId?: string | null;
  linkedAccountId?: string | null;
  categoryId?: string | null;
  routeId?: string | null;
  principalMinor?: number;
  remainingPrincipalMinor?: number;
  paymentMinor?: number;
  rateText?: string;
  cycleMonths?: number;
  amortizationKind?: AmortizationKind;
  renewalMode?: DepositRenewalMode;
  startOn: string;
  maturityOn?: string | null;
  nextOn?: string | null;
  paymentDay?: number | null;
  totalPeriods?: number | null;
  paidPeriods?: number;
  lastSettledOn?: string | null;
  note?: string;
}

export type ContractPatch = Partial<NewContractInput>;

export interface DepositSettlePlan {
  kind: "deposit";
  contractId: string;
  currency: string;
  renewalMode: DepositRenewalMode;
  baseDate: string;
  daysElapsed: number;
  usedFullMonthFormula: boolean;
  principalMinor: number;
  interestMinor: number;
  feeMinor: number;
  totalOutflowMinor: number;
  nextPrincipalMinor: number;
  nextRemainingPrincipalMinor: number;
  nextStartOn: string;
  nextMaturityOn: string | null;
  nextOn: string | null;
  nextPaidPeriods: number;
  nextStatus: ContractStatus;
}

export interface InsuranceSettlePlan {
  kind: "insurance";
  contractId: string;
  currency: string;
  settleMode: InsuranceSettleMode;
  cycleMonths: number;
  paymentMinor: number;
  principalMinor: number;
  interestMinor: number;
  feeMinor: number;
  totalOutflowMinor: number;
  nextPrincipalMinor: number;
  nextRemainingPrincipalMinor: number;
  nextStartOn: string;
  nextMaturityOn: string | null;
  nextPaidPeriods: number;
  totalPeriods: number | null;
  nextOn: string | null;
  nextStatus: ContractStatus;
}

export interface LoanSettlePlan {
  kind: "loan";
  contractId: string;
  currency: string;
  amortizationKind: AmortizationKind;
  hasLiabilityAccount: boolean;
  standaloneMode: StandaloneLoanEntryMode;
  remainingPeriods: number;
  principalMinor: number;
  interestMinor: number;
  feeMinor: number;
  totalOutflowMinor: number;
  nextPrincipalMinor: number;
  nextRemainingPrincipalMinor: number;
  nextStartOn: string;
  nextMaturityOn: string | null;
  nextPaidPeriods: number;
  totalPeriods: number | null;
  nextOn: string | null;
  nextStatus: ContractStatus;
}

export type ContractSettlePlan = DepositSettlePlan | InsuranceSettlePlan | LoanSettlePlan;

export interface ContractSettleInput {
  contractId: string;
  occurredOn: string;
  occurredAt?: string;
  contractAccountId?: string | null;
  linkedAccountId?: string | null;
  categoryId?: string | null;
  routeId?: string | null;
  note?: string;
  /** 定存：覆寫續存策略 */
  renewalMode?: DepositRenewalMode;
  /** 定存／貸款：微調實領稅後利息或本期貸款利息（最小單位非負整數） */
  interestMinor?: number;
  /** 保單：覆寫本期保費（最小單位非負整數） */
  paymentMinor?: number;
  /** 保單：一般支出或儲蓄險轉帳入保單帳戶 */
  settleMode?: InsuranceSettleMode;
  /** 貸款：微調本期攤還本金（最小單位非負整數） */
  principalMinor?: number;
  /** 轉帳／扣款手續費（以實際扣款／轉出來源帳戶幣別之最小單位非負整數計價，對應 `tk_entries.fee_minor`） */
  feeMinor?: number | null;
  /** 定存續存：自訂下一期新到期日（YYYY-MM-DD；單一交易原子寫入，保留 6 秒復原） */
  nextMaturityOn?: string | null;
  /** 貸款未綁負債戶時的獨立入帳模式（預設 `"interest_only"`） */
  standaloneMode?: StandaloneLoanEntryMode;
}

/** 儲存庫原子入帳執行參數（與 `ContractSettleInput` 同構） */
export type ContractSettleExecution = ContractSettleInput;

export interface ContractSettleReceipt {
  contractId: string;
  previousContract: ContractRow;
  updatedContract: ContractRow;
  createdEntries: EntryRow[];
  createdEntryIds: string[];
}

/* ───────────────────────── 日期與利率工具 ───────────────────────── */

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseYmdParts(ymd: string): { y: number; m: number; d: number } | null {
  const m = DAY_RE.exec(ymd);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null;
  return { y, m: mo, d };
}

export function isValidContractDate(ymd: string): boolean {
  return parseYmdParts(ymd) !== null;
}

export function daysInMonth(year: number, month1Based: number): number {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * 在 `YYYY-MM-DD` 上推進 `months` 個月並夾住月底（如 1/31 + 1 個月 → 2/28 或 2/29）。
 * 若提供 `anchorDay`（1..31，如每月固定扣款日 31 號），在大月會自動恢復至 `anchorDay`，不被 2 月永久壓低。
 */
export function addMonthsClamp(ymd: string, months: number, anchorDay?: number | null): string {
  const p = parseYmdParts(ymd);
  if (!p) throw new RangeError("日期格式有誤，請使用 YYYY-MM-DD");
  const total = p.y * 12 + (p.m - 1) + Math.trunc(months);
  const ny = Math.floor(total / 12);
  const nm = (((total % 12) + 12) % 12) + 1;
  const targetDay = anchorDay !== null && anchorDay !== undefined && anchorDay >= 1 ? Math.min(31, Math.trunc(anchorDay)) : p.d;
  const nd = Math.min(targetDay, daysInMonth(ny, nm));
  return `${String(ny).padStart(4, "0")}-${pad2(nm)}-${pad2(nd)}`;
}

/** 計算兩個 `YYYY-MM-DD` 之間的實際日曆天數差（`toYmd - fromYmd`） */
export function diffDaysYmd(fromYmd: string, toYmd: string): number {
  const a = parseYmdParts(fromYmd);
  const b = parseYmdParts(toYmd);
  if (!a || !b) return 0;
  const t1 = Date.UTC(a.y, a.m - 1, a.d);
  const t2 = Date.UTC(b.y, b.m - 1, b.d);
  return Math.round((t2 - t1) / 86_400_000);
}

/**
 * 解析年利率字串為百分比數值（例如 `"1.725"` → `1.725`、`"2.185%"` → `2.185`）。
 * 空字串或無法解析回傳 `0`；數值限制在 `0`～`100` 合理範圍。
 */
export function parseRatePercent(rateText: string): number {
  const cleaned = rateText.trim().replace(/[%％]\s*$/, "").trim();
  if (cleaned === "") return 0;
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(cleaned)) return 0;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n > 100) return 100;
  return n;
}

/**
 * 驗證並正規化使用者輸入的年利率字串（支援 `"1.725"`、`"2.185%"` 等，去除尾端 `%` 與多餘零）。
 * 超出 `0`～`100` 或非數字格式拋出 `RangeError`。
 */
export function normalizeRateText(raw: string): string {
  const cleaned = raw.trim().replace(/[%％]\s*$/, "").trim();
  if (cleaned === "") return "";
  if (!/^\d+(?:\.\d{1,6})?$/.test(cleaned)) {
    throw new RangeError("年利率請填 0～100 之間的數字（例如 1.725）");
  }
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    throw new RangeError("年利率請填 0～100 之間的合理範圍");
  }
  const [intPart, fracPart] = cleaned.split(".");
  const normInt = intPart.replace(/^0+(?=\d)/, "");
  if (!fracPart) return normInt;
  const normFrac = fracPart.replace(/0+$/, "");
  return normFrac === "" ? normInt : `${normInt}.${normFrac}`;
}

export function cycleMonthsLabel(months: number): string {
  const hit = INSURANCE_CYCLE_OPTIONS.find((o) => o.months === months);
  if (hit) return hit.label;
  return `每 ${months} 個月`;
}

/* ───────────────────────── 合約列驗證、建構與排序 ───────────────────────── */

function assertNonNegMinor(v: number, label: string): number {
  if (!Number.isInteger(v) || v < 0) throw new RangeError(`${label}請填大於或等於 0 的整數金額`);
  if (v > MAX_MINOR) throw new RangeError(`${label}金額太大了`);
  return v;
}

function normalizePaymentDay(day: number | null | undefined): number | null {
  if (day === null || day === undefined) return null;
  const d = Math.trunc(day);
  if (!Number.isFinite(d) || d < 1 || d > 31) throw new RangeError("扣款／繳款日請填 1～31 號");
  return d;
}

function normalizeTotalPeriods(total: number | null | undefined): number | null {
  if (total === null || total === undefined) return null;
  const t = Math.trunc(total);
  if (!Number.isFinite(t) || t < 1 || t > 1200) throw new RangeError("總期數請填 1～1200 期");
  return t;
}

function normalizePaidPeriods(paid: number | undefined): number {
  if (paid === undefined) return 0;
  const p = Math.trunc(paid);
  if (!Number.isFinite(p) || p < 0 || p > 1200) throw new RangeError("已繳期數請填 0 以上的整數");
  return p;
}

function normalizeCycleMonths(kind: ContractKind, months: number | undefined): number {
  const fallback = kind === "loan" ? 1 : 12;
  if (months === undefined) return fallback;
  const m = Math.trunc(months);
  if (!Number.isFinite(m) || m < 1 || m > 600) throw new RangeError("週期月數請填 1～600 個月");
  return m;
}

export function isContractKind(x: unknown): x is ContractKind {
  return x === "deposit" || x === "insurance" || x === "loan";
}

export function isContractStatus(x: unknown): x is ContractStatus {
  return x === "active" || x === "settled" || x === "archived";
}

export function isAmortizationKind(x: unknown): x is AmortizationKind {
  return x === "equal_payment" || x === "equal_principal" || x === "manual";
}

export function isDepositRenewalMode(x: unknown): x is DepositRenewalMode {
  return x === "return" || x === "rollover_all" || x === "rollover_principal";
}

const CONTRACT_STATUS_RANK: Readonly<Record<ContractStatus, number>> = {
  active: 0,
  settled: 1,
  archived: 2,
};

/** 清單排序：進行中優先 → position → created_at → id */
export function contractOrder(a: ContractRow, b: ContractRow): number {
  const sa = CONTRACT_STATUS_RANK[a.status] ?? 9;
  const sb = CONTRACT_STATUS_RANK[b.status] ?? 9;
  if (sa !== sb) return sa - sb;
  if (a.position !== b.position) return a.position - b.position;
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * 依指定 `orderedIds` 重排並遵守 `#101` 整組重寫 `position`（0..N-1）；
 * 若順序完全未變且現有 position 已為 0..N-1 則回空陣列（免寫）。
 */
export function planReorderContracts(
  rows: readonly ContractRow[],
  orderedIds: readonly string[],
): { id: string; position: number }[] {
  if (rows.length === 0) return [];
  const sorted = rows.slice().sort(contractOrder);
  const byId = new Map(sorted.map((r) => [r.id, r] as const));
  const seen = new Set<string>();
  const nextOrder: ContractRow[] = [];
  for (const id of orderedIds) {
    const r = byId.get(id);
    if (!r || seen.has(id)) continue;
    seen.add(id);
    nextOrder.push(r);
  }
  for (const r of sorted) {
    if (!seen.has(r.id)) nextOrder.push(r);
  }
  const unchanged = nextOrder.every((r, idx) => r.id === sorted[idx].id && r.position === idx);
  if (unchanged) return [];
  return nextOrder.map((r, idx) => ({ id: r.id, position: idx }));
}

export function buildContractRow(
  input: NewContractInput,
  meta: { id: string; position: number; nowIso: string },
): ContractRow {
  if (!isContractKind(input.kind)) throw new RangeError("不支援的合約種類");
  const name = input.name.trim();
  if (!name) throw new RangeError("請填寫合約名稱");
  const status: ContractStatus = input.status ?? "active";
  if (!isContractStatus(status)) throw new RangeError("不支援的合約狀態");
  const currency = currencyCode(input.currency);
  if (!isValidContractDate(input.startOn)) throw new RangeError("起算日格式有誤");

  const cycleMonths = normalizeCycleMonths(input.kind, input.cycleMonths);
  const paymentDay = normalizePaymentDay(input.paymentDay);
  const totalPeriods = normalizeTotalPeriods(input.totalPeriods);
  const paidPeriods = normalizePaidPeriods(input.paidPeriods);
  const rateText = normalizeRateText(input.rateText ?? "");
  const amortizationKind: AmortizationKind = input.amortizationKind ?? "equal_payment";
  if (!isAmortizationKind(amortizationKind)) throw new RangeError("不支援的攤還方式");
  const renewalMode: DepositRenewalMode = input.renewalMode ?? "return";
  if (!isDepositRenewalMode(renewalMode)) throw new RangeError("不支援的定存續存方式");

  const principalMinor = assertNonNegMinor(input.principalMinor ?? 0, "本金");
  const defaultRemaining = input.kind === "loan" ? principalMinor : 0;
  const remainingPrincipalMinor = assertNonNegMinor(
    input.remainingPrincipalMinor !== undefined ? input.remainingPrincipalMinor : defaultRemaining,
    "剩餘本金",
  );
  const paymentMinor = assertNonNegMinor(input.paymentMinor ?? 0, "每期金額");

  let maturityOn: string | null = input.maturityOn !== undefined ? input.maturityOn : null;
  if (maturityOn !== null && maturityOn !== "") {
    if (!isValidContractDate(maturityOn)) throw new RangeError("到期日格式有誤");
  } else if (input.kind === "deposit" && input.maturityOn === undefined) {
    maturityOn = addMonthsClamp(input.startOn, cycleMonths);
  } else {
    maturityOn = null;
  }

  let nextOn: string | null;
  if (input.nextOn !== undefined) {
    if (input.nextOn !== null && input.nextOn !== "" && !isValidContractDate(input.nextOn)) {
      throw new RangeError("下次到期／扣款日格式有誤");
    }
    nextOn = input.nextOn === "" ? null : input.nextOn;
  } else if (status !== "active") {
    nextOn = null;
  } else if (input.kind === "deposit") {
    nextOn = maturityOn;
  } else {
    nextOn = addMonthsClamp(input.startOn, cycleMonths, paymentDay);
  }

  const lastSettledOn =
    input.lastSettledOn && input.lastSettledOn !== ""
      ? isValidContractDate(input.lastSettledOn)
        ? input.lastSettledOn
        : (() => {
            throw new RangeError("上次結算日格式有誤");
          })()
      : null;

  return {
    id: meta.id,
    kind: input.kind,
    name,
    status,
    currency,
    contract_account_id: input.contractAccountId ?? null,
    linked_account_id: input.linkedAccountId ?? null,
    category_id: input.categoryId ?? null,
    route_id: input.routeId ?? null,
    principal_minor: principalMinor,
    remaining_principal_minor: remainingPrincipalMinor,
    payment_minor: paymentMinor,
    rate_text: rateText,
    cycle_months: cycleMonths,
    amortization_kind: amortizationKind,
    renewal_mode: renewalMode,
    start_on: input.startOn,
    maturity_on: maturityOn,
    next_on: nextOn,
    payment_day: paymentDay,
    total_periods: totalPeriods,
    paid_periods: paidPeriods,
    last_settled_on: lastSettledOn,
    note: input.note ?? "",
    position: meta.position,
    device_id: null,
    created_at: meta.nowIso,
    updated_at: meta.nowIso,
    synced_at: null,
    deleted_at: null,
  };
}

const CONTRACT_DATA_COLS = [
  "kind",
  "name",
  "status",
  "currency",
  "contract_account_id",
  "linked_account_id",
  "category_id",
  "route_id",
  "principal_minor",
  "remaining_principal_minor",
  "payment_minor",
  "rate_text",
  "cycle_months",
  "amortization_kind",
  "renewal_mode",
  "start_on",
  "maturity_on",
  "next_on",
  "payment_day",
  "total_periods",
  "paid_periods",
  "last_settled_on",
  "note",
  "position",
] as const;

export function diffContractCols(
  prev: ContractRow,
  next: ContractRow,
  nowIso: string,
): { row: ContractRow; cols: Record<string, unknown> } {
  const cols: Record<string, unknown> = {};
  for (const c of CONTRACT_DATA_COLS) {
    if (next[c] !== prev[c]) cols[c] = next[c];
  }
  if (Object.keys(cols).length === 0) return { row: prev, cols: {} };
  const stamped: ContractRow = { ...next, updated_at: nowIso };
  cols.updated_at = nowIso;
  return { row: stamped, cols };
}

export function applyContractPatch(
  row: ContractRow,
  patch: ContractPatch,
  nowIso: string,
): { row: ContractRow; cols: Record<string, unknown> } {
  if (row.deleted_at !== null) throw new RangeError("這份合約已經刪除了");
  const kind = patch.kind ?? row.kind;
  if (!isContractKind(kind)) throw new RangeError("不支援的合約種類");
  const name = patch.name !== undefined ? patch.name.trim() : row.name;
  if (!name) throw new RangeError("請填寫合約名稱");
  const status = patch.status ?? row.status;
  if (!isContractStatus(status)) throw new RangeError("不支援的合約狀態");
  const currency = patch.currency !== undefined ? currencyCode(patch.currency) : row.currency;
  const startOn = patch.startOn ?? row.start_on;
  if (!isValidContractDate(startOn)) throw new RangeError("起算日格式有誤");

  const cycleMonths =
    patch.cycleMonths !== undefined ? normalizeCycleMonths(kind, patch.cycleMonths) : row.cycle_months;
  const paymentDay =
    patch.paymentDay !== undefined ? normalizePaymentDay(patch.paymentDay) : row.payment_day;
  const totalPeriods =
    patch.totalPeriods !== undefined ? normalizeTotalPeriods(patch.totalPeriods) : row.total_periods;
  const paidPeriods =
    patch.paidPeriods !== undefined ? normalizePaidPeriods(patch.paidPeriods) : row.paid_periods;
  const rateText = patch.rateText !== undefined ? normalizeRateText(patch.rateText) : row.rate_text;
  const amortizationKind = patch.amortizationKind ?? row.amortization_kind;
  if (!isAmortizationKind(amortizationKind)) throw new RangeError("不支援的攤還方式");
  const renewalMode = patch.renewalMode ?? row.renewal_mode;
  if (!isDepositRenewalMode(renewalMode)) throw new RangeError("不支援的定存續存方式");

  const principalMinor =
    patch.principalMinor !== undefined ? assertNonNegMinor(patch.principalMinor, "本金") : row.principal_minor;
  const remainingPrincipalMinor =
    patch.remainingPrincipalMinor !== undefined
      ? assertNonNegMinor(patch.remainingPrincipalMinor, "剩餘本金")
      : row.remaining_principal_minor;
  const paymentMinor =
    patch.paymentMinor !== undefined ? assertNonNegMinor(patch.paymentMinor, "每期金額") : row.payment_minor;

  let maturityOn = patch.maturityOn !== undefined ? (patch.maturityOn === "" ? null : patch.maturityOn) : row.maturity_on;
  if (maturityOn !== null && !isValidContractDate(maturityOn)) throw new RangeError("到期日格式有誤");

  let nextOn = patch.nextOn !== undefined ? (patch.nextOn === "" ? null : patch.nextOn) : row.next_on;
  if (nextOn !== null && !isValidContractDate(nextOn)) throw new RangeError("下次到期／扣款日格式有誤");

  let lastSettledOn =
    patch.lastSettledOn !== undefined
      ? patch.lastSettledOn === ""
        ? null
        : patch.lastSettledOn
      : row.last_settled_on;
  if (lastSettledOn !== null && !isValidContractDate(lastSettledOn)) throw new RangeError("上次結算日格式有誤");

  const next: ContractRow = {
    ...row,
    kind,
    name,
    status,
    currency,
    contract_account_id:
      patch.contractAccountId !== undefined ? patch.contractAccountId : row.contract_account_id,
    linked_account_id:
      patch.linkedAccountId !== undefined ? patch.linkedAccountId : row.linked_account_id,
    category_id: patch.categoryId !== undefined ? patch.categoryId : row.category_id,
    route_id: patch.routeId !== undefined ? patch.routeId : row.route_id,
    principal_minor: principalMinor,
    remaining_principal_minor: remainingPrincipalMinor,
    payment_minor: paymentMinor,
    rate_text: rateText,
    cycle_months: cycleMonths,
    amortization_kind: amortizationKind,
    renewal_mode: renewalMode,
    start_on: startOn,
    maturity_on: maturityOn,
    next_on: nextOn,
    payment_day: paymentDay,
    total_periods: totalPeriods,
    paid_periods: paidPeriods,
    last_settled_on: lastSettledOn,
    note: patch.note !== undefined ? patch.note : row.note,
  };

  return diffContractCols(row, next, nowIso);
}

/* ───────────────────────── 三大金融合約試算引擎 ───────────────────────── */

/**
 * 1. 定期存款到期試算：
 * - 若 `maturity_on` 恰為 `start_on + cycle_months`（同月對日整月存期，如 12 個月／6 個月），採用銀行整月計息 `principal * rate * (cycle_months / 12)`；
 * - 若為自訂起迄日（如 100 天期或提前／延後結清），採用實際天數 `days / 365` 計息；
 * - 使用者可在預覽窗手動微調 `interestMinor`（如扣除二代健保補充保費或扣繳稅額後的實領利息）。
 */
export function estimateDepositSettlement(
  contract: ContractRow,
  today: string,
  opts?: { renewalMode?: DepositRenewalMode; interestMinorOverride?: number },
): DepositSettlePlan {
  const cycle = contract.cycle_months > 0 ? contract.cycle_months : 12;
  const baseDate = contract.maturity_on ?? contract.next_on ?? today;
  const renewalMode = opts?.renewalMode ?? contract.renewal_mode;
  const annualRate = parseRatePercent(contract.rate_text) / 100;
  const daysElapsed = Math.max(0, diffDaysYmd(contract.start_on, baseDate));
  const alignedFullMonth =
    isValidContractDate(contract.start_on) &&
    contract.maturity_on !== null &&
    contract.maturity_on === addMonthsClamp(contract.start_on, cycle);

  const computedInterest = alignedFullMonth
    ? Math.round(contract.principal_minor * annualRate * (cycle / 12))
    : Math.round(contract.principal_minor * annualRate * (daysElapsed / 365));

  const interestMinor =
    opts?.interestMinorOverride !== undefined
      ? assertNonNegMinor(opts.interestMinorOverride, "實領利息")
      : Math.max(0, computedInterest);

  let nextStatus: ContractStatus = "active";
  let nextStartOn = contract.start_on;
  let nextMaturityOn: string | null = baseDate;
  let nextOn: string | null = null;
  let nextPrincipalMinor = contract.principal_minor;

  if (renewalMode === "return") {
    nextStatus = "settled";
    nextStartOn = contract.start_on;
    nextMaturityOn = baseDate;
    nextOn = null;
    nextPrincipalMinor = contract.principal_minor;
  } else if (renewalMode === "rollover_all") {
    nextStatus = "active";
    nextStartOn = baseDate;
    nextMaturityOn = addMonthsClamp(baseDate, cycle);
    nextOn = nextMaturityOn;
    nextPrincipalMinor = contract.principal_minor + interestMinor;
  } else {
    // rollover_principal
    nextStatus = "active";
    nextStartOn = baseDate;
    nextMaturityOn = addMonthsClamp(baseDate, cycle);
    nextOn = nextMaturityOn;
    nextPrincipalMinor = contract.principal_minor;
  }

  return {
    kind: "deposit",
    contractId: contract.id,
    currency: contract.currency,
    renewalMode,
    baseDate,
    daysElapsed,
    usedFullMonthFormula: alignedFullMonth,
    principalMinor: contract.principal_minor,
    interestMinor,
    feeMinor: 0,
    totalOutflowMinor: 0,
    nextPrincipalMinor,
    nextRemainingPrincipalMinor: 0,
    nextStartOn,
    nextMaturityOn,
    nextOn,
    nextPaidPeriods: contract.paid_periods + 1,
    nextStatus,
  };
}

/**
 * 2. 保險合約扣款試算：
 * - 支援月繳(1)／季繳(3)／半年繳(6)／年繳(12) 及任意正整數月週期；
 * - 若綁定 `contract_account_id`（儲蓄險保單價值帳戶）預設 `transfer`，否則預設 `expense`；
 * - 結算後 `paid_periods + 1`，達 `total_periods` 自動轉 `settled` 並清空 `next_on`。
 */
export function estimateInsuranceSettlement(
  contract: ContractRow,
  today: string,
  opts?: { paymentMinorOverride?: number; settleMode?: InsuranceSettleMode },
): InsuranceSettlePlan {
  const cycle = contract.cycle_months > 0 ? contract.cycle_months : 12;
  const paymentMinor =
    opts?.paymentMinorOverride !== undefined
      ? assertNonNegMinor(opts.paymentMinorOverride, "本期保費")
      : Math.max(0, contract.payment_minor);
  const settleMode: InsuranceSettleMode =
    opts?.settleMode ?? (contract.contract_account_id !== null ? "transfer" : "expense");
  const nextPaidPeriods = contract.paid_periods + 1;
  const reachedEnd =
    contract.total_periods !== null && contract.total_periods > 0 && nextPaidPeriods >= contract.total_periods;
  const baseDay = contract.next_on ?? today;
  const nextStatus: ContractStatus = reachedEnd ? "settled" : "active";
  const nextOn = reachedEnd ? null : addMonthsClamp(baseDay, cycle, contract.payment_day);

  return {
    kind: "insurance",
    contractId: contract.id,
    currency: contract.currency,
    settleMode,
    cycleMonths: cycle,
    paymentMinor,
    principalMinor: settleMode === "transfer" ? paymentMinor : 0,
    interestMinor: 0,
    feeMinor: 0,
    totalOutflowMinor: paymentMinor,
    nextPrincipalMinor: contract.principal_minor,
    nextRemainingPrincipalMinor: contract.remaining_principal_minor,
    nextStartOn: contract.start_on,
    nextMaturityOn: contract.maturity_on,
    nextPaidPeriods,
    totalPeriods: contract.total_periods,
    nextOn,
    nextStatus,
  };
}

/**
 * 3. 分期貸款本息拆算：
 * - `interestMinor = Math.round(remaining_principal_minor * (annualRate / 100) / 12)`
 * - `equal_payment`：若有填銀行核定月付金 `payment_minor > 0` 優先採用，否則走標準 PMT 公式；最後一期本金自動收斂為 `remaining_principal_minor`
 * - `equal_principal`：`Math.round(remaining_principal_minor / remainingPeriods)`
 * - `manual`：以 `payment_minor` 扣除當期利息後為攤還本金
 * - 支援預覽微調 `principalMinor`、`interestMinor`、`feeMinor` 消除銀行 1～2 元四捨五入尾差。
 */
export function estimateLoanSettlement(
  contract: ContractRow,
  today: string = contract.next_on ?? contract.start_on,
  opts?: {
    principalMinorOverride?: number;
    interestMinorOverride?: number;
    feeMinorOverride?: number;
    standaloneMode?: StandaloneLoanEntryMode;
  },
): LoanSettlePlan {
  const remaining = Math.max(0, contract.remaining_principal_minor);
  const annualRate = parseRatePercent(contract.rate_text);
  const monthlyRate = annualRate / 100 / 12;
  const remainingPeriods = Math.max(
    1,
    contract.total_periods !== null ? contract.total_periods - contract.paid_periods : 1,
  );

  const rawInterest = remaining > 0 ? Math.round(remaining * monthlyRate) : 0;
  const interestMinor =
    opts?.interestMinorOverride !== undefined
      ? assertNonNegMinor(opts.interestMinorOverride, "本期利息")
      : rawInterest;

  let computedPrincipal = 0;
  if (remaining === 0) {
    computedPrincipal = 0;
  } else if (remainingPeriods <= 1) {
    computedPrincipal = remaining;
  } else if (contract.amortization_kind === "equal_payment") {
    if (contract.payment_minor > 0) {
      computedPrincipal = Math.min(remaining, Math.max(0, contract.payment_minor - interestMinor));
    } else if (monthlyRate === 0) {
      computedPrincipal = Math.min(remaining, Math.round(remaining / remainingPeriods));
    } else {
      const factor = Math.pow(1 + monthlyRate, remainingPeriods);
      const pmt = Math.round((remaining * monthlyRate * factor) / (factor - 1));
      computedPrincipal = Math.min(remaining, Math.max(0, pmt - interestMinor));
    }
  } else if (contract.amortization_kind === "equal_principal") {
    computedPrincipal = Math.min(remaining, Math.round(remaining / remainingPeriods));
  } else {
    // manual
    const scheduled = contract.payment_minor > 0 ? contract.payment_minor : interestMinor;
    computedPrincipal = Math.min(remaining, Math.max(0, scheduled - interestMinor));
  }

  const principalMinor =
    opts?.principalMinorOverride !== undefined
      ? Math.min(remaining, assertNonNegMinor(opts.principalMinorOverride, "本期本金"))
      : computedPrincipal;

  const feeMinor =
    opts?.feeMinorOverride !== undefined ? assertNonNegMinor(opts.feeMinorOverride, "手續費") : 0;
  // totalOutflowMinor 固定以合約原幣計價（不含可能跨幣別之扣款帳戶 feeMinor，避免不同幣別／小數位直接混加）
  const totalOutflowMinor = principalMinor + interestMinor;
  const nextRemainingPrincipalMinor = Math.max(0, remaining - principalMinor);
  const nextPaidPeriods = contract.paid_periods + 1;
  const isSettled = nextRemainingPrincipalMinor === 0;
  const baseDay = contract.next_on ?? today;
  const stepMonths = contract.cycle_months > 0 ? contract.cycle_months : 1;
  const nextStatus: ContractStatus = isSettled ? "settled" : "active";
  const nextOn = isSettled ? null : addMonthsClamp(baseDay, stepMonths, contract.payment_day);

  return {
    kind: "loan",
    contractId: contract.id,
    currency: contract.currency,
    amortizationKind: contract.amortization_kind,
    hasLiabilityAccount: contract.contract_account_id !== null,
    standaloneMode: opts?.standaloneMode ?? "interest_only",
    remainingPeriods,
    principalMinor,
    interestMinor,
    feeMinor,
    totalOutflowMinor,
    nextPrincipalMinor: contract.principal_minor,
    nextRemainingPrincipalMinor,
    nextStartOn: contract.start_on,
    nextMaturityOn: contract.maturity_on,
    nextPaidPeriods,
    totalPeriods: contract.total_periods,
    nextOn,
    nextStatus,
  };
}

/** 依合約種類派發對應試算計畫 */
export function estimateContractSettlement(contract: ContractRow, today: string): ContractSettlePlan {
  switch (contract.kind) {
    case "deposit":
      return estimateDepositSettlement(contract, today);
    case "insurance":
      return estimateInsuranceSettlement(contract, today);
    case "loan":
      return estimateLoanSettlement(contract, today);
  }
}

/** 提醒與列表顯示用的「預計本期金額」（定存＝本金＋預估利息或本金、保單＝保費、貸款＝預計本息總支出） */
export function estimateContractHeadlineMinor(contract: ContractRow, today: string): {
  minor: number;
  detailMinor?: { principalMinor: number; interestMinor: number };
} {
  if (contract.kind === "deposit") {
    const plan = estimateDepositSettlement(contract, today);
    return {
      minor: contract.principal_minor,
      detailMinor: { principalMinor: plan.principalMinor, interestMinor: plan.interestMinor },
    };
  }
  if (contract.kind === "insurance") {
    return { minor: contract.payment_minor };
  }
  const plan = estimateLoanSettlement(contract, today);
  return {
    minor: plan.totalOutflowMinor,
    detailMinor: { principalMinor: plan.principalMinor, interestMinor: plan.interestMinor },
  };
}

/* ───────────────────────── 原子結算執行規劃（產生帳目列＋更新後合約列） ───────────────────────── */

function requireAliveAccount(ctx: EntryCtx, accountId: string | null | undefined, roleLabel: string): AccountRow {
  if (!accountId) throw new RangeError(`請選擇${roleLabel}`);
  const acc = ctx.accById[accountId];
  if (!acc || acc.deleted_at !== null) throw new RangeError(`${roleLabel}不存在或已刪除`);
  return acc;
}

function buildContractTransfer(args: {
  fromAccount: AccountRow;
  toAccount: AccountRow;
  contractCurrency: string;
  contractAmountMinor: number;
  feeMinor: number | null;
  occurredOn: string;
  occurredAt: string;
  item: string;
  note: string;
  routeId: string | null;
  ctx: EntryCtx;
  id: string;
  nowIso: string;
}): EntryRow {
  const { fromAccount, toAccount, contractCurrency, contractAmountMinor, ctx } = args;
  let amountMinor = contractAmountMinor;
  let override: AmountOverride | undefined;
  if (fromAccount.currency !== contractCurrency) {
    const cCur = ctx.curByCode[contractCurrency];
    const fCur = ctx.curByCode[fromAccount.currency];
    if (!cCur || !fCur) throw new RangeError(`找不到幣別設定（${contractCurrency}／${fromAccount.currency}）`);
    amountMinor = Math.max(1, convertMinor(contractAmountMinor, cCur, fCur));
    if (toAccount.currency === contractCurrency) {
      override = { toAmountMinor: contractAmountMinor };
    }
  } else if (toAccount.currency === contractCurrency) {
    override = { toAmountMinor: contractAmountMinor };
  }
  return buildEntryRow(
    {
      kind: "transfer",
      amountMinor,
      currency: fromAccount.currency,
      accountId: fromAccount.id,
      toAccountId: toAccount.id,
      categoryId: null,
      occurredOn: args.occurredOn,
      occurredAt: args.occurredAt,
      item: args.item,
      note: args.note,
      feeMinor: args.feeMinor && args.feeMinor > 0 ? args.feeMinor : null,
      routeId: args.routeId,
      override,
    },
    ctx,
    { id: args.id, nowIso: args.nowIso },
  );
}

/**
 * 純函式規劃單次合約結算：驗證帳戶／分類、建立對應 `EntryRow[]`，並回傳合約的新狀態與差異欄 `cols`。
 * 交由 `SqliteTicketRepository` / `MemoryTicketRepository` 在單一 `WriteBatch` 內原子提交。
 */
export function planContractSettle(
  contract: ContractRow,
  input: ContractSettleInput,
  ctx: EntryCtx,
  meta: { nextId: () => string; nowIso: string },
): {
  entries: EntryRow[];
  updatedContract: ContractRow;
  contractCols: Record<string, unknown>;
} {
  if (contract.deleted_at !== null) throw new RangeError("這份合約已經刪除了");
  if (!isValidContractDate(input.occurredOn)) throw new RangeError("入帳日期格式有誤");
  const occurredAt = input.occurredAt ?? meta.nowIso;

  const contractAccountId =
    input.contractAccountId !== undefined ? input.contractAccountId : contract.contract_account_id;
  const linkedAccountId =
    input.linkedAccountId !== undefined ? input.linkedAccountId : contract.linked_account_id;
  const categoryId = input.categoryId !== undefined ? input.categoryId : contract.category_id;
  const routeId = input.routeId !== undefined ? input.routeId : contract.route_id;
  const note = input.note !== undefined ? input.note : "";

  const entries: EntryRow[] = [];
  let nextDraft: ContractRow;

  if (contract.kind === "deposit") {
    const plan = estimateDepositSettlement(contract, input.occurredOn, {
      renewalMode: input.renewalMode,
      interestMinorOverride: input.interestMinor,
    });
    const incomeCatId =
      categoryId && ctx.catById[categoryId]?.kind === "income" && ctx.catById[categoryId]?.deleted_at === null
        ? categoryId
        : UNCAT_INCOME_ID;

    if (plan.renewalMode === "return") {
      if (contractAccountId && linkedAccountId && contractAccountId !== linkedAccountId) {
        const depAcc = requireAliveAccount(ctx, contractAccountId, "定存帳戶");
        const bankAcc = requireAliveAccount(ctx, linkedAccountId, "轉入活存帳戶");
        if (plan.principalMinor > 0) {
          entries.push(
            buildContractTransfer({
              fromAccount: depAcc,
              toAccount: bankAcc,
              contractCurrency: contract.currency,
              contractAmountMinor: plan.principalMinor,
              feeMinor: input.feeMinor ?? null,
              occurredOn: input.occurredOn,
              occurredAt,
              item: `${contract.name} 定存到期本金`,
              note,
              routeId,
              ctx,
              id: meta.nextId(),
              nowIso: meta.nowIso,
            }),
          );
        }
        if (plan.interestMinor > 0) {
          entries.push(
            buildEntryRow(
              {
                kind: "income",
                amountMinor: plan.interestMinor,
                currency: contract.currency,
                accountId: bankAcc.id,
                toAccountId: null,
                categoryId: incomeCatId,
                occurredOn: input.occurredOn,
                occurredAt,
                item: `${contract.name} 定存利息`,
                note,
                routeId,
              },
              ctx,
              { id: meta.nextId(), nowIso: meta.nowIso },
            ),
          );
        }
      } else {
        const targetId = linkedAccountId ?? contractAccountId;
        if (plan.interestMinor > 0) {
          const targetAcc = requireAliveAccount(ctx, targetId, "入帳活存帳戶");
          entries.push(
            buildEntryRow(
              {
                kind: "income",
                amountMinor: plan.interestMinor,
                currency: contract.currency,
                accountId: targetAcc.id,
                toAccountId: null,
                categoryId: incomeCatId,
                occurredOn: input.occurredOn,
                occurredAt,
                item: `${contract.name} 定存利息`,
                note,
                routeId,
              },
              ctx,
              { id: meta.nextId(), nowIso: meta.nowIso },
            ),
          );
        }
      }
    } else if (plan.renewalMode === "rollover_all") {
      if (contractAccountId && plan.interestMinor > 0) {
        const depAcc = requireAliveAccount(ctx, contractAccountId, "定存帳戶");
        entries.push(
          buildEntryRow(
            {
              kind: "income",
              amountMinor: plan.interestMinor,
              currency: contract.currency,
              accountId: depAcc.id,
              toAccountId: null,
              categoryId: incomeCatId,
              occurredOn: input.occurredOn,
              occurredAt,
              item: `${contract.name} 定存續存滾入利息`,
              note,
              routeId,
            },
            ctx,
            { id: meta.nextId(), nowIso: meta.nowIso },
          ),
        );
      }
    } else {
      // rollover_principal：本金續存，利息轉入活存（未設活存則退回定存帳戶）
      const interestTargetId = linkedAccountId ?? contractAccountId;
      if (interestTargetId && plan.interestMinor > 0) {
        const targetAcc = requireAliveAccount(ctx, interestTargetId, "領息入帳帳戶");
        entries.push(
          buildEntryRow(
            {
              kind: "income",
              amountMinor: plan.interestMinor,
              currency: contract.currency,
              accountId: targetAcc.id,
              toAccountId: null,
              categoryId: incomeCatId,
              occurredOn: input.occurredOn,
              occurredAt,
              item: `${contract.name} 定存領息`,
              note,
              routeId,
            },
            ctx,
            { id: meta.nextId(), nowIso: meta.nowIso },
          ),
        );
      }
    }

    let resolvedMaturityOn = plan.nextMaturityOn;
    let resolvedNextOn = plan.nextOn;
    if (plan.renewalMode !== "return" && input.nextMaturityOn !== undefined && input.nextMaturityOn !== null) {
      if (!isValidContractDate(input.nextMaturityOn)) {
        throw new RangeError("下一期新到期日格式有誤");
      }
      if (input.nextMaturityOn <= input.occurredOn) {
        throw new RangeError("下一期新到期日須晚於本次結算日");
      }
      resolvedMaturityOn = input.nextMaturityOn;
      resolvedNextOn = input.nextMaturityOn;
    }

    nextDraft = {
      ...contract,
      contract_account_id: contractAccountId,
      linked_account_id: linkedAccountId,
      category_id: categoryId,
      route_id: routeId,
      renewal_mode: plan.renewalMode,
      principal_minor: plan.nextPrincipalMinor,
      start_on: plan.nextStartOn,
      maturity_on: resolvedMaturityOn,
      next_on: resolvedNextOn,
      paid_periods: plan.nextPaidPeriods,
      status: plan.nextStatus,
      last_settled_on: input.occurredOn,
    };
  } else if (contract.kind === "insurance") {
    const plan = estimateInsuranceSettlement(contract, input.occurredOn, {
      paymentMinorOverride: input.paymentMinor,
      settleMode: input.settleMode,
    });
    const expCatId =
      categoryId && ctx.catById[categoryId]?.kind === "expense" && ctx.catById[categoryId]?.deleted_at === null
        ? categoryId
        : UNCAT_EXPENSE_ID;

    if (plan.paymentMinor > 0) {
      if (plan.settleMode === "transfer") {
        const payAcc = requireAliveAccount(ctx, linkedAccountId, "扣款帳戶");
        const insAcc = requireAliveAccount(ctx, contractAccountId, "保單資產帳戶");
        if (payAcc.id === insAcc.id) throw new RangeError("扣款帳戶與保單帳戶不能相同");
        entries.push(
          buildContractTransfer({
            fromAccount: payAcc,
            toAccount: insAcc,
            contractCurrency: contract.currency,
            contractAmountMinor: plan.paymentMinor,
            feeMinor: input.feeMinor ?? null,
            occurredOn: input.occurredOn,
            occurredAt,
            item: `${contract.name} 保費轉入（第 ${plan.nextPaidPeriods} 期）`,
            note,
            routeId,
            ctx,
            id: meta.nextId(),
            nowIso: meta.nowIso,
          }),
        );
      } else {
        const payAcc = requireAliveAccount(ctx, linkedAccountId ?? contractAccountId, "扣款帳戶");
        entries.push(
          buildEntryRow(
            {
              kind: "expense",
              amountMinor: plan.paymentMinor,
              currency: contract.currency,
              accountId: payAcc.id,
              toAccountId: null,
              categoryId: expCatId,
              occurredOn: input.occurredOn,
              occurredAt,
              item: `${contract.name} 保費（第 ${plan.nextPaidPeriods} 期）`,
              note,
              feeMinor: input.feeMinor ?? null,
              routeId,
            },
            ctx,
            { id: meta.nextId(), nowIso: meta.nowIso },
          ),
        );
      }
    }

    nextDraft = {
      ...contract,
      contract_account_id: contractAccountId,
      linked_account_id: linkedAccountId,
      category_id: categoryId,
      route_id: routeId,
      paid_periods: plan.nextPaidPeriods,
      next_on: plan.nextOn,
      status: plan.nextStatus,
      last_settled_on: input.occurredOn,
    };
  } else {
    // loan
    const plan = estimateLoanSettlement(contract, input.occurredOn, {
      principalMinorOverride: input.principalMinor,
      interestMinorOverride: input.interestMinor,
      feeMinorOverride: input.feeMinor ?? 0,
      standaloneMode: input.standaloneMode,
    });
    const expCatId =
      categoryId && ctx.catById[categoryId]?.kind === "expense" && ctx.catById[categoryId]?.deleted_at === null
        ? categoryId
        : UNCAT_EXPENSE_ID;

    if (contractAccountId !== null) {
      const payAcc = requireAliveAccount(ctx, linkedAccountId, "還款扣款帳戶");
      const loanAcc = requireAliveAccount(ctx, contractAccountId, "貸款負債帳戶");
      if (payAcc.id === loanAcc.id) throw new RangeError("還款帳戶與貸款負債帳戶不能相同");

      if (plan.principalMinor > 0) {
        entries.push(
          buildContractTransfer({
            fromAccount: payAcc,
            toAccount: loanAcc,
            contractCurrency: contract.currency,
            contractAmountMinor: plan.principalMinor,
            feeMinor: plan.feeMinor > 0 ? plan.feeMinor : null,
            occurredOn: input.occurredOn,
            occurredAt,
            item: `${contract.name} 本金攤還（第 ${plan.nextPaidPeriods} 期）`,
            note,
            routeId,
            ctx,
            id: meta.nextId(),
            nowIso: meta.nowIso,
          }),
        );
      }
      if (plan.interestMinor > 0) {
        entries.push(
          buildEntryRow(
            {
              kind: "expense",
              amountMinor: plan.interestMinor,
              currency: contract.currency,
              accountId: payAcc.id,
              toAccountId: null,
              categoryId: expCatId,
              occurredOn: input.occurredOn,
              occurredAt,
              item: `${contract.name} 貸款利息（第 ${plan.nextPaidPeriods} 期）`,
              note,
              feeMinor: plan.principalMinor === 0 && plan.feeMinor > 0 ? plan.feeMinor : null,
              routeId,
            },
            ctx,
            { id: meta.nextId(), nowIso: meta.nowIso },
          ),
        );
      }
    } else {
      // 獨立追蹤模式（未綁定負債帳戶）
      const mode = plan.standaloneMode;
      if (mode !== "none" && linkedAccountId !== null) {
        const payAcc = requireAliveAccount(ctx, linkedAccountId, "還款扣款帳戶");
        const expMinor = mode === "total_expense" ? plan.principalMinor + plan.interestMinor : plan.interestMinor;
        const itemSuffix = mode === "total_expense" ? "貸款本息" : "貸款利息";
        if (expMinor > 0) {
          entries.push(
            buildEntryRow(
              {
                kind: "expense",
                amountMinor: expMinor,
                currency: contract.currency,
                accountId: payAcc.id,
                toAccountId: null,
                categoryId: expCatId,
                occurredOn: input.occurredOn,
                occurredAt,
                item: `${contract.name} ${itemSuffix}（第 ${plan.nextPaidPeriods} 期）`,
                note,
                feeMinor: plan.feeMinor > 0 ? plan.feeMinor : null,
                routeId,
              },
              ctx,
              { id: meta.nextId(), nowIso: meta.nowIso },
            ),
          );
        }
      }
    }

    nextDraft = {
      ...contract,
      contract_account_id: contractAccountId,
      linked_account_id: linkedAccountId,
      category_id: categoryId,
      route_id: routeId,
      remaining_principal_minor: plan.nextRemainingPrincipalMinor,
      paid_periods: plan.nextPaidPeriods,
      next_on: plan.nextOn,
      status: plan.nextStatus,
      last_settled_on: input.occurredOn,
    };
  }

  const { row: updatedContract, cols: contractCols } = diffContractCols(contract, nextDraft, meta.nowIso);
  return { entries, updatedContract, contractCols };
}
