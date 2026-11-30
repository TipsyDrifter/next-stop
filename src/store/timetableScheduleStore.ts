/**
 * timetableScheduleStore——時刻表線④「日程」的資料與排時刻（④ 契約 §3.2、0-4、0-5、0-6；甲席）。
 *
 * **讀**：日程頁開著（`attach()` 之後）才載；天＝`timetableStore.dayKey`（跟軸共用）。
 *   `nodeRepo.listCalendar(d, d, { todayDateKey, dayStartHour })` → 主線純函式 `timeGridModel`（預定那一邊跟主線行程表時段視圖一把尺）。
 *   **不叫** `nodeStore.loadCalendar`（會換掉行程表與日曆共用的唯一切片）、**不叫** `syncRepeats`（那是寫入；nodeStore 自己會跑）。
 *   重算合併成一趟（dirty 迴圈）；重算期間舊結果留著、不閃空；算到一半天或日界線變了 ⇒ 這份作廢（下一趟已排好）。
 * **訂閱**（開著時）：`timetableStore.dayKey`／`todayKey`、`uiStore.dayStartHour`、`nodeStore.today`／`tree`／`calendar`
 *   （nodeStore 每次寫入成功都 `refresh()` ⇒ `loadToday` 一定換掉 `today`；選了路線時 `reloadRoute` 換掉 `tree`——④ 契約 §9-2 讀碼確認）。
 *   時刻表的 `rev` 不用訂：實績直接讀 `timetableStore.dayBlocks`（`useScheduleCompare`）。
 * **寫**（`placeAt`）：只走主線 nodeStore 既有入口（單發票 `updateNode({scheduled_time})`、定期券這一班 `setRunTime`／`clearRunTime`）；
 *   守門 → 拍撤回 → 執行 → 收據 toast＋「撤回」；失敗時 nodeStore 已 toast，這裡不再 toast（toast 只有一格）。同一時間只有一筆寫入在飛。
 * **誤點**（使用者改題 D-時-80）：今天的日程另從 `nodeStore.today.rows` 取誤點的單發票（`lateItemsOf`）塞進 `items`、
 *   今日切片不是今天（直接進日程、或今天換日）⇒ 先 `loadToday(今天)`（`ensureTodaySlice`；沙盒後修正 F1）；
 *   key 照 `${今天}-${id}`、依序記在 `lateKeys`（「還沒排」排在當天的票之後）；排上去＝`updateNode({ scheduled_on: 今天, scheduled_time })`
 *   一次呼叫（主線先改道 reschedule 再寫時刻），撤回＝改回原日＋原時刻。定期券的漏班只數（`lateRepeatCount`）。
 * **⑦ 車票第二段起**（D-時-162；C 席）：compute 另讀 `timetablePlanStore.slotsForDay(那天)`（沒載過先 `loadDays`）做成 `slots`
 *   （key `${date}-${nodeId}-seg-${planId}`；票不在 listCalendar 裡就 `getNode`，刪了＝不畫、蓋済＝段也済），跟第一段一起排 lane 成 `blocks`。
 *   對照：同一天有好幾段的票，連到它的塊用 `assignSpansToSegments` 分給各段；總結照舊只數 `items`（算張數）。
 *   寫入走 plan store（`moveSlot`／`addSegment`，同一把 `locked`、收據＋撤回）；`picked` 也可以是段的 key（換位置）或 `addSegKey(nodeId)`（再排一段）。
 */
import { useMemo } from "react";
import { create } from "zustand";
import { nodeRepo, type NodePatch } from "../data";
import type { NodeRow } from "../domain/node";
import { MIN, fmtDur, toSpan, type TimeBlockRow } from "../domain/timetable";
import {
  canScheduleDay,
  comparePlan,
  daySummary,
  lateItemsOf,
  planItemOf,
  planTimeWrite,
  planUndo,
  undoWritable,
  type DaySummary,
  type LinkedSpan,
  type PlanCompare,
  type PlanItem,
  type TimeWrite,
} from "../domain/timetableSchedule";
import { TIME_FORMAT_MSG } from "../domain/scheduledTime";
import { clockInstant, clockMinutes, clockRange, clockText, isClockInRange, todayKey, type ClockText } from "../lib/date";
import { timeGridModel, type TimeGridDay } from "../ui/schedule/timeGridModel";
import { adhocItemsOf, adhocKeyOf, schedBlocksOf, segmentSpansOf, slotItemsOf, type AdhocItem, type SchedBlock, type SlotItem } from "../ui/timetable/schedule/slotModel";
import { useNodeStore } from "./nodeStore";
import { TT_TEXT, blockIsLongRun, useTimetableStore } from "./timetableStore";
import { useTimetablePlanStore, type TimePlanRow } from "./timetablePlanStore";
import { useUiStore } from "./uiStore";
import { timetableRepo } from "../data/timetableRepository";

export type { DaySummary, LinkedSpan, PlanCompare, PlanItem, PlanState, TimeWrite } from "../domain/timetableSchedule";

export interface ScheduleHover {
  kind: "plan" | "block";
  /** plan＝預定項 key；block＝時間塊 id */
  id: string;
}

export type { AdhocItem, SchedBlock, SlotItem } from "../ui/timetable/schedule/slotModel";
export type ScheduleMode = "day" | "week";

/** ⑦ C 席：「再排一段」挑位置時 `picked` 放的記號（不是預定項的 key） */
const ADD_SEG = "addseg:";
export const addSegKey = (nodeId: string): string => ADD_SEG + nodeId;
export const addSegNode = (key: string | null): string | null => (key && key.startsWith(ADD_SEG) ? key.slice(ADD_SEG.length) : null);

/** 第三梯（討論 6）：「＋ 臨時班次」挑位置時 `picked` 放的記號 */
export const ADD_ADHOC_KEY = "addadhoc";
export const isAddAdhoc = (key: string | null): boolean => key === ADD_ADHOC_KEY;

