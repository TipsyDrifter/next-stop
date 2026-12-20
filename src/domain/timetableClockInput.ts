/**
 * 時刻表・可打字的時刻框——純函式（磨光⑥ 契約 §1-1、§1-5½；D-時-142、143、148）。
 *
 * - 解析一律走 `lib/date.ts` 的 `parseClockInput`（打的是「營業日的時刻」，接受 0830、8:30、25:00、全形…），這裡不另寫解析；
 *   「看不懂」與「超出這一天」的分辨照 `ui/panel/TimeField.tsx` judge 的寫法：用兩個極端的日界線（0、23）再問一次。
 * - 換成毫秒（D-時-143）：打的是營業日表記，先看 `dayKeyOf(目前值)` 那一天（`clockInstant`）——在 [lo, hi] 裡就是它；
 *   不在才退到前一天／後一天：取在範圍裡、離目前值 12 小時內、最近的那一個；都沒有 ⇒ range。
 *   12 小時：免得手滑（到着 09:15 時発車打 1000）被解成前一天 10:00、默默變成一塊 23 小時的紀錄（磨光⑥ 評審 #3）；
 *   改出發時間往前到前一晚、日界線 00:00 下跨午夜這類正當的跨天都在 12 小時內。
 * - 時間一律毫秒；不讀時鐘（`now` 由呼叫端給）。只 import `./timetable.ts` 與 `../lib/date.ts`。
 */
import { MIN, fmtClock } from "./timetable.ts";
import { addDays, clockInstant, dayKeyOf, dayWindow, parseClockInput, toDateKey } from "../lib/date.ts";

const DAY = 24 * 60 * MIN;
/** 前一天／後一天的候選離目前值超過這個就不取 */
const ADJACENT_MAX = 12 * 60 * MIN;

export interface ClockInputBounds {
  /** 目前值（ms）——「離它最近的那一天」的基準 */
  value: number;
  lo: number;
  hi: number;
  dayStartHour: number;
  /**
   * 「當天」是哪個營業日（選填；預設 dayKeyOf(value)）。UI 傳 clockInputRefDay（看的那一天含頭尾）——
   * 到着停在日界線那一刻（過去那天的最後一段空白）時，dayKeyOf 會算成下一天，回頭打前一天下午就被 12 小時擋掉（真機代驗 D1）。
   */
  baseDay?: string;
  /**
   * 1A-4（v1.47）：跨日編輯「日期切換小膠囊」鎖定的目標日曆日（YYYY-MM-DD，選填）。
   * 給定時，一般 00:00–23:59 輸入與錶盤格一律直接落在該日曆日（24:00+ 營業日表記照舊依 baseDay）。
   */
  calendarDay?: string;
}

/** range 的 side：最近的那個候選落在 hi 之後＝late、lo 之前＝early（錯誤訊息只寫綁住的那一側時用） */
export type ClockInputResult = { ms: number } | { err: "bad" } | { err: "range"; side: "early" | "late" };

/**
 * 打的字 → 毫秒（D-時-143；1A-4 跨日界線最短距離修正）。空字串回 bad（呼叫端先把空字串當「還原」處理，不會叫到這支）。
 * lo 不在整分上時（例：発車 08:30:20 ⇒ 到着的 lo＝08:31:20），打 08:31 會被拉到 lo——顯示的字一樣、範圍說明寫的也是 08:31。
 */
