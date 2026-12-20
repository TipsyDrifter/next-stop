/**
 * 售票口月曆純轉帳／精算日微記號 ＆ 常駐「一日帳目側板／底部抽屜」純函式模組（《回饋專卷二》4A · D-1.47-7）。
 *
 * 鐵則：
 *   1. 純資料層：零 React／Store／Tauri 執行期依賴（`pnpm probe:index` #4 守門）。
 *   2. 金額與日期口徑 100% 對齊 `ticket.ts`（`groupByDay`、`entryExpenseMain`、`formatDisplayMoney`、`monthOf`）
 *      與 `ticketView.ts`（`dayStep`、`shortDay`、`newestFirst`）。
 *   3. 隱私遮罩守門：`masked === true` 時，一日小計一律輸出 `NT$ ****`（不洩漏正負號或有無收入）。
 */
import {
  DEFAULT_MONTH_START_DAY,
  entryExpenseMain,
  formatDisplayMoney,
  mainCurrencyOf,
  monthOf,
  type AccountRow,
  type CurrencyRow,
  type EntryRow,
} from "./ticket.ts";
import type { CalendarCell } from "./ticketView.ts";

const WEEKDAY_CHARS: readonly string[] = ["日", "一", "二", "三", "四", "五", "六"];

const pad2 = (n: number): string => (n < 10 ? "0" : "") + n;

const cmpStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** 新到舊排序（與 `ticketView.ts` `newestFirst`／`ticketRepository.listEntries` ORDER BY 完全同口徑） */
function newestEntryFirst(a: EntryRow, b: EntryRow): number {
  return (
    cmpStr(b.occurred_on, a.occurred_on) ||
    cmpStr(b.occurred_at, a.occurred_at) ||
    cmpStr(b.created_at, a.created_at) ||
    cmpStr(b.id, a.id)
  );
}

/** `"2026-12-15"` → `"12/15"` */
function shortMdOf(dayKey: string): string {
  const m = parseInt(dayKey.slice(5, 7), 10);
  const d = parseInt(dayKey.slice(8, 10), 10);
  return `${m}/${d}`;
}