export interface ScheduleState {
  /** 這份資料是哪一天（＝算的時候的 timetableStore.dayKey） */
  date: string;
  loading: boolean;
  error: string | null;
  /** timeGridModel 的那一天（blocks＝軸內有時刻、untimed＝沒時刻＋軸外）；還沒載過＝null */
  grid: TimeGridDay | null;
  /** key → 預定項（軸內、軸外、沒時刻都在；済／運休也在；今天另有誤點的單發票，`lateFrom` 不是 null） */
  items: Record<string, PlanItem>;
  /** 今天的誤點單發票的 key，依今日列的順序（「還沒排」排在當天的票之後；其他天空） */
  lateKeys: string[];
  /** listCalendar 的節點表（名稱、路線、預計）＋誤點單發票的節點（今日列） */
  nodes: Record<string, NodeRow>;
  /** 今天另有幾班定期券漏班、還沒交代（不進清單，只出一行灰字；只有 date＝今天；其他天 0） */
  lateRepeatCount: number;
  /** ⑦：key → 車票的第二段起（這一天；票刪掉的不在，D-時-162） */
  slots: Record<string, SlotItem>;
  /** 第三梯（討論 6）：key → 臨時班次／主題預留時段（這一天） */
  adhocs: Record<string, AdhocItem>;
  /** 臨時班次綁定支線時，該支線底下所有節點 id（向上匯總對照實績用） */
  adhocSubtrees: Record<string, string[]>;
  /** ⑦：預定欄要畫的卡（第一段＋第二段起＋臨時班次，同一套 lane），依開始 */
  blocks: SchedBlock[];
  /** 第三梯（討論 6）：日程模式（day＝單日預定 vs 實績；week＝週時段／手機三日時段） */
  scheduleMode: ScheduleMode;
  /** 點選排時刻：選中的還沒排項（key）；⑦ 起也可以是第二段起的卡（slots 的 key＝換位置）、`addSegKey(nodeId)`（再排一段）或 `ADD_ADHOC_KEY`（＋臨時班次） */
  picked: string | null;
  hover: ScheduleHover | null;
  /** 有一筆排時刻的寫入正在飛（重入鎖；UI 可以據此把拖曳／按鈕暫時停用） */
  busy: boolean;

  /** 重算一次（開著時訂閱會自己叫；回傳的 promise 在這一輪〔含合併進來的重算〕算完時 resolve） */
  load(): Promise<void>;
  /** 日程頁掛上時叫；回傳的函式在離開時叫（停止自動重算、清掉 picked／hover） */
  attach(): () => void;
  setScheduleMode(mode: ScheduleMode): void;
  pick(key: string | null): void;
  setHover(h: ScheduleHover | null): void;
  /** 排、改、清都走這支（time null＝清除）：守門、收據 toast、撤回。回 true＝寫成功（或時刻沒變、不必寫） */
  placeAt(key: string, time: ClockText | null): Promise<boolean>;
  /** 操作 10（D-FB-3）：從日程面板直接修改預定車票的預計時長（或由結束時刻反推），寫回 nodes.estimate_min 並附撤回 toast */
  setEstimate(key: string, estimateMin: number | null): Promise<boolean>;
  /** ⑦：第二段起換位置（time＝新的開始；長度不變）：收據＋撤回 */
  moveSlot(key: string, time: ClockText): Promise<boolean>;
  /** ⑦：再排一段（挑位置放下；長度＝預計，沒填 60 分）：收據＋撤回 */
  addSegment(nodeId: string, time: ClockText): Promise<boolean>;
  /** 第三梯（討論 6）：臨時班次換位置（time＝新的開始；長度不變）：收據＋撤回 */
  moveAdhoc(key: string, time: ClockText): Promise<boolean>;
  /** 第三梯（討論 6）：在指定時刻新增一班臨時班次（預設 60 分），並可自動打開編輯面板 */
  addAdhocAt(
    time: ClockText,
    opts?: {
      date?: string;
      end?: ClockText;
      label?: string | null;
      categoryId?: string | null;
      routeId?: string | null;
      nodeId?: string | null;
      openAfter?: boolean;
    },
  ): Promise<AdhocItem | null>;
  /** 第三梯（討論 6）：將臨時班次一鍵轉為正式車票，並刪除原臨時預留 */
  convertAdhocToTicket(key: string): Promise<NodeRow | null>;
  /** 第三梯（討論 6）：從臨時班次一鍵発車（帶入綁定的路線／支線與分類） */
  departFromAdhoc(key: string): Promise<void>;
  /** 定期券「改回每班時刻」（＝clearRun 這一班的覆寫）：同一把鎖、收據＋撤回、寫完重載。不是覆寫過的定期券 ⇒ false */
  revertRun(key: string): Promise<boolean>;
}

/* ───────── 模組層狀態 ───────── */

let attachCount = 0;
let running: Promise<void> | null = null;
let dirty = false;
/** compute 開跑幾次了（attach 等今日切片時用：載完那一刻若訂閱已經排過一趟，就不再補） */
let computeSeq = 0;
/** 正在補載的今日切片（同一天只叫一次 loadToday；StrictMode 雙掛載、todayKey 與日界線兩支訂閱同時到都只載一趟） */
let todayLoad: { key: string; p: Promise<void> } | null = null;
/** 正在飛的那一筆寫入（重入鎖；null＝沒有） */
let writing: Promise<boolean> | null = null;

const dayStart = (): number => useUiStore.getState().dayStartHour;

const toast = (message: string, actionLabel?: string, onAction?: () => void): void =>
  useUiStore.getState().showToast(actionLabel ? { message, actionLabel, onAction } : { message });

/** 今天的誤點（從 nodeStore.today 取；不是今天、或今日切片不是今天 ⇒ 空） */
function lateOf(date: string, today: string): { items: PlanItem[]; repeatCount: number; rows: Record<string, NodeRow> } {
  const none = { items: [], repeatCount: 0, rows: {} };
  if (date !== today) return none;
  const t = useNodeStore.getState().today;
  if (t.dateKey !== today) return none;
  const late = lateItemsOf(t.rows, today);
  const rows: Record<string, NodeRow> = {};
  for (const it of late.items) {
    const r = t.byId[it.nodeId];
    if (r) rows[it.nodeId] = r;
  }
  return { ...late, rows };
}

/**
 * 誤點那一行要今日切片是今天（沙盒後修正 F1）：`nodeStore.today` 停在前一天 ⇒ `lateOf` 回空、誤點清單是空的。
 * attach、今天換日（`todayKey` 變了＝開著跨過日界線或改了日界線）、日界線變了都叫；切片已是今天 ⇒ null。
 * 載完 `nodeStore.today` 換參照 ⇒ 下面的訂閱會重算（不用自己再排）。
 */
