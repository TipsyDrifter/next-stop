/**
 * 詳情面板的純規則——桌機側板（TaskFields／RepeatRuleEditor）與手機詳情頁（mobile/detail）**同一份**（手機殼班 D-主-82：同一個意思只有一個定義）。
 * 不碰 React、store、repository：`scripts/tests/panel-rules.test.ts` 用 node 直接載入（只准 `import type`＋帶 .ts 的 domain/repeat、domain/node）。
 * 寫入流程（現況改值、検印、運休、轉種類）在 `outline/nodeFlows.ts`；重複規則草稿的 React 那半（去抖寫回、外部改動重置）在 `./useRepeatDraft.ts`。
 *
 * 一、重複規則的草稿模型（M3 ④ WP3；D-主-78 手機照這份欄位；⑥ D-主-297 多間隔與結束）：模式／頻率／間隔／星期／每月／完成後／起算日／結束。
 *   規矩：「是不是定期券」只認 parseRule；規則不完整（每週沒選星期／每月沒填日／完成後沒填天數）**不送**——
 *   送出去 parseRule 會 null，等於把票清成乘車券；切進「固定排程」預帶起算日的星期／號數，一點就是完整規則（M3 ④ 評審 should-8）。
 * 二、票種轉換（手機詳情頁的乘車券⇄定期券）＝重複模式的捷徑：切定期券＝在編輯器點「固定排程」那一下；切回＝「不重複」。
 * 三、現況／検印：定期券三態、現況可選格、検印區怎麼畫與章旁那句；時段組的長度分段（D-主-129）。
 * 四、子孫數的那把尺（改已完成要不要問「連同 N 個」、刪除要不要確認）：樹裡算到底，不在樹裡數不清就回 null。
 */
import type { NodeKind, NodeRow, NodeStatus, Priority, RepeatFreq, RepeatRule } from "../../domain";
import type { CurrentOccurrence } from "../../data/nodeRepository";
import { canHaveChildren } from "../../domain/node.ts";
import { parseDurationInput } from "../../domain/duration.ts";
import { arrivalClock } from "../../lib/date.ts";
import { REPEAT_INTERVAL_MAX, WEEKDAY_LABEL, addDaysKey, afterRule, describeEnd, describeRule, fixedRule, parseRule } from "../../domain/repeat.ts";

/* ───────────── 一、重複規則草稿 ───────────── */

export type EditMode = "none" | "fixed" | "after";
/** 結束條件（D-主-297）：不結束／到某天／做滿 N 次 */
export type EndMode = "none" | "until" | "count";

export interface RepeatDraft {
  mode: EditMode;
  freq: RepeatFreq;
  /** getDay() 索引（0＝日）；畫面排列順序另看 WEEKDAY_ORDER */
  byweekday: number[];
  /** v1 只給一個日子（規則 JSON 仍是陣列，引擎認多個） */
  monthday: number | null;
  days: number | null;
  start: string;
  /** 每 N 期（固定排程才有；完成後間隔的天數本身就是間隔） */
  interval: number;
  endMode: EndMode;
  until: string | null;
  count: number | null;
}

export const MODE_OPTIONS: readonly { value: EditMode; label: string }[] = [
  { value: "none", label: "不重複" },
  { value: "fixed", label: "固定排程" },
  { value: "after", label: "完成後間隔" },
];

/** 展開重複區塊（定期券）後的模式分段鈕：只列兩種排程（切回一般票直接點上方「票種 → 乘車券／臨時券」） */
export const ACTIVE_MODE_OPTIONS: readonly { value: Exclude<EditMode, "none">; label: string }[] = [
  { value: "fixed", label: "固定排程" },
  { value: "after", label: "完成後間隔" },
];

export const FREQ_OPTIONS: readonly { value: RepeatFreq; label: string }[] = [
  { value: "daily", label: "每日" },
  { value: "weekly", label: "每週" },
  { value: "monthly", label: "每月" },
];

export const END_OPTIONS: readonly { value: EndMode; label: string }[] = [
  { value: "none", label: "不結束" },
  { value: "until", label: "到某天" },
  { value: "count", label: "做滿幾次" },
];

