/**
 * nodeStore——側欄資料＋當前路線的大綱樹索引＋所有 mutation 動作。
 * 元件不碰 repository，一律經 store；每次 mutation 後重新載入（資料量小、正確優先）。
 * 升降層採「類型跟位置走」（車廂升到路線層變列車……），規則見 adaptKind。
 */
import { create } from "zustand";
import {
  allowedChildKinds,
  canHaveChildren,
  parseRule,
  type NodeKind,
  type NodeRow,
  type RepeatRule,
  type WorkLog,
} from "../domain";
import {
  nodeRepo,
  reorderIds,
  type CreateNodeInput,
  type MoveManyItem,
  type CurrentOccurrence,
  type DueEntry,
  type NodePatch,
  type RunOverrideRecord,
  type ScheduleEntry,
  type TaskHolderRow,
  type TodayRow,
} from "../data";
import { TIME_FIXED_ORDER_MSG, effectiveTime, isTimeOverridden, manualOrderIds } from "../domain/scheduledTime";
import { dedupeSubtreeRoots } from "../domain/moveTo";
import type { SlotAnchor } from "../domain/nodeOrder";
import { liveLinesOf, liveRoutesOf, type ArrivalWrite } from "../domain/depot";
import { todayKey } from "../lib/date";
import { consumeEditUndoToken, isEditUndoing, pushEditUndo, runWithoutEditUndo } from "./editUndoStore";
import { useUiStore } from "./uiStore";
import { useMoodStore } from "../ui/ambience/moodStore";

/** 磨光⑦（D-主-67）：backfill＝這次的執行日是使用者在日期欄親手選的（選到今天以前＝補記）；推遲、T、復原都不帶 */
export interface UpdateNodeOpts {
  backfill?: boolean;
}

/**
 * 今日切片（M3 ③ WP1）——今日列不在當前路線樹裡，另存一份索引給今日視圖用。
 * dateKey＝這份資料算的是哪一天（依日界線）；跨 03:00 時 App 層重算 key、重新 loadToday。
 */
export interface TodayIndex {
  rows: TodayRow[];
  byId: Record<string, TodayRow>;
  dateKey: string | null;
}

const EMPTY_TODAY: TodayIndex = { rows: [], byId: {}, dateKey: null };

function indexToday(rows: TodayRow[], dateKey: string): TodayIndex {
  const byId: Record<string, TodayRow> = {};
  for (const r of rows) byId[r.id] = r;
  return { rows, byId, dateKey };
}

/**
 * 日曆切片（M3 ⑤ WP1）——一個區間的三張表＋這一份資料算的是哪一天（日界線今天）。
 * from／to 為 null＝還沒載過任何區間（`refresh()` 據此決定要不要順手重載）。
 * 游標（正在看哪個月／週）**不在這裡**，留在 `useCalendarController` 的本地 state（不記憶，進頁一律落今天）。
 */
export interface CalendarIndex {
  from: string | null;
  to: string | null;
  dateKey: string | null;
  entries: ScheduleEntry[];
  dues: DueEntry[];
  nodes: Record<string, NodeRow>;
}

const EMPTY_CALENDAR: CalendarIndex = {
  from: null,
  to: null,
  dateKey: null,
  entries: [],
  dues: [],
  nodes: {},
};

/**
 * 同區間去重（草案 §5-7）：同一個 (from,to,dateKey) 正在飛的請求只打一次——
 * 月視圖掛載＋控制器 effect 同時叫 loadCalendar 時不會撈兩趟。飛完就清，下一次 mutation 後照樣重載。
 */
let calendarInflight: { key: string; p: Promise<void> } | null = null;

/** 現在的日界線今天（設定裡的 day_start_hour，預設 03:00） */
/**
 * 磨光⑦（D-主-67）：補記的收據「已補記到 10/20」＋「復原」。復原＝先收回済、再把執行日與繰越來源放回去
 * （走 updateNode 但不帶 backfill：原執行日可能本來就在過去〔誤點票〕，放回去不能又被當補記）。
 */
/** 改期前要記下的三欄：復原時連繰越章與今日手排位置一起放回去（F-2） */
export type ScheduleSnapshot = Pick<NodeRow, "scheduled_on" | "carried_from" | "today_position">;

export function scheduleSnapshot(n: ScheduleSnapshot): ScheduleSnapshot {
  return { scheduled_on: n.scheduled_on, carried_from: n.carried_from, today_position: n.today_position };
}

let nodeUndoSeq = 0;
let lastNodeUndoToken: string | null = null;

function allocNodeUndoToken(id: string, suppress: boolean): string | undefined {
  if (suppress) return undefined;
  const token = `node:${++nodeUndoSeq}:${id}`;
  lastNodeUndoToken = token;
  return token;
}

/**
 * 供車票複合流程（如 `done` 車票改蓋「途中下車」印記）寫入單一原子 `Ctrl+Z` 步驟並同步更新 `lastNodeUndoToken`。
 */
export function pushNodeCompositeUndo(label: string, id: string, undo: () => Promise<void>): string | undefined {
  if (isEditUndoing()) return undefined;
  const token = allocNodeUndoToken(id, false);
  pushEditUndo({ label, scope: "node", token, undo });
  return token;
}

/**
 * 將外層 UI Toast 的「復原」回呼與緊鄰觸發的 `nodeStore` `Ctrl+Z` 收據綁定：
 * 1. 點按 Toast「復原」時自動從 `editUndoStore` 移除同一筆收據（防後續 `Ctrl+Z` 二次復原）；
 * 2. 若使用者已先按過 `Ctrl+Z`，該 `token` 已消費，不會重複執行；
 * 3. 復原寫回全程包裹於 `runWithoutEditUndo`，不會把「復原動作本身」反向壓上 `Ctrl+Z` 堆疊。
 */
export function bindNodeToastUndo(fn: () => void | Promise<unknown>, explicitToken?: string): () => void {
  const token = explicitToken ?? lastNodeUndoToken ?? undefined;
  return () => {
    if (token && !consumeEditUndoToken(token)) return;
    void runWithoutEditUndo(async () => {
      await fn();
    });
  };
}

function showBackfillToast(
  id: string,
  day: string,
  before: Pick<NodeRow, "scheduled_on" | "carried_from" | "status">,
  undoToken?: string,
): void {
  const [, m, d] = day.split("-").map(Number);
  useUiStore.getState().showToast({
    message: `已補記到 ${m}/${d}`,
    actionLabel: "復原",
    onAction: bindNodeToastUndo(async () => {
      const st = useNodeStore.getState();
      await nodeRepo.setCompleted(id, false, { dateKey: currentDateKey(), dayStartHour: dayStart() });
      // 取消完成一律寫 todo ⇒ 原本是進行中／途中下車的放回去（評審 #2）
      await st.updateNode(id, {
        scheduled_on: before.scheduled_on,
        carried_from: before.carried_from,
        ...(before.status !== "todo" ? { status: before.status } : {}),
      });
    }, undoToken),
  });
}