function ensureTodaySlice(): Promise<void> | null {
  const today = todayKey(dayStart(), new Date());
  const ns = useNodeStore.getState();
  if (ns.today.dateKey === today) return null;
  if (todayLoad?.key === today) return todayLoad.p;
  const p: Promise<void> = ns.loadToday(today).finally(() => {
    if (todayLoad?.p === p) todayLoad = null;
  });
  todayLoad = { key: today, p };
  return p;
}

/* ───────── ⑦ C 席：車票的第二段起 ───────── */

/** compute 自己在載 time_plans（訂閱看到 rowsByDay 換了不必再排一趟：compute 載完就讀最新的） */
let selfPlanLoad = 0;

/** 訂閱用：這一天的車票段與臨時班次有沒有變（作息段的寫入不必重抓 listCalendar） */
function slotSig(rows: readonly TimePlanRow[] | undefined): string {
  if (!rows) return "";
  return rows
    .filter((r) => r.node_id !== null || r.kind === "adhoc")
    .map((r) => `${r.id}|${r.updated_at}|${r.deleted_at ?? ""}|${r.start_hm}|${r.end_hm}|${r.kind ?? ""}|${r.label ?? ""}|${r.category_id ?? ""}|${r.route_id ?? ""}|${r.node_id ?? ""}`)
    .join(",");
}

async function compute(): Promise<void> {
  computeSeq++;
  const date = useTimetableStore.getState().dayKey;
  const h = dayStart();
  const today = todayKey(h, new Date());
  useTimetableScheduleStore.setState({ loading: true });
  try {
    const data = await nodeRepo.listCalendar(date, date, { todayDateKey: today, dayStartHour: h });
    // 算的期間天或日界線換了 ⇒ 這份作廢（訂閱已經把 dirty 打上，下一趟會重抓）
    if (useTimetableStore.getState().dayKey !== date || dayStart() !== h) {
      dirty = true;
      return;
    }
    const gridEntries = data.entries.filter((e) => !(e.slot_plan_id && e.time !== null));
    const grid = timeGridModel({ days: [date], entries: gridEntries, dues: data.dues, nodes: data.nodes, dayStartHour: h })[0] ?? null;
    const items: Record<string, PlanItem> = {};
    for (const e of gridEntries) {
      if (e.date !== date) continue;
      const it = planItemOf(e, data.nodes[e.node_id]);
      items[it.key] = it;
    }
    // 誤點的單發票接在後面；同一張已經在這一天的 listCalendar 裡（剛排上來、今日切片還沒換）⇒ 以 listCalendar 為準
    const late = lateOf(date, today);
    const lateKeys: string[] = [];
    for (const it of late.items) {
      if (items[it.key]) continue;
      items[it.key] = it;
      lateKeys.push(it.key);
    }
    // ⑦：第二段起（time_plans）——那一天沒載過就先載（作息帶也用同一份）；票不在這一天的 listCalendar ⇒ 另查節點（刪了＝不畫）
    const nodes: Record<string, NodeRow> = { ...late.rows, ...data.nodes };
    if (!(date in useTimetablePlanStore.getState().rowsByDay)) {
      selfPlanLoad++;
      try {
        await useTimetablePlanStore.getState().loadDays(date, date);
      } finally {
        selfPlanLoad--;
      }
    }
    const slotRows = useTimetablePlanStore.getState().slotsForDay(date);
    const adhocRows = useTimetablePlanStore.getState().adhocsForDay(date);
    const extraNodeIds = new Set<string>();
    for (const r of slotRows) if (r.node_id) extraNodeIds.add(r.node_id);
    for (const r of adhocRows) {
      if (r.node_id) extraNodeIds.add(r.node_id);
      if (r.route_id) extraNodeIds.add(r.route_id);
    }
    for (const id of extraNodeIds) {
      if (nodes[id]) continue;
      const n = await nodeRepo.getNode(id).catch(() => null);
      if (n && n.deleted_at === null) nodes[id] = n;
    }
    const adhocSubtrees: Record<string, string[]> = {};
    for (const r of adhocRows) {
      if (!r.node_id || adhocSubtrees[r.node_id]) continue;
      const n = nodes[r.node_id];
      if (!n) continue;
      try {
        const sub = await useTimetableStore.getState().subtreeNodes(n);
        adhocSubtrees[r.node_id] = sub.map((x) => x.id);
      } catch {
        adhocSubtrees[r.node_id] = [r.node_id];
      }
    }
    if (useTimetableStore.getState().dayKey !== date || dayStart() !== h) {
      dirty = true;
      return;
    }
    const slots = slotItemsOf(date, slotRows, nodes, items);
    const adhocs = adhocItemsOf(date, adhocRows);
    const cur = useTimetableScheduleStore.getState();
    useTimetableScheduleStore.setState({
      date,
      grid,
      items,
      slots,
      adhocs,
      adhocSubtrees,
      blocks: schedBlocksOf(grid, slots, h, adhocs),
      lateKeys,
      nodes,
      lateRepeatCount: late.repeatCount,
      // 換了天或那一項不在了 ⇒ 選取／滑過清掉
      picked:
        cur.picked !== null &&
        (items[cur.picked] || slots[cur.picked] || adhocs[cur.picked] || addSegNode(cur.picked) !== null || isAddAdhoc(cur.picked)) &&
        cur.date === date
          ? cur.picked
          : null,
      hover: cur.date === date ? cur.hover : null,
      loading: false,
      error: null,
    });
  } catch (e) {
    useTimetableScheduleStore.setState({ loading: false, error: e instanceof Error ? e.message : String(e) });
  }
}

/** 排一趟：正在算 ⇒ 標記「算完再來一趟」並回同一個 promise */
function run(): Promise<void> {
  if (running) {
    dirty = true;
    return running;
  }
  running = (async () => {
    try {
      do {
        dirty = false;
        await compute();
      } while (dirty && attachCount > 0);
    } finally {
      running = null;
      if (attachCount === 0) useTimetableScheduleStore.setState({ loading: false });
    }
  })();
  return running;
}