/** 間隔那一格的單位（「每 [N] 週」） */
export const INTERVAL_UNIT: Readonly<Record<RepeatFreq, string>> = { daily: "天", weekly: "週", monthly: "個月" };

/** 這個頻率最多每幾期（超過掃描窗；引擎 parseRule 也夾這個數） */
export function intervalMax(freq: RepeatFreq): number {
  return REPEAT_INTERVAL_MAX[freq];
}

/** 切結束條件時預帶一個值，一選就是一條完整規則（同 fillFixed 的想法）：到某天＝起算日或今天起算一個月後，做滿＝10 次 */
export function switchEnd(d: RepeatDraft, endMode: EndMode, today: string): RepeatDraft {
  if (endMode === d.endMode) return d;
  if (endMode === "until") return { ...d, endMode, until: d.until ?? addDaysKey(d.start > today ? d.start : today, 30) };
  if (endMode === "count") return { ...d, endMode, count: d.count ?? 10 };
  return { ...d, endMode };
}

/** 節點現況 → 草稿。起算日：規則裡的 start ＞ 執行日 ＞ 今天（D-④-6） */
export function draftOf(node: Pick<NodeRow, "repeat_rule" | "scheduled_on">, today: string): RepeatDraft {
  const rule = parseRule(node.repeat_rule);
  const start = rule?.start ?? node.scheduled_on ?? today;
  if (!rule) return { mode: "none", freq: "daily", byweekday: [], monthday: null, days: null, start, interval: 1, endMode: "none", until: null, count: null };
  const end = { endMode: (rule.count !== null ? "count" : rule.until !== null ? "until" : "none") as EndMode, until: rule.until, count: rule.count };
  if (rule.mode === "after") {
    return { mode: "after", freq: "daily", byweekday: [], monthday: null, days: rule.days, start: rule.start, interval: 1, ...end };
  }
  return {
    mode: "fixed",
    freq: rule.freq,
    byweekday: rule.byweekday ?? [],
    monthday: rule.bymonthday?.[0] ?? null,
    days: null,
    start: rule.start,
    interval: rule.interval,
    ...end,
  };
}

/** 草稿 → 規則；`null`＝「不重複」或**規則還不完整**（兩者由 draft.mode 分辨） */
export function buildRule(d: RepeatDraft): RepeatRule | null {
  if (d.mode === "none") return null;
  // 結束條件還沒填好＝規則不完整、不送（同每週沒選星期）
  if (endMissing(d)) return null;
  const end = { until: d.endMode === "until" ? d.until : null, count: d.endMode === "count" ? d.count : null };
  if (d.mode === "after") return d.days && d.days >= 1 ? { ...afterRule(d.days, d.start), ...end } : null;
  const interval = d.interval;
  if (d.freq === "weekly") {
    return d.byweekday.length ? { ...fixedRule("weekly", d.start, { byweekday: [...d.byweekday].sort((a, b) => a - b), interval }), ...end } : null;
  }
  if (d.freq === "monthly") return d.monthday ? { ...fixedRule("monthly", d.start, { bymonthday: [d.monthday], interval }), ...end } : null;
  return { ...fixedRule("daily", d.start, { interval }), ...end };
}

/** 結束條件缺什麼（完整時回 null） */
function endMissing(d: RepeatDraft): string | null {
  if (d.endMode === "until") {
    if (!d.until) return "選一個結束日";
    if (d.until < d.start) return "結束日要在起算日之後";
  }
  if (d.endMode === "count" && !(d.count && d.count >= 1)) return "填一個次數";
  return null;
}

/** 「做滿幾次」最多幾次（只是輸入框的上限，引擎不限） */
export const COUNT_MAX = 999;

/** 換結束條件（兩殼「結束」那排的 onChange）：switchEnd 預帶的次數若不高於已做次數，抬到下限（已做＋1），不然一選就跑完 */
export function pickEnd(d: RepeatDraft, endMode: EndMode, today: string, done: number): RepeatDraft {
  const next = switchEnd(d, endMode, today);
  return endMode === "count" && next.count !== null && next.count <= done ? { ...next, count: done + 1 } : next;
}