/** v1.47 D-1.47-2：將車票／任務欄位修改 patch 轉為簡短人話（供 Ctrl+Z 復原 Toast 顯示） */
function describeNodePatchLabel(patch: NodePatch): string {
  if ("name" in patch) return "修改標題";
  if ("scheduled_on" in patch || "scheduled_end" in patch || "is_multi_day" in patch) return "修改乘車日";
  if ("scheduled_time" in patch) return "修改時刻";
  if ("estimate_min" in patch) return "修改預計時長";
  if ("due_on" in patch) return "修改締切";
  if ("priority" in patch) return "修改優先級";
  if ("status" in patch) return patch.status === "paused" ? "途中下車" : "修改狀態";
  if ("repeat_rule" in patch) return "修改定期規則";
  if ("is_placeholder" in patch) return "修改票種";
  if ("description" in patch) return "修改概要";
  if ("station_id" in patch) return "修改車站";
  if ("mood" in patch) return "修改心情";
  if ("route_id" in patch) return "修改所屬路線";
  return "修改車票";
}

/** 檢查 patch 是否真的改動了任一欄位，避免無實質變更時塞進空復原步 */
function nodePatchHasChange(before: NodeRow, patch: NodePatch): boolean {
  for (const key of Object.keys(patch) as Array<keyof NodePatch>) {
    if (patch[key] === undefined) continue;
    const prevVal = before[key] ?? null;
    const nextVal = patch[key] ?? null;
    if (prevVal !== nextVal) return true;
  }
  return false;
}

/** 收集目前樹中指定節點底下的所有未完成子孫（供 cascade 蓋済的 Ctrl+Z 精準復原） */
function collectOpenDescendants(tree: TreeIndex, id: string): Array<{ id: string; status: NodeRow["status"] }> {
  const out: Array<{ id: string; status: NodeRow["status"] }> = [];
  const stack = [...(tree.childrenOf[id] ?? [])];
  while (stack.length) {
    const cur = stack.pop()!;
    const row = tree.byId[cur];
    if (row && row.status !== "done") {
      out.push({ id: cur, status: row.status });
    }
    stack.push(...(tree.childrenOf[cur] ?? []));
  }
  return out;
}

function currentDateKey(): string {
  return todayKey(useUiStore.getState().dayStartHour);
}

function dayStart(): number {
  return useUiStore.getState().dayStartHour;
}

export interface TreeIndex {
  byId: Record<string, NodeRow>;
  childrenOf: Record<string, string[]>;
  /** 路線最上層＝路線直屬的非車站＋掛這條路線標籤的根層臨時車票（同一份清單、同一套排序鍵；domain/nodeOrder.ts 的 routeTop） */
  roots: string[];
}

/** 換路線那一刻的樹（新路線還沒載到）：跟「載好了、這條路線真的是空的」是不同物件 */
export const EMPTY_TREE: TreeIndex = { byId: {}, childrenOf: {}, roots: [] };

export function indexTree(rows: NodeRow[], routeId: string): TreeIndex {
  const byId: Record<string, NodeRow> = {};
  const childrenOf: Record<string, string[]> = {};
  const roots: string[] = [];
  for (const r of rows) byId[r.id] = r;
  for (const r of rows) {
    if (r.parent_id && r.parent_id !== routeId && byId[r.parent_id]) {
      (childrenOf[r.parent_id] ??= []).push(r.id);
    } else {
      roots.push(r.id); // 直屬路線（或孤兒保底）
    }
  }
  return { byId, childrenOf, roots };
}

/** 兄弟清單與自己的索引（根層＝路線直屬） */
export function siblingsOf(tree: TreeIndex, routeId: string | null, id: string): { siblings: string[]; index: number } {
  const node = tree.byId[id];
  if (!node) return { siblings: [], index: -1 };
  const siblings =
    node.parent_id && node.parent_id !== routeId && tree.byId[node.parent_id]
      ? (tree.childrenOf[node.parent_id] ?? [])
      : tree.roots;
  return { siblings, index: siblings.indexOf(id) };
}

/**
 * 票號「No.MMDD-NN」＝建立日（本地）＋**當日全域發券序**（M3-2 拍板）。
 * 號碼跨父節點、跨路線、跨 kind 算，樹上算不出來——一律查 store 的 serials 表
 * （repository 的 listSerials／buildSerialMap 出的同一張表，今日列的 serial 也吃它）。
 */
export function serialOf(serials: Record<string, string>, id: string): string {
  return serials[id] ?? "";
}

/** 升降層時「類型跟位置走」：掛不上就試 列車⇄車廂 互換；掛到車票底下視同車廂（自動升格），再不行回 null（擋下） */
export function adaptKind(kind: NodeKind, newParentKind: NodeKind): NodeKind | null {
  const effectiveParent = newParentKind === "ticket" ? "car" : newParentKind;
  const allowed = allowedChildKinds(effectiveParent);
  if (allowed.includes(kind)) return kind;
  if (kind === "car" && allowed.includes("train")) return "train";
  if (kind === "train" && allowed.includes("car")) return "car";
  return null;
}

/** 祖先鏈（不含自己、不含路線），由近到遠 */
export function ancestorsOf(tree: TreeIndex, routeId: string | null, id: string): string[] {
  const out: string[] = [];
  let cur = tree.byId[id]?.parent_id ?? null;
  while (cur && cur !== routeId && tree.byId[cur]) {
    out.push(cur);
    cur = tree.byId[cur].parent_id;
  }
  return out;
}

/** 子孫數（不含自己） */
export function descendantCount(tree: TreeIndex, id: string): number {
  let n = 0;
  const stack = [...(tree.childrenOf[id] ?? [])];
  while (stack.length) {
    const c = stack.pop()!;
    n++;
    stack.push(...(tree.childrenOf[c] ?? []));
  }
  return n;
}

/** 未完成子孫數 */
export function openDescendantCount(tree: TreeIndex, id: string): number {
  let n = 0;
  const stack = [...(tree.childrenOf[id] ?? [])];
  while (stack.length) {
    const c = stack.pop()!;
    if (tree.byId[c]?.status !== "done") n++;
    stack.push(...(tree.childrenOf[c] ?? []));
  }
  return n;
}

/** 有子項時的自動進度（完成子孫／全部子孫，百分比）；無子項回 null */
export function autoProgress(tree: TreeIndex, id: string): number | null {
  const total = descendantCount(tree, id);
  if (!total) return null;
  const open = openDescendantCount(tree, id);
  return Math.round(((total - open) / total) * 100);
}

export interface ActionResult {
  ok: boolean;
  /** 被擋下或失敗時的一句話（給 toast） */
  reason?: string;
}

interface NodeStore {
  /** 全部幹線／路線／車站（含收進車庫的；查名字、標籤、帳與時間塊的路線名用） */
  lines: NodeRow[];
  routes: NodeRow[];
  stations: NodeRow[];
  /**
   * 還在跑的幹線／路線（車庫與回顧 D-主-203／205）：書封、路線清單、各種「挑一條路線」的選單用這兩份；
   * `loadSidebar` 跟 lines／routes 一起算好（同一個參考，選取器不必自己 filter）。
   */
  liveLines: NodeRow[];
  liveRoutes: NodeRow[];
  /** 每條路線的未完成末端項目數（回饋甲 D-主-130；側欄與手機路線清單列尾）。0 的路線不在表裡 */
  routeOpenCounts: Record<string, number>;
  /** 全站裝票節點（支線／列車／車廂）索引，供抽離視圖零 N+1 拼上層脈絡（D-1.36-2） */
  taskHolders: Record<string, TaskHolderRow>;
  routeId: string | null;
  tree: TreeIndex;
  /** 全站票號表（id →「MMDD-NN」）＝當日全域發券序；大綱票根與側板票頭讀它（serialOf） */
  serials: Record<string, string>;
  /** 今日視圖的資料（與 tree 平行，今日列多半不在當前路線樹裡） */
  today: TodayIndex;
  /** 進行中的期間自由券（今日頁抽屜；依到期日迫近排序） */
  rangeTickets: TodayRow[];
  /** 全站未刪除之逐班覆寫（時刻／本班填空／待辦入座） */
  runOverrides: RunOverrideRecord[];
  /** 日曆視圖的資料（M3 ⑤）：目前載進來的那個區間的班次／締切／節點表 */
  calendar: CalendarIndex;
  /**
   * 全站定期券的「目前班次」表（node_id → {id, status, due_on}；M3 ④）。
   * 大綱列／側板検印／QuickJump 判「這張定期券的目前班次済了沒」都讀它——
   * 與今日列的 `TodayRow.occurrence` 是同一把尺（repository 的 pickTodayOccurrence）。
   * 沒有結局的班次不會出現在表裡（`currentOccurrences[id]` 為 undefined＝這班還沒交代）。
   */
  currentOccurrences: Record<string, CurrentOccurrence>;
  workLogs: Record<string, WorkLog[]>;
  loading: boolean;
  error: string | null;
  lastDeleted: string[] | null;
  /** 每次 refresh() 成功完成後遞增，供 useUpcomingRuns / useDoneRuns 等訂閱未來班次變更即時重刷 */
  refreshSeq: number;