/**
 * 上游變了：開著 ⇒ 排一趟；關著但還有一趟在算 ⇒ 標 dirty（那一趟的輸入可能已經舊了；
 * 馬上又掛上時迴圈會再算一趟——attach 看到有一趟在算就不另排，靠的是這個）
 */
function reloadIfOpen(): void {
  if (attachCount > 0) void run();
  else if (running) dirty = true;
}

/**
 * 執行器（§3.2）：寫入規劃 → nodeStore 既有入口。成功時 nodeStore 會自己 refresh（today 換掉 ⇒ 訂閱重載）。
 * 失敗時 nodeStore 已 toast，回 false。
 */
export async function runTimeWrite(w: TimeWrite): Promise<boolean> {
  const ns = useNodeStore.getState();
  let r: { ok: boolean };
  // 誤點項／期間自由券：執行日＋訖日＋時刻（＋撤回時的 carried_from）一次呼叫（updateNode 先改道 reschedule、再把其餘欄位當一般欄位寫）
  if (w.op === "setTime") {
    const patch: NodePatch = { scheduled_time: w.time };
    if (w.scheduledOn !== undefined) patch.scheduled_on = w.scheduledOn;
    if (w.scheduledEnd !== undefined) patch.scheduled_end = w.scheduledEnd;
    if (w.carriedFrom !== undefined) patch.carried_from = w.carriedFrom;
    r = await ns.updateNode(w.id, patch);
  } else if (w.op === "setRun") r = await ns.setRunTime(w.id, w.date, w.time);
  else r = await ns.clearRunTime(w.id, w.date);
  return r.ok;
}

/**
 * 一筆寫入（含撤回）都包在鎖裡；寫完不論成敗都重抓一次（nodeStore 沒換參照時的保險；合併進 dirty 迴圈）。
 * 有一筆在飛：一般寫入直接回 false（拖、按鈕在 busy 時本來就停用）；`wait`（撤回）⇒ 排在後面、等前一筆寫完再跑，
 * 不默默吃掉（toast 的撤回按下去 toast 就收了，吃掉＝使用者以為撤回了）。
 */
function locked(fn: () => Promise<boolean>, wait = false): Promise<boolean> {
  if (writing) {
    if (!wait) return Promise.resolve(false);
    const again = (): Promise<boolean> => locked(fn, true);
    return writing.then(again, again);
  }
  useTimetableScheduleStore.setState({ busy: true });
  const p = (async () => {
    try {
      return await fn();
    } finally {
      writing = null;
      useTimetableScheduleStore.setState({ busy: false });
      reloadIfOpen();
    }
  })();
  writing = p;
  return p;
}

/**
 * 寫一筆時刻＋收據 toast＋「撤回」（placeAt 與面板的「改回」共用；撤回再走一次執行器、不再出撤回，失敗 nodeStore 會 toast）。
 * 撤回寫不回去（舊時刻在現在的日界線外＝軸外的票）⇒ 收據補一句、不出撤回（`undoWritable`）。
 * `after`＝寫成功、出收據之前要做的事（例如清掉 picked）。
 */
export function runScheduleWrite(w: TimeWrite, undo: TimeWrite, msg: string, after?: () => void): Promise<boolean> {
  return locked(async () => {
    const ok = await runTimeWrite(w);
    if (!ok) return false; // nodeStore 已 toast
    after?.();
    if (undoWritable(undo, dayStart())) toast(msg, TT_TEXT.undo, () => void locked(() => runTimeWrite(undo), true));
    else toast(msg + TT_TEXT.schedNoUndo(undo.op === "clearRun" ? "" : (undo.time ?? "")));
    return true;
  });
}

/* ───────── store ───────── */

const KEY_SCHEDULE_MODE = "ns.timetable.schedule_mode";

function readScheduleMode(): ScheduleMode {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(KEY_SCHEDULE_MODE) === "week" ? "week" : "day";
  } catch {
    return "day";
  }
}

