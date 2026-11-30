/**
 * periodJump.ts——全站期間標題點擊跳轉（WeekJump 精準選週 ／ MonthJump 選年月 ／ YearJump 選年）純邏輯層（v1.40 D-1.40-3）。
 *
 * 分層鐵律：零 React／Store／Tauri 依賴，相對匯入帶 `.ts` 供 `node --test` 直接載入驗證。
 */
import { addDays } from "../lib/date.ts";

export const JUMP_YEAR_MIN = 1970;
export const JUMP_YEAR_MAX = 2100;

const pad2 = (n: number): string => (n < 10 ? `0${n}` : String(n));

export function clampJumpYear(y: number): number {
  if (!Number.isFinite(y)) return 2026;
  return Math.max(JUMP_YEAR_MIN, Math.min(JUMP_YEAR_MAX, Math.trunc(y)));
}

/** YYYY-MM-DD → 星期幾（0=週日 .. 6=週六；UTC 無時區偏移問題） */
export function dowOfDateKey(dayKey: string): number {
  const [y, m, d] = dayKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** 給定任意日期 `dayKey` 與週起始日 `weekStart`（0=週日, 1=週一），回傳該週第一天 `YYYY-MM-DD` */
export function startOfWeekKey(dayKey: string, weekStart: 0 | 1): string {
  const dow = dowOfDateKey(dayKey);
  const diff = (dow - weekStart + 7) % 7;
  return addDays(dayKey, -diff);
}

/** 依 `weekStart` 排出 7 個欄位星期標題（`["一","二",...,"日"]` 或 `["日","一",...,"六"]`） */
export function weekdayHeadersOf(weekStart: 0 | 1): readonly string[] {
  return weekStart === 1
    ? ["一", "二", "三", "四", "五", "六", "日"]
    : ["日", "一", "二", "三", "四", "五", "六"];
}

export interface WeekJumpDay {
  key: string;
  dayNum: number;
  inMonth: boolean;
  isToday: boolean;
}

export interface WeekJumpRow {
  /** 該週首日 YYYY-MM-DD */
  weekStartKey: string;
  /** 該週末日 YYYY-MM-DD */
  weekEndKey: string;
  /** 緊湊區間字，例 `"11/23–29"` 或跨月 `"11/30–12/6"` */
  rangeLabel: string;
  /** 是否為目前選中週 */
  isSelected: boolean;
  /** 是否包含今天 */
  hasToday: boolean;
  /** 是否超出可選上下限（例如時刻表不允許跳到未來週） */
  disabled: boolean;
  days: readonly WeekJumpDay[];
}

export interface BuildWeekJumpOptions {
  selectedWeekStart?: string | null;
  today?: string | null;
  minDate?: string | null;
  maxDate?: string | null;
}

export function formatShortWeekRange(weekStartKey: string, weekEndKey: string): string {
  const [, sm, sd] = weekStartKey.split("-").map(Number);
  const [, em, ed] = weekEndKey.split("-").map(Number);
  return sm === em ? `${sm}/${sd}–${ed}` : `${sm}/${sd}–${em}/${ed}`;
}

/**
 * 建構指定 `(year, month)`（month 為 1..12）的「迷你月曆整週選取列」清單（5～6 週）：
 * 只要該週與當月有至少 1 天交集就列入，每一橫排即代表一整週。
 */
export function buildWeekJumpRows(
  year: number,
  month: number,
  weekStart: 0 | 1,
  opts?: BuildWeekJumpOptions,
): WeekJumpRow[] {
  const y = clampJumpYear(year);
  const m = Math.max(1, Math.min(12, Math.trunc(month)));
  const monthPrefix = `${y}-${pad2(m)}`;
  const firstOfMonth = `${monthPrefix}-01`;
  const lastDayNum = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lastOfMonth = `${monthPrefix}-${pad2(lastDayNum)}`;

  const selNorm = opts?.selectedWeekStart ? startOfWeekKey(opts.selectedWeekStart, weekStart) : null;
  const today = opts?.today ?? null;
  const minDate = opts?.minDate ?? null;
  const maxDate = opts?.maxDate ?? null;

  let curWeekStart = startOfWeekKey(firstOfMonth, weekStart);
  const rows: WeekJumpRow[] = [];

  while (curWeekStart <= lastOfMonth && rows.length < 6) {
    const weekEndKey = addDays(curWeekStart, 6);
    const days: WeekJumpDay[] = [];
    for (let i = 0; i < 7; i++) {
      const k = addDays(curWeekStart, i);
      days.push({
        key: k,
        dayNum: Number(k.slice(8, 10)),
        inMonth: k.slice(0, 7) === monthPrefix,
        isToday: today !== null && k === today,
      });
    }
    // 若設了 maxDate（如 today）：只要該週第一天 > maxDate 即不可選（本週第一天 <= today 仍可選）
    // 若設了 minDate：只要該週最後一天 < minDate 即不可選
    const afterMax = maxDate !== null && curWeekStart > maxDate;
    const beforeMin = minDate !== null && weekEndKey < minDate;

    rows.push({
      weekStartKey: curWeekStart,
      weekEndKey,
      rangeLabel: formatShortWeekRange(curWeekStart, weekEndKey),
      isSelected: selNorm !== null && curWeekStart === selNorm,
      hasToday: today !== null && curWeekStart <= today && today <= weekEndKey,
      disabled: afterMax || beforeMin,
      days,
    });

    curWeekStart = addDays(curWeekStart, 7);
  }

  return rows;
}

export interface YearJumpCell {
  year: number;
  isSelected: boolean;
  isCurrent: boolean;
  disabled: boolean;
}

/** 建構 12 年一頁的年份網格（以 12 年分頁，如 2016–2027） */
export function buildYearJumpGrid(
  pageStartYear: number,
  opts?: { selectedYear?: number; currentYear?: number; minYear?: number; maxYear?: number },
): { startYear: number; endYear: number; cells: YearJumpCell[] } {
  const minY = opts?.minYear ?? JUMP_YEAR_MIN;
  const maxY = opts?.maxYear ?? JUMP_YEAR_MAX;
  const clampedStart = Math.max(JUMP_YEAR_MIN, Math.min(JUMP_YEAR_MAX - 11, Math.trunc(pageStartYear)));
  const cells: YearJumpCell[] = [];
  for (let i = 0; i < 12; i++) {
    const y = clampedStart + i;
    cells.push({
      year: y,
      isSelected: opts?.selectedYear === y,
      isCurrent: opts?.currentYear === y,
      disabled: y < minY || y > maxY,
    });
  }
  return { startYear: clampedStart, endYear: clampedStart + 11, cells };
}

/** 由目標年份算出所屬 12 年頁的起始年（對齊 12 的倍數基準，如 2020–2031） */
export function yearPageStartOf(year: number): number {
  const y = clampJumpYear(year);
  const base = 2020 + Math.floor((y - 2020) / 12) * 12;
  return Math.max(JUMP_YEAR_MIN, Math.min(JUMP_YEAR_MAX - 11, base));
}