export function resolveClockInput(raw: string, b: ClockInputBounds): ClockInputResult {
  const t = parseClockInput(raw, b.dayStartHour);
  if (t === null) {
    // 格式對、只是不在這一天（例：日界線 03:00 下的 28:00）⇒ 超出範圍；連格式都不對 ⇒ 看不懂
    if (parseClockInput(raw, 0) !== null || parseClockInput(raw, 23) !== null) return { err: "range", side: "late" };
    return { err: "bad" };
  }
  const loFloor = Math.floor(b.lo / MIN) * MIN;
  // 若呼叫端鎖定了歸屬日曆日（日期切換膠囊），標準 00:00–23:59 輸入直接落於該日曆日
  const wallT = parseClockInput(raw, 0);
  if (b.calendarDay && wallT !== null) {
    let c = clockInstant(b.calendarDay, wallT);
    if (c === null) return { err: "bad" };
    if (c < b.lo && c >= loFloor) c = b.lo;
    if (c >= b.lo && c <= b.hi) return { ms: c };
    return { err: "range", side: c < b.lo ? "early" : "late" };
  }

  const base = b.baseDay ?? dayKeyOf(new Date(b.value).toISOString(), b.dayStartHour);
  const valDay = dayKeyOf(new Date(b.value).toISOString(), b.dayStartHour);
  const valCalDay = toDateKey(new Date(b.value));

  const candDays: string[] = [];
  const pushDay = (dk: string): void => {
    if (!candDays.includes(dk)) candDays.push(dk);
  };
  for (const k of [0, -1, 1]) pushDay(addDays(base, k));
  if (valDay !== base) {
    for (const k of [0, -1, 1]) pushDay(addDays(valDay, k));
  }

  type Cand = { ms: number; isBase: boolean; distVal: number; fromLo: number };
  const valid: Cand[] = [];
  const seenMs = new Set<number>();
  let nearest: number | null = null;

  for (const dk of candDays) {
    let c = clockInstant(dk, t);
    if (c === null) continue;
    const isBase = dk === base;
    const isValDay = dk === valDay;
    const sameCalAsVal = toDateKey(new Date(c)) === valCalDay;
    if (!isBase && !isValDay && !sameCalAsVal && Math.abs(c - b.value) > ADJACENT_MAX) continue;
    if (nearest === null || Math.abs(c - b.value) < Math.abs(nearest - b.value)) nearest = c;
    if (c < b.lo && c >= loFloor) c = b.lo; // 跟 lo 同一分鐘
    if (c < b.lo || c > b.hi) continue;
    if (seenMs.has(c)) continue;
    seenMs.add(c);
    valid.push({ ms: c, isBase, distVal: Math.abs(c - b.value), fromLo: c - b.lo });
  }

  if (valid.length === 0) {
    return { err: "range", side: nearest !== null && nearest < b.lo ? "early" : "late" };
  }
  if (valid.length === 1) {
    return { ms: valid[0].ms };
  }

  // 多個合法候選同時落於 [lo, hi]（禁止 k === 0 無條件早退）：
  // 有明確起點下界時（lo > 0 且跨度 ≤ 7 天），優先取距離起點 < 24h 的合理候選（避免 02:00→03:00 暴增 25h），
  // 再取離目前值最近者；無下界（lo === 0）則優先留在基準營業日 base，其次離目前值最近。
  const boundedSpan = b.lo > 0 && b.hi - b.lo <= 7 * DAY;
  valid.sort((a, z) => {
    if (boundedSpan) {
      const aShort = a.fromLo < DAY ? 0 : 1;
      const zShort = z.fromLo < DAY ? 0 : 1;
      if (aShort !== zShort) return aShort - zShort;
      if (a.distVal !== z.distVal) return a.distVal - z.distVal;
      if (a.isBase !== z.isBase) return a.isBase ? -1 : 1;
      return a.ms - z.ms;
    }
    if (a.isBase !== z.isBase) return a.isBase ? -1 : 1;
    if (a.distVal !== z.distVal) return a.distVal - z.distVal;
    return a.ms - z.ms;
  });
  return { ms: valid[0].ms };
}