export const useTimetableScheduleStore = create<ScheduleState>((set, get) => ({
  date: useTimetableStore.getState().dayKey,
  loading: false,
  error: null,
  grid: null,
  items: {},
  lateKeys: [],
  nodes: {},
  lateRepeatCount: 0,
  slots: {},
  adhocs: {},
  adhocSubtrees: {},
  blocks: [],
  scheduleMode: readScheduleMode(),
  picked: null,
  hover: null,
  busy: false,

  load() {
    return run();
  },

  attach() {
    attachCount++;
    // 誤點那一行要今日切片：直接進日程頁、沒去過今日頁 ⇒ 先載今日切片再算（同 TodayTickets 的做法）。
    // 不跟 listCalendar 並行：並行的話切片載完、today 換參照，訂閱又排一趟 ⇒ 進一次頁 listCalendar 兩趟（沙盒觀察二）。
    // 載完 today 換參照 ⇒ 訂閱排那一趟；載失敗（today 沒換）⇒ 這裡補一趟。
    const slice = ensureTodaySlice();
    if (slice) {
      const seq = computeSeq;
      set({ loading: true });
      void slice.then(() => {
        if (running || computeSeq !== seq) return;
        if (attachCount > 0) void run();
        else set({ loading: false }); // 載完前就離開了：別讓 loading 卡在 true
      });
    } else if (!running) {
      // 已經有一趟在算（StrictMode 雙掛載的第二次 attach、或剛離開又馬上回來）⇒ 不另排：
      // 輸入沒變就是同一份；離開期間上游變了的話 reloadIfOpen 已經把 dirty 打上，迴圈會再算一趟
      void run();
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      attachCount = Math.max(0, attachCount - 1);
      if (attachCount === 0) set({ picked: null, hover: null });
    };
  },

  setScheduleMode(mode) {
    set({ scheduleMode: mode, picked: null, hover: null });
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem(KEY_SCHEDULE_MODE, mode);
    } catch {
      // ignore
    }
  },

  pick(key) {
    set({ picked: key });
  },

  setHover(h) {
    const cur = get().hover;
    if (cur === h || (cur !== null && h !== null && cur.kind === h.kind && cur.id === h.id)) return;
    set({ hover: h });
  },

  placeAt(key, time) {
    const item = get().items[key];
    if (!item) return Promise.resolve(false); // 資料還沒到（或那一項已經不在這一天）
    const h = dayStart();
    if (!canScheduleDay(item.date, todayKey(h, new Date()))) {
      toast(TT_TEXT.schedPast);
      return Promise.resolve(false);
    }
    if (time !== null && !isClockInRange(time, h)) {
      toast(TIME_FORMAT_MSG);
      return Promise.resolve(false);
    }
    // 純日期無時刻額外場次（time_plans）：排上時間軸時寫回該筆 time_plans，絕不誤改母車票第 1 場 scheduled_time
    if (item.slotPlanId) {
      const slotId = item.slotPlanId;
      if (time === null) {
        if (item.time === null) {
          if (get().picked === key) set({ picked: null });
          return Promise.resolve(true);
        }
        return locked(async () => {
          const out: { prev?: { s: ClockText; e: ClockText } } = {};
          const ok = await useTimetablePlanStore.getState().editSlot(slotId, { s: "", e: "" }, out);
          if (!ok) return false;
          if (get().picked === key) set({ picked: null });
          const back = out.prev;
          if (back) {
            toast(TT_TEXT.schedCleared, TT_TEXT.undo, () => void locked(() => useTimetablePlanStore.getState().editSlot(slotId, back), true));
          } else {
            toast(TT_TEXT.schedCleared);
          }
          return true;
        });
      }
      const sMin = clockMinutes(time);
      if (sMin === null) {
        toast(TIME_FORMAT_MSG);
        return Promise.resolve(false);
      }
      const dur = item.estimateMin && item.estimateMin > 0 ? item.estimateMin : 60;
      const endHm = clockText(Math.min(sMin + dur, clockRange(h).max + 1)) as ClockText | null;
      if (!endHm) {
        toast(TIME_FORMAT_MSG);
        return Promise.resolve(false);
      }
      const slotMsg = item.time === null ? TT_TEXT.schedPlaced(time) : TT_TEXT.schedMoved(time);
      return locked(async () => {
        const out: { prev?: { s: ClockText; e: ClockText } } = {};
        const ok = await useTimetablePlanStore.getState().editSlot(slotId, { s: time, e: endHm }, out);
        if (!ok) return false;
        if (get().picked === key) set({ picked: null });
        const back = out.prev ?? { s: "", e: "" };
        toast(slotMsg, TT_TEXT.undo, () => void locked(() => useTimetablePlanStore.getState().editSlot(slotId, back), true));
        return true;
      });
    }
    // 誤點項：排＝改到今天＋排時刻，一定要有時刻（清掉沒有意義：它本來就不在這一天的預定欄）
    if (item.lateFrom && time === null) return Promise.resolve(false);
    if (time === item.time && !item.lateFrom) {
      // 沒變：不寫（定期券寫了等於多一筆同值的「本班」覆寫，之後改每班時刻就跟不上）。誤點項時刻一樣也要寫（執行日要改）
      if (get().picked === key) set({ picked: null });
      return Promise.resolve(true);
    }
    const msg =
      item.lateFrom && time !== null
        ? TT_TEXT.schedLateMoved(time)
        : time === null
          ? TT_TEXT.schedCleared
          : item.time === null
            ? TT_TEXT.schedPlaced(time)
            : TT_TEXT.schedMoved(time);
    return runScheduleWrite(planTimeWrite(item, time), planUndo(item), msg, () => {
      if (get().picked === key) set({ picked: null });
    });
  },

  setEstimate(key, estimateMin) {
    const item = get().items[key];
    if (!item) return Promise.resolve(false);
    const h = dayStart();
    if (!canScheduleDay(item.date, todayKey(h, new Date()))) {
      toast(TT_TEXT.schedPast);
      return Promise.resolve(false);
    }
    const prevEst = get().nodes[item.nodeId]?.estimate_min ?? item.estimateMin ?? null;
    const nextEst =
      typeof estimateMin === "number" && Number.isFinite(estimateMin) && estimateMin > 0
        ? Math.min(1440, Math.max(1, Math.round(estimateMin)))
        : null;
    if (nextEst === prevEst) return Promise.resolve(true);
    const msg = nextEst !== null ? `預計改成 ${fmtDur(nextEst * MIN)}` : "已清除預計時長";
    return locked(async () => {
      const r = await useNodeStore.getState().updateNode(item.nodeId, { estimate_min: nextEst });
      if (!r.ok) return false;
      toast(msg, TT_TEXT.undo, () =>
        void locked(async () => (await useNodeStore.getState().updateNode(item.nodeId, { estimate_min: prevEst })).ok, true),
      );
      return true;
    });
  },

  revertRun(key) {
    const item = get().items[key];
    if (!item || item.kind !== "repeat" || !item.overridden || item.skipped) return Promise.resolve(false);
    const h = dayStart();
    if (!canScheduleDay(item.date, todayKey(h, new Date()))) {
      toast(TT_TEXT.schedPast);
      return Promise.resolve(false);
    }
    const every = get().nodes[item.nodeId]?.scheduled_time ?? null;
    // 同一把鎖、同一套收據／撤回（撤回＝planUndo：寫回這一班原本的覆寫；舊覆寫在日界線外 ⇒ 不出撤回）；寫完 locked() 會重載
    return runScheduleWrite(
      { op: "clearRun", id: item.nodeId, date: item.date },
      planUndo(item),
      every ? TT_TEXT.schedReverted(every) : TT_TEXT.schedRevertedNone,
    );
  },

  moveSlot(key, time) {
    const it = get().slots[key];
    if (!it) return Promise.resolve(false);
    const h = dayStart();
    if (!canScheduleDay(it.date, todayKey(h, new Date()))) {
      toast(TT_TEXT.schedPast);
      return Promise.resolve(false);
    }
    const s = clockMinutes(time);
    if (s === null || !isClockInRange(time, h)) {
      toast(TIME_FORMAT_MSG);
      return Promise.resolve(false);
    }
    if (time === it.time) {
      if (get().picked === key) set({ picked: null });
      return Promise.resolve(true);
    }
    return locked(async () => {
      // 長度在 plan store 的寫入鎖裡照資料庫現在的算（keepLength）：剛改的「結束」還在佇列裡也不會被舊長度蓋回去（反方評審 #5）
      const out: { prev?: { s: ClockText; e: ClockText } } = {};
      const ok = await useTimetablePlanStore.getState().editSlot(it.planId, { s: time, keepLength: true }, out);
      if (!ok) return false; // plan store 已 toast
      if (get().picked === key) set({ picked: null });
      const back = out.prev;
      if (back) toast(TT_TEXT.schedMoved(time), TT_TEXT.undo, () => void useTimetablePlanStore.getState().editSlot(it.planId, back));
      else toast(TT_TEXT.schedMoved(time));
      return true;
    });
  },

  addSegment(nodeId, time) {
    const date = get().date;
    const h = dayStart();
    if (!canScheduleDay(date, todayKey(h, new Date()))) {
      toast(TT_TEXT.schedPast);
      return Promise.resolve(false);
    }
    const s = clockMinutes(time);
    if (s === null || !isClockInRange(time, h)) {
      toast(TIME_FORMAT_MSG);
      return Promise.resolve(false);
    }
    const est = get().nodes[nodeId]?.estimate_min ?? null;
    const len = typeof est === "number" && est > 0 ? est : SEG_DEFAULT_MIN;
    const e = clockText(Math.min(s + len, h * 60 + 1440));
    if (!e) return Promise.resolve(false);
    return locked(async () => {
      const row = await useTimetablePlanStore.getState().addSlot(nodeId, date, time, e);
      if (!row) return false;
      const key = addSegKey(nodeId);
      if (get().picked === key) set({ picked: null });
      toast(SEG_TEXT.added(time, e), TT_TEXT.undo, () => void useTimetablePlanStore.getState().deleteSlot(row.id));
      return true;
    });
  },

  moveAdhoc(key, time) {
    const it = get().adhocs[key];
    if (!it) return Promise.resolve(false);
    const h = dayStart();
    if (!canScheduleDay(it.date, todayKey(h, new Date()))) {
      toast(TT_TEXT.schedPast);
      return Promise.resolve(false);
    }
    const s = clockMinutes(time);
    if (s === null || !isClockInRange(time, h)) {
      toast(TIME_FORMAT_MSG);
      return Promise.resolve(false);
    }
    if (time === it.time) {
      if (get().picked === key) set({ picked: null });
      return Promise.resolve(true);
    }
    return locked(async () => {
      const out: { prev?: { s: ClockText; e: ClockText } } = {};
      const ok = await useTimetablePlanStore.getState().editAdhoc(it.planId, { s: time, keepLength: true }, out);
      if (!ok) return false;
      if (get().picked === key) set({ picked: null });
      const back = out.prev;
      if (back) toast(TT_TEXT.schedMoved(time), TT_TEXT.undo, () => void useTimetablePlanStore.getState().editAdhoc(it.planId, back));
      else toast(TT_TEXT.schedMoved(time));
      return true;
    });
  },

  async addAdhocAt(time, opts) {
    const date = opts?.date ?? get().date;
    const h = dayStart();
    if (!canScheduleDay(date, todayKey(h, new Date()))) {
      toast(TT_TEXT.schedPast);
      return null;
    }
    const s = clockMinutes(time);
    if (s === null || !isClockInRange(time, h)) {
      toast(TIME_FORMAT_MSG);
      return null;
    }
    const e = opts?.end ?? clockText(Math.min(s + SEG_DEFAULT_MIN, h * 60 + 1440));
    if (!e) return null;
    let created: AdhocItem | null = null;
    await locked(async () => {
      const row = await useTimetablePlanStore.getState().addAdhoc({
        day: date,
        s: time,
        e,
        label: opts?.label ?? null,
        categoryId: opts?.categoryId ?? null,
        routeId: opts?.routeId ?? null,
        nodeId: opts?.nodeId ?? null,
      });
      if (!row) return false;
      if (isAddAdhoc(get().picked)) set({ picked: null });
      const adKey = adhocKeyOf(date, row.id);
      const map = adhocItemsOf(date, [row]);
      created = map[adKey] ?? null;
      toast(ADHOC_TEXT.added(time, e), TT_TEXT.undo, () => void useTimetablePlanStore.getState().deleteAdhoc(row.id));
      return true;
    });
    if (created && opts?.openAfter !== false) {
      const k = (created as AdhocItem).key;
      // 等 compute 把 adhocs 寫入 state 後打開面板
      await run();
      useTimetableStore.getState().openSheet({ kind: "adhoc", key: k });
    }
    return created;
  },

  async convertAdhocToTicket(key) {
    const ad = get().adhocs[key];
    if (!ad) return null;
    const nodes = get().nodes;
    const ns = useNodeStore.getState();
    const tt = useTimetableStore.getState();
    const branchNode = ad.branchNodeId ? (nodes[ad.branchNodeId] ?? ns.tree.byId[ad.branchNodeId]) : undefined;
    const routeNode = ad.routeId
      ? (nodes[ad.routeId] ?? ns.routes.find((r) => r.id === ad.routeId))
      : branchNode?.route_id
        ? (nodes[branchNode.route_id] ?? ns.routes.find((r) => r.id === branchNode.route_id))
        : undefined;
    const cat = ad.categoryId ? tt.catById[ad.categoryId] : undefined;
    const name = (ad.label?.trim() || branchNode?.name || routeNode?.name || cat?.name || ADHOC_TEXT.fallbackName).trim();
    let createdRow: NodeRow | null = null;
    await locked(async () => {
      const row = await ns.createNode({
        kind: "ticket",
        name,
        parentId: ad.branchNodeId ?? null,
        routeTagId: ad.branchNodeId ? null : (ad.routeId ?? null),
        scheduledOn: ad.date,
        scheduledTime: ad.time,
        estimateMin: ad.estimateMin,
        dayStartHour: dayStart(),
      });
      if (!row) return false;
      createdRow = row;
      await useTimetablePlanStore.getState().deleteAdhoc(ad.planId);
      toast(ADHOC_TEXT.converted(row.name));
      return true;
    });
    return createdRow;
  },

  async departFromAdhoc(key) {
    const ad = get().adhocs[key];
    if (!ad) return;
    const tt = useTimetableStore.getState();
    const link = ad.branchNodeId
      ? { nodeId: ad.branchNodeId, routeId: null }
      : ad.routeId
        ? { nodeId: null, routeId: ad.routeId }
        : { nodeId: null, routeId: null };
    let categoryId = ad.categoryId && tt.catById[ad.categoryId] ? ad.categoryId : null;
    if (!categoryId && (ad.branchNodeId || ad.routeId)) {
      const hit = await tt.lastCategoryFor(ad.branchNodeId, ad.routeId).catch(() => null);
      if (hit && tt.catById[hit.categoryId]) categoryId = hit.categoryId;
    }
    if (!categoryId) {
      const firstLeaf = tt.categories.find((c) => c.parent_id !== null && c.archived_at === null);
      categoryId = firstLeaf?.id ?? null;
    }
    if (!categoryId) {
      tt.requestDepart();
      return;
    }
    await tt.departWithLink(categoryId, link, { estimateMin: ad.estimateMin });
    const running = useTimetableStore.getState().running;
    if (ad.label?.trim() && running && running.category_id === categoryId) {
      try {
        await timetableRepo.editRunning(running.id, {
          categoryId: running.category_id,
          startIso: running.started_at,
          note: ad.label.trim(),
        });
        await useTimetableStore.getState().refresh();
      } catch {
        // ignore note failure
      }
    }
  },
}));