  loadSidebar: () => Promise<void>;
  /** 只重載路線列尾的未完成數（loadSidebar 結尾會叫） */
  loadRouteOpenCounts: () => Promise<void>;
  /**
   * 切到某條路線。桌機路線圖頁會跟著離開「路線一覽」去看這條路線的大綱（丁 D-主-239）；
   * `keepView`＝不是使用者要看這條路線（開 App 自動開第一條、同步或刪除後換路線），一覽照舊。
   */
  openRoute: (routeId: string | null, opts?: { keepView?: boolean }) => Promise<void>;
  reloadRoute: () => Promise<void>;
  /**
   * 只重載全站票號表（收官磨光 A3）：路線樹沒開的畫面（收件匣）也要拿得到同一把尺的票號——
   * 原本只有 reloadRoute 會載，收件匣只好自己拼 `MMDD-<id 前兩碼>`，同一張票兩個號。失敗＝留著舊表。
   */
  refreshSerials: () => Promise<void>;
  /** 重載今日聚合；省略 dateKey＝依日界線的今天（跨 03:00 由 App 層帶新 key 進來） */
  loadToday: (dateKey?: string) => Promise<void>;
  /**
   * 載入日曆一個區間（M3 ⑤）：開頭先跑 `syncRepeats`（與 loadToday 同款，D-④-7 lazy 同步），
   * 再一趟 `listCalendar`。換月／換週／進頁都叫這支；同區間同時被叫兩次只會撈一趟。
   */
  loadCalendar: (from: string, to: string) => Promise<void>;
  /**
   * 今日手動序：把 id 挪到「手排座標」的第 index 位（拖曳與 Alt+↑↓ 的唯一入口）。
   * 主線②（D-主-10）：座標系＝`manualOrderIds(today.rows)`（只算沒時刻的 today 列）；
   * 有時刻的票照時刻排、不能手排 ⇒ `TIME_FIXED_ORDER_MSG`；誤點區／締切區的票照舊一句指路。
   */
  moveToday: (id: string, index: number) => Promise<ActionResult>;
  /** 臨時車票掛／卸路線標籤（同步寫 line_id） */
  setRouteTag: (ticketId: string, routeId: string | null) => Promise<ActionResult>;
  /** 改執行日的唯一入口：推遲／T／Shift+T／日期 chip／清除執行日；順帶寫繰越、清今日序 */
  reschedule: (id: string, date: string | null, opts?: { scheduledEnd?: string | null; isMultiDay?: boolean | number | null }) => Promise<void>;
  /** 把期間自由券拉進今日清單（收斂為單日今日票，清除 scheduled_end） */
  pullRangeTicketToToday: (id: string, todayKey?: string) => Promise<ActionResult>;
  refresh: () => Promise<void>;
  createNode: (input: CreateNodeInput) => Promise<NodeRow | null>;
  /**
   * 欄位補丁。回傳 ActionResult：`scheduled_on` 被 repository 擋下（定期券的班次由規則排定）時
   * ok=false＋一句話 toast，**不**寫 error 欄位——那會在 App 頂端釘一條不會自己消失的紅字橫幅（M3 ④ 評審 must）。
   */
  updateNode: (id: string, patch: NodePatch, opts?: UpdateNodeOpts) => Promise<ActionResult>;
  /**
   * 搬到 newParentId 底下、目的地顯示群組（拿掉自己之後）的第 index 格（index ≥ 長度＝尾端）。
   * 顯示群組＝畫面上的同一份清單（domain/nodeOrder.ts）；路線最上層的 parent 就是路線 id，根層臨時車票傳 null（保留路線標籤）。
   */
  moveNode: (id: string, newParentId: string | null, index: number, newKind?: NodeKind) => Promise<ActionResult>;
  /**
   * 拖曳／多張一起搬（回饋乙）：把 ids 依序放到落點錨 after 與 before 之間（第一張用錨換算格位，其餘接在前一張後面），
   * 一個寫入批次（一次同步）、成功後重載一次。
   * parentId 的慣例同 moveNode：路線 id＝路線最上層（列車／支線掛路線；**車票＝掛這條路線標籤的臨時車票**、留在根層）；
   * null＝根層（幹線；車票＝收件匣，路線標籤清掉）；其他＝那個節點底下。
   * 種類：opts.kind 有給就全部用它；沒給就每張照 adaptKind 跟著新父節點調（車廂到路線層變列車……），放不下回 ok=false＋理由。
   */
  moveToAnchor: (
    ids: string[],
    parentId: string | null,
    anchor: SlotAnchor,
    opts?: { kind?: NodeKind },
  ) => Promise<ActionResult>;
  reorder: (id: string, delta: 1 | -1) => Promise<ActionResult>;
  indent: (id: string) => Promise<ActionResult>;
  outdent: (id: string) => Promise<ActionResult>;
  setKind: (id: string, kind: NodeKind) => Promise<ActionResult>;
  deleteNode: (id: string) => Promise<string[]>;
  undoDelete: () => Promise<void>;
  /** 放回指定的這一刀（toast 帶著自己的 ids，不靠 lastDeleted 單格：中間又刪了別的，也不會還原錯批） */
  restoreNodes: (ids: string[]) => Promise<void>;
  setCompleted: (id: string, done: boolean, cascade?: boolean) => Promise<void>;
  /**
   * 掛／改／清除重複規則（M3 ④）——側板編輯器的唯一入口。
   * rule=null＝清除（票變回乘車券，過去的班次記錄保留）。驗證在 repository（身分／子項／JSON）。
   */
  setRepeatRule: (id: string, rule: RepeatRule | null) => Promise<ActionResult>;
  /**
   * 本班運休／取消運休（`U`、推遲小卡定期券版、側板検印區都走這裡）。
   * `dueOn`＝指定班次（M3 ⑤「提前請假」：日曆浮層對未來班次按運休）；省略＝這一列在講的那一班。
   * 班次日不合法會被 repository 擋下（`REPEAT_FUTURE_ONLY_MSG`／`REPEAT_DONE_MSG`），照原句走 ActionResult。
   */
  skipOccurrence: (id: string, skip: boolean, dueOn?: string | null) => Promise<ActionResult>;
  /** 只改這一班的日期（⑥ D-主-295）；被擋下回 runMoveBlock 那句。收據與復原在 nodeFlows.moveRunFlow */
  moveOccurrence: (id: string, from: string, to: string) => Promise<ActionResult>;
  /**
   * 定期券逐班時刻（主線②）：給 dueOn 這一班設時刻（time=null＝「本班無時刻」）。
   * 失敗（不是定期券／格式不對…）走 toast＋ActionResult，不寫 error 欄位（紅字橫幅常駐，同 updateNode 的 scheduled_on 寫法）。
   * 單發票與定期券的「每班時刻」走 updateNode(id, { scheduled_time })。
   */
  setRunTime: (id: string, dueOn: string, time: string | null) => Promise<ActionResult>;
  /** 改回每班時刻＝拿掉 dueOn 那一班的覆寫 */
  clearRunTime: (id: string, dueOn: string) => Promise<ActionResult>;
  /** Mode A：設定定期券或預留席該班次之當班填空標題（傳 null／空白＝清除） */
  setRunCustomTitle: (nodeId: string, dueOn: string, customTitle: string | null) => Promise<ActionResult>;
  /** Mode B：讓既有待辦車票入座到該預留空位，並同步該車票日期 */
  seatTicketIntoSlot: (slotNodeId: string, dueOn: string, ticketId: string) => Promise<ActionResult>;
  /** Mode B：解除該班次的待辦入座，恢復為預留空位 */
  releaseSeatedSlot: (slotNodeId: string, dueOn: string) => Promise<ActionResult>;
  searchNodes: (query: string) => Promise<NodeRow[]>;
  /**
   * 路線／幹線到站或回到運行（車庫與回顧 D-主-201）：寫入計畫由 `planArrival`／`planDeparture` 給。
   * 目前開著的路線被收進車庫 ⇒ 切到第一條還在跑的路線（同刪除路線）；寫完整個 refresh。
   */
  setArrival: (writes: readonly ArrivalWrite[]) => Promise<ActionResult>;
  loadWorkLogs: (nodeId: string) => Promise<void>;
  /** 記一行乘務記錄；回寫進去了沒（空白＝false、失敗寫 error 列並回 false）——手機「記乘務記錄」與完成卡靠它判成功（手機殼班） */
  addWorkLog: (nodeId: string, body: string) => Promise<boolean>;
}

