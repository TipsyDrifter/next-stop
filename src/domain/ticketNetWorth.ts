/**
 * ticketNetWorth.ts —— 售票口《回饋專卷二》4B-1 & 4B-3 純函式模組（零 React／Store／Tauri 依賴）。
 *
 * 職責：
 *   1. 歷史餘額反推與期初期末消長對帳（100% 精確恆等式）：
 *      opening + inflow - outflow + adjust === closing，且 netChange === closing - opening
 *      涵蓋一般收支、退款、收入／支出／轉帳手續費、跨幣別轉帳（to_amount_minor）、貸款還本轉帳、定存轉帳、精算調整與未來日帳目。
 *   2. 五段統計期間（日／週／月／年／自訂）之「總資產／總負債／淨資產」（或單一篩選帳戶）時間桶走勢與各帳戶期間對帳總表。
 *   3. SVG 圖表共用 Nice Y-Axis 刻度演算法與精簡金額刻度格式化（支援正數長條圖與含正負區間之資產／餘額折線圖）。
 */
import {
  ACCOUNT_GROUPS,
  MAIN_CURRENCY,
  MASK_STARS,
  addMonths,
  convertMinor,
  groupAccounts,
  archivedAccounts,
  isLiability,
  mainCurrencyOf,
  monthOf,
  monthRange,
  orderAccounts,
  type AccountGroup,
  type AccountRow,
  type CurrencyRow,
  type EntryRow,
} from "./ticket";
import {
  ACCOUNT_TREND_MONTHS,
  dayStep,
  inRange,
  newestFirst,
  resolveTicketStatsRange,
  shortDay,
  weekStartOfDayKey,
  type ResolvedTicketStatsRange,
  type TicketStatsMode,
  type TicketStatsSpec,
} from "./ticketView";

/** 統計頁頂部雙視角切換：收支統計 ｜ 資產與淨值 */
export type TicketStatsLens = "cashflow" | "networth";
export const TICKET_STATS_LENSES: readonly TicketStatsLens[] = ["cashflow", "networth"];

type CurLike = Pick<CurrencyRow, "code" | "decimals" | "rate_to_main" | "is_main">;

const DOW_ZH = "日一二三四五六";
const DAY_BUCKET_COUNT = 14;
const WEEK_BUCKET_COUNT = 8;

function splitDay(dayKey: string): [number, number, number] {
  return [parseInt(dayKey.slice(0, 4), 10), parseInt(dayKey.slice(5, 7), 10), parseInt(dayKey.slice(8, 10), 10)];
}

function weekdayOf(dayKey: string): number {
  const [y, m, d] = splitDay(dayKey);
  return new Date(y, m - 1, d).getDay();
}