/** 換頻率（兩殼「頻率」那排的 onChange）：間隔夾進新頻率的上限（30 天換成每月＝12 個月）；每週／每月預帶起算日的星期／號數，一選就是一條完整規則 */
export function pickFreq(d: RepeatDraft, freq: RepeatDraft["freq"]): RepeatDraft {
  return fillFixed({ ...d, freq, interval: Math.min(d.interval, intervalMax(freq)) });
}

/** 本班日期能挑的範圍（同 runMoveBlock 的限制，兩殼的日期元件先擋）：今天起、不早於起算日、不晚於結束日 */
export function runDateBounds(rule: RepeatRule | null, today: string): { min: string; max?: string } {
  return { min: rule && rule.start > today ? rule.start : today, max: rule?.until ?? undefined };
}

/** 日期 key 的星期（getDay 索引）；只用本地 new Date(y,m-1,d)，不經 Date.parse（④ 的坑） */
export function weekdayOfKey(key: string): number {
  const [y, m, d] = key.split("-").map(Number);
  return y && m && d ? new Date(y, m - 1, d).getDay() : new Date().getDay();
}

/** 切進「固定排程」／換頻率時把缺的欄位預帶成一條完整規則：每週＝起算日那個星期、每月＝起算日的號數 */
export function fillFixed(d: RepeatDraft): RepeatDraft {
  if (d.freq === "weekly" && !d.byweekday.length) return { ...d, byweekday: [weekdayOfKey(d.start)] };
  if (d.freq === "monthly" && !d.monthday) return { ...d, monthday: Number(d.start.slice(8, 10)) || 1 };
  return d;
}

/** 換模式（「模式」那排的 onChange）：完成後間隔沒填過天數＝1、固定排程補齊 */
export function switchMode(d: RepeatDraft, mode: EditMode): RepeatDraft {
  if (mode === d.mode) return d;
  if (mode === "after") return { ...d, mode: "after", days: d.days ?? 1 };
  if (mode === "fixed") return fillFixed({ ...d, mode: "fixed" });
  return { ...d, mode };
}

/** 票種轉換：定期券＝切「固定排程」、乘車券＝「不重複」（檔頭二） */
export function switchFare(d: RepeatDraft, teiki: boolean): RepeatDraft {
  return switchMode(d, teiki ? (d.mode === "none" ? "fixed" : d.mode) : "none");
}

/** 最後一顆星期為什麼熄不掉（兩殼點了都吐這句；第三輪桌機補上——原本點了什麼都不發生） */
export const LAST_WEEKDAY_WHY = "每週至少要選一天";

/**
 * 星期 chip：點一下開／關；**最後一顆不給熄**（每週至少要有一天，熄了規則就不完整、寫不回去）——
 * 熄不掉時原樣回傳**同一個陣列**（呼叫端用 `===` 認出「沒變」，兩殼都吐 LAST_WEEKDAY_WHY）。
 */
export function toggleWeekday(days: number[], d: number): number[] {
  const on = days.includes(d);
  if (on && days.length === 1) return days;
  return on ? days.filter((x) => x !== d) : [...days, d].sort((a, b) => a - b);
}

/** 規則還缺什麼（完整時回 null） */
export function missingHint(d: RepeatDraft): string | null {
  if (d.mode === "none") return null;
  if (d.mode === "after") return d.days && d.days >= 1 ? endMissing(d) : "填一個天數";
  if (d.freq === "weekly") return d.byweekday.length ? endMissing(d) : "選一個星期";
  if (d.freq === "monthly") return d.monthday ? endMissing(d) : "填一個日子";
  return endMissing(d);
}

/**
 * 「重複」段標題右邊那句：完整＝describeRule＋結束條件（「每週一・三 · 到 12/31」「· 還剩 3 班」，done＝已做幾次，給了才算得出還剩）；
 * 不完整而庫裡還有舊規則＝「仍照『…』發車——…後生效」（規則不完整時不送，票仍照庫裡那條發車——把這個真相說出口）；
 * 不重複＝「不重複」（桌機段頭不印，手機段頭收合時要有字）。
 */