/**
 * 正在蓋済／取消済／運休的節點（手機殼班反方評審 #1）。呼叫端都是讀畫面上的狀態決定「蓋」還是「撤」，
 * 上一筆寫完＋重載完之前畫面是舊的——連按兩下會照舊狀態再蓋一次；定期券第一下已把 scheduled_on 推到下一班，
 * 第二下就蓋到下一班頭上（多一筆済事件、撤也撤不乾淨）。同一個節點同時只放一筆，後到的不理；重載完畫面才是真的，再按才算數。
 */
const settling = new Set<string>();
/** 這個節點的蓋済／運休還在寫（流程開頭先問，免得播章動畫、開完成卡卻什麼都沒寫） */
export function isSettling(id: string): boolean {
  return settling.has(id);
}

/**
 * 競合日誌裡節點 id 的名字（`describeConflict` 的 nameOf；乘務記錄用）：車站的切片是全站的，查不到就是不在了；
 * 「掛在」的父節點不一定在已載入的樹裡，查不到回 null（只講留下哪一邊）。
 */
export function conflictNameOf(col: string, id: string): string | null {
  const s = useNodeStore.getState();
  if (col === "station_id") return s.stations.find((x) => x.id === id)?.name ?? "（車站已不在）";
  return s.tree.byId[id]?.name ?? s.routes.find((r) => r.id === id)?.name ?? null;
}