/** ⑦：再排一段沒填預計時的長度（契約 §4） */
export const SEG_DEFAULT_MIN = 60;

/** ⑦ C 席：車票分段的字（收據、面板） */
export const SEG_TEXT = {
  tag: (n: number) => `第 ${n} 段`,
  added: (s: string, e: string) => `已再排一段 ${s}–${e}`,
  deleted: "已刪除這段",
} as const;

/** 第三梯（討論 6）：臨時班次／主題預留時段的字 */
export const ADHOC_TEXT = {
  tag: "臨時",
  fallbackName: "臨時班次",
  addBtn: "＋ 臨時班次",
  pickAdd: "點一下預定欄放下「臨時班次」（預設 1h）",
  added: (s: string, e: string) => `已排入臨時班次 ${s}–${e}`,
  deleted: "已刪除這班臨時班次",
  converted: (name: string) => `已轉為正式車票「${name}」`,
} as const;

/* ───────── 給 UI 的 selector／hook ───────── */

/** 時間塊列 → 實績那邊的一塊（只看 node_id；待確認＝`blockIsLongRun`，與軸、統計同一把門檻） */
export function scheduleSpansOf(
  rows: readonly TimeBlockRow[],
  tt: Pick<ReturnType<typeof useTimetableStore.getState>, "catById" | "longRunMaxMin" | "linkInfo">,
  now: number,
): LinkedSpan[] {
  return rows.map((r) => ({
    ...toSpan(r),
    nodeId: r.node_id,
    pending: blockIsLongRun(r, tt.catById, tt.longRunMaxMin, now, tt.linkInfo),
  }));
}