/** 錯在哪的說明（說明行用）。lo 離 hi 超過一天時只寫綁住的那一側 */
export function clockInputErrText(r: Exclude<ClockInputResult, { ms: number }>, lo: number, hi: number): string {
  if (r.err === "bad") return "看不懂，例：0830、8:30、25:00";
  if (hi - lo <= DAY) return `要在 ${fmtClock(lo)}–${fmtClock(hi)} 之間`;
  return r.side === "early" ? `不能早於 ${fmtClock(lo)}` : `不能晚於 ${fmtClock(hi)}`;
}

/**
 * 說明行的「哪一天」基準：目前值落在看的那一天（含頭尾）⇒ 看的那一天；不在（例：看別天時改運行中那班）⇒ 目前值所在的營業日。
 */
export function clockInputRefDay(value: number, viewDay: string, dayStartHour: number): string {
  const w = dayWindow(viewDay, dayStartHour);
  if (value >= Date.parse(w.start) && value <= Date.parse(w.end)) return viewDay;
  return dayKeyOf(new Date(value).toISOString(), dayStartHour);
}

/**
 * 打字中的預覽（說明行用），以基準日（營業日 key）的日曆日比：同一天 ⇒「→ 08:30」；過了午夜 ⇒「＝隔天 01:00」
 * （同 lib/date nextDayNote 的寫法）；前一天 ⇒「＝前一天 23:50」。回 [前綴, 時刻]，時刻由呼叫端加粗。
 */
export function clockInputPreview(ms: number, refDay: string): [string, string] {
  const d = new Date(ms);
  const [y, m, dd] = refDay.split("-").map(Number);
  const days = Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(y, m - 1, dd)) / DAY);
  const hm = fmtClock(ms);
  if (days === 0) return ["→ ", hm];
  if (days === 1) return ["＝隔天 ", hm];
  if (days === -1) return ["＝前一天 ", hm];
  return [days > 0 ? `＝${days} 天後 ` : `＝${-days} 天前 `, hm];
}

/* ── 磨光⑤ §8 甲′（D-主-64、65）：補記跨日變長塊——看得到哪一天、超過 12 小時要確認 ──
 * 使用者 10-21：看週一、補記那段＝週一 06:00–週二 06:00（兩端都寫「06:00」），到着用鈕往後轉到 10:30 其實是週二 10:30，
 * 存成 33 小時。步進穿過日界線本身是對的（真的跨天是正當的）；缺的是畫面上看不到日期、也沒人問。 */

const WEEK_ZH = "日一二三四五六";

/**
 * 時間欄旁的短日期「10/20（一）」；`other`＝跟面板參考日（營業日 key，當日曆日看）不是同一個日曆日 ⇒ 畫成赭色。
 * 比日曆日、不比營業日：跟打字預覽「＝隔天 01:00」同一把尺（日界線 06:00 下的週一 01:30，使用者說的就是「週一 01:30」）。
 */
export function clockDateLabel(ms: number, refDay: string): { text: string; other: boolean } {
  const d = new Date(ms);
  const [y, m, dd] = refDay.split("-").map(Number);
  const other = d.getFullYear() !== y || d.getMonth() !== m - 1 || d.getDate() !== dd;
  return { text: `${d.getMonth() + 1}/${d.getDate()}（${WEEK_ZH[d.getDay()]}）`, other };
}

/**
 * 面板副標的起訖（收官磨光 組四 b）：「17:00 – 03:00」跨了日曆日就看不出是隔天——端點不在參考日那一天時，
 * 時刻前面帶日期（格式同時刻框旁的日期標籤「10/28（三）」）：
 *   起點跟參考日不同天 ⇒ 起點帶日期；終點跟「起點那一天」不同天 ⇒ 終點帶日期（同一天不重寫）。
 *   例：參考日 10/27、13:00→隔天 03:00 ⇒「13:00 – 10/28（三）03:00」；整塊都在隔天凌晨 ⇒「10/28（三）03:10 – 04:50」。
 */