/** 一批直接走 repository 的寫入（看板換欄，連 refresh 包在 `fn` 裡）：寫完＋重載完之前，這幾張同樣算「還在寫」 */
export async function whileSettling<T>(ids: readonly string[], fn: () => Promise<T>): Promise<T> {
  const mine = ids.filter((id) => !settling.has(id));
  for (const id of mine) settling.add(id);
  try {
    return await fn();
  } finally {
    for (const id of mine) settling.delete(id);
  }
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export const useNodeStore = create<NodeStore>((set, get) => ({
  lines: [],
  routes: [],
  stations: [],
  liveLines: [],
  liveRoutes: [],
  routeOpenCounts: {},
  taskHolders: {},
  routeId: null,
  tree: EMPTY_TREE,
  serials: {},
  today: EMPTY_TODAY,
  rangeTickets: [],
  runOverrides: [],
  calendar: EMPTY_CALENDAR,
  currentOccurrences: {},
  workLogs: {},
  loading: false,
  error: null,
  lastDeleted: null,
  refreshSeq: 0,

  async loadSidebar() {
    try {
      await nodeRepo.migrateAdhocPlans().catch((e) => console.warn("adhoc 預留席遷移失敗", e));
      const data = await nodeRepo.listSidebar();
      const liveRoutes = liveRoutesOf(data.routes);
      set({
        lines: data.lines,
        routes: data.routes,
        stations: data.stations,
        liveLines: liveLinesOf(data.lines, data.routes),
        liveRoutes,
        error: null,
      });
      const curRouteId = get().routeId;
      const savedRouteId = useUiStore.getState().readLastNav?.().routeId ?? null;
      if (!curRouteId && savedRouteId && liveRoutes.some((r) => r.id === savedRouteId)) {
        void get().openRoute(savedRouteId, { keepView: true });
      } else if (curRouteId && !liveRoutes.some((r) => r.id === curRouteId)) {
        void get().openRoute(liveRoutes[0]?.id ?? null, { keepView: true });
      }
    } catch (e) {
      set({ error: message(e) });
    }
    // 路線列尾的未完成數（回饋甲 D-主-130）跟著側欄一起載：refresh 與同步拉回都會走這裡
    await get().loadRouteOpenCounts();
  },

  async loadRouteOpenCounts() {
    try {
      const [routeOpenCounts, holderList] = await Promise.all([
        nodeRepo.routeOpenCounts(),
        nodeRepo.listTaskHolders().catch(() => [] as TaskHolderRow[]),
      ]);
      const taskHolders: Record<string, TaskHolderRow> = {};
      for (const h of holderList) taskHolders[h.id] = h;
      set({ routeOpenCounts, taskHolders });
    } catch (e) {
      console.warn("nodeStore.loadRouteOpenCounts 失敗", e); // 小標而已：留著舊數字，不掛紅字橫幅
    }
  },

  async openRoute(routeId, opts) {
    if (routeId && !opts?.keepView) useUiStore.getState().setRouteOverview(false);
    if (routeId) useUiStore.getState().writeLastNav?.({ routeId });
    set({ routeId, tree: EMPTY_TREE });
    if (routeId) await get().reloadRoute();
  },

  async reloadRoute() {
    const routeId = get().routeId;
    if (!routeId) return;
    set({ loading: true });
    try {
      // 票號表跟著樹一起載：發券序是全域的（別條路線今天建的票也佔號），
      // 只重載當前路線的節點是算不出號碼的。目前班次表同理（大綱列要判定期券済了沒）。
      const [rows, serials, currentOccurrences] = await Promise.all([
        nodeRepo.listRouteTree(routeId),
        nodeRepo.listSerials(),
        nodeRepo.listCurrentOccurrences(currentDateKey(), dayStart()),
      ]);
      set({ tree: indexTree(rows, routeId), serials, currentOccurrences, loading: false, error: null });
    } catch (e) {
      set({ loading: false, error: message(e) });
    }
  },

  async refreshSerials() {
    try {
      set({ serials: await nodeRepo.listSerials() });
    } catch (e) {
      console.warn("nodeStore.refreshSerials 失敗", e);
    }
  },

  async loadToday(dateKey) {
    const key = dateKey ?? currentDateKey();
    const h = dayStart();
    try {
      // 先把定期券的班次推到位（lazy 同步 D-④-7），再聚合——否則今天的班次日還是上一班的
      await nodeRepo.syncRepeats(key, h);
      const [rows, rangeTickets, currentOccurrences, runOverrides] = await Promise.all([
        nodeRepo.listToday(key, h),
        nodeRepo.listRangeTickets(key, h),
        nodeRepo.listCurrentOccurrences(key, h),
        nodeRepo.listRunOverrides(),
      ]);
      set({ today: indexToday(rows, key), rangeTickets, currentOccurrences, runOverrides, error: null });
    } catch (e) {
      set({ error: message(e) });
    }
  },

  async loadCalendar(from, to) {
    const key = currentDateKey();
    const h = dayStart();
    const dedupe = `${from}|${to}|${key}`;
    if (calendarInflight?.key === dedupe) return calendarInflight.p;
    const p = (async () => {
      try {
        // 先把定期券的班次推到位（與 loadToday 同款；日曆的投影要吃最新的 scheduled_on）
        await nodeRepo.syncRepeats(key, h);
        // 目前班次表跟著日曆一起載（與 loadToday／reloadRoute 同一把尺）：浮層要判「這一列在講的
        // 是不是這一班」——直接進日曆頁（?page=calendar）時 loadToday 沒跑過，沒有它就會把今天
        // 剛交代掉的那一班當成歷史鎖住（蓋済之後引擎已把 scheduled_on 推到下一班）
        const [data, currentOccurrences, runOverrides] = await Promise.all([
          nodeRepo.listCalendar(from, to, { todayDateKey: key, dayStartHour: h }),
          nodeRepo.listCurrentOccurrences(key, h),
          nodeRepo.listRunOverrides(),
        ]);
        set({ calendar: { from, to, dateKey: key, ...data }, currentOccurrences, runOverrides, error: null });
      } catch (e) {
        set({ error: message(e) });
      }
    })();
    calendarInflight = { key: dedupe, p };
    try {
      await p;
    } finally {
      if (calendarInflight?.key === dedupe) calendarInflight = null;
    }
  },

  async moveToday(id, index) {
    const { today } = get();
    const ids = manualOrderIds(today.rows);
    if (!ids.includes(id)) {
      // 在 today 分區卻不在手排座標＝有時刻的票（照時刻排）；其餘是誤點區／締切區
      const row = today.byId[id];
      if (row && row.bucket === "today") return { ok: false, reason: TIME_FIXED_ORDER_MSG };
      return { ok: false, reason: "誤點區的票不能拖——要排到今天請用「排今天」" };
    }
    try {
      await nodeRepo.assignTodayPositions(reorderIds(ids, id, index));
      await get().loadToday(today.dateKey ?? undefined);
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: message(e) };
    }
  },

  async setRouteTag(ticketId, routeId) {
    const suppressUndo = isEditUndoing();
    const undoToken = allocNodeUndoToken(ticketId, suppressUndo);
    const before = suppressUndo ? null : await nodeRepo.getNode(ticketId).catch(() => null);
    try {
      await nodeRepo.setRouteTag(ticketId, routeId);
      await get().refresh();
      if (before && !suppressUndo && !isEditUndoing() && (before.route_id ?? null) !== (routeId ?? null)) {
        const prevRouteId = before.route_id ?? null;
        pushEditUndo({
          label: "修改所屬路線",
          scope: "node",
          token: undoToken,
          undo: async () => {
            await nodeRepo.setRouteTag(ticketId, prevRouteId);
            await useNodeStore.getState().refresh();
          },
        });
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: message(e) };
    }
  },

  async reschedule(id, date, opts) {
    const suppressUndo = isEditUndoing();
    const undoToken = allocNodeUndoToken(id, suppressUndo);
    const before = suppressUndo ? null : await nodeRepo.getNode(id).catch(() => null);
    try {
      await nodeRepo.reschedule(id, date, currentDateKey(), opts);
      await get().refresh();
      if (before && !suppressUndo && !isEditUndoing()) {
        const nextEnd = opts && "scheduledEnd" in opts ? (opts.scheduledEnd ?? null) : (date ? before.scheduled_end : null);
        const nextMulti = opts && "isMultiDay" in opts ? (opts.isMultiDay ? 1 : null) : before.is_multi_day;
        const changed =
          (before.scheduled_on ?? null) !== (date ?? null) ||
          (before.scheduled_end ?? null) !== (nextEnd ?? null) ||
          (before.is_multi_day ?? null) !== (nextMulti ?? null);
        if (changed) {
          const snap = {
            scheduled_on: before.scheduled_on,
            scheduled_end: before.scheduled_end,
            is_multi_day: before.is_multi_day,
            carried_from: before.carried_from,
            today_position: before.today_position,
          };
          pushEditUndo({
            label: "修改乘車日",
            scope: "node",
            token: undoToken,
            undo: async () => {
              await nodeRepo.reschedule(id, snap.scheduled_on, currentDateKey(), {
                dayStartHour: dayStart(),
                scheduledEnd: snap.scheduled_end,
                isMultiDay: snap.is_multi_day,
              });
              await nodeRepo.update(
                id,
                { carried_from: snap.carried_from, today_position: snap.today_position },
                { dateKey: currentDateKey(), dayStartHour: dayStart() },
              );
              await useNodeStore.getState().refresh();
            },
          });
        }
      }
    } catch (e) {
      set({ error: message(e) });
    }
  },

  async pullRangeTicketToToday(id, todayKeyArg) {
    const key = todayKeyArg ?? currentDateKey();
    const suppressUndo = isEditUndoing();
    const undoToken = allocNodeUndoToken(id, suppressUndo);
    const before = suppressUndo ? null : await nodeRepo.getNode(id).catch(() => null);
    try {
      await nodeRepo.reschedule(id, key, key, { scheduledEnd: null, isMultiDay: false });
      await get().refresh();
      if (before && !suppressUndo && !isEditUndoing()) {
        const snap = {
          scheduled_on: before.scheduled_on,
          scheduled_end: before.scheduled_end,
          is_multi_day: before.is_multi_day,
          carried_from: before.carried_from,
          today_position: before.today_position,
        };
        pushEditUndo({
          label: "修改乘車日",
          scope: "node",
          token: undoToken,
          undo: async () => {
            await nodeRepo.reschedule(id, snap.scheduled_on, currentDateKey(), {
              dayStartHour: dayStart(),
              scheduledEnd: snap.scheduled_end,
              isMultiDay: snap.is_multi_day,
            });
            await nodeRepo.update(
              id,
              { carried_from: snap.carried_from, today_position: snap.today_position },
              { dateKey: currentDateKey(), dayStartHour: dayStart() },
            );
            await useNodeStore.getState().refresh();
          },
        });
      }
      return { ok: true };
    } catch (e) {
      const reason = message(e);
      useUiStore.getState().showToast({ message: reason }, 4000);
      return { ok: false, reason };
    }
  },

  async refresh() {
    // 班次同步要在 Promise.all **之前**跑完（雷區 1）：reloadRoute 若讀到舊的 scheduled_on，
    // 大綱 chip 會停在上一班直到下一次 refresh。syncRepeats 冪等，loadToday 裡再跑一次也無妨。
    try {
      await nodeRepo.syncRepeats(currentDateKey(), dayStart());
    } catch (e) {
      set({ error: message(e) });
    }
    // 第四項：日曆載過區間就同區間重載——浮層裡蓋章／推遲／運休之後格子才會跟著動（M3 ⑤）
    const cal = get().calendar;
    await Promise.all([
      get().loadSidebar(),
      get().reloadRoute(),
      get().loadToday(get().today.dateKey ?? undefined),
      cal.from && cal.to ? get().loadCalendar(cal.from, cal.to) : Promise.resolve(),
    ]);
    set((s) => ({ refreshSeq: s.refreshSeq + 1 }));
  },

  async setArrival(writes) {
    if (!writes.length) return { ok: true };
    try {
      await nodeRepo.setArrival(writes);
    } catch (e) {
      return { ok: false, reason: message(e) };
    }
    const cur = get().routeId;
    const leaving = cur !== null && writes.some((w) => w.id === cur && w.arrived_on !== null);
    await get().loadSidebar();
    // 換路線不是使用者要看那條（接縫班 D-主-282）：從路線一覽收進車庫時留在一覽
    if (leaving) await get().openRoute(get().liveRoutes[0]?.id ?? null, { keepView: true });
    await get().refresh();
    return { ok: true };
  },

  async createNode(input) {
    try {
      const row = await nodeRepo.create(input);
      await get().refresh();
      return row;
    } catch (e) {
      set({ error: message(e) });
      return null;
    }
  },

  async updateNode(id, patch, opts) {
    // 執行日一律改道 reschedule：繰越（carried_from）與今日序清空的規則只留一份，
    // 側板日期 chip／T／Shift+T／推遲 popover 走哪條路進來都一樣。
    // repeat_rule 同理改道 setRepeatRule（身分驗證＋掛規則後立刻算目前班次日只留一份，M3 ④）。
    const { scheduled_on, scheduled_end, is_multi_day, repeat_rule, ...rest } = patch;
    const hasScheduleChange = "scheduled_on" in patch || "scheduled_end" in patch || "is_multi_day" in patch;
    const suppressUndo = isEditUndoing();
    const undoToken = allocNodeUndoToken(id, suppressUndo);
    const needBefore = !suppressUndo || (hasScheduleChange && (opts?.backfill || !("scheduled_on" in patch) || !("scheduled_end" in patch)));
    const before = needBefore ? await nodeRepo.getNode(id).catch(() => null) : null;
    let backfilled = false;

    if (hasScheduleChange) {
      // 定期券在這裡會被 repository throw 掉（D-④-3）。那不是「壞掉」而是一句指路：
      // 走 toast＋ActionResult，不寫 error 欄位（紅字橫幅是常駐的，要等下一次成功 refresh 才清）。
      try {
        // 磨光⑦（D-主-67）：日期欄親手選了今天以前 ⇒ 補記（repository 判條件、同一個交易裡済在那一天）
        const targetStart = "scheduled_on" in patch ? (scheduled_on ?? null) : (before?.scheduled_on ?? null);
        const targetEnd = "scheduled_end" in patch
          ? (scheduled_end ?? null)
          : ("scheduled_on" in patch ? undefined : (before?.scheduled_end ?? null));
        const targetMultiDay = "is_multi_day" in patch ? (is_multi_day ? 1 : null) : undefined;
        const r = await nodeRepo.reschedule(id, targetStart, currentDateKey(), {
          backfill: opts?.backfill === true && "scheduled_on" in patch,
          dayStartHour: dayStart(),
          scheduledEnd: targetEnd,
          isMultiDay: targetMultiDay,
        });
        backfilled = r.backfilled;
        if (r.backfilled && before && scheduled_on) showBackfillToast(id, scheduled_on, before, undoToken);
      } catch (e) {
        const reason = message(e);
        useUiStore.getState().showToast({ message: reason }, 4000);
        await get().refresh(); // 讓畫面退回庫裡的真相（別停在使用者剛打的那個日子）
        return { ok: false, reason };
      }
    }
    try {
      if ("repeat_rule" in patch) {
        const rule = parseRule(repeat_rule ?? null);
        if (repeat_rule && repeat_rule.trim() && !rule) throw new Error("重複設定的格式不對");
        await nodeRepo.setRepeatRule(id, rule, currentDateKey(), dayStart());
      }
      // dateKey／dayStartHour 帶進去：mood 會鏡射到定期券的目前班次，日界線要與畫面同一把尺
      if (Object.keys(rest).length) {
        await nodeRepo.update(id, rest, { dateKey: currentDateKey(), dayStartHour: dayStart() });
      }
      await get().refresh();
      if (before && !suppressUndo && !isEditUndoing() && nodePatchHasChange(before, patch)) {
        const prevRest: NodePatch = {};
        for (const k of Object.keys(rest) as Array<keyof typeof rest>) {
          if (rest[k] !== undefined) {
            (prevRest as Record<string, unknown>)[k] = before[k];
          }
        }
        if (hasScheduleChange) {
          prevRest.carried_from = before.carried_from;
          prevRest.today_position = before.today_position;
          if (backfilled && before.status !== "todo") {
            prevRest.status = before.status;
          }
        }
        const hadRepeat = "repeat_rule" in patch;
        const prevRepeat = before.repeat_rule;
        const prevSched = {
          scheduled_on: before.scheduled_on,
          scheduled_end: before.scheduled_end,
          is_multi_day: before.is_multi_day,
        };
        const wasBackfilled = backfilled;
        pushEditUndo({
          label: describeNodePatchLabel(patch),
          scope: "node",
          token: undoToken,
          undo: async () => {
            if (wasBackfilled) {
              await nodeRepo.setCompleted(id, false, { dateKey: currentDateKey(), dayStartHour: dayStart() });
            }
            if (hasScheduleChange) {
              await nodeRepo.reschedule(id, prevSched.scheduled_on, currentDateKey(), {
                dayStartHour: dayStart(),
                scheduledEnd: prevSched.scheduled_end,
                isMultiDay: prevSched.is_multi_day,
              });
            }
            if (hadRepeat) {
              await nodeRepo.setRepeatRule(id, parseRule(prevRepeat), currentDateKey(), dayStart());
            }
            if (Object.keys(prevRest).length) {
              await nodeRepo.update(id, prevRest, { dateKey: currentDateKey(), dayStartHour: dayStart() });
            }
            await useNodeStore.getState().refresh();
          },
        });
      }
      return { ok: true };
    } catch (e) {
      const reason = message(e);
      if ("scheduled_time" in patch) {
        // 「幾點」被 repository 擋下（TIME_FORMAT_MSG 等）：一句指路，toast 就夠，不寫常駐的 error 橫幅（同 scheduled_on）
        useUiStore.getState().showToast({ message: reason }, 4000);
        await get().refresh(); // 畫面退回庫裡的真相
        return { ok: false, reason };
      }
      set({ error: reason });
      return { ok: false, reason };
    }
  },

  async moveNode(id, newParentId, index, newKind) {
    try {
      await nodeRepo.move(id, newParentId, index, newKind);
      await get().refresh();
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: message(e) };
    }
  },

  async moveToAnchor(ids, parentId, anchor, opts) {
    if (!ids.length) return { ok: true };
    try {
      const parent = parentId ? await nodeRepo.getNode(parentId) : null;
      if (parentId && (!parent || parent.deleted_at)) return { ok: false, reason: "要放進去的地方已經不在了" };
      const fetched = new Map<string, NodeRow>();
      const parentMap = new Map<string, string | null>();
      for (const id of ids) {
        const node = await nodeRepo.getNode(id);
        if (!node || node.deleted_at) return { ok: false, reason: "找不到這個項目" };
        fetched.set(id, node);
        parentMap.set(id, node.parent_id);
        let cur = node.parent_id;
        const seen = new Set<string>([id]);
        while (cur && !seen.has(cur) && !parentMap.has(cur)) {
          seen.add(cur);
          const p = await nodeRepo.getNode(cur);
          const next = p && p.deleted_at === null ? p.parent_id : null;
          parentMap.set(cur, next);
          cur = next;
        }
      }
      // Bug 1 ＋ 操作 8：樹祖先去重，避免把父列車與子車票拆開攤平
      const rootIds = dedupeSubtreeRoots(ids, (id) => parentMap.get(id) ?? null);
      const items: MoveManyItem[] = [];
      for (const id of rootIds) {
        const node = fetched.get(id)!;
        if (opts?.kind) {
          items.push({ id, parentId, kind: opts.kind });
        } else if (node.kind === "ticket" && (!parent || parent.kind === "route")) {
          // 路線最上層的車票＝掛這條路線標籤的臨時車票；根層的車票＝收件匣（同一筆寫入換標籤）
          items.push({ id, parentId: null, routeTag: parent ? parent.id : null });
        } else if (!parent) {
          if (!allowedChildKinds(null).includes(node.kind)) return { ok: false, reason: "這個項目不能放在那裡" };
          items.push({ id, parentId: null });
        } else {
          const kind = adaptKind(node.kind, parent.kind);
          if (!kind) return { ok: false, reason: "這個項目不能放在那裡" };
          items.push({ id, parentId: parent.id, ...(kind !== node.kind ? { kind } : {}) });
        }
      }
      await nodeRepo.moveMany(items, anchor);
      await get().refresh();
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: message(e) };
    }
  },

  async reorder(id, delta) {
    const { tree, routeId } = get();
    const node = tree.byId[id];
    if (!node) return { ok: false, reason: "找不到這個項目" };
    const { siblings, index } = siblingsOf(tree, routeId, id);
    const j = index + delta;
    if (j < 0 || j >= siblings.length) return { ok: false, reason: delta < 0 ? "已經在最上面" : "已經在最下面" };
    // 顯示清單拿掉自己之後：往上＝鄰居那一格（j），往下＝鄰居的下一格（也是 j）。不再拿鄰居的 position（#119：鄰居可能是另一套編號）
    return get().moveNode(id, node.parent_id, j);
  },

  async indent(id) {
    const { tree, routeId } = get();
    const node = tree.byId[id];
    if (!node) return { ok: false, reason: "找不到這個項目" };
    const { siblings, index } = siblingsOf(tree, routeId, id);
    if (index <= 0) return { ok: false, reason: "上面沒有可以放進去的項目" };
    const prev = tree.byId[siblings[index - 1]];
    if (!canHaveChildren(prev.kind) && prev.kind !== "ticket") return { ok: false, reason: "車票／車站底下不能再放項目" };
    const newKind = adaptKind(node.kind, prev.kind);
    if (!newKind) return { ok: false, reason: "這個項目不能放在那裡" };
    // 上一個兄弟的最後一格
    const kids = tree.childrenOf[prev.id] ?? [];
    return get().moveNode(id, prev.id, kids.length, newKind);
  },

  async outdent(id) {
    const { tree, routeId } = get();
    const node = tree.byId[id];
    if (!node) return { ok: false, reason: "找不到這個項目" };
    if (!node.parent_id || node.parent_id === routeId || !tree.byId[node.parent_id]) {
      // 磨光⑤ B1：指得到的入口（大綱列 ⋯／側板操作列都有「移動到…」）
      return { ok: false, reason: "已經在路線最上層——要換路線，用 ⋯ 選單的「移動到…」" };
    }
    const parent = tree.byId[node.parent_id];
    const gpId = parent.parent_id;
    const gpKind: NodeKind = gpId && gpId !== routeId && tree.byId[gpId] ? tree.byId[gpId].kind : "route";
    const hasKids = (tree.childrenOf[id]?.length ?? 0) > 0;
    const newKind =
      (node.kind === "ticket" || (node.kind === "car" && !hasKids)) && (gpKind === "route" || gpKind === "branch")
        ? "ticket"
        : adaptKind(node.kind, gpKind);
    if (!newKind) return { ok: false, reason: "這個項目不能移到那一層" };
    // 祖父層、父節點的下一格（祖父層的顯示清單：路線最上層＝roots，否則祖父的子節點）
    const gpList = gpId && gpId !== routeId && tree.byId[gpId] ? (tree.childrenOf[gpId] ?? []) : tree.roots;
    const at = gpList.indexOf(parent.id);
    return get().moveNode(id, gpId ?? routeId, at >= 0 ? at + 1 : gpList.length, newKind);
  },

  async setKind(id, kind) {
    try {
      await nodeRepo.setKind(id, kind);
      await get().refresh();
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: message(e) };
    }
  },

  async deleteNode(id) {
    try {
      const ids = await nodeRepo.softDelete(id);
      // 連按第二下回 []：不能蓋掉第一下的收據，那個 toast 的「復原」還要用
      if (ids.length) set({ lastDeleted: ids });
      await get().refresh();
      return ids;
    } catch (e) {
      set({ error: message(e) });
      return [];
    }
  },

  async undoDelete() {
    const ids = get().lastDeleted;
    if (!ids) return;
    try {
      await nodeRepo.restore(ids);
      set({ lastDeleted: null });
      await get().refresh();
    } catch (e) {
      set({ error: message(e) });
    }
  },

  async restoreNodes(ids) {
    try {
      await nodeRepo.restore(ids);
      // 放回的正好是單格記的那一批才清（別的刀還在等 undoDelete 就留著）
      if (get().lastDeleted?.[0] === ids[0]) set({ lastDeleted: null });
      await get().refresh();
    } catch (e) {
      set({ error: message(e) });
    }
  },

  async setCompleted(id, done, cascade) {
    if (settling.has(id)) return;
    settling.add(id);
    const before = isEditUndoing() ? null : await nodeRepo.getNode(id).catch(() => null);
    const prevOpenKids = cascade && done && !isEditUndoing() ? collectOpenDescendants(get().tree, id) : [];
    try {
      // dateKey／dayStartHour 帶進去：定期券的済蓋在「今天這一班」上，日界線要與畫面同一把尺
      await nodeRepo.setCompleted(id, done, { cascade, dateKey: currentDateKey(), dayStartHour: dayStart() });
      await get().refresh();
      if (done) useMoodStore.getState().notifyStamped();
      if (before && !isEditUndoing()) {
        const isRepeating = Boolean(parseRule(before.repeat_rule));
        const prevStatus = before.status;
        pushEditUndo({
          label: done ? "蓋済" : "取消済",
          scope: "node",
          undo: async () => {
            await nodeRepo.setCompleted(id, !done, { dateKey: currentDateKey(), dayStartHour: dayStart() });
            if (done && !isRepeating && prevStatus !== "todo" && prevStatus !== "done") {
              await nodeRepo.update(id, { status: prevStatus }, { dateKey: currentDateKey(), dayStartHour: dayStart() });
            }
            for (const kid of prevOpenKids) {
              await nodeRepo.setCompleted(kid.id, false, { dateKey: currentDateKey(), dayStartHour: dayStart() });
              if (kid.status !== "todo") {
                await nodeRepo.update(kid.id, { status: kid.status }, { dateKey: currentDateKey(), dayStartHour: dayStart() });
              }
            }
            if (done && useUiStore.getState().completeCardFor === id) {
              useUiStore.getState().setCompleteCardFor(null);
            }
            await useNodeStore.getState().refresh();
          },
        });
      }
    } catch (e) {
      set({ error: message(e) });
    } finally {
      settling.delete(id);
    }
  },

  async setRepeatRule(id, rule) {
    const suppressUndo = isEditUndoing();
    const undoToken = allocNodeUndoToken(id, suppressUndo);
    const before = suppressUndo ? null : await nodeRepo.getNode(id).catch(() => null);
    try {
      await nodeRepo.setRepeatRule(id, rule, currentDateKey(), dayStart());
      await get().refresh();
      if (before && !suppressUndo && !isEditUndoing()) {
        const prevRule = parseRule(before.repeat_rule);
        pushEditUndo({
          label: "修改定期規則",
          scope: "node",
          token: undoToken,
          undo: async () => {
            await nodeRepo.setRepeatRule(id, prevRule, currentDateKey(), dayStart());
            await useNodeStore.getState().refresh();
          },
        });
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: message(e) };
    }
  },

  async moveOccurrence(id, from, to) {
    if (settling.has(id)) return { ok: true };
    settling.add(id);
    try {
      await nodeRepo.moveOccurrence(id, from, to, currentDateKey(), dayStart());
      await get().refresh();
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: message(e) };
    } finally {
      settling.delete(id);
    }
  },

  async skipOccurrence(id, skip, dueOn) {
    // 同 setCompleted：上一筆還在寫＝不理（不算失敗、不吐字）
    if (settling.has(id)) return { ok: true };
    const suppressUndo = isEditUndoing();
    const undoToken = allocNodeUndoToken(id, suppressUndo);
    settling.add(id);
    try {
      await nodeRepo.skipOccurrence(id, skip, currentDateKey(), dayStart(), dueOn);
      await get().refresh();
      if (!suppressUndo && !isEditUndoing()) {
        pushEditUndo({
          label: skip ? "本班運休" : "取消運休",
          scope: "node",
          token: undoToken,
          undo: async () => {
            await nodeRepo.skipOccurrence(id, !skip, currentDateKey(), dayStart(), dueOn);
            await useNodeStore.getState().refresh();
          },
        });
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: message(e) };
    } finally {
      settling.delete(id);
    }
  },

  async setRunTime(id, dueOn, time) {
    const suppressUndo = isEditUndoing();
    const undoToken = allocNodeUndoToken(id, suppressUndo);
    const before = suppressUndo ? null : await nodeRepo.getNode(id).catch(() => null);
    try {
      await nodeRepo.setRunTime(id, dueOn, time, dayStart());
      await get().refresh();
      if (before && !suppressUndo && !isEditUndoing()) {
        const wasOverridden = isTimeOverridden(before, dueOn);
        const prevTime = wasOverridden ? effectiveTime(before, dueOn) : null;
        pushEditUndo({
          label: "修改本班時刻",
          scope: "node",
          token: undoToken,
          undo: async () => {
            if (wasOverridden) await nodeRepo.setRunTime(id, dueOn, prevTime, dayStart());
            else await nodeRepo.clearRunTime(id, dueOn);
            await useNodeStore.getState().refresh();
          },
        });
      }
      return { ok: true };
    } catch (e) {
      const reason = message(e);
      useUiStore.getState().showToast({ message: reason }, 4000);
      return { ok: false, reason };
    }
  },

  async clearRunTime(id, dueOn) {
    const suppressUndo = isEditUndoing();
    const undoToken = allocNodeUndoToken(id, suppressUndo);
    const before = suppressUndo ? null : await nodeRepo.getNode(id).catch(() => null);
    const wasOverridden = before ? isTimeOverridden(before, dueOn) : false;
    const prevTime = before && wasOverridden ? effectiveTime(before, dueOn) : null;
    try {
      await nodeRepo.clearRunTime(id, dueOn);
      await get().refresh();
      if (wasOverridden && !suppressUndo && !isEditUndoing()) {
        pushEditUndo({
          label: "改回每班時刻",
          scope: "node",
          token: undoToken,
          undo: async () => {
            await nodeRepo.setRunTime(id, dueOn, prevTime, dayStart());
            await useNodeStore.getState().refresh();
          },
        });
      }
      return { ok: true };
    } catch (e) {
      const reason = message(e);
      useUiStore.getState().showToast({ message: reason }, 4000);
      return { ok: false, reason };
    }
  },

  async setRunCustomTitle(nodeId, dueOn, customTitle) {
    const suppressUndo = isEditUndoing();
    const undoToken = allocNodeUndoToken(nodeId, suppressUndo);
    const prevTitle = get().runOverrides.find((r) => r.node_id === nodeId && r.due_on === dueOn)?.custom_title ?? null;
    try {
      await nodeRepo.setRunCustomTitle(nodeId, dueOn, customTitle);
      await get().refresh();
      const nextNorm = customTitle?.trim() || null;
      if (!suppressUndo && !isEditUndoing() && (prevTitle ?? null) !== nextNorm) {
        pushEditUndo({
          label: "修改本班內容",
          scope: "node",
          token: undoToken,
          undo: async () => {
            await nodeRepo.setRunCustomTitle(nodeId, dueOn, prevTitle);
            await useNodeStore.getState().refresh();
          },
        });
      }
      return { ok: true };
    } catch (e) {
      const reason = message(e);
      useUiStore.getState().showToast({ message: reason }, 4000);
      return { ok: false, reason };
    }
  },

  async seatTicketIntoSlot(slotNodeId, dueOn, ticketId) {
    try {
      await nodeRepo.seatTicketIntoSlot(slotNodeId, dueOn, ticketId);
      await get().refresh();
      return { ok: true };
    } catch (e) {
      const reason = message(e);
      useUiStore.getState().showToast({ message: reason }, 4000);
      return { ok: false, reason };
    }
  },

  async releaseSeatedSlot(slotNodeId, dueOn) {
    try {
      await nodeRepo.releaseSeatedSlot(slotNodeId, dueOn);
      await get().refresh();
      return { ok: true };
    } catch (e) {
      const reason = message(e);
      useUiStore.getState().showToast({ message: reason }, 4000);
      return { ok: false, reason };
    }
  },

  async searchNodes(query) {
    try {
      return await nodeRepo.search(query);
    } catch (e) {
      set({ error: message(e) });
      return [];
    }
  },

  async loadWorkLogs(nodeId) {
    try {
      const logs = await nodeRepo.listWorkLogs(nodeId);
      set((s) => ({ workLogs: { ...s.workLogs, [nodeId]: logs } }));
    } catch (e) {
      set({ error: message(e) });
    }
  },

  async addWorkLog(nodeId, body) {
    if (!body.trim()) return false;
    try {
      await nodeRepo.addWorkLog(nodeId, body);
    } catch (e) {
      set({ error: message(e) });
      return false;
    }
    // 寫進去就算成功：重載清單失敗由 loadWorkLogs 自己寫 error 列，不改這次的結果
    await get().loadWorkLogs(nodeId);
    return true;
  },
}));