/** 本地日曆加減 `delta` 天（`YYYY-MM-DD` → `YYYY-MM-DD`，不經 UTC 切片） */
export function dayStepKey(dayKey: string, delta: number): string {
  const parts = dayKey.split("-");
  const y = parseInt(parts[0] ?? "0", 10);
  const m = parseInt(parts[1] ?? "1", 10);
  const d = parseInt(parts[2] ?? "1", 10);
  const dt = new Date(y, m - 1, d + delta);
  return `${String(dt.getFullYear()).padStart(4, "0")}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

export interface CalendarDayHeader {
  year: number;
  month: number;
  day: number;
  weekday: string;
  /** 如 `"12/15"` */
  shortMd: string;
  /** 如 `"12月15日"`；跨年（`refYear !== undefined && year !== refYear`）時為 `"2025年12月15日"` */
  dateTitle: string;
  /** 如 `"（二）"` */
  weekdayText: string;
  /** 如 `"12月15日（二）"` */
  title: string;
  /** 子母返回列文案，如 `"回 12/15 帳目"` */
  backLabel: string;
}

/** 格式化一日帳目側板／底部抽屜抬頭與子母返回列文案 */
export function formatCalendarDayHeader(dayKey: string, refYear?: number): CalendarDayHeader {
  const parts = dayKey.split("-");
  const year = parseInt(parts[0] ?? "0", 10);
  const month = parseInt(parts[1] ?? "1", 10);
  const day = parseInt(parts[2] ?? "1", 10);
  const dt = new Date(year, month - 1, day);
  const weekday = WEEKDAY_CHARS[dt.getDay()] ?? "";
  const shortMd = shortMdOf(dayKey);
  const showYear = refYear !== undefined && Number.isFinite(refYear) && year !== refYear;
  const dateTitle = showYear ? `${year}年${month}月${day}日` : `${month}月${day}日`;
  const weekdayText = weekday ? `（${weekday}）` : "";
  return {
    year,
    month,
    day,
    weekday,
    shortMd,
    dateTitle,
    weekdayText,
    title: `${dateTitle}${weekdayText}`,
    backLabel: `回 ${shortMd} 帳目`,
  };
}

export interface EnrichedCalendarCell extends CalendarCell {
  /**
   * 該日於本帳務月內的總存活帳目筆數（含支出、收入、轉帳與餘額精算）。
   * 修復 `calendarCells` 對免手續費純轉帳日／純精算日 `c.count === 0` 看起來像死白空日的盲區。
   */
  totalCount: number;
  transferCount: number;
  adjustCount: number;
  /** 該日有帳務動作（`totalCount > 0`），但當日收支總額皆為 0（如純轉帳或餘額精算），月曆格以淡墨 `⇄` 呈現 */
  onlyNonFlow: boolean;
}

export interface EnrichedCalendarMonth {
  weeks: EnrichedCalendarCell[][];
  byDay: Record<string, EnrichedCalendarCell>;
}

/**
 * 充實整月月曆格的帳務存在指標：
 *   統計本帳務月每一日的所有存活帳目筆數（含 `transfer` 與 `adjust`），與 `c.count` 取 `Math.max` 保底，
 *   標記純轉帳／餘額精算日（`onlyNonFlow`）以消除死白空日盲區並供讀屏播報。
 */
export function enrichCalendarMonthCells(
  calendar: readonly (readonly CalendarCell[])[] | null,
  entries: readonly EntryRow[],
  month: string,
  startDay: number = DEFAULT_MONTH_START_DAY,
  filterAccountId: string | null = null,
): EnrichedCalendarMonth {
  if (!calendar || calendar.length === 0) {
    return { weeks: [], byDay: {} };
  }

  const aliveByDay: Record<string, number> = {};
  const transferByDay: Record<string, number> = {};
  const adjustByDay: Record<string, number> = {};

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.deleted_at !== null) continue;
    if (monthOf(e.occurred_on, startDay) !== month) continue;
    if (
      filterAccountId !== null &&
      e.account_id !== filterAccountId &&
      e.to_account_id !== filterAccountId
    ) {
      continue;
    }
    const dk = e.occurred_on;
    aliveByDay[dk] = (aliveByDay[dk] ?? 0) + 1;
    if (e.kind === "transfer") transferByDay[dk] = (transferByDay[dk] ?? 0) + 1;
    else if (e.kind === "adjust") adjustByDay[dk] = (adjustByDay[dk] ?? 0) + 1;
  }

  const byDay: Record<string, EnrichedCalendarCell> = {};
  const weeks: EnrichedCalendarCell[][] = [];

  for (let w = 0; w < calendar.length; w++) {
    const week = calendar[w];
    const outWeek: EnrichedCalendarCell[] = [];
    for (let d = 0; d < week.length; d++) {
      const c = week[d];
      const totalCount = c.inMonth ? Math.max(c.count, aliveByDay[c.dayKey] ?? 0) : 0;
      const transferCount = c.inMonth ? (transferByDay[c.dayKey] ?? 0) : 0;
      const adjustCount = c.inMonth ? (adjustByDay[c.dayKey] ?? 0) : 0;
      const onlyNonFlow = c.inMonth && totalCount > 0 && c.expense === 0 && c.income === 0;

      const enriched: EnrichedCalendarCell = {
        ...c,
        totalCount,
        transferCount,
        adjustCount,
        onlyNonFlow,
      };
      byDay[c.dayKey] = enriched;
      outWeek.push(enriched);
    }
    weeks.push(outWeek);
  }

  return { weeks, byDay };
}

/** 月曆格無障礙讀屏文案（支援純轉帳／精算日與隱私遮罩） */
export function calendarCellAriaLabel(
  c: EnrichedCalendarCell,
  decimals: number,
  mainCode: string,
  opts: { masked: boolean; whole?: boolean; over?: boolean },
): string {
  const head = shortMdOf(c.dayKey);
  let body: string;
  if (!c.inMonth || c.totalCount === 0) {
    body = `${head}：沒有紀錄`;
  } else if (c.onlyNonFlow) {
    const detailParts: string[] = [];
    if (c.transferCount > 0) detailParts.push(`轉帳 ${c.transferCount} 筆`);
    if (c.adjustCount > 0) detailParts.push(`精算 ${c.adjustCount} 筆`);
    const detail = detailParts.length > 0 ? `（${detailParts.join("、")}）` : "";
    body = `${head}：${c.totalCount} 筆帳務紀錄${detail}`;
  } else {
    const parts: string[] = [`${c.totalCount} 筆`];
    if (c.expense !== 0 || c.income === 0) {
      parts.push(`支出 ${formatDisplayMoney(c.expense, decimals, { whole: opts.whole, masked: opts.masked, currency: mainCode })}`);
    }
    if (c.income !== 0) {
      parts.push(`收入 ${formatDisplayMoney(c.income, decimals, { whole: opts.whole, masked: opts.masked, currency: mainCode })}`);
    }
    body = `${head}：${parts.join("、")}`;
  }
  return body + (c.isToday ? "（今天）" : "") + (opts.over ? "；這天超出當月總預算" : "");
}

/**
 * 篩出指定 `dayKey` 的當日帳目明細，並按與帳簿日分組完全一致的順序（`newestFirst`）排列。
 * 若 `filterAccountId !== null`，同時涵蓋轉出與轉入該帳戶的帳目。
 */
export function selectCalendarDayEntries(
  entries: readonly EntryRow[],
  dayKey: string,
  filterAccountId: string | null = null,
): EntryRow[] {
  const out: EntryRow[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.deleted_at !== null || e.occurred_on !== dayKey) continue;
    if (filterAccountId !== null && e.account_id !== filterAccountId && e.to_account_id !== filterAccountId) {
      continue;
    }
    out.push(e);
  }
  return out.sort(newestEntryFirst);
}

export interface CalendarDaySummary {
  dayKey: string;
  entries: EntryRow[];
  expense: number;
  income: number;
  net: number;
  totalCount: number;
  expenseCount: number;
  incomeCount: number;
  transferCount: number;
  adjustCount: number;
  mainCode: string;
  mainDecimals: number;
  expenseText: string;
  incomeText: string;
  netText: string;
  /** 如 `"含轉帳 1 筆"`、`"含轉帳 1 筆・精算 1 筆"`；無轉帳／精算時為 `null` */
  nonFlowNote: string | null;
}

/**
 * 計算單日帳目小計帶與明細摘要（與 `groupByDay`／`entryExpenseMain` 同口徑；100% 遵守隱私遮罩）。
 */
export function buildCalendarDaySummary(
  entries: readonly EntryRow[],
  dayKey: string,
  opts: {
    filterAccountId?: string | null;
    curByCode: Readonly<Record<string, CurrencyRow>>;
    masked: boolean;
  },
): CalendarDaySummary {
  const filterId = opts.filterAccountId ?? null;
  const dayEntries = selectCalendarDayEntries(entries, dayKey, filterId);
  const mainCur = mainCurrencyOf(opts.curByCode);
  const mainCode = mainCur.code;
  const mainDecimals = mainCur.decimals;

  let expense = 0;
  let income = 0;
  let expenseCount = 0;
  let incomeCount = 0;
  let transferCount = 0;
  let adjustCount = 0;

  for (let i = 0; i < dayEntries.length; i++) {
    const e = dayEntries[i];
    expense += entryExpenseMain(e);
    if (e.kind === "income") {
      income += e.main_minor;
      incomeCount++;
    } else if (e.kind === "expense") {
      expenseCount++;
    } else if (e.kind === "transfer") {
      transferCount++;
    } else if (e.kind === "adjust") {
      adjustCount++;
    }
  }

  const net = income - expense;
  const masked = opts.masked;

  const expenseText = formatDisplayMoney(expense, mainDecimals, {
    masked,
    currency: mainCode,
  });
  const incomeText = formatDisplayMoney(income, mainDecimals, {
    prefix: !masked && income > 0 ? "＋" : "",
    masked,
    currency: mainCode,
  });
  const netText = formatDisplayMoney(net, mainDecimals, {
    prefix: !masked && net > 0 ? "＋" : "",
    masked,
    currency: mainCode,
  });

  const nonFlowParts: string[] = [];
  if (transferCount > 0) nonFlowParts.push(`轉帳 ${transferCount} 筆`);
  if (adjustCount > 0) nonFlowParts.push(`精算 ${adjustCount} 筆`);
  const nonFlowNote = nonFlowParts.length > 0 ? `含${nonFlowParts.join("・")}` : null;

  return {
    dayKey,
    entries: dayEntries,
    expense,
    income,
    net,
    totalCount: dayEntries.length,
    expenseCount,
    incomeCount,
    transferCount,
    adjustCount,
    mainCode,
    mainDecimals,
    expenseText,
    incomeText,
    netText,
    nonFlowNote,
  };
}

/**
 * 組裝「＋ 補記這一天」／月曆 `N` 鍵傳給 `openNew` 的預填種子：
 * 若目前正篩選某個未刪且未封存帳戶，自動帶入該帳戶，否則交由 `openNew` 帶預設帳戶。
 */
export function buildDayNewSeed(
  dayKey: string,
  filterAccountId: string | null,
  accById: Readonly<Record<string, AccountRow>>,
): { dayKey: string; accountId?: string } {
  if (filterAccountId !== null) {
    const acc = accById[filterAccountId];
    if (acc && acc.deleted_at === null && acc.archived_at === null) {
      return { dayKey, accountId: filterAccountId };
    }
  }
  return { dayKey };
}