export function clockRangeLabel(start: number, end: number, refDay: string): string {
  const a = clockDateLabel(start, refDay);
  const b = clockDateLabel(end, toDateKey(new Date(start)));
  const from = a.other ? `${a.text}${fmtClock(start)}` : fmtClock(start);
  const to = b.other ? `${b.text}${fmtClock(end)}` : fmtClock(end);
  return `${from} – ${to}`;
}

/** 一塊超過這個長度，存檔前要確認（D-主-64；睡眠常見 8～10 小時，12 已夠寬） */
export const LONG_BLOCK_MS = 12 * 60 * MIN;

/**
 * 起訖組成的這一塊超過 12 小時 ⇒ 確認句「這一塊有 33 小時，跨到 10/20（二）——確定嗎？」；12 小時內（含）回 null。
 * 不論是打字、步進、長按、貼齊造成的都一樣（打字那條路的 12 小時解讀規則是另一件事：它決定打的字是哪一天）。
 * 時長取整到分（同軸上的顯示）；結束跟開始同一個日曆日就不寫「跨到」。
 */
export function longBlockAsk(start: number, end: number): string | null {
  if (end - start <= LONG_BLOCK_MS) return null;
  const mins = Math.floor((end - start) / MIN);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const len = m ? `${h} 小時 ${m} 分` : `${h} 小時`;
  const endDay = clockDateLabel(end, toDateKey(new Date(start)));
  return `這一塊有 ${len}` + (endDay.other ? `，跨到 ${endDay.text}` : "") + "——確定嗎？";
}

/** 步進鈕走一步（d 分），夾在 [lo, hi]；lo > hi（區間退化）回 lo（同 panels/controls clamp）。Stepper 用，測試重現步進路徑也用這支 */
export function stepClockValue(base: number, d: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(base + d * MIN, hi));
}

/* ── 長按加速（§1-5½；D-時-148）：按下先走一步，停 HOLD_DELAY_MS 後連跳，間隔從 170ms 逐步縮到最快 45ms ── */

export const HOLD_DELAY_MS = 420;
const HOLD_FIRST_GAP_MS = 170;
const HOLD_MIN_GAP_MS = 45;
const HOLD_SHRINK = 0.84;

/** 連跳的第 n 步（0 起）之後要等多久（ms） */
export function holdGapMs(n: number): number {
  return Math.max(HOLD_MIN_GAP_MS, Math.round(HOLD_FIRST_GAP_MS * HOLD_SHRINK ** Math.max(0, n)));
}

/** 微調鈕（分）：−1h −15 −5 −1 ｜框｜ +1 +5 +15 +1h（D-時-147） */
export const CLOCK_STEPS: readonly number[] = [-60, -15, -5, -1, 1, 5, 15, 60];

/** 鈕上的字：−1h／−15／+5… */
export function clockStepLabel(d: number): string {
  const a = Math.abs(d);
  return (d < 0 ? "−" : "+") + (a === 60 ? "1h" : String(a));
}

/* ── 1A-4（v1.47）：跨日日期切換小膠囊純函式 ── */

/**
 * 列出合法區間 `[lo, hi]` 涵蓋的所有本地日曆日（YYYY-MM-DD，按時間先後）。
 * 若跨度超過 `maxDays`（預設 7），僅回頭尾與含 `anchorMs` 在內的鄰近日以免膠囊暴增。
 */
export function clockCalendarDaysInRange(lo: number, hi: number, maxDays = 7): string[] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo <= 0 || hi < lo) return [];
  const first = toDateKey(new Date(lo));
  const last = toDateKey(new Date(hi));
  if (first === last) return [first];
  const out: string[] = [];
  let cur = first;
  for (let i = 0; i < maxDays && cur <= last; i++) {
    out.push(cur);
    if (cur === last) break;
    cur = addDays(cur, 1);
  }
  if (out[out.length - 1] !== last) out[out.length - 1] = last;
  return out;
}

/**
 * 將目前時刻 `ms` 切換至目標本地日曆日 `targetDay`（保留牆鐘 HH:MM），並夾回合法區間 `[lo, hi]`。
 */