export interface ScheduleCompare {
  /** 這一天的預定項，依時刻（沒時刻的在後）→ key */
  items: PlanItem[];
  /** key → 差多少（每一項都有，含沒時刻的） */
  cmp: ReadonlyMap<string, PlanCompare>;
  summary: DaySummary;
  isFuture: boolean;
  /** 今天以後才能排（D-時-79） */
  canEdit: boolean;
  /** 時間塊 id → 它連到的這一天的預定項 key（實績塊滑過時點亮預定卡用；沒連到這天的票＝不在表裡） */
  planKeyOfBlock: ReadonlyMap<string, string>;
}

/** 找出與某班臨時班次匹配的實績時間塊（支線含子樹、路線含其下節點、或相同分類且時段相近） */
function adhocSpansOf(
  ad: AdhocItem,
  rows: readonly TimeBlockRow[],
  spans: readonly LinkedSpan[],
  tt: Pick<ReturnType<typeof useTimetableStore.getState>, "catById" | "longRunMaxMin" | "linkInfo">,
  s: Partial<Pick<ScheduleState, "adhocSubtrees" | "nodes">>,
  claimedIds: ReadonlySet<string>,
  now: number,
): LinkedSpan[] {
  const treeSet = ad.branchNodeId ? new Set(s.adhocSubtrees?.[ad.branchNodeId] ?? [ad.branchNodeId]) : null;
  const pStart = ad.time ? clockInstant(ad.date, ad.time) : null;
  const pEnd = clockInstant(ad.date, ad.end);
  const out: LinkedSpan[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const sp = spans[i];
    if (!r || !sp) continue;
    let matched = false;
    if (treeSet) {
      if (r.node_id !== null && treeSet.has(r.node_id) && (!claimedIds.has(r.id) || r.node_id === ad.branchNodeId)) {
        matched = true;
      }
    } else if (ad.routeId !== null) {
      const rRoute = r.route_id ?? (r.node_id ? (tt.linkInfo[r.node_id]?.routeId ?? s.nodes?.[r.node_id]?.route_id ?? null) : null);
      if (rRoute === ad.routeId && (!claimedIds.has(r.id) || r.route_id === ad.routeId)) {
        matched = true;
      }
    }
    if (!matched && ad.categoryId !== null && (ad.branchNodeId === null && ad.routeId === null || (r.node_id === null && r.route_id === null))) {
      const catMatch = r.category_id === ad.categoryId || tt.catById[r.category_id]?.parent_id === ad.categoryId;
      if (catMatch && !claimedIds.has(r.id)) {
        if (pStart !== null && pEnd !== null) {
          const bEnd = sp.end ?? Math.max(now, sp.start);
          if (sp.start < pEnd + 120 * 60_000 && bEnd > pStart - 60 * 60_000) matched = true;
        } else {
          matched = true;
        }
      }
    }
    if (matched) out.push({ ...sp, nodeId: ad.nodeId });
  }
  return out;
}