export function repeatAside(d: RepeatDraft, savedRuleJson: string | null | undefined, done?: number): string {
  const rule = buildRule(d);
  if (rule) {
    const end = describeEnd(rule, done);
    return end ? `${describeRule(rule)} · ${end}` : describeRule(rule);
  }
  const hint = missingHint(d);
  const saved = parseRule(savedRuleJson);
  if (hint && saved) return `仍照「${describeRule(saved)}」發車——${hint}後生效`;
  return hint ?? "不重複";
}

/** 日期 key → 「10/12（週一）」（検印段頭的本班日、手機詳情頁的日期列）；只用本地 new Date(y,m-1,d) */
export function mdwText(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  if (!y || !m || !d) return key;
  return `${m}/${d}（週${WEEKDAY_LABEL[new Date(y, m - 1, d).getDay()]}）`;
}

/* ───────────── 三、現況／検印 ───────────── */

export const STATUS_OPTIONS: readonly { value: NodeStatus; label: string }[] = [
  { value: "todo", label: "未開始" },
  { value: "doing", label: "進行中" },
  { value: "done", label: "已完成" },
  { value: "paused", label: "途中下車" },
];

/** v1.31 D-1.31-4：推進狀態（未開始｜進行中）與結案印記（蓋済｜途中下車）語義分區 */
export type ProgressStatus = "todo" | "doing";
export type SettledSeal = "done" | "paused";

export const PROGRESS_OPTIONS: readonly { value: ProgressStatus; label: string }[] = [
  { value: "todo", label: "未開始" },
  { value: "doing", label: "進行中" },
];

export interface SettlementView {
  /** 推進狀態分段鈕目前值：結案中（done／paused）時為 null（兩段皆不亮，點任一段可直接復原為該推進狀態） */
  progressValue: ProgressStatus | null;
  /** 目前蓋上的結案印記：done＝蓋済、paused＝途中下車、null＝未結案 */
  settled: SettledSeal | null;
  /** 能否在「結案印記」蓋済：活著的定期券單班完成蓋在「検印」欄，不從結案印記退役 */
  canStampDone: boolean;
  /** 無法在「結案印記」蓋済時的提示句 */
  doneDisabledWhy: string | null;
  /** 定期券跑完但一枚済都沒有（最後一班運休收尾）：status='done' 且 completed_at 為 null */
  noSeal: boolean;
  /** 結案印記下方的現況說明句 */
  sealNote: string | null;
  /** 退役定期券的指路句 */
  retiredNote: string | null;
}

export function settlementViewOf(
  node: Pick<NodeRow, "repeat_rule" | "status" | "completed_at">,
): SettlementView {
  const { teiki, retired } = teikiState(node);
  const progressValue: ProgressStatus | null =
    node.status === "todo" || node.status === "doing" ? node.status : null;
  const settled: SettledSeal | null =
    node.status === "done" ? "done" : node.status === "paused" ? "paused" : null;
  const noSeal = retired && node.completed_at === null;
  const doneDisabledWhy = teiki ? "定期券：單班完成請在下方「検印」欄蓋済" : null;
  const sealNote =
    settled === "paused"
      ? "已蓋途中下車印記・暫停推進（不計入誤點與待辦）"
      : settled === "done"
        ? noSeal
          ? "已跑完（最後一班運休）"
          : "已蓋済結案"
        : doneDisabledWhy;
  const retiredNote = retired ? "定期券跑完或已停用——解除結案並放寬結束條件就會重新排班" : null;
  return {
    progressValue,
    settled,
    canStampDone: !teiki,
    doneDisabledWhy,
    noSeal,
    sealNote,
    retiredNote,
  };
}

export const PRIORITY_OPTIONS: readonly { value: Priority; label: string }[] = [
  { value: "low", label: "低" },
  { value: "mid", label: "中" },
  { value: "high", label: "高" },
];