export function shiftClockToCalendarDay(ms: number, targetDay: string, lo: number, hi: number): number {
  const cur = new Date(ms);
  const [y, m, d] = targetDay.split("-").map(Number);
  const cand = new Date(y, m - 1, d, cur.getHours(), cur.getMinutes(), cur.getSeconds(), cur.getMilliseconds()).getTime();
  return Math.max(lo, Math.min(cand, hi));
}

/** 日期切換膠囊的精簡短標（`YYYY-MM-DD` → `M/D`） */
export function clockDayChipLabel(dateKey: string): string {
  const [, m, d] = dateKey.split("-").map(Number);
  return `${m}/${d}`;
}

/* ── 2B-2（v1.48 / D-1.47-5）：補記／編輯時間塊起訖日期自由選擇純函式 ── */

/** 運行中改出發時間預設可往前挑選的最大天數（超過 12h 統一走 longBlockAsk 二次確認） */
export const LIVE_START_MAX_PAST_DAYS = 14;

/**
 * 運行中改出發時間的合法下界（ms）：放寬至往前 14 天（若該班原出發時間更早，仍保留至原出發時間以免夾壞舊紀錄）。
 */
export function liveStartLowerBound(
  initStart: number,
  startHi: number,
  maxPastDays = LIVE_START_MAX_PAST_DAYS,
): number {
  return Math.max(0, Math.min(initStart, startHi - maxPastDays * DAY));
}

/**
 * 補記／編輯已結束時間塊：將発車切換至任意目標日曆日 `targetDay`（保留原牆鐘 HH:MM），保證 `lo <= start < end <= endHi` 零死胡同：
 * - 若新発車時刻早於目前到着 `end` ⇒ 只改 `start`，`end` 不動（例：從週日往前選週五，直接形成跨多日區間）。
 * - 若 `targetDay` 晚於目前到着日曆日（但 ≤ `endHi` 所在日）⇒ 貼心依原時長順推 `end` 並夾於 `[nextStart + 1m, endHi]`。
 * - 若 `targetDay` 與目前到着同一天但時分 ≥ `end` ⇒ 保留 `end` 不動，將 `start` 安全夾至 `end - 1m`。
 */
export function pickSpanStartDay(
  start: number,
  end: number,
  targetDay: string,
  lo: number,
  endHi: number,
): { start: number; end: number } {
  const maxStart = Math.max(lo, endHi - MIN);
  const cand = shiftClockToCalendarDay(start, targetDay, lo, maxStart);
  if (cand < end) return { start: cand, end };

  const endDay = toDateKey(new Date(end));
  if (targetDay > endDay) {
    const dur = Math.max(MIN, end - start);
    const nextEnd = Math.min(endHi, cand + dur);
    if (nextEnd - cand >= MIN) return { start: cand, end: nextEnd };
    const safeStart = Math.max(lo, nextEnd - MIN);
    return { start: safeStart, end: Math.max(safeStart + MIN, nextEnd) };
  }
  return { start: Math.max(lo, end - MIN), end };
}

/**
 * 補記／編輯已結束時間塊：將到着切換至目標日曆日 `targetDay`（保留原牆鐘 HH:MM），並夾回 `[start + 1m, endHi]`。
 */
export function pickSpanEndDay(start: number, end: number, targetDay: string, endHi: number): number {
  return shiftClockToCalendarDay(end, targetDay, start + MIN, endHi);
}

/**
 * 相鄰跨午夜（恰好 2 個候選日曆日）時回傳「非目前日」的另一天 key，供單鍵快捷切換而不重複顯示當前日；否則回 null。
 */
export function adjacentOtherDay(days: readonly string[], currentDay: string): string | null {
  if (days.length !== 2) return null;
  if (days[0] === currentDay) return days[1];
  if (days[1] === currentDay) return days[0];
  return null;
}