/** 純函式版（hook 之外也能用；now 由呼叫端給，UI 用 useNow） */
export function scheduleCompareOf(
  s: Pick<ScheduleState, "date" | "items"> & Partial<Pick<ScheduleState, "slots" | "adhocs" | "adhocSubtrees" | "nodes">>,
  rows: readonly TimeBlockRow[],
  tt: Pick<ReturnType<typeof useTimetableStore.getState>, "catById" | "longRunMaxMin" | "linkInfo">,
  h: number,
  now: number,
): ScheduleCompare {
  const today = todayKey(h, new Date(now));
  const items = Object.values(s.items).sort(
    (a, b) =>
      (a.time === null ? 1 : 0) - (b.time === null ? 1 : 0) ||
      (a.time !== null && b.time !== null ? (a.time < b.time ? -1 : a.time > b.time ? 1 : 0) : 0) ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
  const slots = Object.values(s.slots ?? {});
  const adhocs = Object.values(s.adhocs ?? {});
  const spans = scheduleSpansOf(rows, tt, now);
  const segSpans = segmentSpansOf(items, slots, spans, now);
  const cmp = new Map<string, PlanCompare>();
  const planKeyOfBlock = new Map<string, string>();
  const claimedIds = new Set<string>();
  // ⑦：第二段起也比（key 不同；總結的「排了 N 件」算張數，契約 §4——只有第二段起的票也算一件，沙盒 F-2）
  for (const it of slots) {
    const c = comparePlan(it, segSpans.get(it.key) ?? spans, h, now);
    cmp.set(it.key, c);
    for (const id of c.blockIds) {
      planKeyOfBlock.set(id, it.key);
      claimedIds.add(id);
    }
  }
  for (const it of items) {
    const c = comparePlan(it, segSpans.get(it.key) ?? spans, h, now);
    cmp.set(it.key, c);
    // 誤點項沒有預定卡（只在「還沒排」）：連到它的塊不點亮任何卡，免得滑過時整欄淡掉
    if (!it.lateFrom) {
      for (const id of c.blockIds) {
        planKeyOfBlock.set(id, it.key);
        claimedIds.add(id);
      }
    }
  }
  // 第三梯（討論 6）：臨時班次對照實績（同路線／支線或同分類）
  for (const ad of adhocs) {
    const adSpans = adhocSpansOf(ad, rows, spans, tt, s, claimedIds, now);
    const c = comparePlan(ad, adSpans, h, now);
    cmp.set(ad.key, c);
    for (const id of c.blockIds) {
      if (!planKeyOfBlock.has(id)) planKeyOfBlock.set(id, ad.key);
    }
  }
  const isFuture = s.date > today;
  return {
    items,
    cmp,
    summary: daySummary(items, cmp, isFuture, [...slots, ...adhocs]),
    isFuture,
    canEdit: canScheduleDay(s.date, today),
    planKeyOfBlock,
  };
}

/** 日程頁用：每個預定項的差多少＋總結（now 由 UI 給，例如 `useNow(60_000)`） */
export function useScheduleCompare(now: number): ScheduleCompare {
  const date = useTimetableScheduleStore((s) => s.date);
  const items = useTimetableScheduleStore((s) => s.items);
  const slots = useTimetableScheduleStore((s) => s.slots);
  const adhocs = useTimetableScheduleStore((s) => s.adhocs);
  const adhocSubtrees = useTimetableScheduleStore((s) => s.adhocSubtrees);
  const nodes = useTimetableScheduleStore((s) => s.nodes);
  const rows = useTimetableStore((s) => s.dayBlocks);
  const catById = useTimetableStore((s) => s.catById);
  const longRunMaxMin = useTimetableStore((s) => s.longRunMaxMin);
  const linkInfo = useTimetableStore((s) => s.linkInfo);
  const h = useUiStore((s) => s.dayStartHour);
  return useMemo(
    () => scheduleCompareOf({ date, items, slots, adhocs, adhocSubtrees, nodes }, rows, { catById, longRunMaxMin, linkInfo }, h, now),
    [date, items, slots, adhocs, adhocSubtrees, nodes, rows, catById, longRunMaxMin, linkInfo, h, now],
  );
}

/** 面板的「発車」（§5.5、D-時-39；④ 契約 §9-4）：済／運休不出。正在跑那張照樣交給 departFromTask（它自己吐「已經在跑了」） */
export function canDepartPlan(item: PlanItem): boolean {
  return !item.done && !item.skipped;
}

export function departFromPlan(key: string): void {
  const item = useTimetableScheduleStore.getState().items[key];
  if (!item || !canDepartPlan(item)) return;
  void useTimetableStore.getState().departFromTask(item.nodeId);
}

/**
 * 行程表「排時段 ›」一鍵跳轉到「時刻表 › 日程」對應日期與模式（第三梯 v1.29 時段排程大一統）
 */
export function jumpToTimetableSchedule(
  day: string,
  shell: "desktop" | "mobile",
  mode: ScheduleMode = "day",
): void {
  useTimetableScheduleStore.getState().setScheduleMode(mode);
  const tt = useTimetableStore.getState();
  tt.setView("schedule");
  void tt.setDayKey(day);
  if (shell === "mobile") {
    useUiStore.getState().setMobileTab("timetable");
  } else {
    useUiStore.getState().setPage("timetable");
  }
}

/* ───────── 模組層訂閱：開著的期間，上游變了就重算 ───────── */

useTimetableStore.subscribe((s, p) => {
  // 今天換日（開著跨過日界線、或改了日界線）⇒ 今日切片也要換到新的今天，不然誤點清單是空的（F1）
  if (s.todayKey !== p.todayKey && attachCount > 0) ensureTodaySlice();
  if (s.dayKey !== p.dayKey || s.todayKey !== p.todayKey) reloadIfOpen();
});

useUiStore.subscribe((s, p) => {
  if (s.dayStartHour !== p.dayStartHour) {
    if (attachCount > 0) ensureTodaySlice(); // 同上（timetableStore 的 todayKey 要等它 refresh 完才換；這裡先補）
    reloadIfOpen();
  }
});

// ⑦：這一天的車票段變了（再排一段、換位置、刪、同步）⇒ 重算；作息段的寫入不算（slotSig 只看車票段）
useTimetablePlanStore.subscribe((s, p) => {
  if (attachCount === 0 || selfPlanLoad > 0 || s.rowsByDay === p.rowsByDay) return;
  const d = useTimetableStore.getState().dayKey;
  if (s.rowsByDay[d] !== p.rowsByDay[d] && slotSig(s.rowsByDay[d]) !== slotSig(p.rowsByDay[d])) void run();
});

useNodeStore.subscribe((s, p) => {
  if (attachCount === 0) return;
  if (
    s.today !== p.today ||
    s.tree !== p.tree ||
    s.calendar !== p.calendar ||
    s.runOverrides !== p.runOverrides ||
    s.rangeTickets !== p.rangeTickets
  ) {
    void run();
  }
});