/* ───────────── 時段組的長度（D-主-129；視覺規範 §2.5 長度選擇一套） ───────────── */

/** 長度分段鈕（分）：側板、手機詳情頁、手機時刻 sheet 同一組；旁邊另一顆「自訂…」 */
export const LEN_PRESETS: readonly number[] = [15, 30, 60, 90, 120];
/** 「自訂…」最多幾分（10 小時；手機時刻 sheet 原本的上限） */
export const LEN_MAX = 600;

/** 長度字（§2.5：單位「分」，≥60 寫成 1h30）——自訂鈕上的字、手機的「預計」小字 */
export function lenText(min: number): string {
  if (min < 60) return `${min} 分`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}h${m < 10 ? `0${m}` : m}` : `${h}h`;
}

/** 「自訂…」／智慧時長輸入 → 分鐘數：支援純分、2.5h、1h10、1:30、全形字；空白＝清掉（null）；看不懂或 ≤0＝undefined；超過上限夾回 */
export function parseLenInput(raw: string, maxMin = LEN_MAX): number | null | undefined {
  return parseDurationInput(raw, { maxMin });
}

/**
 * 定期券的三態（M3 ④）：teiki＝活著的定期券（済蓋在班次上）；retired＝掛著規則但 status='done'（退役；
 * 走一般那一套，取消済＝解除退役重新排班——否則検印讀不到班次、側板變死區，M3 ④ 評審 should-5）。
 */
export function teikiState(node: Pick<NodeRow, "repeat_rule" | "status">): { teiki: boolean; retired: boolean } {
  const ruled = parseRule(node.repeat_rule) !== null;
  return { teiki: ruled && node.status !== "done", retired: ruled && node.status === "done" };
}

/** 現況可選的格：活著的定期券不給「已完成」（＝退役，v1 不從這裡做；済要蓋在検印的那一班上），並附一句指路 */
export function statusChoices(node: Pick<NodeRow, "repeat_rule" | "status">): {
  options: readonly { value: NodeStatus; label: string }[];
  note: string | null;
} {
  const { teiki } = teikiState(node);
  return teiki
    ? { options: STATUS_OPTIONS.filter((o) => o.value !== "done"), note: "定期券：在検印欄蓋班次" }
    : { options: STATUS_OPTIONS, note: null };
}

export interface StampView {
  /** teiki＝本班済／運休＋本班時刻；plain＝車票的済章；none＝不畫検印（列車／車廂用現況） */
  mode: "teiki" | "plain" | "none";
  done: boolean;
  suspended: boolean;
  /** 本班日（teiki 才有意義）＝班次 due_on ＞ scheduled_on——交代完的票 scheduled_on 已指向下一班，直接印會說謊 */
  railDate: string | null;
  /** 章旁那句 */
  meta: string;
  /** 章這顆鈕做什麼（讀屏名稱） */
  action: string;
  /** 退役定期券的指路句；不是退役＝null */
  retiredNote: string | null;
}

/** 検印區怎麼畫：車票＝済章、定期券（任何種類）＝本班済／運休、列車／車廂＝只有定期券才有検印、退役的印一句指路 */
export function stampViewOf(
  node: Pick<NodeRow, "kind" | "repeat_rule" | "status" | "scheduled_on" | "completed_at">,
  occ: CurrentOccurrence | undefined,
): StampView {
  const { teiki, retired } = teikiState(node);
  const ticket = node.kind === "ticket";
  if (teiki) {
    const done = occ?.status === "done";
    const suspended = occ?.status === "skipped";
    return {
      mode: "teiki",
      done,
      suspended,
      railDate: occ?.due_on ?? node.scheduled_on,
      meta: done ? "本班已済" : suspended ? "本班運休" : "點一下蓋本班",
      action: suspended ? "取消本班運休" : done ? "取消本班済章" : "蓋本班済章",
      retiredNote: null,
    };
  }
  // 跑完但一枚済都沒有（最後一班運休收尾）：completed_at 是 NULL，不畫済；點了照樣回到運行（D-主-293）
  const noSeal = retired && node.completed_at === null;
  const done = node.status === "done" && !noSeal;
  return {
    mode: ticket ? "plain" : "none",
    done,
    suspended: false,
    railDate: null,
    meta: noSeal ? "已跑完，最後一班運休" : done ? "已完成" : "點一下蓋章",
    action: noSeal ? "取消運休，回到運行" : done ? "取消完成" : "蓋章完成",
    retiredNote: retired ? (ticket ? "定期券跑完或已停用——取消済章、放寬結束條件就會重新排班" : "定期券跑完或已停用——更改狀態、放寬結束條件就會重新排班") : null,
  };
}

/* ───────────── 四、子孫數 ───────────── */

/**
 * 子孫數（未完成的或全部，看呼叫端給哪個 treeCount）——nodeFlows.openKidsOf（改已完成）的判準
 * （手機殼班第三輪，D-主-83）：
 *   - 車票、車站不能有子項＝0。
 *   - 已載入的路線樹有這張＝`treeCount`（呼叫端用樹算到底；不在樹裡傳 null）。
 *   - 不在樹裡只剩今日切片的 child_total——那是**直屬**數（SQL 只數 parent_id＝自己），而列車、車廂底下都可能再套一層
 *     （allowedChildKinds("car")＝車廂＋車票），直屬數不能冒充子孫數 ⇒ 有子項＝null（不知道，呼叫端一律先問）；切片說沒有＝0。
 *   - 切片也沒有這張＝null。
 */
export function kidCountOf(
  kind: NodeKind,
  treeCount: number | null,
  slice: { child_total: number } | undefined,
): number | null {
  if (!canHaveChildren(kind)) return 0;
  if (treeCount !== null) return treeCount;
  if (!slice) return null;
  return slice.child_total > 0 ? null : 0;
}

/* ───────────── 五、v1.36 / v1.40 詳情面板：票種模型選單、上方合一検印與排程觸發器（D-1.40-1 / D-1.40-2） ───────────── */

/** 詳情面板「票種」欄可切換的三種模式：一般單次／定期券／預留席 */
export type FareMode = "plain" | "teiki" | "seat";

/** 依節點現況與重複草稿判定目前票種模式（定期券優先於預留席，與 fareClass 口徑一致） */
export function fareModeOf(
  node: Pick<NodeRow, "repeat_rule" | "is_placeholder">,
  draftMode?: EditMode,
): FareMode {
  const isTeiki = draftMode !== undefined ? draftMode !== "none" : parseRule(node.repeat_rule) !== null;
  if (isTeiki) return "teiki";
  if (node.is_placeholder) return "seat";
  return "plain";
}

export interface FareOptionMeta {
  mode: FareMode;
  label: string;
  /** 票種欄位膠囊上的簡短副字 */
  shortSub: string;
  /** 展開模型選擇器選單（PopMenu / MSheet）內的完整說明 */
  menuHint: string;
}

/** 票種模型選擇器三選項（桌機 PopMenu 與手機 MSheet 共用同一份文案契約，D-1.40-1） */
export function fareOptionsOf(plainLabel: string): readonly FareOptionMeta[] {
  return [
    { mode: "plain", label: plainLabel, shortSub: "一般單次待辦", menuHint: "一般單次待辦" },
    { mode: "teiki", label: "定期券", shortSub: "自動重複排班", menuHint: "依重複規則自動排班" },
    { mode: "seat", label: "預留席", shortSub: "虛線空位待入座", menuHint: "虛線空位，可讓其他待辦入座" },
  ];
}

export interface UnifiedStampView {
  /** 介面是否處於定期券模式（含剛切換草稿尚未落庫的瞬間） */
  isTeiki: boolean;
  /** 資料庫已有合法重複規則且整張尚未 done 退役 */
  teikiLive: boolean;
  /** 資料庫有重複規則但整張已 done 退役 */
  retired: boolean;
  /** 是否蓋上途中下車（一般票＝暫封退出待辦；定期券＝停開整張定期券） */
  paused: boolean;
  /** 左側圓形印鑑格是否呈現朱印「済」 */
  stamped: boolean;
  /** 左側圓形印鑑格是否停用（例如已途中下車，或定期券草稿尚未生效） */
  stampDisabled: boolean;
  /** 圓形印鑑格讀屏名稱 */
  stampAria: string;
  /** 圓形印鑑格懸停說明（含停用原因） */
  stampTitle: string;
  /** 是否顯示「本班運休」按鈕（D-1.40-1 鐵律：僅定期券為 true，一般單次車票嚴禁出現運休） */
  showRunSuspend: boolean;
  /** 本班是否已運休 */
  runSuspended: boolean;
  /** 本班運休鈕是否停用 */
  runSuspendDisabled: boolean;
  /** 定期券當前班次日期（僅活著的定期券有值） */
  railDate: string | null;
  /** 検印列下方的精簡狀態說明（無特殊狀態時為 null，保持清爽） */
  statusNote: string | null;
  /** 退役定期券的恢復指路說明 */
  retiredNote: string | null;
}

/**
 * D-1.40-1 上方合一「検印」欄位狀態計算（桌機側板與手機詳情頁 100% 共用）：
 * - 一般單次任務（!isTeiki）：圓形印鑑格 ◯ 検印(済) ＋［途中下車］，絕不出現運休。
 * - 定期券（isTeiki）：圓形印鑑格 ◯ 本班検印(済) ＋［本班運休］＋［途中下車（停開整張）］。
 */
export function unifiedStampViewOf(
  node: Pick<NodeRow, "repeat_rule" | "is_placeholder" | "status" | "scheduled_on" | "completed_at">,
  occ: CurrentOccurrence | undefined,
  draftMode?: EditMode,
): UnifiedStampView {
  const mode = fareModeOf(node, draftMode);
  const isTeiki = mode === "teiki";
  const { teiki: teikiLive, retired } = teikiState(node);
  const paused = node.status === "paused";

  if (isTeiki) {
    const runDone = teikiLive && !paused && occ?.status === "done";
    const runSuspended = teikiLive && !paused && occ?.status === "skipped";
    const noSeal = retired && node.completed_at === null;
    const stamped = retired ? !noSeal : runDone;
    const pendingRule = !teikiLive && !retired;
    const stampDisabled = paused || pendingRule;

    const stampAria = paused
      ? "整張定期券已途中下車，請先解除途中下車"
      : retired
        ? "解除定期券結案，恢復排班"
        : runSuspended
          ? "取消本班運休"
          : runDone
            ? "取消本班済章"
            : "蓋本班済章";

    const stampTitle = paused
      ? "整張定期券已途中下車停開，請先點右側「途中下車 ✓」恢復排班"
      : pendingRule
        ? "重複規則儲存中或尚未填寫完整"
        : retired
          ? "點一下解除結案，重新啟用定期排班"
          : runSuspended
            ? "本班運休中——點一下先取消本班運休"
            : runDone
              ? "再按一次取消本班済章"
              : "蓋章：本班完成";

    const statusNote = paused
      ? "整張定期券已途中下車（暫停排班・退出待辦）"
      : retired
        ? noSeal
          ? "整張已跑完（最後一班運休）"
          : "整張定期券已跑完結案"
        : runSuspended
          ? "本班已運休"
          : runDone
            ? "本班已済"
            : null;

    return {
      isTeiki: true,
      teikiLive,
      retired,
      paused,
      stamped,
      stampDisabled,
      stampAria,
      stampTitle,
      showRunSuspend: true,
      runSuspended,
      runSuspendDisabled: !teikiLive || paused,
      railDate: teikiLive ? (occ?.due_on ?? node.scheduled_on) : null,
      statusNote,
      retiredNote: retired ? "定期券跑完或已停用——點圓章並放寬結束條件即可重新排班" : null,
    };
  }

  const stamped = node.status === "done";
  const stampDisabled = paused;
  const stampAria = paused ? "已途中下車，請先解除途中下車" : stamped ? "取消蓋済" : "蓋章完成";
  const stampTitle = paused
    ? "已蓋途中下車印記，請先點右側「途中下車 ✓」恢復待辦再蓋済"
    : stamped
      ? "再按一次取消蓋済"
      : "蓋済結案（完成）";
  const statusNote = paused ? "已途中下車（暫封・退出誤點與待辦）" : stamped ? "已済" : null;

  return {
    isTeiki: false,
    teikiLive: false,
    retired: false,
    paused,
    stamped,
    stampDisabled,
    stampAria,
    stampTitle,
    showRunSuspend: false,
    runSuspended: false,
    runSuspendDisabled: true,
    railDate: null,
    statusNote,
    retiredNote: null,
  };
}

export interface TimeTriggerSummary {
  hasTime: boolean;
  text: string;
}

/**
 * D-1.40-2「乘車日時」與定期券「每班時刻」按鈕文案：
 * - 有開始＋預計時長：`14:00–15:30`（附 prefix 時為 `每班 08:00–08:30`）
 * - 只有開始：`14:00 発`（附 prefix 時為 `每班 08:00 発`）
 * - 未排時刻：`排時刻`（附 prefix 時為 `排每班時刻`）
 */
export function formatTimeTrigger(input: {
  start: string | null;
  estimateMin: number | null;
  prefix?: string;
}): TimeTriggerSummary {
  const start = input.start;
  const est = input.estimateMin !== null && input.estimateMin > 0 ? input.estimateMin : null;
  const pre = input.prefix ? `${input.prefix} ` : "";
  if (start) {
    const end = est !== null ? arrivalClock(start, est) : null;
    return {
      hasTime: true,
      text: `${pre}${end ? `${start}–${end}` : `${start} 発`}`,
    };
  }
  return {
    hasTime: false,
    text: input.prefix ? `排${input.prefix}時刻` : "排時刻",
  };
}

/** 緊湊時長字樣（例：90 → "1h30m"、60 → "1h"、30 → "30m"） */
export function formatCompactDuration(min: number): string {
  const m = Math.round(min);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem ? `${h}h${rem}m` : `${h}h`;
}

export interface ScheduleSummary {
  hasValue: boolean;
  text: string;
}

/**
 * 單行「時段與預估」膠囊摘要文案（相容保留）：
 */
export function formatScheduleSummary(input: {
  start: string | null;
  estimateMin: number | null;
  lockedDate?: boolean;
}): ScheduleSummary {
  const start = input.start;
  const est = input.estimateMin !== null && input.estimateMin > 0 ? input.estimateMin : null;
  const pre = input.lockedDate ? "每班 " : "";

  if (start && est !== null) {
    const end = arrivalClock(start, est);
    const span = end ? `${start}–${end}` : `${start} 発`;
    return { hasValue: true, text: `${pre}${span} · ${formatCompactDuration(est)}` };
  }
  if (start) {
    return { hasValue: true, text: `${pre}${start} 発` };
  }
  if (est !== null) {
    return { hasValue: true, text: `預估 ${formatCompactDuration(est)}` };
  }
  return { hasValue: false, text: "＋ 排時段／預估長度" };
}

export interface ParentProgressView {
  carsWord: "車票" | "子項";
  doneCount: number;
  total: number;
  percent: number;
}

/**
 * D-1.47-3（2A-3）：有子項的列車／車廂才顯示自動彙總的子項完成度（`d/t · X%`）；
 * 無子項任務（`total <= 0`）與非容器節點一律回 `null`（不顯示手動 0–100% 進度輸入）。
 */
export function parentProgressViewOf(
  kind: NodeKind,
  total: number,
  doneCount: number,
  allDirectTickets: boolean,
): ParentProgressView | null {
  if (!canHaveChildren(kind) || (kind !== "train" && kind !== "car") || total <= 0) {
    return null;
  }
  const clampedDone = Math.max(0, Math.min(total, doneCount));
  return {
    carsWord: allDirectTickets ? "車票" : "子項",
    doneCount: clampedDone,
    total,
    percent: Math.round((clampedDone / total) * 100),
  };
}