function groupThousands(int: string): string {
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function toMainMinor(minor: number, currencyCode: string, curByCode: Readonly<Record<string, CurLike>>): number {
  if (minor === 0) return 0;
  const main = mainCurrencyOf(curByCode);
  const cur = curByCode[currencyCode];
  if (!cur || cur.is_main === 1 || cur.code === main.code) return minor;
  return convertMinor(minor, cur, main);
}

/* ───────────────────────── §1 單筆餘額變動與帳戶區間對帳（恆等式核心） ───────────────────────── */

/**
 * 單筆未刪帳目對指定帳戶原幣餘額的淨影響（與 `balancesOf` 100% 同公式，含手續費與跨幣別轉入 `to_amount_minor`）。
 * 已軟刪帳目恆回 0。
 */
export function accountBalanceDelta(e: EntryRow, accountId: string): number {
  if (e.deleted_at !== null) return 0;
  let d = 0;
  const fee = e.fee_minor ?? 0;
  if (e.account_id === accountId) {
    d +=
      e.kind === "expense" || e.kind === "transfer"
        ? -(e.account_minor + fee)
        : e.kind === "income"
          ? e.account_minor - fee
          : e.account_minor;
  }
  if (e.kind === "transfer" && e.to_account_id === accountId) {
    d += e.to_amount_minor ?? 0;
  }
  return d;
}

/**
 * 由最新餘額 `currentBalance`（含未來日帳目）反推任意時間切點 `cutoffExcl`（不含該日，即 `cutoffExcl` 前一日日終／當日日初）的原幣餘額。
 * 呼叫端傳入之 `entries` 須涵蓋所有 `occurred_on >= cutoffExcl` 之未刪帳目（至 `FAR_DAY`）。
 */
export function balanceAtCutoff(
  currentBalance: number,
  entries: readonly EntryRow[],
  accountId: string,
  cutoffExcl: string,
): number {
  let afterDelta = 0;
  for (const e of entries) {
    if (e.deleted_at !== null || e.occurred_on < cutoffExcl) continue;
    afterDelta += accountBalanceDelta(e, accountId);
  }
  return currentBalance - afterDelta;
}

/** 單一帳戶於指定區間 `[from, toExcl)` 之期初／流入／流出／調整／期末對帳單 */
export interface AccountPeriodStatement {
  accountId: string;
  currency: string;
  liability: boolean;
  from: string;
  toExcl: string;
  /** 期初餘額（帳戶原幣） */
  opening: number;
  /** 本期流入合計 = income + transferIn（帳戶原幣） */
  inflow: number;
  /** 區間內收入（已扣除收入手續費，帳戶原幣） */
  income: number;
  /** 區間內轉入（to_amount_minor，含繳卡費／還本／定存轉入，帳戶原幣） */
  transferIn: number;
  /** 本期流出合計 = expense + transferOut（帳戶原幣） */
  outflow: number;
  /** 區間內支出（含支出手續費，退款為負自然抵減，帳戶原幣） */
  expense: number;
  /** 區間內轉出（account_minor + fee_minor，含還款／定存轉出，帳戶原幣） */
  transferOut: number;
  /** 區間內精算調整（kind === "adjust" 之 account_minor 合計，可正可負） */
  adjust: number;
  /** 期末餘額（帳戶原幣） */
  closing: number;
  /** 本期淨變化 = closing - opening = inflow - outflow + adjust（帳戶原幣） */
  netChange: number;
  /** 區間內觸及該帳戶的未刪帳目筆數（含收支、轉出、轉入、精算） */
  entryCount: number;
  /** 主幣別折算值（與 accountTotals 同口徑：以 curByCode 現時匯率折算，確保跨帳戶淨值加總嚴格吻合） */
  openingMain: number;
  inflowMain: number;
  outflowMain: number;
  adjustMain: number;
  closingMain: number;
  netChangeMain: number;
}

/**
 * 建立單一帳戶於 `[range.from, range.toExcl)` 的精確對帳單。
 * `entries` 須包含 `occurred_on >= range.from` 直至 `FAR_DAY` 的帳目。
 */
export function buildAccountStatement(
  account: Pick<AccountRow, "id" | "currency" | "group_key">,
  currentBalance: number,
  entries: readonly EntryRow[],
  range: { from: string; toExcl: string },
  curByCode: Readonly<Record<string, CurLike>> = {},
): AccountPeriodStatement {
  const map = buildAllAccountStatements(
    [{ ...account, deleted_at: null } as AccountRow],
    { [account.id]: currentBalance },
    entries,
    range,
    curByCode,
  );
  return map[account.id];
}

/**
 * 單趟掃描 `entries` 一次算齊所有未刪帳戶於 `[range.from, range.toExcl)` 的期初期末對帳單。
 * 嚴格滿足恆等式：
 *   1. `closing === currentBalance - sum(delta for occurred_on >= toExcl)`
 *   2. `opening === closing - (inflow - outflow + adjust) === currentBalance - sum(delta for occurred_on >= from)`
 *   3. `opening + inflow - outflow + adjust === closing`
 *   4. `netChange === closing - opening`
 */
export function buildAllAccountStatements(
  accounts: readonly AccountRow[],
  balances: Readonly<Record<string, number>>,
  entries: readonly EntryRow[],
  range: { from: string; toExcl: string },
  curByCode: Readonly<Record<string, CurLike>> = {},
): Record<string, AccountPeriodStatement> {
  interface Mut {
    acc: AccountRow;
    afterTo: number;
    income: number;
    transferIn: number;
    expense: number;
    transferOut: number;
    adjust: number;
    entryCount: number;
  }
  const mutById: Record<string, Mut> = {};
  for (const a of accounts) {
    if (a.deleted_at !== null) continue;
    mutById[a.id] = {
      acc: a,
      afterTo: 0,
      income: 0,
      transferIn: 0,
      expense: 0,
      transferOut: 0,
      adjust: 0,
      entryCount: 0,
    };
  }

  for (const e of entries) {
    if (e.deleted_at !== null) continue;
    const isAfterClosing = e.occurred_on >= range.toExcl;
    const isInPeriod = inRange(e.occurred_on, range);
    if (!isAfterClosing && !isInPeriod) continue;

    const src = mutById[e.account_id];
    const dst = e.kind === "transfer" && e.to_account_id ? mutById[e.to_account_id] : undefined;

    if (isAfterClosing) {
      if (src) src.afterTo += accountBalanceDelta(e, src.acc.id);
      if (dst && dst !== src) dst.afterTo += accountBalanceDelta(e, dst.acc.id);
      continue;
    }

    // isInPeriod
    const fee = e.fee_minor ?? 0;
    if (e.kind === "transfer") {
      if (src) {
        src.transferOut += e.account_minor + fee;
        src.entryCount++;
      }
      if (dst) {
        dst.transferIn += e.to_amount_minor ?? 0;
        if (dst !== src) dst.entryCount++;
      }
    } else if (src) {
      src.entryCount++;
      if (e.kind === "income") {
        src.income += e.account_minor - fee;
      } else if (e.kind === "expense") {
        src.expense += e.account_minor + fee;
      } else {
        src.adjust += e.account_minor;
      }
    }
  }

  const out: Record<string, AccountPeriodStatement> = {};
  for (const id of Object.keys(mutById)) {
    const m = mutById[id];
    const curBal = balances[id] ?? 0;
    const closing = curBal - m.afterTo;
    const inflow = m.income + m.transferIn;
    const outflow = m.expense + m.transferOut;
    const netChange = inflow - outflow + m.adjust;
    const opening = closing - netChange;
    const cur = m.acc.currency;
    const openingMain = toMainMinor(opening, cur, curByCode);
    const closingMain = toMainMinor(closing, cur, curByCode);
    out[id] = {
      accountId: id,
      currency: cur,
      liability: isLiability(m.acc.group_key),
      from: range.from,
      toExcl: range.toExcl,
      opening,
      inflow,
      income: m.income,
      transferIn: m.transferIn,
      outflow,
      expense: m.expense,
      transferOut: m.transferOut,
      adjust: m.adjust,
      closing,
      netChange,
      entryCount: m.entryCount,
      openingMain,
      inflowMain: toMainMinor(inflow, cur, curByCode),
      outflowMain: toMainMinor(outflow, cur, curByCode),
      adjustMain: toMainMinor(m.adjust, cur, curByCode),
      closingMain,
      netChangeMain: closingMain - openingMain,
    };
  }
  return out;
}

/**
 * 取得某帳戶在區間 `[range.from, range.toExcl)` 內的所有相關未刪帳目（含收支、轉出、轉入／還本、精算調整），依日期新到舊排序。
 */
export function accountPeriodEntries(
  entries: readonly EntryRow[],
  range: { from: string; toExcl: string },
  accountId: string,
): EntryRow[] {
  const out: EntryRow[] = [];
  for (const e of entries) {
    if (e.deleted_at !== null || !inRange(e.occurred_on, range)) continue;
    if (e.account_id === accountId || (e.kind === "transfer" && e.to_account_id === accountId)) {
      out.push(e);
    }
  }
  return out.sort(newestFirst);
}

/**
 * 單一帳戶近 `monthsCount`（預設 6）個帳務月之月底餘額走勢點（舊到新，以 `anchorMonth` 為最後一點）。
 * `entries` 須包含 `accountsRange(anchorMonth, startDay).from` 至 `FAR_DAY` 之帳目。
 */
export interface AccountMonthTrendPoint {
  month: string; // YYYY-MM
  label: string; // "10月" 或 "'26/1月"
  fullLabel: string; // "2026/10 月底"
  toExcl: string;
  balance: number;
}

export function buildAccountMonthTrend(
  accountId: string,
  currentBalance: number,
  entries: readonly EntryRow[],
  anchorMonth: string,
  startDay: number = 1,
  monthsCount: number = ACCOUNT_TREND_MONTHS,
): AccountMonthTrendPoint[] {
  const months: string[] = [];
  for (let i = monthsCount - 1; i >= 0; i--) months.push(addMonths(anchorMonth, -i));
  const ends = months.map((m) => monthRange(m, startDay).toExcl);
  const after = months.map(() => 0);
  for (const e of entries) {
    if (e.deleted_at !== null) continue;
    const d = accountBalanceDelta(e, accountId);
    if (d === 0) continue;
    for (let i = 0; i < ends.length; i++) {
      if (e.occurred_on >= ends[i]) after[i] += d;
    }
  }
  const anchorY = anchorMonth.slice(0, 4);
  return months.map((ym, i) => {
    const y = ym.slice(0, 4);
    const mNum = parseInt(ym.slice(5, 7), 10);
    return {
      month: ym,
      label: y !== anchorY && (i === 0 || mNum === 1) ? `'${y.slice(2)}/${mNum}月` : `${mNum}月`,
      fullLabel: `${y}/${ym.slice(5, 7)} 月底`,
      toExcl: ends[i],
      balance: currentBalance - after[i],
    };
  });
}

/**
 * 淨變化方向與溫和語意文案（不用紅綠股票色，一律中性 ▲ / ▼ / —）：
 * 對負債帳戶（信用卡／貸款／信用額度），餘額為負代表欠款，`netChange > 0`（例 −30,000 → −20,000）附「欠款減少」，`netChange < 0` 附「欠款增加」。
 */
export function describeNetChange(
  netChange: number,
  liability: boolean,
): { arrow: "▲" | "▼" | "—"; absMinor: number; liabilityHint: string | null } {
  if (netChange > 0) {
    return { arrow: "▲", absMinor: netChange, liabilityHint: liability ? "欠款減少" : null };
  }
  if (netChange < 0) {
    return { arrow: "▼", absMinor: -netChange, liabilityHint: liability ? "欠款增加" : null };
  }
  return { arrow: "—", absMinor: 0, liabilityHint: null };
}

/* ───────────────────────── §2 統計頁「資產與淨值變化」五段期間報告 ───────────────────────── */

export interface NetWorthBucket {
  key: string;
  label: string;
  subLabel: string | null;
  titlePrefix: string;
  from: string;
  toExcl: string;
  /** 桶期末總資產（主幣別；若聚焦單一帳戶則為該帳戶原幣餘額） */
  asset: number;
  /** 桶期末總負債（主幣別，與 accountTotals 同口徑：欠款時為負值；聚焦單一帳戶時為 0） */
  liability: number;
  /** 桶期末淨資產 = asset + liability（聚焦單一帳戶時為該帳戶原幣期末餘額） */
  net: number;
  isCurrent: boolean;
  future: boolean;
  pickMode: "day" | "week" | "month" | null;
  pickValue: string | null;
}

export interface NetWorthAccountGroupSection {
  groupKey: AccountGroup | "archived";
  label: string;
  liability: boolean;
  archived: boolean;
  /** 群組期末合計（主幣別） */
  closingMain: number;
  /** 群組淨變化合計（主幣別） */
  netChangeMain: number;
  rows: {
    account: AccountRow;
    statement: AccountPeriodStatement;
  }[];
}

export interface NetWorthReport {
  mode: TicketStatsMode;
  rangeInfo: ResolvedTicketStatsRange;
  /** 顯示幣別（全帳戶＝主幣別；單一帳戶篩選＝該帳戶原幣） */
  currency: string;
  decimals: number;
  /** 若側欄選了單一帳戶，聚焦於該帳戶 */
  focusedAccount: AccountRow | null;
  openingAsset: number;
  closingAsset: number;
  openingLiability: number;
  closingLiability: number;
  openingNet: number;
  closingNet: number;
  netChange: number;
  buckets: NetWorthBucket[];
  groups: NetWorthAccountGroupSection[];
  statementsById: Record<string, AccountPeriodStatement>;
}

interface BucketSeed {
  key: string;
  label: string;
  subLabel: string | null;
  titlePrefix: string;
  from: string;
  toExcl: string;
  isCurrent: boolean;
  future: boolean;
  pickMode: "day" | "week" | "month" | null;
  pickValue: string | null;
}

function buildBucketSeeds(
  spec: TicketStatsSpec,
  r: ResolvedTicketStatsRange,
  today: string,
  weekStart: 0 | 1,
  startDay: number,
): BucketSeed[] {
  const thisMonth = monthOf(today, startDay);
  if (spec.mode === "day") {
    const out: BucketSeed[] = [];
    for (let i = DAY_BUCKET_COUNT - 1; i >= 0; i--) {
      const d = dayStep(r.from, -i);
      const [y, m, dd] = splitDay(d);
      out.push({
        key: d,
        label: i === DAY_BUCKET_COUNT - 1 || dd === 1 ? `${m}/${dd}` : String(dd),
        subLabel: DOW_ZH[weekdayOf(d)],
        titlePrefix: `${y} 年 ${m} 月 ${dd} 日日終`,
        from: d,
        toExcl: dayStep(d, 1),
        isCurrent: d === r.from,
        future: d > today,
        pickMode: "day",
        pickValue: d,
      });
    }
    return out;
  }

  if (spec.mode === "week") {
    const curWk = weekStartOfDayKey(today, weekStart);
    const out: BucketSeed[] = [];
    for (let i = WEEK_BUCKET_COUNT - 1; i >= 0; i--) {
      const wk = dayStep(r.from, -i * 7);
      const we = dayStep(wk, 6);
      const [y1, m1, d1] = splitDay(wk);
      const [, m2, d2] = splitDay(we);
      out.push({
        key: wk,
        label: `${m1}/${d1}`,
        subLabel: m1 === m2 ? `–${d2}` : `–${m2}/${d2}`,
        titlePrefix: `${y1} 年 ${m1}/${d1}–${m2}/${d2} 期末`,
        from: wk,
        toExcl: dayStep(wk, 7),
        isCurrent: wk === r.from,
        future: wk > curWk,
        pickMode: "week",
        pickValue: wk,
      });
    }
    return out;
  }

  if (spec.mode === "month" || spec.mode === "year") {
    const months: string[] = [];
    if (spec.mode === "month") {
      for (let i = 11; i >= 0; i--) months.push(addMonths(spec.month, -i));
    } else {
      for (let m = 1; m <= 12; m++) months.push(`${spec.year}-${(m < 10 ? "0" : "") + m}`);
    }
    return months.map((ym, i) => {
      const y = parseInt(ym.slice(0, 4), 10);
      const m = parseInt(ym.slice(5, 7), 10);
      const mr = monthRange(ym, startDay);
      return {
        key: ym,
        label: String(m),
        subLabel: spec.mode === "month" && (i === 0 || m === 1) ? `'${String(y).slice(2)}` : null,
        titlePrefix: `${y} 年 ${m} 月底`,
        from: mr.from,
        toExcl: mr.toExcl,
        isCurrent: spec.mode === "month" ? ym === spec.month : ym === thisMonth,
        future: ym > thisMonth,
        pickMode: "month",
        pickValue: ym,
      };
    });
  }

  // custom: <=31 天按日、<=120 天按週、其餘按帳務月（與 ticketStatsTrendBars 完全對齊）
  if (r.totalDays <= 31) {
    const out: BucketSeed[] = [];
    for (let i = 0; i < r.totalDays; i++) {
      const d = dayStep(r.from, i);
      const [y, m, dd] = splitDay(d);
      out.push({
        key: d,
        label: i === 0 || dd === 1 || r.totalDays <= 10 ? `${m}/${dd}` : String(dd),
        subLabel: r.totalDays <= 14 ? DOW_ZH[weekdayOf(d)] : null,
        titlePrefix: `${y} 年 ${m} 月 ${dd} 日日終`,
        from: d,
        toExcl: dayStep(d, 1),
        isCurrent: d === r.to || d === today,
        future: d > today,
        pickMode: "day",
        pickValue: d,
      });
    }
    return out;
  }

  if (r.totalDays <= 120) {
    const firstWk = weekStartOfDayKey(r.from, weekStart);
    const out: BucketSeed[] = [];
    for (let wk = firstWk; wk <= r.to; wk = dayStep(wk, 7)) {
      const we = dayStep(wk, 6);
      const clipFrom = wk < r.from ? r.from : wk;
      const clipTo = we > r.to ? r.to : we;
      const [y1, m1, d1] = splitDay(clipFrom);
      const [, m2, d2] = splitDay(clipTo);
      out.push({
        key: wk,
        label: `${m1}/${d1}`,
        subLabel: clipFrom === clipTo ? null : m1 === m2 ? `–${d2}` : `–${m2}/${d2}`,
        titlePrefix: `${y1} 年 ${m1}/${d1}–${m2}/${d2} 期末`,
        from: clipFrom,
        toExcl: dayStep(clipTo, 1),
        isCurrent: clipFrom <= today && today <= clipTo,
        future: clipFrom > today,
        pickMode: "week",
        pickValue: wk,
      });
    }
    return out;
  }

  const startM = monthOf(r.from, startDay);
  const endM = monthOf(r.to, startDay);
  const out: BucketSeed[] = [];
  for (let ym = startM, guard = 0; ym <= endM && guard < 120; ym = addMonths(ym, 1), guard++) {
    const y = parseInt(ym.slice(0, 4), 10);
    const m = parseInt(ym.slice(5, 7), 10);
    const mr = monthRange(ym, startDay);
    const clipExcl = mr.toExcl > r.toExcl ? r.toExcl : mr.toExcl;
    out.push({
      key: ym,
      label: String(m),
      subLabel: out.length === 0 || m === 1 ? `'${String(y).slice(2)}` : null,
      titlePrefix: `${y} 年 ${m} 月期末`,
      from: mr.from < r.from ? r.from : mr.from,
      toExcl: clipExcl,
      isCurrent: ym === thisMonth,
      future: ym > thisMonth,
      pickMode: "month",
      pickValue: ym,
    });
  }
  return out;
}

/**
 * 建構五段統計期間下的「資產與淨值變化」完整報表。
 * - `entries` 須包含 `ticketStatsFetchRange(spec, ...).from` 至 `FAR_DAY` 的全帳戶未刪帳目。
 * - 若 `filterAccountId` 指定了某存活帳戶：聚焦該單一帳戶（以該帳戶原幣呈現期初／期末／走勢與對帳列）。
 * - 若 `filterAccountId === null`：彙總全部未刪帳戶（含封存帳戶，外幣依 `curByCode` 折算主幣別，與 `accountTotals` 完全同口徑）。
 */
export function buildNetWorthReport(
  accounts: readonly AccountRow[],
  balances: Readonly<Record<string, number>>,
  entries: readonly EntryRow[],
  spec: TicketStatsSpec,
  today: string,
  weekStart: 0 | 1,
  startDay: number,
  curByCode: Readonly<Record<string, CurLike>>,
  filterAccountId: string | null = null,
): NetWorthReport {
  const rangeInfo = resolveTicketStatsRange(spec, today, weekStart, startDay);
  const periodRange = { from: rangeInfo.from, toExcl: rangeInfo.toExcl };
  const aliveAccounts = orderAccounts(accounts.filter((a) => a.deleted_at === null));
  const focusedAccount =
    filterAccountId !== null ? (aliveAccounts.find((a) => a.id === filterAccountId) ?? null) : null;
  const scopedAccounts = focusedAccount ? [focusedAccount] : aliveAccounts;

  const mainCur = mainCurrencyOf(curByCode);
  const displayCurrency = focusedAccount ? focusedAccount.currency : mainCur.code;
  const displayDecimals = focusedAccount
    ? (curByCode[focusedAccount.currency]?.decimals ?? 2)
    : (curByCode[MAIN_CURRENCY]?.decimals !== undefined && mainCur.code === MAIN_CURRENCY
        ? mainCur.decimals
        : mainCur.decimals);

  const statementsById = buildAllAccountStatements(scopedAccounts, balances, entries, periodRange, curByCode);

  let openingAsset = 0;
  let closingAsset = 0;
  let openingLiability = 0;
  let closingLiability = 0;

  if (focusedAccount) {
    const st = statementsById[focusedAccount.id];
    const lia = isLiability(focusedAccount.group_key);
    if (lia) {
      openingLiability = st ? st.opening : 0;
      closingLiability = st ? st.closing : 0;
    } else {
      openingAsset = st ? st.opening : 0;
      closingAsset = st ? st.closing : 0;
    }
  } else {
    for (const a of scopedAccounts) {
      const st = statementsById[a.id];
      if (!st) continue;
      if (st.liability) {
        openingLiability += st.openingMain;
        closingLiability += st.closingMain;
      } else {
        openingAsset += st.openingMain;
        closingAsset += st.closingMain;
      }
    }
  }

  const openingNet = focusedAccount
    ? (statementsById[focusedAccount.id]?.opening ?? 0)
    : openingAsset + openingLiability;
  const closingNet = focusedAccount
    ? (statementsById[focusedAccount.id]?.closing ?? 0)
    : closingAsset + closingLiability;
  const netChange = closingNet - openingNet;

  // 時間桶期末餘額單趟計算：after[accId][bucketIdx] = occurred_on >= bucket.toExcl 的原幣影響合計
  const seeds = buildBucketSeeds(spec, rangeInfo, today, weekStart, startDay);
  const afterByAcc: Record<string, number[]> = {};
  for (const a of scopedAccounts) {
    afterByAcc[a.id] = seeds.map(() => 0);
  }
  const ends = seeds.map((b) => b.toExcl);
  let minEnd = ends[0] ?? rangeInfo.toExcl;
  for (let i = 1; i < ends.length; i++) if (ends[i] < minEnd) minEnd = ends[i];

  for (const e of entries) {
    if (e.deleted_at !== null || e.occurred_on < minEnd) continue;
    const acc1 = afterByAcc[e.account_id];
    if (acc1) {
      const d1 = accountBalanceDelta(e, e.account_id);
      if (d1 !== 0) {
        for (let i = 0; i < ends.length; i++) if (e.occurred_on >= ends[i]) acc1[i] += d1;
      }
    }
    if (e.kind === "transfer" && e.to_account_id && e.to_account_id !== e.account_id) {
      const acc2 = afterByAcc[e.to_account_id];
      if (acc2) {
        const d2 = accountBalanceDelta(e, e.to_account_id);
        if (d2 !== 0) {
          for (let i = 0; i < ends.length; i++) if (e.occurred_on >= ends[i]) acc2[i] += d2;
        }
      }
    }
  }

  const buckets: NetWorthBucket[] = seeds.map((seed, i) => {
    if (focusedAccount) {
      const bal = (balances[focusedAccount.id] ?? 0) - afterByAcc[focusedAccount.id][i];
      const lia = isLiability(focusedAccount.group_key);
      return {
        ...seed,
        asset: lia ? 0 : bal,
        liability: lia ? bal : 0,
        net: bal,
      };
    }
    let asset = 0;
    let liability = 0;
    for (const a of scopedAccounts) {
      const bal = (balances[a.id] ?? 0) - afterByAcc[a.id][i];
      const mainVal = toMainMinor(bal, a.currency, curByCode);
      if (isLiability(a.group_key)) liability += mainVal;
      else asset += mainVal;
    }
    return {
      ...seed,
      asset,
      liability,
      net: asset + liability,
    };
  });

  // 依帳戶群組整理對帳總表（未封存依 ACCOUNT_GROUPS 排序；已封存但有餘額或當期有變動者歸入「已封存帳戶」組）
  const groups: NetWorthAccountGroupSection[] = [];
  if (focusedAccount) {
    const gMeta = ACCOUNT_GROUPS.find((g) => g.key === focusedAccount.group_key) ?? ACCOUNT_GROUPS[ACCOUNT_GROUPS.length - 1];
    const st = statementsById[focusedAccount.id];
    groups.push({
      groupKey: gMeta.key,
      label: gMeta.label,
      liability: gMeta.liability,
      archived: focusedAccount.archived_at !== null,
      closingMain: st.closing,
      netChangeMain: st.netChange,
      rows: [{ account: focusedAccount, statement: st }],
    });
  } else {
    for (const { group, accounts: list } of groupAccounts(scopedAccounts)) {
      const rows = list.map((account) => ({ account, statement: statementsById[account.id] }));
      let cSum = 0;
      let dSum = 0;
      for (const r of rows) {
        cSum += r.statement.closingMain;
        dSum += r.statement.netChangeMain;
      }
      groups.push({
        groupKey: group.key,
        label: group.label,
        liability: group.liability,
        archived: false,
        closingMain: cSum,
        netChangeMain: dSum,
        rows,
      });
    }
    const archList = archivedAccounts(scopedAccounts).filter((a) => {
      const st = statementsById[a.id];
      return st && (st.opening !== 0 || st.closing !== 0 || st.entryCount > 0);
    });
    if (archList.length > 0) {
      const rows = archList.map((account) => ({ account, statement: statementsById[account.id] }));
      let cSum = 0;
      let dSum = 0;
      for (const r of rows) {
        cSum += r.statement.closingMain;
        dSum += r.statement.netChangeMain;
      }
      groups.push({
        groupKey: "archived",
        label: "已封存帳戶",
        liability: false,
        archived: true,
        closingMain: cSum,
        netChangeMain: dSum,
        rows,
      });
    }
  }

  return {
    mode: spec.mode,
    rangeInfo,
    currency: displayCurrency,
    decimals: displayDecimals,
    focusedAccount,
    openingAsset,
    closingAsset,
    openingLiability,
    closingLiability,
    openingNet,
    closingNet,
    netChange,
    buckets,
    groups,
    statementsById,
  };
}

/* ───────────────────────── §3 Nice Y-Axis 刻度計算與精簡金額刻度字 ───────────────────────── */

export interface MoneyAxisScale {
  /** 座標軸下界（最小單位整數） */
  min: number;
  /** 座標軸上界（最小單位整數，恆 > min） */
  max: number;
  /** 刻度間距（最小單位整數，恆 > 0） */
  step: number;
  /** 由小到大排列的刻度值（最小單位整數） */
  ticks: number[];
}

function majorUnitOf(decimals: number): number {
  let u = 1;
  for (let i = 0; i < decimals; i++) u *= 10;
  return u;
}

/** 給定正的跨度（主單位），挑選整潔步長使得 `span / step <= maxIntervals` */
function pickNiceMajorStep(spanMajor: number, maxIntervals: number = 4): number {
  if (!(spanMajor > 0)) return 50;
  const raw = spanMajor / Math.max(1, maxIntervals);
  const exp = Math.max(0, Math.floor(Math.log10(Math.max(1, raw))));
  let mag = Math.pow(10, exp);
  for (let guard = 0; guard < 6; guard++) {
    const mults = mag >= 10 ? [1, 2, 2.5, 5, 10] : [1, 2, 5, 10];
    for (const m of mults) {
      const step = Math.round(m * mag);
      if (step >= 1 && Math.ceil(spanMajor / step) <= maxIntervals) {
        return step;
      }
    }
    mag *= 10;
  }
  return Math.max(1, Math.ceil(spanMajor / maxIntervals));
}

/**
 * 非負收支直條圖（`[0, top]`）的 Nice Y-Axis 刻度（含 0 基準線，共 3～5 條刻度線）。
 */
export function computePositiveMoneyAxis(maxMinor: number, decimals: number, maxIntervals: number = 3): MoneyAxisScale {
  const unit = majorUnitOf(decimals);
  const maxMajor = Math.max(0, maxMinor) / unit;
  if (maxMajor <= 0) {
    const step = 50 * unit;
    return { min: 0, max: 100 * unit, step, ticks: [0, 50 * unit, 100 * unit] };
  }
  const stepMajor = pickNiceMajorStep(maxMajor, maxIntervals);
  const count = Math.max(2, Math.ceil(maxMajor / stepMajor));
  const step = stepMajor * unit;
  const max = count * step;
  const ticks: number[] = [];
  for (let i = 0; i <= count; i++) ticks.push(i * step);
  return { min: 0, max, step, ticks };
}

/**
 * 可正可負之資產淨值／帳戶餘額折線圖 Nice Y-Axis 刻度：
 * - 若數值橫跨正負，必包含精確 `0` 刻度線；
 * - 若全為正且最低值接近 0（`lo <= hi * 0.35`），以 `0` 為底；否則聚焦於變化區間上下貼齊整潔刻度，不讓幾十萬資產的月度消長擠成水平直線；
 * - 若全為負（如貸款／信用卡欠款），對稱處理；
 * - 若全平（所有點同值），在該值上下展開一格整潔刻度。
 */
export function computeSignedMoneyAxis(valuesMinor: readonly number[], decimals: number, maxIntervals: number = 3): MoneyAxisScale {
  const unit = majorUnitOf(decimals);
  if (!valuesMinor.length) {
    const step = 50 * unit;
    return { min: 0, max: 100 * unit, step, ticks: [0, 50 * unit, 100 * unit] };
  }
  let loMinor = valuesMinor[0];
  let hiMinor = valuesMinor[0];
  for (let i = 1; i < valuesMinor.length; i++) {
    const v = valuesMinor[i];
    if (v < loMinor) loMinor = v;
    if (v > hiMinor) hiMinor = v;
  }
  let loMajor = loMinor / unit;
  let hiMajor = hiMinor / unit;

  if (loMajor === hiMajor) {
    if (loMajor === 0) {
      const step = 50 * unit;
      return { min: 0, max: 100 * unit, step, ticks: [0, 50 * unit, 100 * unit] };
    }
    const pad = pickNiceMajorStep(Math.max(10, Math.abs(loMajor) * 0.2), 2);
    const center = Math.round(loMajor / pad) * pad;
    const minM = loMajor > 0 ? Math.max(0, center - pad) : center - pad;
    const maxM = loMajor < 0 ? Math.min(0, center + pad) : center + pad;
    const actualMaxM = maxM <= minM ? minM + pad * 2 : maxM;
    const stepM = Math.max(1, Math.round((actualMaxM - minM) / 2));
    const ticks: number[] = [];
    for (let v = minM; v <= actualMaxM; v += stepM) ticks.push(v * unit);
    return { min: minM * unit, max: actualMaxM * unit, step: stepM * unit, ticks };
  }

  if (loMajor >= 0 && loMajor <= hiMajor * 0.35) loMajor = 0;
  if (hiMajor <= 0 && hiMajor >= loMajor * 0.35) hiMajor = 0;

  // 挑選 stepMajor 使得 [floor(lo/step)*step, ceil(hi/step)*step] 格數 <= maxIntervals + 1
  let stepMajor = pickNiceMajorStep(hiMajor - loMajor, maxIntervals);
  let minIdx = Math.floor(loMajor / stepMajor);
  let maxIdx = Math.ceil(hiMajor / stepMajor);
  if (maxIdx - minIdx > maxIntervals + 1) {
    stepMajor = pickNiceMajorStep(hiMajor - loMajor, Math.max(2, maxIntervals - 1));
    minIdx = Math.floor(loMajor / stepMajor);
    maxIdx = Math.ceil(hiMajor / stepMajor);
  }
  if (maxIdx <= minIdx) maxIdx = minIdx + 1;

  const step = stepMajor * unit;
  const ticks: number[] = [];
  for (let idx = minIdx; idx <= maxIdx; idx++) ticks.push(idx * step);
  return {
    min: minIdx * step,
    max: maxIdx * step,
    step,
    ticks,
  };
}

/**
 * SVG 左側 Y 軸精簡金額刻度字：
 * - `masked: true` 時恆回 `"****"`（絕不洩漏數量級！）
 * - `0` ⇒ `"0"`
 * - `|主單位| >= 1億` ⇒ `"1.2億"`
 * - `|主單位| >= 1萬` ⇒ `"1萬"`、`"2.5萬"`、`"120萬"`
 * - `|主單位| >= 1千` 且百位整除 ⇒ `"1千"`、`"2.5千"`、`"5千"`
 * - 其餘 ⇒ 千分位整數（如 `"500"`、`"−800"`）
 */
export function axisTickMoneyText(minor: number, decimals: number, masked: boolean = false): string {
  if (masked) return MASK_STARS;
  const unit = majorUnitOf(decimals);
  const major = Math.round(minor / unit);
  if (major === 0) return "0";
  const sign = major < 0 ? "−" : "";
  const abs = Math.abs(major);
  if (abs >= 100_000_000) {
    const tenths = Math.round(abs / 10_000_000);
    const int = Math.floor(tenths / 10);
    const frac = tenths % 10;
    return `${sign}${groupThousands(String(int))}${frac ? "." + frac : ""}億`;
  }
  if (abs >= 10_000) {
    const tenths = Math.round(abs / 1_000);
    const int = Math.floor(tenths / 10);
    const frac = tenths % 10;
    return `${sign}${groupThousands(String(int))}${frac ? "." + frac : ""}萬`;
  }
  if (abs >= 1_000 && abs % 100 === 0) {
    const tenths = Math.round(abs / 100);
    const int = Math.floor(tenths / 10);
    const frac = tenths % 10;
    return `${sign}${int}${frac ? "." + frac : ""}千`;
  }
  return `${sign}${groupThousands(String(abs))}`;
}

export { shortDay };
