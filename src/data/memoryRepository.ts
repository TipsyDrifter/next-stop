/**
 * MemoryNodeRepository／MemorySettingsRepository——NodeRepository／SettingsRepository 的記憶體實作。
 *
 * 用途：純瀏覽器預覽（`?mock=1` 或 `VITE_MOCK=1`）時頂替 SQLite，不需 Tauri 橋接就能看到完整 UI。
 * 語義逐一對齊 sqliteNodeRepository.ts（排序、position 計算、line_id／route_id 快取、子樹操作、
 * 驗證訊息），讓 store／UI 在兩種後端下行為一致；重新整理頁面即重置（不持久化）。
 * 資料進出一律複製（跟 SQLite 每次 select 都是新物件一樣），UI 拿到的 row 改了也不會污染內部狀態。
 */
import { nowUtcIso, uuid } from "../lib/db";
import { DEFAULT_DAY_START_HOUR, addDays, dayWindow, todayKey } from "../lib/date";
import {
  TIME_OVERRIDE_INHERIT_HHMM,
  TIME_REPEAT_ONLY_MSG,
  assertClockWritable,
  hasRepeatRule,
  manualOrderIds,
  parseTimeOverrides,
  type RunOverrideRecord,
  type TimeOverrideRow,
} from "../domain/scheduledTime";
import { compareRangeDrawerRows, normalizeDateRange } from "../domain/dateRange";
import { promotedKindForParent } from "../domain/node";
import { dedupeSubtreeRoots } from "../domain/moveTo";
import {
  KIND_LABEL,
  allowedChildKinds,
  childKindSwaps,
  afterRule,
  currentDue,
  daysBetween,
  fixedRule,
  keptMoves,
  parseRule,
  runMoveBlock,
  sameSchedule,
  serializeRule,
  withMoves,
  withRunMoved,
  type Mood,
  type NodeKind,
  type NodeRow,
  type Occurrence,
  type OccurrenceStatus,
  type RepeatRule,
  type WorkLog,
  type WorkLogEvent,
} from "../domain";
import type {
  CalendarData,
  CreateNodeInput,
  CurrentOccurrence,
  MoveManyItem,
  NodePatch,
  NodeRepository,
  RescheduleOpts,
  RescheduleResult,
  RouteProgress,
  RouteMemberRow,
  TaskHolderRow,
  ScheduleBounds,
  ScheduleEntry,
  SidebarData,
  TaskSlotSeed,
  TodayRow,
} from "./nodeRepository";
import type { FullSearchHit } from "../domain/fullSearch";
import type { TaskRow } from "../domain/taskFilter";
import { depotRouteIds, inDepot, type ArrivalWrite } from "../domain/depot";
import {
  compareCreated,
  compareSiblings,
  groupFor,
  inGroup,
  isOrderedGroup,
  sameGroup,
  type SiblingGroup,
  type SlotAnchor,
} from "../domain/nodeOrder";
import { keysForSlot, planSortKeyBackfill, slotFromAnchor, type KeyWrite } from "../domain/nodeSortKey";
import { STARTER_LINES } from "../domain/starterLines";
import {
  applyTodaySeating,
  applyTodaySlotRowFields,
  attachTimeOverrides,
  backfillAtOf,
  buildCalendar,
  buildRouteProgress,
  buildRouteOpenCounts,
  buildSchedule,
  buildScheduleBounds,
  buildSerialMap,
  compareTodayRows,
  groupTaskSlotsByNode,
  pickTodayOccurrence,
  qualifiesForNonRepeatToday,
  reorderIds,
  resolveSkipDate,
  retiredScheduledOn,
  retiredWasDueToday,
  toCurrentOccurrence,
  todayBucketOf,
  endedCompletedAt,
  endedKidsToReopen,
  planRunReset,
  planRunRestore,
  runEnded,
  NESTED_REPEAT_MSG,
  REPEATABLE_KINDS,
  REPEAT_ONLY_MSG,
  REPEAT_RESCHEDULE_MSG,
  type RunKid,
} from "./nodeRepository";
import type { SettingsRepository } from "./settingsRepository";

// repeat_rule 不在這裡：寫規則的唯一入口是 setRepeatRule（patch 收到會改道，M3 ④）
const PATCHABLE = new Set<string>([
  "name", "description", "color", "code", "status", "scheduled_on", "scheduled_end", "is_multi_day", "due_on", "priority",
  "estimate_min", "progress", "time_spent_min", "mood", "expected_on", "arrived_on",
  "carried_from", "route_id", "scheduled_time", "today_position", "station_id", "is_placeholder",
]);

const isAlive = (n: { deleted_at: string | null }): boolean => n.deleted_at === null;

/** 同 SQLite 版的 move 計畫（驗證過、還沒寫） */
interface MemPlannedMove {
  node: NodeRow;
  newParent: NodeRow | null;
  kind: NodeKind;
  sub: string[];
  lineId: string | null;
  routeId: string | null;
  group: SiblingGroup;
  promotedNewParent?: { id: string; kind: "train" | "car"; parentId: string | null } | null;
}

const clone = <T extends object>(o: T): T => ({ ...o });

export class MemoryNodeRepository implements NodeRepository {
  private readonly nodes = new Map<string, NodeRow>();
  private readonly logs = new Map<string, WorkLog>();
  /** 班次記錄（M3 ④）；反悔＝soft delete，同一班次可再蓋（同 occurrences 表的部分唯一索引） */
  private readonly occ = new Map<string, Occurrence>();
  /**
   * 逐班時刻覆寫列（D-主-120；同 node_time_overrides 表）。鍵＝`${node_id}|${due_on}`——SQLite 版的 id 是同一個 name 的
   * uuid v5；記憶體版不同步，鍵本身就決定「同一班同一列」，不必真的算 uuid（那是 async，寫入核心是同步的）。
   *
   * 讀取面：`NodeRow.time_overrides` 在這裡當**推導快取**存著（列一變就重摺，見 refreshOverrides），讀取路徑照舊複製節點即可；
   * SQLite 版則是每次讀取時從列摺（舊欄停用）。兩邊摺法同一支 attachTimeOverrides。
   */
  private readonly ovr = new Map<
    string,
    TimeOverrideRow & {
      id: string;
      custom_title: string | null;
      seated_node_id: string | null;
      deleted_at: string | null;
      created_at: string;
      updated_at: string;
    }
  >();
  /** 存量搬移做過了沒（SQLite 版是 settings 的本地鍵；記憶體版不持久化，記在實例上） */
  private ovrBackfilled = false;
  /** 排序鍵存量回填做過了沒（同 ovrBackfilled，記在實例上） */
  private sortKeyBackfilled = false;
  /** 葉節點車票存量回填做過了沒（同 sortKeyBackfilled，記在實例上） */
  private leafTicketBackfilled = false;
  /** 種子載入期間用的假時鐘（每筆 +1s，讓 created_at 有序、看起來像上週建的）；null＝用真實時間 */
  private seedClock: number | null = null;
  private taskSlotsProvider: (() => readonly TaskSlotSeed[] | Promise<readonly TaskSlotSeed[]>) | null = null;

  setTaskSlotsProvider(provider: (() => readonly TaskSlotSeed[] | Promise<readonly TaskSlotSeed[]>) | null): void {
    this.taskSlotsProvider = provider;
  }

  private async readTaskSlots(): Promise<readonly TaskSlotSeed[]> {
    if (!this.taskSlotsProvider) return [];
    return await this.taskSlotsProvider();
  }

  // ───────────── 讀取 ─────────────

  async listSidebar(): Promise<SidebarData> {
    this.backfillSortKeys();
    const rows = this.alive()
      .filter((n) => n.kind === "line" || n.kind === "route" || n.kind === "station")
      .sort(compareSiblings)
      .map(clone);
    return {
      lines: rows.filter((r) => r.kind === "line"),
      routes: rows.filter((r) => r.kind === "route"),
      stations: rows.filter((r) => r.kind === "station"),
    };
  }

  /** 丁 D-主-241：同 SQLite 版（路線樹裡活著的節點，四欄） */
  async listRouteMembers(): Promise<RouteMemberRow[]> {
    this.ensureLeafTicketBackfill();
    return this.alive()
      .filter((n) => n.route_id !== null && n.kind !== "station")
      .map((n) => ({ id: n.id, kind: n.kind, status: n.status, route_id: n.route_id }));
  }

  async listTasks(): Promise<TaskRow[]> {
    this.ensureLeafTicketBackfill();
    this.backfillSortKeys();
    const alive = this.alive();
    const parents = new Set(alive.map((n) => n.parent_id));
    return alive
      .filter((n) => n.kind === "ticket" || n.kind === "train" || n.kind === "car")
      .sort(compareSiblings)
      .map((n): TaskRow => ({ ...clone(n), has_kids: parents.has(n.id) }));
  }

  async listTaskHolders(): Promise<TaskHolderRow[]> {
    this.ensureLeafTicketBackfill();
    this.backfillSortKeys();
    return this.alive()
      .filter((n) => n.kind === "branch" || n.kind === "train" || n.kind === "car")
      .sort(compareSiblings)
      .map((n) => ({ id: n.id, name: n.name, parent_id: n.parent_id }));
  }

  async listChildren(parentId: string): Promise<NodeRow[]> {
    this.ensureLeafTicketBackfill();
    this.backfillSortKeys();
    return this.alive()
      .filter((n) => n.parent_id === parentId && n.kind !== "station")
      .sort(compareSiblings)
      .map(clone);
  }

  async listRouteTree(routeId: string): Promise<NodeRow[]> {
    this.ensureLeafTicketBackfill();
    this.backfillSortKeys();
    return this.alive()
      .filter((n) => n.route_id === routeId && n.kind !== "station")
      .sort(compareSiblings)
      .map(clone);
  }

  async listSerials(): Promise<Record<string, string>> {
    this.ensureLeafTicketBackfill();
    // 與 SQLite 版逐條對齊：餵存活全集，發券 kind 的過濾在 buildSerialMap 裡（同一份 SERIAL_KINDS）
    return buildSerialMap(this.alive());
  }

  async getNode(id: string): Promise<NodeRow | null> {
    this.ensureLeafTicketBackfill();
    const n = this.nodes.get(id);
    return n ? clone(n) : null;
  }

  // ───────────── 寫入（async 殼，核心為同步；種子載入直接呼叫同步核心）─────────────

  async countAllNodes(): Promise<number> {
    return this.nodes.size;
  }

  async ensureStarterLines(): Promise<boolean> {
    if (this.nodes.size > 0) return false;
    for (const l of STARTER_LINES) this.insert({ kind: "line", name: l.name, parentId: null, color: null, code: null }, l.id);
    return true;
  }

  async create(input: CreateNodeInput): Promise<NodeRow> {
    this.ensureLeafTicketBackfill();
    return clone(this.insert(input));
  }

  async update(id: string, patch: NodePatch, opts?: { dateKey?: string; dayStartHour?: number }): Promise<void> {
    // 主線②：時刻驗格式＋範圍，且不拿 `?? 3` 的預設當範圍（與 SQLite 版同一句）
    if ("scheduled_time" in patch) assertClockWritable(patch.scheduled_time ?? null, opts?.dayStartHour);
    const dayStartHour = opts?.dayStartHour ?? 3;
    this.patch(id, patch, opts?.dateKey ?? todayKey(dayStartHour), dayStartHour);
  }

  async setKind(id: string, kind: NodeKind): Promise<void> {
    const node = this.nodes.get(id);
    if (!node) throw new Error("節點不存在");
    if (node.kind === kind) return;
    // 操作 2：根層帶路線標籤的車票（parent_id=null, route_id!=null）轉支線／列車時，同步將 parent_id 寫為 route_id
    let parent = node.parent_id ? (this.nodes.get(node.parent_id) ?? null) : null;
    let attachRouteId: string | undefined;
    let attachLineId: string | null | undefined;
    if (!parent && node.kind === "ticket" && node.route_id && (kind === "branch" || kind === "train")) {
      const route = this.nodes.get(node.route_id) ?? null;
      if (route && isAlive(route) && route.kind === "route") {
        parent = route;
        attachRouteId = route.id;
        attachLineId = route.line_id;
      }
    }
    if (!allowedChildKinds(parent ? parent.kind : null).includes(kind) && !(parent?.kind === "route" && kind === "ticket")) {
      throw new Error(`${KIND_LABEL[kind]} 不能掛在 ${parent ? KIND_LABEL[parent.kind] : "根層"} 底下`);
    }
    // 丁 D-主-246：同 SQLite 版——直屬子項跟著換（車廂⇄列車），轉成支線清掉日期、時刻、重複
    const kids = this.alive().filter((n) => n.parent_id === id);
    const plan = childKindSwaps(kind, kids.map((k) => k.kind));
    if ("why" in plan) throw new Error(plan.why);
    const now = this.now();
    const cleared = kind === "branch" ? { scheduled_on: null, due_on: null, scheduled_time: null, repeat_rule: null } : {};
    const attached = attachRouteId ? { parent_id: attachRouteId, line_id: attachLineId ?? null } : {};
    this.nodes.set(id, { ...node, kind, ...attached, ...cleared, updated_at: now });
    for (const k of kids) {
      const to = plan.swaps[k.kind];
      if (to) this.nodes.set(k.id, { ...k, kind: to, updated_at: now });
    }
  }

  async move(id: string, newParentId: string | null, index: number, newKind?: NodeKind): Promise<void> {
    this.backfillSortKeys();
    const p = this.planMove(id, newParentId, newKind);
    const now = this.now();
    let key: string | null = null;
    if (isOrderedGroup(p.group)) {
      // 同 SQLite 版：index＝目的地顯示群組（拿掉自己之後）的第幾格；擋路的同鍵／沒鍵鄰居才一起寫
      const order = this.groupRows(p.group).map((n) => ({ id: n.id, key: n.sort_key }));
      const writes = keysForSlot(order, [id], index);
      key = writes.find((w) => w.id === id)?.key ?? null;
      this.applyKeyWrites(writes.filter((w) => w.id !== id), now);
    }
    const oldParentId = p.node.parent_id;
    this.applyMove(p, key, now);
    if (oldParentId && oldParentId !== (p.newParent?.id ?? null)) {
      this.demoteIfChildless(oldParentId, now);
    }
  }

  async moveMany(items: readonly MoveManyItem[], anchor: SlotAnchor): Promise<void> {
    if (!items.length) return;
    this.backfillSortKeys();
    const rawIds = items.map((x) => x.id);
    if (new Set(rawIds).size !== rawIds.length) throw new Error("同一個項目選了兩次");
    // Bug 1 ＋ 操作 8：樹祖先去重，祖先與子孫同時傳入時剔除子孫，整棵子樹隨祖先原封不動搬遷
    const rootIdSet = new Set(
      dedupeSubtreeRoots(rawIds, (id) => {
        const n = this.nodes.get(id);
        return n && isAlive(n) ? n.parent_id : null;
      }),
    );
    const rootItems = items.filter((it) => rootIdSet.has(it.id));
    const ids = rootItems.map((x) => x.id);
    // 先全部驗完才動手（同 SQLite 版的一個批次：一張不行就整批不寫）
    const plans = rootItems.map((it) => this.planMove(it.id, it.parentId, it.kind, it.routeTag));
    const group = plans[0].group;
    if (plans.some((p) => !sameGroup(p.group, group))) throw new Error("選到的項目放不進同一個地方");
    const now = this.now();
    const keyOf = new Map<string, string>();
    if (isOrderedGroup(group)) {
      const moving = new Set(ids);
      const order = this.groupRows(group);
      const index = slotFromAnchor(order.filter((n) => !moving.has(n.id)).map((n) => n.id), anchor);
      const writes = keysForSlot(order.map((n) => ({ id: n.id, key: n.sort_key })), ids, index);
      for (const w of writes) if (moving.has(w.id)) keyOf.set(w.id, w.key);
      this.applyKeyWrites(writes.filter((w) => !moving.has(w.id)), now);
    }
    const oldParentIds = new Set<string>();
    const promotedIds = new Set<string>();
    const newParentIds = new Set<string>();
    for (const p of plans) {
      if (p.newParent) newParentIds.add(p.newParent.id);
      if (p.promotedNewParent) promotedIds.add(p.promotedNewParent.id);
      if (p.node.parent_id && p.node.parent_id !== (p.newParent?.id ?? null)) {
        oldParentIds.add(p.node.parent_id);
      }
      this.applyMove(p, keyOf.get(p.node.id) ?? null, now);
    }
    for (const oldParentId of oldParentIds) {
      if (!newParentIds.has(oldParentId) && !promotedIds.has(oldParentId)) this.demoteIfChildless(oldParentId, now);
    }
  }

  async listSiblingIds(id: string): Promise<string[]> {
    this.backfillSortKeys();
    const node = this.nodes.get(id);
    if (!node || !isAlive(node)) return [];
    return this.groupRows(this.groupOfNode(node)).map((n) => n.id);
  }

  /** 同 SQLite 版 planMove：驗證、算快取與目的地群組（不寫） */
  private planMove(id: string, newParentId: string | null, newKind?: NodeKind, routeTag?: string | null): MemPlannedMove {
    const node = this.nodes.get(id);
    if (!node) throw new Error("節點不存在");
    let newParent = newParentId ? (this.nodes.get(newParentId) ?? null) : null;
    if (newParentId && !newParent) throw new Error("目標父節點不存在");
    let promotedNewParent: { id: string; kind: "train" | "car"; parentId: string | null } | null = null;
    if (newParent && newParent.kind === "ticket" && (newParent.parent_id !== null || newParent.route_id !== null)) {
      const gp = newParent.parent_id ? (this.nodes.get(newParent.parent_id) ?? null) : null;
      const promotedKind = promotedKindForParent(gp ? gp.kind : "route");
      const promotedParentId = newParent.parent_id ?? newParent.route_id;
      promotedNewParent = { id: newParent.id, kind: promotedKind, parentId: promotedParentId };
      newParent = { ...newParent, kind: promotedKind, parent_id: promotedParentId };
    }
    const sub = this.subtreeIds(id);
    if (newParentId && sub.includes(newParentId)) throw new Error("不能搬進自己的子樹");
    let kind = newKind ?? node.kind;
    if (
      sub.length > 1 &&
      kind === "ticket" &&
      newParent &&
      (newParent.kind === "route" || newParent.kind === "branch" || newParent.kind === "train" || newParent.kind === "car")
    ) {
      kind = promotedKindForParent(newParent.kind);
    }
    const allowed = allowedChildKinds(newParent ? newParent.kind : null);
    if (!allowed.includes(kind)) {
      if (newParent?.kind === "route" && kind === "ticket") {
        // 允許車票直接掛在路線下（自由席）
      } else if (newParent && (newParent.kind === "train" || newParent.kind === "car") && kind === "train") {
        kind = "car";
      } else if (newParent && (newParent.kind === "route" || newParent.kind === "branch") && kind === "car") {
        kind = sub.length > 1 ? "train" : (newKind === "train" ? "train" : "ticket");
      } else {
        throw new Error(`${KIND_LABEL[kind]} 不能掛在 ${newParent ? KIND_LABEL[newParent.kind] : "根層"} 底下`);
      }
    }
    if (kind !== node.kind) this.assertChildrenFit(id, kind, "變成");
    let lineId: string | null;
    let routeId: string | null;
    if (newParent) {
      lineId = newParent.kind === "line" ? newParent.id : newParent.line_id;
      routeId = newParent.kind === "route" ? newParent.id : newParent.route_id;
    } else {
      // 臨時車票保留路線標籤（routeTag 沒給時）；根層的非車票沒有路線
      routeId = kind === "ticket" ? (routeTag !== undefined ? routeTag : node.kind === "ticket" ? node.route_id : null) : null;
      const tag = routeId ? (this.nodes.get(routeId) ?? null) : null;
      if (routeTag && (!tag || tag.kind !== "route" || !isAlive(tag))) throw new Error("路線標籤必須是一條路線");
      // 磨光⑤ 沙盒 F1：根層車票的 line_id 跟著路線標籤的幹線（同 sqlite 版）
      lineId = tag?.line_id ?? null;
    }
    const group = groupFor({ parentId: newParent?.id ?? null, parentKind: newParent?.kind ?? null, kind, routeId });
    return { node, newParent, kind, sub, lineId, routeId, group, promotedNewParent };
  }

  private applyMove(p: MemPlannedMove, key: string | null, now: string): void {
    const { node, newParent, kind, sub, lineId, routeId, promotedNewParent } = p;
    if (promotedNewParent) {
      this.mutate(promotedNewParent.id, (n) => ({
        ...n,
        kind: promotedNewParent.kind,
        parent_id: promotedNewParent.parentId,
        updated_at: now,
      }));
    }
    const id = node.id;
    if (lineId !== node.line_id) {
      for (const sid of sub) this.mutate(sid, (n) => ({ ...n, line_id: lineId, updated_at: now }));
    }
    // 路線換幹線：掛著這條路線標籤的根層臨時車票也跟上 line_id 快取（同 sqlite 版；快取，不動 updated_at）
    if (node.kind === "route" && lineId !== node.line_id) {
      for (const n of this.nodes.values()) {
        if (n.parent_id === null && n.kind === "ticket" && n.route_id === id) this.nodes.set(n.id, { ...n, line_id: lineId });
      }
    }
    if (node.kind !== "route" && routeId !== node.route_id) {
      for (const sid of sub) this.mutate(sid, (n) => ({ ...n, route_id: routeId, updated_at: now }));
    }
    // 回饋乙：只寫被搬的這一列（排序鍵）；不再位移兄弟、不改 position
    this.mutate(id, (n) => ({ ...n, parent_id: newParent?.id ?? null, sort_key: key, kind, updated_at: now }));
  }

  /** 擋路的鄰居重新給鍵（同 SQLite 版 stageKeyWrites：戳 updated_at） */
  private applyKeyWrites(writes: readonly KeyWrite[], now: string): void {
    for (const w of writes) this.mutate(w.id, (n) => ({ ...n, sort_key: w.key, updated_at: now }));
  }

  /** 顯示群組的目前順序（compareSiblings；收件匣照 created_at） */
  private groupRows(g: SiblingGroup): NodeRow[] {
    return this.alive()
      .filter((n) => inGroup(n, g))
      .sort(isOrderedGroup(g) ? compareSiblings : compareCreated);
  }

  private groupOfNode(node: NodeRow): SiblingGroup {
    const parent = node.parent_id ? (this.nodes.get(node.parent_id) ?? null) : null;
    return groupFor({ parentId: node.parent_id, parentKind: parent?.kind ?? null, kind: node.kind, routeId: node.route_id });
  }

  /**
   * 排序鍵存量回填（與 SQLite 版 backfillSortKeys 同語義；不戳 updated_at）。記憶體版的列都由 insert 建、本來就有鍵，
   * 只有外部直接灌進來的列（測試模擬舊資料）會走到這裡。一個實例只做一次。
   */
  private backfillSortKeys(): void {
    if (this.sortKeyBackfilled) return;
    this.sortKeyBackfilled = true;
    const writes = planSortKeyBackfill(this.alive(), (id) => this.nodes.get(id)?.kind ?? null);
    for (const w of writes) this.mutate(w.id, (n) => (n.sort_key === null ? { ...n, sort_key: w.key } : n));
  }

  /** 葉節點車票存量回填（與 SQLite 版 backfillLeafTickets 同語義；不戳 updated_at） */
  private ensureLeafTicketBackfill(): void {
    if (this.leafTicketBackfilled) return;
    this.leafTicketBackfilled = true;
    this.runLeafTicketBackfill();
  }

  async backfillLeafTickets(): Promise<void> {
    this.leafTicketBackfilled = true;
    this.runLeafTicketBackfill();
  }

  private runLeafTicketBackfill(): void {
    const alive = this.alive();
    const hasChild = new Set<string>();
    for (const n of alive) if (n.parent_id) hasChild.add(n.parent_id);
    for (const n of alive) {
      if ((n.kind === "train" || n.kind === "car") && !hasChild.has(n.id)) {
        this.nodes.set(n.id, { ...n, kind: "ticket" });
      }
    }
  }

  /** 討論 5：若列車／車廂底下的活子項已全數移除（刪除或搬走），自動降階回車票 */
  private demoteIfChildless(parentId: string, now: string): void {
    const parent = this.nodes.get(parentId);
    if (!parent || !isAlive(parent)) return;
    if (parent.kind !== "train" && parent.kind !== "car") return;
    const hasKids = this.alive().some((n) => n.parent_id === parentId);
    if (!hasKids) {
      this.mutate(parentId, (n) => ({ ...n, kind: "ticket", updated_at: now }));
    }
  }

  async softDelete(id: string): Promise<string[]> {
    const root = this.nodes.get(id);
    if (!root || root.deleted_at !== null) return []; // 同 SQLite 版：根已刪不重戳
    const oldParentId = root.parent_id;
    const ids = this.subtreeIds(id);
    const now = this.now();
    for (const sid of ids) this.mutate(sid, (n) => ({ ...n, deleted_at: now, updated_at: now }));
    this.releaseSeatedTickets(ids, undefined, now);
    if (oldParentId && !ids.includes(oldParentId)) {
      this.demoteIfChildless(oldParentId, now);
    }
    return ids;
  }

  async listSubtreeIds(id: string): Promise<string[]> {
    return this.nodes.has(id) ? this.subtreeIds(id) : [];
  }

  async restore(ids: string[]): Promise<void> {
    if (!ids.length) return;
    const now = this.now();
    for (const sid of ids) this.mutate(sid, (n) => ({ ...n, deleted_at: null, updated_at: now }));
    for (const sid of ids) {
      const n = this.nodes.get(sid);
      const parent = n?.parent_id ? (this.nodes.get(n.parent_id) ?? null) : null;
      if (parent && isAlive(parent) && parent.kind === "ticket" && (parent.parent_id !== null || parent.route_id !== null)) {
        const gp = parent.parent_id ? (this.nodes.get(parent.parent_id) ?? null) : null;
        const promotedKind = promotedKindForParent(gp ? gp.kind : "route");
        const promotedParentId = parent.parent_id ?? parent.route_id;
        this.mutate(parent.id, (p) => ({ ...p, kind: promotedKind, parent_id: promotedParentId, updated_at: now }));
      }
    }
  }

  async restoreAsLoose(id: string, routeTagId: string | null): Promise<void> {
    const node = this.nodes.get(id);
    if (!node || node.deleted_at === null) return;
    if (node.kind !== "ticket") throw new Error("只有車票能放到臨時車票");
    const tag = routeTagId ? this.nodes.get(routeTagId) : null;
    const live = tag && tag.kind === "route" && tag.deleted_at === null ? tag : null;
    const now = this.now();
    // 同 SQLite 版：排序鍵給新清單的尾端；收件匣不排序＝NULL
    let key: string | null = null;
    if (live) {
      this.backfillSortKeys();
      const order = this.groupRows({ type: "routeTop", routeId: live.id }).map((n) => ({ id: n.id, key: n.sort_key }));
      const writes = keysForSlot(order, [id], order.length);
      key = writes.find((w) => w.id === id)?.key ?? null;
      this.applyKeyWrites(writes.filter((w) => w.id !== id), now);
    }
    this.mutate(id, (n) => ({ ...n, deleted_at: null, parent_id: null, route_id: live?.id ?? null, line_id: live?.line_id ?? null, sort_key: key, updated_at: now }));
  }

  async setCompleted(
    id: string,
    done: boolean,
    opts?: { cascade?: boolean; dateKey?: string; dayStartHour?: number },
  ): Promise<string[]> {
    const h = opts?.dayStartHour ?? 3;
    return this.complete(id, done, opts?.cascade ?? false, opts?.dateKey ?? todayKey(h), h);
  }

  /** 語義與 SQLite 版逐條對齊（四條 OR＋分區＋排序＋lazy 指派今日序），見 nodeRepository.listToday */
  async listToday(dateKey: string, dayStartHour = 3): Promise<TodayRow[]> {
    this.ensureLeafTicketBackfill();
    const { start, end } = dayWindow(dateKey, dayStartHour);
    const taskSlots = await this.readTaskSlots();
    const slotMap = groupTaskSlotsByNode(taskSlots);

    const hit = this.active().filter((n) => {
      if (n.kind !== "train" && n.kind !== "car" && n.kind !== "ticket") return false;
      const isRep = parseRule(n.repeat_rule) !== null;
      if (!isRep && n.repeat_rule === null) {
        return qualifiesForNonRepeatToday(n, dateKey, start, end, slotMap.get(n.id));
      }
      if (n.scheduled_on === dateKey && !(n.scheduled_end && n.scheduled_end > n.scheduled_on) && n.status !== "paused" && !(n.repeat_rule !== null && n.status === "done")) return true;
      if (n.scheduled_on !== null && (n.scheduled_end && n.scheduled_end > n.scheduled_on ? n.scheduled_end : n.scheduled_on) < dateKey && n.status !== "done" && n.status !== "paused") return true;
      if (
        n.status !== "done" && n.status !== "paused" && n.due_on !== null && n.due_on <= dateKey &&
        (n.scheduled_on === null || n.scheduled_on > dateKey)
      ) return true;
      if (
        n.status === "done" && n.completed_at !== null && n.completed_at >= start && n.completed_at < end &&
        ((n.scheduled_on !== null && n.scheduled_on <= dateKey) ||
          (n.scheduled_on === null && n.due_on !== null && n.due_on <= dateKey) ||
          (n.repeat_rule !== null && n.scheduled_on === null &&
            retiredWasDueToday(n, this.occurrencesOf(n.id), dateKey, dayStartHour)))
      ) return true;
      if (
        n.status === "paused" && n.updated_at >= start && n.updated_at < end &&
        ((n.scheduled_on !== null && n.scheduled_on <= dateKey) ||
          (n.scheduled_on === null && n.due_on !== null && n.due_on <= dateKey))
      ) return true;
      return (
        n.repeat_rule !== null &&
        this.occurrencesOf(n.id).some((o) => {
          const at = o.completed_at ?? o.updated_at;
          return at >= start && at < end;
        })
      );
    });

    const serials = buildSerialMap(this.alive());
    const baseRows: TodayRow[] = hit.map((n) => {
      const isRep = parseRule(n.repeat_rule) !== null;
      const occ = isRep
        ? pickTodayOccurrence(this.occurrencesOf(n.id), n.scheduled_on, dateKey, dayStartHour)
        : null;
      const nodeSlots = !isRep ? slotMap.get(n.id) : undefined;
      const row: TodayRow = {
        ...clone(n),
        child_total: this.childrenOf(n.id).length,
        child_done: this.childrenOf(n.id).filter((c) => c.status === "done").length,
        serial: serials[n.id] ?? "",
        // 分區用「班次日」：蓋済留原位（今天）／漏班進誤點帶原定 M/D（D-④-4）
        bucket: todayBucketOf(n, dateKey, isRep && occ ? occ.due_on : undefined, nodeSlots),
        occurrence: occ ? toCurrentOccurrence(occ) : null,
        run_ended: n.status === "done" && runEnded(parseRule(n.repeat_rule), this.occurrencesOf(n.id), dateKey, dayStartHour),
      };
      return applyTodaySlotRowFields(row, dateKey, nodeSlots);
    });

    const overrides = await this.listRunOverrides();
    const nodesById = new Map<string, NodeRow>();
    for (const n of this.alive()) nodesById.set(n.id, clone(n));
    const rows = applyTodaySeating(baseRows, nodesById, overrides);
    this.assignMissingTodayPositions(rows);
    return rows.sort(compareTodayRows);
  }

  async listRangeTickets(dateKey: string, dayStartHour = 3): Promise<TodayRow[]> {
    this.ensureLeafTicketBackfill();
    const { start, end } = dayWindow(dateKey, dayStartHour);
    const serials = buildSerialMap(this.alive());
    const rows: TodayRow[] = this.active()
      .filter((n) => {
        if (n.kind !== "train" && n.kind !== "car" && n.kind !== "ticket") return false;
        if (!n.scheduled_on || !n.scheduled_end || n.scheduled_end <= n.scheduled_on) return false;
        if (n.is_multi_day === 1) return false;
        if (n.scheduled_on > dateKey || n.scheduled_end < dateKey) return false;
        if (n.status === "paused") return false;
        if (n.status === "done" && !(n.completed_at !== null && n.completed_at >= start && n.completed_at < end)) {
          return false;
        }
        return true;
      })
      .map((n) => ({
        ...clone(n),
        child_total: this.childrenOf(n.id).length,
        child_done: this.childrenOf(n.id).filter((c) => c.status === "done").length,
        serial: serials[n.id] ?? "",
        bucket: "today" as const,
        occurrence: null,
        run_ended: false,
      }));
    return rows.sort(compareRangeDrawerRows);
  }

  async assignTodayPositions(ids: string[]): Promise<void> {
    if (!ids.length) return;
    const now = this.now();
    ids.forEach((id, i) => this.mutate(id, (n) => ({ ...n, today_position: i, updated_at: now })));
  }

  async moveToday(id: string, index: number, dateKey: string, dayStartHour = 3): Promise<void> {
    const rows = await this.listToday(dateKey, dayStartHour);
    // 主線②：座標系＝手排座標（只算沒時刻的 today 列）。store 不經此路（直接用 assignTodayPositions），這支只給測試
    const ids = manualOrderIds(rows);
    if (!ids.includes(id)) throw new Error("這張票不在今天的清單裡");
    await this.assignTodayPositions(reorderIds(ids, id, index));
  }

  async setRouteTag(ticketId: string, routeId: string | null): Promise<void> {
    await this.update(ticketId, { route_id: routeId });
  }

  async reschedule(id: string, nextDate: string | null, todayDateKey: string, opts?: RescheduleOpts): Promise<RescheduleResult> {
    const node = this.nodes.get(id);
    if (!node) throw new Error("節點不存在");
    // 定期券的班次由規則排定（M3-5e）——與 SQLite 版同一句話、同一道門
    if (parseRule(node.repeat_rule)) throw new Error(REPEAT_RESCHEDULE_MSG);
    const { scheduledOn: normStart, scheduledEnd: normEnd } = normalizeDateRange(nextDate, opts?.scheduledEnd ?? null);
    const normMultiDay =
      normEnd === null
        ? null
        : opts?.isMultiDay !== undefined
          ? (opts.isMultiDay ? 1 : null)
          : (node.is_multi_day ? 1 : null);
    const prev = node.scheduled_on;
    const inToday =
      normStart !== null &&
      (normEnd === null
        ? normStart <= todayDateKey
        : normMultiDay === 1 && normStart <= todayDateKey && normEnd >= todayDateKey);
    const leavesToday = !inToday;
    // 與 SQLite 版逐條對齊：從「今天或過去」挪到更晚的一天（含挪到今天）都算繰越
    const carried =
      normStart !== null && normEnd === null && prev !== null && prev < normStart && prev <= todayDateKey ? prev : node.carried_from;
    const now = this.now();
    // 磨光⑦（D-主-67）：與 SQLite 版同一條規則（日期欄親手選了今天以前 ⇒ 補記，直接済在那一天）
    const open = this.alive().filter((c) => c.parent_id === id && c.status !== "done").length;
    const doneAt = opts?.backfill && normEnd === null ? backfillAtOf(node, normStart, todayDateKey, opts.dayStartHour ?? 3, open) : null;
    this.mutate(id, (n) => ({
      ...n,
      scheduled_on: normStart,
      scheduled_end: normEnd,
      is_multi_day: normMultiDay,
      carried_from: carried,
      today_position: leavesToday ? null : n.today_position,
      // 補記不算繰越（往過去挪；評審 #3）
      ...(doneAt ? { status: "done" as const, completed_at: doneAt, carried_from: n.carried_from } : {}),
      updated_at: now,
    }));
    if (doneAt) {
      const e = this.log(id, "", "done", doneAt);
      e.created_at = now; // 済的時刻＝那一天；列的寫入時刻照實是現在（同 SQLite 版）
      e.updated_at = now;
    }
    this.releaseSeatedTickets([id], normEnd ? "__range__" : normStart, now);
    return { backfilled: doneAt !== null };
  }

  async search(query: string, limit = 50): Promise<NodeRow[]> {
    // includes 是字面比對、沒有萬用字元，不必像 SQLite 版做 LIKE 跳脫（接縫 #67）
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return this.alive()
      .filter((n) => n.kind !== "line" && n.name.toLowerCase().includes(q))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .slice(0, limit)
      .map(clone);
  }

  async searchFull(query: string): Promise<FullSearchHit[]> {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    // 每個節點最新一則命中的手記（系統事件 body 空或是 JSON，不算）
    const logHit = new Map<string, WorkLog>();
    for (const l of this.logs.values()) {
      if (!isAlive(l) || l.event !== null || !l.body.toLowerCase().includes(q)) continue;
      const prev = logHit.get(l.node_id);
      if (!prev || l.logged_at > prev.logged_at) logHit.set(l.node_id, l);
    }
    const hits: FullSearchHit[] = [];
    for (const n of this.alive()) {
      if (n.kind === "line") continue;
      if (n.name.toLowerCase().includes(q)) hits.push({ node: clone(n), field: "name", text: null });
      else if (n.description?.toLowerCase().includes(q)) hits.push({ node: clone(n), field: "description", text: n.description });
      else if (logHit.has(n.id)) hits.push({ node: clone(n), field: "log", text: logHit.get(n.id)!.body });
    }
    return hits;
  }

  async listInboxTickets(): Promise<NodeRow[]> {
    return this.alive()
      .filter((n) => n.kind === "ticket" && !n.parent_id && !n.scheduled_on && !n.route_id && n.status !== "done")
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map(clone);
  }

  async addWorkLog(nodeId: string, body: string): Promise<WorkLog> {
    return clone(this.log(nodeId, body));
  }

  async listWorkLogs(nodeId: string): Promise<WorkLog[]> {
    return [...this.logs.values()]
      .filter((l) => l.node_id === nodeId && isAlive(l))
      .sort((a, b) => b.logged_at.localeCompare(a.logged_at) || b.created_at.localeCompare(a.created_at))
      .map(clone);
  }

  // ───────────── 重複任務引擎（M3 ④；語義逐條對齊 sqliteNodeRepository）─────────────

  async setRepeatRule(id: string, rule: RepeatRule | null, dateKey: string, dayStartHour = 3): Promise<void> {
    this.applyRule(id, rule, dateKey, dayStartHour);
  }

  async moveOccurrence(id: string, from: string, to: string, dateKey: string, dayStartHour = 3): Promise<void> {
    const node = this.nodes.get(id);
    if (!node || !isAlive(node)) throw new Error("節點不存在");
    const rule = parseRule(node.repeat_rule);
    if (!rule || node.status === "done") throw new Error(REPEAT_ONLY_MSG);
    const block = runMoveBlock(rule, this.occurrencesOf(id), from, to, dateKey, dayStartHour);
    if (block) throw new Error(block);
    if (from === to) return;
    const now = this.now();
    this.mutate(id, (n) => ({ ...n, repeat_rule: serializeRule(withRunMoved(rule, from, to)), updated_at: now }));
    // 這一班的覆寫（時刻／本班填空／待辦入座）跟著走（與 SQLite 版同）
    this.backfillOverrides();
    const hit = this.ovr.get(`${id}|${from}`);
    if (hit && !hit.deleted_at) {
      const targetKey = `${id}|${to}`;
      const targetHit = this.ovr.get(targetKey);
      const targetAlive = !!targetHit && !targetHit.deleted_at;
      // 舊列軟刪並清空 seated_node_id，若目標日已綁另一張客票，原客票即乾淨釋出不殘留於已消失的 from
      this.ovr.set(`${id}|${from}`, { ...hit, seated_node_id: null, deleted_at: now, updated_at: now });
      if (!targetAlive) {
        this.ovr.set(targetKey, {
          ...hit,
          id: targetKey,
          due_on: to,
          deleted_at: null,
          created_at: targetHit?.created_at ?? hit.created_at,
          updated_at: now,
        });
        if (hit.seated_node_id) {
          const seated = this.nodes.get(hit.seated_node_id);
          if (seated && isAlive(seated) && seated.scheduled_on === from) {
            this.mutate(seated.id, (n) => ({ ...n, scheduled_on: to, scheduled_end: null, is_multi_day: null, updated_at: now }));
          }
        }
      } else if (!targetHit!.seated_node_id && hit.seated_node_id) {
        this.ovr.set(targetKey, {
          ...targetHit!,
          seated_node_id: hit.seated_node_id,
          updated_at: now,
        });
        const seated = this.nodes.get(hit.seated_node_id);
        if (seated && isAlive(seated) && seated.scheduled_on === from) {
          this.mutate(seated.id, (n) => ({ ...n, scheduled_on: to, scheduled_end: null, is_multi_day: null, updated_at: now }));
        }
      }
    }
    this.refreshOverrides(id, dayStartHour);
    this.syncNode(id, dateKey, dayStartHour);
  }

  async syncRepeats(dateKey: string, dayStartHour = 3): Promise<string[]> {
    const changed: string[] = [];
    // D-主-122：退役的也算（執行日＝同步資料的純函數，見 syncNode；與 SQLite 版同）。車庫裡的停止發班（D-主-204）
    for (const n of this.active()) {
      if (n.repeat_rule === null) continue;
      if (this.syncNode(n.id, dateKey, dayStartHour)) changed.push(n.id);
    }
    return changed;
  }

  async skipOccurrence(
    id: string,
    skip: boolean,
    dateKey: string,
    dayStartHour = 3,
    dueOn?: string | null,
  ): Promise<void> {
    const node = this.nodes.get(id);
    if (!node) throw new Error("節點不存在");
    const rule = parseRule(node.repeat_rule);
    if (!rule) throw new Error(REPEAT_ONLY_MSG);
    const occs = this.occurrencesOf(id);
    // 最後一班運休後跑完到站（D-主-293）：取消運休要回得來；其他退役的照舊擋（與 SQLite 版同）
    if (node.status === "done" && (skip || !runEnded(rule, occs, dateKey, dayStartHour))) throw new Error(REPEAT_ONLY_MSG);
    if (skip) {
      // 守門＋班次日口徑都在 resolveSkipDate（與 SQLite 版同一份語義；含 ⑤ 的指定班次驗證）
      const due = resolveSkipDate(rule, occs, node.scheduled_on, dateKey, dayStartHour, dueOn);
      if (due) {
        this.stampOccurrence(id, due, "skipped", null);
        this.backfillOverrides();
        const ovKey = `${id}|${due}`;
        const ovHit = this.ovr.get(ovKey);
        if (ovHit && !ovHit.deleted_at && ovHit.seated_node_id) {
          this.releaseOneOverride(ovKey, this.now());
        }
      }
    } else {
      // 取消運休：指定班次＝撤那一班的運休；沒指定＝撤「這一列在講的那一班」
      const target =
        dueOn === undefined || dueOn === null
          ? pickTodayOccurrence(occs, node.scheduled_on, dateKey, dayStartHour)
          : (occs.find((o) => o.due_on === dueOn) ?? null);
      if (target && target.status === "skipped") {
        this.dropOccurrence(target.id);
        if (node.status === "done") {
          const now = this.now();
          this.mutate(id, (n) => ({ ...n, status: "todo", completed_at: null, updated_at: now }));
        }
      }
    }
    this.syncNode(id, dateKey, dayStartHour);
  }

  async listOccurrences(nodeId: string, from?: string, to?: string): Promise<Occurrence[]> {
    return this.occurrencesOf(nodeId)
      .filter((o) => (from ? o.due_on >= from : true) && (to ? o.due_on <= to : true))
      .sort((a, b) => b.due_on.localeCompare(a.due_on) || b.created_at.localeCompare(a.created_at))
      .map(clone);
  }

  async listCurrentOccurrences(dateKey: string, dayStartHour = 3): Promise<Record<string, CurrentOccurrence>> {
    const out: Record<string, CurrentOccurrence> = {};
    for (const n of this.alive()) {
      if (n.status === "done" || !parseRule(n.repeat_rule)) continue;
      const occ = pickTodayOccurrence(this.occurrencesOf(n.id), n.scheduled_on, dateKey, dayStartHour);
      if (occ) out[n.id] = toCurrentOccurrence(occ);
    }
    return out;
  }

  async listSchedule(
    from: string,
    to: string,
    opts?: { todayDateKey?: string; dayStartHour?: number; projectAfter?: boolean },
  ): Promise<ScheduleEntry[]> {
    const h = opts?.dayStartHour ?? 3;
    const today = opts?.todayDateKey ?? todayKey(h);
    const byNode: Record<string, Occurrence[]> = {};
    for (const o of this.occ.values()) {
      if (isAlive(o)) (byNode[o.node_id] ??= []).push(o);
    }
    const [overrides, taskSlots] = await Promise.all([this.listRunOverrides(), this.readTaskSlots()]);
    return buildSchedule(this.active(), byNode, from, to, today, h, {
      projectAfter: opts?.projectAfter,
      overrides,
      taskSlots,
    });
  }

  async listCalendar(
    from: string,
    to: string,
    opts?: { todayDateKey?: string; dayStartHour?: number },
  ): Promise<CalendarData> {
    this.ensureLeafTicketBackfill();
    const h = opts?.dayStartHour ?? 3;
    const today = opts?.todayDateKey ?? todayKey(h);
    const byNode: Record<string, Occurrence[]> = {};
    for (const o of this.occ.values()) {
      if (isAlive(o)) (byNode[o.node_id] ??= []).push(o);
    }
    const [overrides, taskSlots] = await Promise.all([this.listRunOverrides(), this.readTaskSlots()]);
    return buildCalendar(this.active(), byNode, from, to, today, h, overrides, taskSlots);
  }

  async scheduleBounds(): Promise<ScheduleBounds> {
    // 與 listCalendar 同一批資料（主線車次① P5）：存活節點＋存活班次記錄，語義全在 buildScheduleBounds
    const byNode: Record<string, Occurrence[]> = {};
    for (const o of this.occ.values()) {
      if (isAlive(o)) (byNode[o.node_id] ??= []).push(o);
    }
    const taskSlots = await this.readTaskSlots();
    return buildScheduleBounds(this.active(), byNode, undefined, taskSlots);
  }

  async routeProgress(routeId: string): Promise<RouteProgress> {
    // 候選＝掛在路線下的車站＋名下的任務（與 SQLite 版的 WHERE 同一組條件，過濾都在 buildRouteProgress）
    return buildRouteProgress(
      routeId,
      this.alive().filter((n) => n.parent_id === routeId || n.route_id === routeId),
    );
  }

  async setArrival(writes: readonly ArrivalWrite[]): Promise<void> {
    if (!writes.length) return;
    for (const w of writes) {
      const n = this.nodes.get(w.id);
      if (!n || !isAlive(n)) throw new Error("節點不存在");
      if (n.kind !== "line" && n.kind !== "route") throw new Error("只有路線和幹線能到站");
    }
    const now = this.now();
    for (const w of writes) this.mutate(w.id, (n) => ({ ...n, arrived_on: w.arrived_on, status: w.status, updated_at: now }));
  }

  /** 存活、而且不在車庫的節點（今日、行程表、發班看這一份；D-主-203） */
  private active(): NodeRow[] {
    const alive = this.alive();
    const depot = depotRouteIds(alive.filter((n) => n.kind === "route"));
    return depot.size ? alive.filter((n) => !inDepot(n, depot)) : alive;
  }

  /** 車庫（memoryDepotRepository）用：全部節點、班次、乘務記錄（含已刪的；複本） */
  depotDump(): { nodes: NodeRow[]; occurrences: Occurrence[]; logs: WorkLog[] } {
    return {
      nodes: [...this.nodes.values()].map(clone),
      occurrences: [...this.occ.values()].map(clone),
      logs: [...this.logs.values()].map(clone),
    };
  }

  async routeOpenCounts(): Promise<Record<string, number>> {
    this.ensureLeafTicketBackfill();
    // 與 SQLite 版的 GROUP BY 同一組條件（回饋甲 D-主-130），語義在 buildRouteOpenCounts
    return buildRouteOpenCounts(this.alive());
  }

  /** 某節點的存活班次記錄 */
  private occurrencesOf(nodeId: string): Occurrence[] {
    return [...this.occ.values()].filter((o) => o.node_id === nodeId && isAlive(o));
  }

  async setRunTime(
    id: string,
    dueOn: string,
    time: string | null,
    dayStartHour: number,
  ): Promise<void> {
    this.writeRunTime(id, dueOn, { time, dayStartHour });
  }

  async clearRunTime(id: string, dueOn: string): Promise<void> {
    this.writeRunTime(id, dueOn, null);
  }

  /**
   * setRunTime／clearRunTime 的同步核心：驗身分與日期 → 那一班的覆寫列 set／軟刪（過去班次的覆寫一律保留）
   * （與 SQLite 版同一套規則；nodes 不動、updated_at 也不戳）
   */
  private writeRunTime(
    id: string,
    dueOn: string,
    set: { time: string | null; dayStartHour: number } | null,
  ): void {
    const node = this.nodes.get(id);
    if (!node || !isAlive(node)) throw new Error("節點不存在");
    if (!parseRule(node.repeat_rule)) throw new Error(TIME_REPEAT_ONLY_MSG);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueOn)) throw new Error("班次日格式不正確");
    if (set) assertClockWritable(set.time, set.dayStartHour);
    this.backfillOverrides();
    const key = `${id}|${dueOn}`;
    const hit = this.ovr.get(key);
    const now = this.now();
    if (set === null) {
      if (!hit || hit.deleted_at) return;
      if (hit.custom_title || hit.seated_node_id) {
        if (hit.hhmm === TIME_OVERRIDE_INHERIT_HHMM) return;
        this.ovr.set(key, { ...hit, hhmm: TIME_OVERRIDE_INHERIT_HHMM, updated_at: now });
      } else {
        this.ovr.set(key, { ...hit, deleted_at: now, updated_at: now });
      }
    } else {
      const aliveHit = hit && !hit.deleted_at ? hit : null;
      this.ovr.set(key, {
        id: key,
        node_id: id,
        due_on: dueOn,
        hhmm: set.time,
        custom_title: aliveHit?.custom_title ?? null,
        seated_node_id: aliveHit?.seated_node_id ?? null,
        deleted_at: null,
        created_at: hit?.created_at ?? now,
        updated_at: now,
      });
    }
    this.refreshOverrides(id, set?.dayStartHour ?? DEFAULT_DAY_START_HOUR);
  }

  async getTimeOverrideRef(id: string): Promise<{ nodeId: string; dueOn: string } | null> {
    // mock 的列鍵就是 `node|date`（寫入核心是同步函式、不算 uuid）
    const hit = this.ovr.get(id);
    if (hit) return { nodeId: hit.node_id, dueOn: hit.due_on };
    const [nodeId, dueOn] = id.split("|");
    return nodeId && dueOn ? { nodeId, dueOn } : null;
  }

  /** 軟刪一張票的覆寫列（班次日 ≥ from；沒給＝全部），與 SQLite 版 dropOverrides 同語義 */
  private dropOverrides(nodeId: string, from?: string, settled: readonly string[] = []): void {
    this.backfillOverrides();
    const now = this.now();
    for (const [k, r] of this.ovr) {
      if (r.node_id !== nodeId || r.deleted_at) continue;
      if (from !== undefined && r.due_on < from) continue;
      if (settled.includes(r.due_on)) continue;
      this.ovr.set(k, { ...r, deleted_at: now, updated_at: now });
    }
  }

  /** 列一變就把 NodeRow.time_overrides 重摺一次（推導快取；摺法與守門同 SQLite 版的讀取面） */
  private refreshOverrides(nodeId: string, dayStartHour = DEFAULT_DAY_START_HOUR): void {
    const node = this.nodes.get(nodeId);
    if (!node) return;
    const rows = [...this.ovr.values()].filter((r) => r.node_id === nodeId);
    const [folded] = attachTimeOverrides([{ ...node }], rows, todayKey(dayStartHour));
    this.nodes.set(nodeId, { ...node, time_overrides: folded.time_overrides });
  }

  /**
   * 存量搬移（與 SQLite 版 backfillOverrides 同語義）：有規則的票、快取欄有 JSON 但這一班還沒有列 ⇒ 展開成列。
   * 記憶體版的「舊欄」就是這個快取欄——只有外部直接灌進來的值（例：模擬舊資料）會走到這裡。一個實例只做一次。
   */
  private backfillOverrides(): void {
    if (this.ovrBackfilled) return;
    this.ovrBackfilled = true;
    const now = this.now();
    for (const n of this.alive()) {
      if (!hasRepeatRule(n.repeat_rule) || !n.time_overrides) continue;
      for (const [dueOn, hhmm] of Object.entries(parseTimeOverrides(n.time_overrides))) {
        const key = `${n.id}|${dueOn}`;
        if (this.ovr.has(key)) continue;
        this.ovr.set(key, {
          id: key,
          node_id: n.id,
          due_on: dueOn,
          hhmm,
          custom_title: null,
          seated_node_id: null,
          deleted_at: null,
          created_at: now,
          updated_at: now,
        });
      }
    }
  }

  /** 掛／清規則的同步核心（驗證訊息與 SQLite 版逐字對齊） */
  private applyRule(id: string, rule: RepeatRule | null, dateKey: string, dayStartHour: number): void {
    const node = this.nodes.get(id);
    if (!node) throw new Error("節點不存在");
    if (rule) {
      if (!REPEATABLE_KINDS.includes(node.kind)) {
        throw new Error(`${KIND_LABEL[node.kind]}不能設重複——只有車票、列車與車廂可以`);
      }
      if (this.touchesAnotherRepeat(node)) throw new Error(NESTED_REPEAT_MSG);
      if (!parseRule(serializeRule(rule))) throw new Error("重複規則格式不正確");
    }
    const old = parseRule(node.repeat_rule);
    const occs = old ? this.occurrencesOf(id) : [];
    const same = old !== null && rule !== null && sameSchedule(old, rule);
    // moves 只由 moveOccurrence 寫，呼叫端帶什麼都不算：排程沒變全留，換排程只留歷史（D-主-296；與 SQLite 版同）
    const kept = !old ? {} : same ? (old.moves ?? {}) : keptMoves(old, occs, dateKey);
    const finalRule: RepeatRule | null = rule ? withMoves(rule, kept) : null;
    const revive = node.status === "done" && finalRule !== null && runEnded(old, occs, dateKey, dayStartHour) && !runEnded(finalRule, occs, dateKey, dayStartHour);
    const now = this.now();
    // 主線②（§0-1 第 13 條）：清規則＝覆寫全清；換排程＝清還沒有結局、班次日 ≥ 今天的覆寫；只改結束條件一格都不清（D-主-296）。scheduled_time 都留著。
    // D-主-120：清＝軟刪覆寫列（與 SQLite 版同）；規則寫好之後重摺快取（守門看的是新規則）
    if (!rule) this.dropOverrides(id);
    else if (!same) this.dropOverrides(id, dateKey, occs.map((o) => o.due_on));
    this.mutate(id, (n) => ({
      ...n,
      repeat_rule: finalRule ? serializeRule(finalRule) : null,
      ...(rule ? { scheduled_end: null, is_multi_day: null } : {}),
      ...(revive ? { status: "todo" as const, completed_at: null } : {}),
      updated_at: now,
    }));
    this.refreshOverrides(id, dayStartHour);
    // 回到運行：最後一班的子項接著下一班（同蓋完一班；D-主-298；與 SQLite 版同）。最後一班是運休的不動子項
    if (revive && finalRule) {
      const last = [...occs].sort((x, y) => y.due_on.localeCompare(x.due_on))[0];
      if (last?.status === "done") this.closeRunKids(id, last.due_on, currentDue(finalRule, occs, dateKey, dayStartHour), false, now);
    }
    // 掛規則＝立刻算目前班次日；清規則＝scheduled_on 留現值（票變回乘車券，occurrences 留作歷史）
    if (rule) this.syncNode(id, dateKey, dayStartHour);
  }

  /** 這張票的上層或子孫有沒有別的定期券（D-主-298；與 SQLite 版同） */
  private touchesAnotherRepeat(node: NodeRow): boolean {
    for (const sid of this.subtreeIds(node.id)) {
      if (sid === node.id) continue;
      const k = this.nodes.get(sid);
      if (k && isAlive(k) && parseRule(k.repeat_rule)) return true;
    }
    let up = node.parent_id;
    while (up) {
      const p = this.nodes.get(up);
      if (!p) break;
      if (parseRule(p.repeat_rule)) return true;
      up = p.parent_id;
    }
    return false;
  }

  /** 子孫裡重置會碰到的欄位（不含自己） */
  private runKids(id: string): RunKid[] {
    const out: RunKid[] = [];
    for (const sid of this.subtreeIds(id)) {
      if (sid === id) continue;
      const k = this.nodes.get(sid);
      if (k && isAlive(k)) out.push(k);
    }
    return out;
  }

  /**
   * 單一節點的班次同步；回傳有沒有變。
   * ⚠ 與 SQLite 版同一處偏離草案 §4：**不清 today_position**（理由見 sqliteNodeRepository.syncNode）。
   */
  private syncNode(id: string, dateKey: string, dayStartHour: number): boolean {
    const node = this.nodes.get(id);
    if (!node || !isAlive(node)) return false;
    const rule = parseRule(node.repeat_rule);
    if (!rule) return false;
    if (node.status === "done") {
      // 退役（D-主-122）：執行日＝最後一班済的班次日（沒済過＝null）；不碰 updated_at（理由見 SQLite 版）
      const f = retiredScheduledOn(this.occurrencesOf(id));
      if (f === node.scheduled_on) return false;
      this.nodes.set(id, { ...node, scheduled_on: f });
      return true;
    }
    const occs = this.occurrencesOf(id);
    const due = currentDue(rule, occs, dateKey, dayStartHour);
    if (due === null) {
      // 跑完到站（D-主-293；與 SQLite 版同）
      const stamp = this.now();
      this.mutate(id, (n) => ({ ...n, status: "done", completed_at: endedCompletedAt(occs), scheduled_on: retiredScheduledOn(occs), updated_at: stamp }));
      return true;
    }
    if (due === node.scheduled_on) return false;
    const now = this.now();
    this.mutate(id, (n) => ({ ...n, scheduled_on: due, updated_at: now }));
    return true;
  }

  /** 寫下一班的結局；回傳 true＝這次真的從「沒結局」變成「有結局」（決定要不要寫済事件） */
  private stampOccurrence(
    nodeId: string,
    dueOn: string,
    status: OccurrenceStatus,
    completedAt: string | null,
  ): boolean {
    const now = this.now();
    const hit = this.occurrencesOf(nodeId).find((o) => o.due_on === dueOn);
    if (hit) {
      if (hit.status === status) return false;
      this.occ.set(hit.id, { ...hit, status, completed_at: completedAt, updated_at: now });
      return status === "done";
    }
    const row: Occurrence = {
      id: uuid(),
      node_id: nodeId,
      due_on: dueOn,
      status,
      completed_at: completedAt,
      mood: null,
      account_id: null,
      device_id: null,
      created_at: now,
      updated_at: now,
      synced_at: null,
      deleted_at: null,
    };
    this.occ.set(row.id, row);
    return true;
  }

  /** 反悔＝soft delete（同一班次之後還能再蓋） */
  private dropOccurrence(occurrenceId: string): void {
    const o = this.occ.get(occurrenceId);
    if (!o) return;
    const now = this.now();
    this.occ.set(o.id, { ...o, deleted_at: now, updated_at: now });
  }

  /** 心情鏡射：nodes.mood 寫下去時順手蓋到「現在顯示的那一班」 */
  private mirrorMood(nodeId: string, mood: Mood | null, dateKey: string, dayStartHour: number): void {
    const node = this.nodes.get(nodeId);
    if (!node || node.status === "done" || !parseRule(node.repeat_rule)) return;
    const target = pickTodayOccurrence(this.occurrencesOf(nodeId), node.scheduled_on, dateKey, dayStartHour);
    if (!target) return;
    this.occ.set(target.id, { ...target, mood, updated_at: this.now() });
  }

  // ───────────── 同步核心 ─────────────

  private now(): string {
    if (this.seedClock !== null) {
      this.seedClock += 1000;
      return new Date(this.seedClock).toISOString();
    }
    return nowUtcIso();
  }

  private alive(): NodeRow[] {
    return [...this.nodes.values()].filter(isAlive);
  }

  private mutate(id: string, fn: (n: NodeRow) => NodeRow): void {
    const n = this.nodes.get(id);
    if (n) this.nodes.set(id, fn(n));
  }

  /** 直屬子項（存活） */
  private childrenOf(id: string): NodeRow[] {
    return this.alive().filter((n) => n.parent_id === id);
  }

  /** 首次進今日的列 lazy 指派 today_position＝全域 max+1（新聚合尾插，r7） */
  private assignMissingTodayPositions(rows: TodayRow[]): void {
    // 同毫秒建立的票（種子／連打 Enter）用 position 再分先後，否則落到 id 就是亂序
    const fresh = rows
      .filter((r) => r.bucket === "today" && r.today_position === null)
      .sort(
        (a, b) =>
          a.created_at.localeCompare(b.created_at) || a.position - b.position || a.id.localeCompare(b.id),
      );
    if (!fresh.length) return;
    let next = this.alive().reduce((m, n) => Math.max(m, n.today_position ?? -1), -1) + 1;
    const now = this.now();
    for (const row of fresh) {
      const at = next;
      this.mutate(row.id, (n) => ({ ...n, today_position: at, updated_at: now }));
      row.today_position = at;
      next += 1;
    }
  }

  /** 舊的兄弟區（存活；只給新建時的 position MAX+1 用）：同父；根層以 kind 分區（幹線一區、臨時車票一區） */
  private siblings(parent: NodeRow | null, rootKind: NodeKind): NodeRow[] {
    return this.alive().filter((n) =>
      parent ? n.parent_id === parent.id : n.parent_id === null && n.kind === rootKind,
    );
  }

  /** 根節點必含（不論是否已刪）；往下只走存活的子節點——同 SQLite 的遞迴 CTE */
  private subtreeIds(rootId: string): string[] {
    const out: string[] = [];
    const stack = [rootId];
    while (stack.length) {
      const cur = stack.pop()!;
      out.push(cur);
      for (const n of this.nodes.values()) {
        if (n.parent_id === cur && isAlive(n)) stack.push(n.id);
      }
    }
    return out;
  }

  private assertChildrenFit(id: string, kind: NodeKind, verb: "轉為" | "變成"): void {
    const ok = allowedChildKinds(kind);
    const bad = this.alive().find((n) => n.parent_id === id && !ok.includes(n.kind));
    if (bad) throw new Error(`底下還有${KIND_LABEL[bad.kind]}，不能${verb}${KIND_LABEL[kind]}`);
  }

  private insert(input: CreateNodeInput, fixedId?: string): NodeRow {
    const name = input.name.trim();
    if (!name) throw new Error("名稱不能空白");
    // 建票列（回饋甲）：時刻驗格式＋範圍（與 SQLite 版同一句）
    assertClockWritable(input.scheduledTime ?? null, input.dayStartHour);

    let parent = input.parentId ? (this.nodes.get(input.parentId) ?? null) : null;
    if (input.parentId && !parent) throw new Error("父節點不存在");
    const id = fixedId ?? uuid();
    const now = this.now();
    // 討論 5：若父節點為路線樹內的車票，加入子節點時自動升格為列車或車廂
    if (parent && parent.kind === "ticket" && (parent.parent_id !== null || parent.route_id !== null)) {
      const gp = parent.parent_id ? (this.nodes.get(parent.parent_id) ?? null) : null;
      const promotedKind = promotedKindForParent(gp ? gp.kind : "route");
      const promotedParentId = parent.parent_id ?? parent.route_id;
      parent = { ...parent, kind: promotedKind, parent_id: promotedParentId, updated_at: now };
      this.nodes.set(parent.id, parent);
    }
    let kind = input.kind;
    const allowed = allowedChildKinds(parent ? parent.kind : null);
    if (!allowed.includes(kind)) {
      if (parent?.kind === "route" && kind === "ticket") {
        // 允許路線下直接建自由席車票
      } else if (parent && (parent.kind === "train" || parent.kind === "car") && kind === "train") {
        kind = "car";
      } else if (parent && (parent.kind === "route" || parent.kind === "branch") && kind === "car") {
        kind = "train";
      } else {
        throw new Error(`${kind} 不能掛在 ${parent?.kind ?? "根層"} 底下`);
      }
    }

    let lineId: string | null = null;
    let routeId: string | null = null;
    if (parent) {
      lineId = parent.kind === "line" ? parent.id : parent.line_id;
      routeId = parent.kind === "route" ? parent.id : parent.route_id;
    } else if (kind === "ticket" && input.routeTagId) {
      const tag = this.nodes.get(input.routeTagId) ?? null;
      routeId = tag?.id ?? null;
      lineId = tag?.line_id ?? null;
    }

    const after = input.afterId ? this.nodes.get(input.afterId) : null;
    if (input.afterId && !after) throw new Error("afterId 不存在");
    // 排序鍵（同 SQLite 版）：顯示群組裡 afterId 的下一格；沒給（或不在這份清單）＝尾端；收件匣不給鍵
    const group = groupFor({ parentId: parent?.id ?? null, parentKind: parent?.kind ?? null, kind, routeId });
    let sortKey: string | null = null;
    if (isOrderedGroup(group)) {
      this.backfillSortKeys();
      const order = this.groupRows(group);
      const at = after ? order.findIndex((n) => n.id === after.id) : -1;
      const writes = keysForSlot(
        order.map((n) => ({ id: n.id, key: n.sort_key })),
        [id],
        at >= 0 ? at + 1 : order.length,
      );
      sortKey = writes.find((w) => w.id === id)?.key ?? null;
      this.applyKeyWrites(writes.filter((w) => w.id !== id), now);
    }
    // position 只在新建時給 MAX+1（舊的兄弟條件），往後不再改
    const position = this.siblings(parent, kind).reduce((m, s) => Math.max(m, s.position), -1) + 1;

    const stationId = kind === "line" || kind === "route" || kind === "station" ? null : (input.stationId ?? null);
    const { scheduledOn, scheduledEnd } = normalizeDateRange(input.scheduledOn ?? null, input.scheduledEnd ?? null);

    const row: NodeRow = {
      id,
      kind,
      parent_id: parent?.id ?? null,
      line_id: lineId,
      route_id: routeId,
      name,
      description: input.description ?? null,
      position,
      sort_key: sortKey,
      station_id: stationId,
      color: input.color ?? null,
      code: input.code ?? null,
      status: "todo",
      scheduled_on: scheduledOn,
      scheduled_end: scheduledEnd,
      is_multi_day: scheduledEnd && input.isMultiDay ? 1 : null,
      due_on: input.dueOn ?? null,
      priority: input.priority ?? "mid",
      estimate_min: input.estimateMin == null ? null : Math.max(0, Math.round(input.estimateMin)),
      progress: null,
      time_spent_min: null,
      mood: null,
      repeat_rule: null,
      completed_at: null,
      expected_on: null,
      arrived_on: null,
      today_position: null,
      carried_from: null,
      scheduled_time: input.scheduledTime ?? null,
      time_overrides: null,
      is_placeholder: input.isPlaceholder ? 1 : null,
      account_id: null,
      device_id: null,
      created_at: now,
      updated_at: now,
      synced_at: null,
      deleted_at: null,
    };
    this.nodes.set(row.id, row);
    this.event(row.id, "issued", now); // 発券
    return row;
  }

  private patch(id: string, patch: NodePatch, dateKey: string, dayStartHour: number): void {
    // repeat_rule 改道 setRepeatRule（與 SQLite 版同一道門：驗證＋寫完立刻同步班次只留一份）
    if ("repeat_rule" in patch) {
      const raw = patch.repeat_rule ?? null;
      const rule = parseRule(raw);
      if (raw !== null && raw.trim() !== "" && rule === null) throw new Error("重複規則格式不正確");
      this.applyRule(id, rule, dateKey, dayStartHour);
    }
    const picked: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(patch)) {
      if (PATCHABLE.has(k)) picked[k] = v === undefined ? null : v;
    }
    if ("is_placeholder" in picked) picked.is_placeholder = picked.is_placeholder ? 1 : null;
    if ("is_multi_day" in picked) picked.is_multi_day = picked.is_multi_day ? 1 : null;
    if ("scheduled_on" in picked || "scheduled_end" in picked || "is_multi_day" in picked) {
      const cur = this.nodes.get(id);
      if (cur) {
        const rawStart = "scheduled_on" in picked ? (picked.scheduled_on as string | null) : cur.scheduled_on;
        const rawEnd = "scheduled_end" in picked ? (picked.scheduled_end as string | null) : cur.scheduled_end;
        const { scheduledOn: ns, scheduledEnd: ne } = normalizeDateRange(rawStart, rawEnd);
        picked.scheduled_on = ns;
        picked.scheduled_end = ne;
        if (!ne) picked.is_multi_day = null;
      }
    }
    if (!Object.keys(picked).length) return;

    // B1 封口：寫 scheduled_time 時，沒有規則的票順手軟刪殘留的覆寫列（跨機並發「清規則」vs「設本班時刻」的遺跡；與 SQLite 版同）
    let clearStale = false;
    if ("scheduled_time" in picked) {
      const cur = this.nodes.get(id);
      if (cur && !hasRepeatRule(cur.repeat_rule) && cur.time_overrides !== null) {
        this.dropOverrides(id);
        clearStale = true;
      }
    }

    // route_id＝臨時車票的路線標籤：驗身分＋同步 line_id（與 SQLite 版同一套規則）
    if ("route_id" in picked) {
      const routeId = (picked.route_id ?? null) as string | null;
      const node = this.nodes.get(id);
      if (!node) throw new Error("節點不存在");
      if (node.kind !== "ticket" || node.parent_id !== null) throw new Error("只有臨時車票能掛路線標籤");
      let lineId: string | null = null;
      if (routeId) {
        const tag = this.nodes.get(routeId);
        if (!tag || tag.kind !== "route") throw new Error("路線標籤必須是一條路線");
        lineId = tag.line_id;
      }
      picked.line_id = lineId;
      // 換了標籤＝換了一份清單：排序鍵改成新清單的尾端（收件匣＝NULL；同 SQLite 版）
      if (node.route_id !== routeId) {
        let key: string | null = null;
        if (routeId) {
          this.backfillSortKeys();
          const order = this.groupRows({ type: "routeTop", routeId }).map((n) => ({ id: n.id, key: n.sort_key }));
          const writes = keysForSlot(order, [id], order.length);
          key = writes.find((w) => w.id === id)?.key ?? null;
          this.applyKeyWrites(writes.filter((w) => w.id !== id), this.now());
        }
        picked.sort_key = key;
      }
    }

    this.mutate(id, (n) => ({ ...n, ...(picked as Partial<NodeRow>), updated_at: this.now() }));
    if (clearStale) this.refreshOverrides(id, dayStartHour);

    // 入鋏：首次進 doing 才記一枚
    if (patch.status === "doing" && !this.hasEvent(id, "punched")) this.event(id, "punched", this.now());

    // 心情鏡射（D-④-2）：定期券的完成卡心情住在班次上，nodes.mood＝最近一班。
    // 日界線吃呼叫端帶進來的設定（不再寫死 3）——否則改成 0／5 的使用者在凌晨填心情會鏡到隔壁班或靜默不寫。
    if ("mood" in patch) this.mirrorMood(id, (patch.mood ?? null) as Mood | null, dateKey, dayStartHour);
  }

  private complete(
    id: string,
    done: boolean,
    cascade: boolean,
    dateKey: string,
    dayStartHour: number,
  ): string[] {
    const now = this.now();
    const node = this.nodes.get(id) ?? null;
    const rule = node ? parseRule(node.repeat_rule) : null;

    // ── 定期券分支（D-④-2）：済蓋在「目前班次」上，nodes.status 一個字不動 ──
    if (node && rule && node.status !== "done") {
      const ids = [id];
      if (done) {
        const occs = this.occurrencesOf(id);
        const due = node.scheduled_on ?? currentDue(rule, occs, dateKey, dayStartHour);
        if (due && this.stampOccurrence(id, due, "done", now)) {
          this.event(id, "done", now);
          const seed = { due_on: due, status: "done" as const, completed_at: now, updated_at: now };
          ids.push(...this.closeRunKids(id, due, currentDue(rule, [...occs, seed], dateKey, dayStartHour), cascade, now));
        }
      } else {
        const target = pickTodayOccurrence(this.occurrencesOf(id), node.scheduled_on, dateKey, dayStartHour);
        if (target) {
          this.dropOccurrence(target.id);
          if (target.status === "done") {
            this.revokeLatestEvent(id, "done");
            this.reopenRunKids(id, target, node.scheduled_on, now);
          }
        }
      }
      this.syncNode(id, dateKey, dayStartHour);
      return ids;
    }

    if (done) {
      const ids = cascade ? this.subtreeIds(id) : [id];
      const stamped: string[] = [];
      for (const sid of ids) {
        const before = this.nodes.get(sid);
        if (!before || before.status === "done") continue;
        this.mutate(sid, (n) => ({ ...n, status: "done", completed_at: now, updated_at: now }));
        this.event(sid, "done", now); // 済
        stamped.push(sid);
        if (parseRule(before.repeat_rule)) this.syncNode(sid, dateKey, dayStartHour); // 退役當場重算執行日
      }
      this.syncSeatedComplete(stamped, true, now, dateKey, dayStartHour);
      return ids;
    }
    this.mutate(id, (n) => ({ ...n, status: "todo", completed_at: null, updated_at: now }));
    // 跑完到站的定期券（D-主-293）：把最後一班的結局一起撤掉，不然規則還是算不出下一班（與 SQLite 版同）
    const occs = rule ? this.occurrencesOf(id) : [];
    const lastRun = runEnded(rule, occs, dateKey, dayStartHour) ? ([...occs].sort((x, y) => y.due_on.localeCompare(x.due_on))[0] ?? null) : null;
    if (lastRun) this.dropOccurrence(lastRun.id);
    if (!lastRun || lastRun.status === "done") this.revokeLatestEvent(id, "done"); // 反悔完成：只收回這一次的済
    // 最後一班連帶蓋的子項一起回未完成（D-主-298；與 SQLite 版同）
    if (lastRun?.status === "done") {
      for (const kid of endedKidsToReopen(this.runKids(id), lastRun.completed_at)) {
        this.mutate(kid, (n) => ({ ...n, status: "todo", completed_at: null, updated_at: now }));
        this.revokeLatestEvent(kid, "done");
      }
    }
    // 退役的定期券取消完成＝退役解除，引擎重新排班
    if (rule) this.syncNode(id, dateKey, dayStartHour);
    this.syncSeatedComplete([id], false, now, dateKey, dayStartHour);
    return [id];
  }

  /** 蓋完一班時的子項（D-主-298；語義見 SQLite 版 closeRunKids） */
  private closeRunKids(id: string, due: string, next: string | null, cascade: boolean, now: string): string[] {
    const kids = this.runKids(id);
    const cascaded: string[] = [];
    const after = kids.map((k) => {
      if (!cascade || k.status === "done" || parseRule(k.repeat_rule)) return k;
      this.event(k.id, "done", now);
      cascaded.push(k.id);
      return { ...k, status: "done" as const, completed_at: now };
    });
    if (next === null) {
      for (const kid of cascaded) this.mutate(kid, (n) => ({ ...n, status: "done", completed_at: now, updated_at: now }));
      return cascaded;
    }
    for (const p of planRunReset(after, daysBetween(due, next))) {
      this.stampOccurrence(p.id, due, "done", p.completedAt ?? now);
      const occ = this.occurrencesOf(p.id).find((o) => o.due_on === due);
      if (occ && p.mood) this.occ.set(occ.id, { ...occ, mood: p.mood });
      this.mutate(p.id, (n) => ({ ...n, status: "todo", completed_at: null, mood: null, scheduled_on: p.scheduledOn, due_on: p.dueOn, updated_at: now }));
    }
    return cascaded;
  }

  /** 取消這一班的済：子項還原（D-主-298；語義見 SQLite 版 reopenRunKids） */
  private reopenRunKids(id: string, target: Occurrence, scheduledOn: string | null, now: string): void {
    const kids = this.runKids(id);
    const kidOccs = kids.flatMap((k) => this.occurrencesOf(k.id).filter((o) => o.due_on === target.due_on && o.status === "done"));
    const shift = scheduledOn !== null ? daysBetween(target.due_on, scheduledOn) : 0;
    for (const p of planRunRestore(kids, kidOccs, target.completed_at, shift)) {
      this.dropOccurrence(p.occId);
      if (p.cascaded) this.revokeLatestEvent(p.id, "done");
      this.mutate(p.id, (n) => ({ ...n, status: p.status, completed_at: p.completedAt, mood: p.mood, scheduled_on: p.scheduledOn, due_on: p.dueOn, updated_at: now }));
    }
  }

  private log(nodeId: string, body: string, event: WorkLogEvent | null = null, at?: string): WorkLog {
    const now = at ?? this.now();
    const entry: WorkLog = {
      id: uuid(), node_id: nodeId, body: body.trim(), logged_at: now, event,
      account_id: null, device_id: null, created_at: now, updated_at: now, synced_at: null, deleted_at: null,
    };
    this.logs.set(entry.id, entry);
    return entry;
  }

  private event(nodeId: string, event: WorkLogEvent, at: string): void {
    this.log(nodeId, "", event, at);
  }

  private hasEvent(nodeId: string, event: WorkLogEvent): boolean {
    return [...this.logs.values()].some((l) => l.node_id === nodeId && l.event === event && isAlive(l));
  }

  /** 收回最新一枚該類事件（soft delete，同 SQLite 版） */
  private revokeLatestEvent(nodeId: string, event: WorkLogEvent): void {
    const target = [...this.logs.values()]
      .filter((l) => l.node_id === nodeId && l.event === event && isAlive(l))
      .sort((a, b) => b.logged_at.localeCompare(a.logged_at) || b.created_at.localeCompare(a.created_at))[0];
    if (!target) return;
    const now = this.now();
    this.logs.set(target.id, { ...target, deleted_at: now, updated_at: now });
  }

  // ───────────── 第四梯 4A/4C：逐班覆寫（本班填空／待辦入座）與 adhoc 遷移 ─────────────

  async listRunOverrides(): Promise<RunOverrideRecord[]> {
    this.backfillOverrides();
    return [...this.ovr.values()]
      .filter((r) => !r.deleted_at)
      .map((r) => ({
        id: r.id,
        node_id: r.node_id,
        due_on: r.due_on,
        hhmm: r.hhmm,
        custom_title: r.custom_title,
        seated_node_id: r.seated_node_id,
        deleted_at: r.deleted_at,
      }));
  }

  async setRunCustomTitle(nodeId: string, dueOn: string, customTitle: string | null): Promise<void> {
    const node = this.nodes.get(nodeId);
    if (!node || !isAlive(node)) throw new Error("節點不存在");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueOn) && dueOn !== "unscheduled") throw new Error("班次日格式不正確");
    if (!parseRule(node.repeat_rule) && !node.is_placeholder) {
      throw new Error("只有定期券或預留席能設定本班內容");
    }
    this.backfillOverrides();
    const key = `${nodeId}|${dueOn}`;
    const hit = this.ovr.get(key);
    const title = customTitle?.trim() ? customTitle.trim() : null;
    const now = this.now();
    if (title === null) {
      if (!hit || hit.deleted_at || hit.custom_title === null) return;
      if (hit.hhmm === TIME_OVERRIDE_INHERIT_HHMM && !hit.seated_node_id) {
        this.ovr.set(key, { ...hit, custom_title: null, deleted_at: now, updated_at: now });
      } else {
        this.ovr.set(key, { ...hit, custom_title: null, updated_at: now });
      }
      return;
    }
    const aliveHit = hit && !hit.deleted_at ? hit : null;
    this.ovr.set(key, {
      id: key,
      node_id: nodeId,
      due_on: dueOn,
      hhmm: aliveHit ? aliveHit.hhmm : TIME_OVERRIDE_INHERIT_HHMM,
      custom_title: title,
      seated_node_id: aliveHit ? aliveHit.seated_node_id : null,
      deleted_at: null,
      created_at: hit?.created_at ?? now,
      updated_at: now,
    });
  }

  async seatTicketIntoSlot(slotNodeId: string, dueOn: string, ticketId: string): Promise<void> {
    if (slotNodeId === ticketId) throw new Error("不能將車票入座到自己");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueOn) && dueOn !== "unscheduled") throw new Error("班次日格式不正確");
    const slot = this.nodes.get(slotNodeId);
    const ticket = this.nodes.get(ticketId);
    if (!slot || !isAlive(slot)) throw new Error("預留空位不存在");
    if (!ticket || !isAlive(ticket)) throw new Error("要入座的車票不存在");
    if (!parseRule(slot.repeat_rule) && !slot.is_placeholder) {
      throw new Error("只有定期券或預留席能讓待辦車票入座");
    }
    if (parseRule(ticket.repeat_rule)) throw new Error("定期券不能入座到另一個預留席");

    const now = this.now();
    for (const r of this.ovr.values()) {
      if (r.deleted_at || r.seated_node_id !== ticketId) continue;
      if (r.node_id === slotNodeId && r.due_on === dueOn) continue;
      this.releaseOneOverride(r.id, now);
    }
    if (dueOn !== "unscheduled" && (ticket.scheduled_on !== dueOn || ticket.scheduled_end !== null || ticket.is_multi_day !== null)) {
      this.mutate(ticketId, (n) => ({ ...n, scheduled_on: dueOn, scheduled_end: null, is_multi_day: null, updated_at: now }));
    } else if (dueOn === "unscheduled" && (ticket.scheduled_on !== null || ticket.scheduled_end !== null || ticket.is_multi_day !== null)) {
      this.mutate(ticketId, (n) => ({ ...n, scheduled_on: null, scheduled_end: null, is_multi_day: null, updated_at: now }));
    }
    const key = `${slotNodeId}|${dueOn}`;
    const hit = this.ovr.get(key);
    const aliveHit = hit && !hit.deleted_at ? hit : null;
    this.ovr.set(key, {
      id: key,
      node_id: slotNodeId,
      due_on: dueOn,
      hhmm: aliveHit ? aliveHit.hhmm : TIME_OVERRIDE_INHERIT_HHMM,
      custom_title: aliveHit ? aliveHit.custom_title : null,
      seated_node_id: ticketId,
      deleted_at: null,
      created_at: hit?.created_at ?? now,
      updated_at: now,
    });
  }

  async releaseSeatedSlot(slotNodeId: string, dueOn: string): Promise<void> {
    const key = `${slotNodeId}|${dueOn}`;
    const hit = this.ovr.get(key);
    if (!hit || hit.deleted_at || !hit.seated_node_id) return;
    this.releaseOneOverride(key, this.now());
  }

  private releaseOneOverride(key: string, now: string): void {
    const hit = this.ovr.get(key);
    if (!hit || hit.deleted_at) return;
    if (hit.hhmm === TIME_OVERRIDE_INHERIT_HHMM && !hit.custom_title) {
      this.ovr.set(key, { ...hit, seated_node_id: null, deleted_at: now, updated_at: now });
    } else {
      this.ovr.set(key, { ...hit, seated_node_id: null, updated_at: now });
    }
  }

  private releaseSeatedTickets(ticketIds: readonly string[], keepDueOn: string | null | undefined, now: string): void {
    if (!ticketIds.length) return;
    const idSet = new Set(ticketIds);
    for (const r of this.ovr.values()) {
      if (r.deleted_at || !r.seated_node_id || !idSet.has(r.seated_node_id)) continue;
      if (keepDueOn !== undefined) {
        if (r.due_on === "unscheduled" && keepDueOn === null) continue;
        if (r.due_on === keepDueOn) continue;
      }
      this.releaseOneOverride(r.id, now);
    }
  }

  private syncSeatedComplete(
    ticketIds: readonly string[],
    done: boolean,
    now: string,
    dateKey: string,
    dayStartHour: number,
  ): void {
    if (!ticketIds.length) return;
    const idSet = new Set(ticketIds);
    for (const ov of this.ovr.values()) {
      if (ov.deleted_at || !ov.seated_node_id || !idSet.has(ov.seated_node_id)) continue;
      const slot = this.nodes.get(ov.node_id);
      const ticket = this.nodes.get(ov.seated_node_id);
      if (!slot || !isAlive(slot) || !ticket || !isAlive(ticket)) continue;
      const dateMatch =
        ov.due_on === "unscheduled"
          ? slot.scheduled_on === null && ticket.scheduled_on === null
          : ticket.scheduled_on === ov.due_on;
      if (!dateMatch) continue;
      if (parseRule(slot.repeat_rule) && slot.status !== "done") {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(ov.due_on)) continue;
        if (done) {
          if (this.stampOccurrence(slot.id, ov.due_on, "done", now)) {
            this.event(slot.id, "done", now);
            this.syncNode(slot.id, dateKey, dayStartHour);
          }
        } else {
          const target = this.occurrencesOf(slot.id).find((o) => o.due_on === ov.due_on && o.status === "done");
          if (target) {
            this.dropOccurrence(target.id);
            this.revokeLatestEvent(slot.id, "done");
            this.syncNode(slot.id, dateKey, dayStartHour);
          }
        }
      } else if (slot.is_placeholder === 1) {
        if (done && slot.status !== "done") {
          this.mutate(slot.id, (n) => ({ ...n, status: "done", completed_at: now, updated_at: now }));
          this.event(slot.id, "done", now);
        } else if (!done && slot.status === "done") {
          this.mutate(slot.id, (n) => ({ ...n, status: "todo", completed_at: null, updated_at: now }));
          this.revokeLatestEvent(slot.id, "done");
        }
      }
    }
  }

  async migrateAdhocPlans(): Promise<number> {
    // 記憶體預覽模式無 time_plans 舊表（不寫假 adhoc）
    return 0;
  }

  // ───────────── 種子資料（預覽用）─────────────

  /**
   * 載入示範資料：幹線 學習／興趣／生活，路線 J 日文・E1 全端開發・L2 體能，
   * 含列車／車廂／車票／車站與臨時車票。呼叫多次會疊加，請只在建構後呼叫一次。
   *
   * M3 ③ 今日情境（`?mock=1` 一開就看得到）：今天有列車／車廂／車票／臨時券各至少一張、
   * 一張昨天排昨天完成的（不該出現）、一張昨天排今天補済的（誤點區、済上前）、
   * 一張兩天前未完成的（延着）、一張只有締切已過沒排執行日的（誤點區尾段）、一張無日期臨時券（收件匣）。
   * opts.many＝`?mock=1&many=1`：今天再塞到 25 張上下，給評審看「輕盈感在真資料量下還在不在」。
   *
   * M3 ⑤ 日曆情境（`?mock=1&page=calendar`）：本月分散的單發票五張（含一張已済、一張過期未済＝赭）、
   * 締切三樣本（有執行日／無執行日只在締切日浮出／執行＝締切同日）、月底一張、下個月一張；
   * 定期券沿既有四張——每日／每週三天漏班／完成後 3 天／每週今天運休，正好覆蓋 D-⑤-2／3 的每一種格。
   *
   * 評審截圖用的兩個端點狀態（整合席加；只影響 `?mock=1`，正式資料路徑碰不到）：
   *   opts.empty＝`?mock=1&today=empty`——把所有會落進今日視窗的欄位清掉（執行日／締切／完成時刻），
   *     其餘資料原封不動 → 拍 1.0c「今天還沒有班次」空狀態。
   *   opts.allDone＝`?mock=1&today=alldone`——把今天該出現的票全部蓋上済 → 拍 1.0d「今天的班次都到站了」。
   */
  seedDemo(opts: { many?: boolean; empty?: boolean; allDone?: boolean } = {}): void {
    // mock 種子不能 import uiStore（data/ → store/ 循環），日界線用檔內常數；值對齊 `uiStore.DEFAULT_DAY_START_HOUR`（主線②契約 §0-1 第 7 條）
    const SEED_DAY_START_HOUR = 6;
    const today = todayKey(SEED_DAY_START_HOUR);
    const P = (id: string, p: NodePatch) => this.patch(id, p, today, SEED_DAY_START_HOUR);
    const C = (id: string, d: boolean, c: boolean, k = today) => this.complete(id, d, c, k, SEED_DAY_START_HOUR);
    const year = today.slice(0, 4);
    this.seedClock = Date.now() - 7 * 86_400_000; // 一週前起算，每筆 +1s
    const preset = (n: number) => `var(--route-preset-${n})`;
    const add = (kind: NodeKind, name: string, parentId: string | null, extra: Partial<CreateNodeInput> = {}) =>
      this.insert({ kind, name, parentId, ...extra });

    // 幹線
    const study = add("line", "學習", null);
    add("line", "興趣", null); // 暫時空著：看側欄空狀態
    const life = add("line", "生活", null);

    // ── J 日文 ──
    const jp = add("route", "日文", study.id, { code: "J", color: preset(2) });
    const n5Grammar = add("train", "N5 文法", jp.id, { scheduledOn: today });
    P(n5Grammar.id, { due_on: `${year}-12-01`, estimate_min: 90, description: "週一三五晚上各一小時" });
    const teForm = add("car", "て形變化", n5Grammar.id);
    const rules = add("ticket", "整理變化規則表", teForm.id, { scheduledOn: addDays(today, -1) });
    C(rules.id, true, false); // 昨天排、昨天完成＝今日視圖看不到（時間窗外）
    add("ticket", "做 20 題練習", teForm.id, { scheduledOn: addDays(today, -2) }); // 刻意誤點：看「延着」章
    // 昨天排、今天才補済＝留在誤點區，済進検印欄、延着退右下（r2／件一補済樣張）；済的時刻在收尾補
    const fixWrong = add("ticket", "訂正昨天的錯題", teForm.id, { scheduledOn: addDays(today, -1) });
    // 只有締切、沒排執行日，且締切已過＝浮進誤點區尾段（D-③-7，赭 chip、不蓋延着）
    const n4Signup = add("train", "N4 報名", jp.id);
    P(n4Signup.id, { due_on: addDays(today, -1) });
    const particles = add("car", "助詞總複習", n5Grammar.id);
    const wagaCar = add("car", "は/が 辨析", particles.id);
    const readGrammar = add("ticket", "讀文法書 §3 做筆記", wagaCar.id, { scheduledOn: today });
    add("ticket", "寫 10 句例句", wagaCar.id);
    const n5Vocab = add("train", "N5 單字", jp.id);
    P(n5Vocab.id, { due_on: `${year}-11-15`, estimate_min: 120 });
    C(n5Vocab.id, true, true);
    const n5Exam = add("station", "考過 N5", jp.id);
    P(n5Exam.id, { expected_on: `${year}-12-06` });
    this.log(n5Grammar.id, "て形的規則表整理完了，不規則動詞另外背");
    this.log(n5Grammar.id, "今天只做了 10 題，明天補");
    /**
     * v1.1.2 示範：同步衝突的敗方值（`event='conflict'`，body＝JSON；契約 §3.4／§9.2）。
     * 真機是 Rust `apply_object` 直寫 work_logs，mock 這裡只是把同樣形狀的資料擺出來，
     * 讓 `?mock=1` 的評審看得到那一行長什麼樣（桌機側板的乘務記錄／手機路線圖的唯讀詳情各一）。
     * 兩種方向各放一筆：一般欄（票名）與「編輯勝刪除」（另一台刪、這台改過 ⇒ 保留）。
     */
    this.log(
      n5Grammar.id,
      JSON.stringify({
        col: "name", mine: "N5 文法（舊）", theirs: "N5 文法",
        their_device: "7b1e0c22-1111-4000-8000-000000000001",
        hlc: "17583000000000a2-7b1e0c22", mine_hlc: "17582999999000041-3f9c2b1e",
        tbl: "nodes", row_id: n5Grammar.id,
      }),
      "conflict",
    );
    this.log(
      rules.id,
      JSON.stringify({
        col: "deleted_at", mine: null, theirs: "2026-09-19T01:20:00.000Z",
        their_device: "7b1e0c22-1111-4000-8000-000000000001",
        hlc: "17583000100000b1-7b1e0c22", mine_hlc: "17583000000000a9-3f9c2b1e",
        tbl: "nodes", row_id: rules.id,
      }),
      "conflict",
    );

    // ── E1 全端開發 ──
    const dev = add("route", "全端開發", study.id, { code: "E1", color: preset(1) });
    const nextStop = add("branch", "Next Stop 開發", dev.id);
    const m2 = add("train", "M2 鋪軌", nextStop.id, { scheduledOn: today });
    P(m2.id, { status: "doing", priority: "high", estimate_min: 480 });
    const schema = add("car", "schema v2", m2.id, { scheduledOn: today }); // 今日的「車廂」樣本（車廂格 3 格）
    add("ticket", "單表彈性樹 DDL", schema.id);
    add("ticket", "NodeRepository 介面", schema.id);
    add("ticket", "store 接線與冒煙測試", schema.id);
    const m1 = add("train", "M1 制服設計", nextStop.id);
    C(m1.id, true, true);
    const launch = add("station", "v0.2 發車", dev.id);
    P(launch.id, { expected_on: addDays(today, 21) });
    this.log(m2.id, "schema v2 落地，repository 介面補齊");

    // ── L2 體能 ──
    const fitness = add("route", "體能", life.id, { code: "L2", color: preset(3) });
    const running = add("train", "跑步習慣", fitness.id);
    const run3 = add("ticket", "本週跑 3 次", running.id, { scheduledOn: today });
    P(run3.id, { carried_from: addDays(today, -3) }); // 繰越角印「自 M/D 繰越」樣本

    // 臨時車票（parent null）
    const landlord = add("ticket", "回覆房東訊息", null, { scheduledOn: today }); // 無路線＝虛線「臨」票根
    add("ticket", "查一個單字的用法", null, { scheduledOn: today, routeTagId: jp.id }); // 掛路線標籤＝票根換 J 色
    add("ticket", "想一下生日要送什麼", null); // 無日期＝收件匣，今日看不到（Ctrl+P 找得到）
    const inbox = add("ticket", "晨間快掃信箱", null, { scheduledOn: today });

    // ── 定期券四張（M3 ④；日期一律相對「今天」算，換一天跑情境不會走鐘）──
    // 星期以 getDay() 為準；用「今天的前後幾天」反推星期，讓漏班／當班的情境在任何一天都成立
    const dow = (offset: number) => {
      const [y, m, d] = addDays(today, offset).split("-").map(Number);
      return new Date(y, m - 1, d).getDay();
    };
    // ①「每日」：今天的班次待會兒會蓋済（留原位樣本）
    const dailyVocab = add("ticket", "背 N5 單字", teForm.id);
    this.applyRule(dailyVocab.id, fixedRule("daily", addDays(today, -14)), today, SEED_DAY_START_HOUR);
    // ②「每週三天」且今天不是規則日 → 最新一班在兩天前、沒人蓋 → 誤點區帶延着「原定 M/D」（D-④-4）
    const jog = add("ticket", "跑步 3 公里", running.id);
    this.applyRule(
      jog.id,
      fixedRule("weekly", addDays(today, -21), { byweekday: [dow(-2), dow(1), dow(3)] }),
      today,
      SEED_DAY_START_HOUR,
    );
    // ③「完成後 3 天」：起算日＝今天 → 今天到期（間隔模型的當班樣本）
    const water = add("ticket", "澆花", null, { routeTagId: fitness.id });
    this.applyRule(water.id, afterRule(3, today), today, SEED_DAY_START_HOUR);
    // ④「每週某天」＝今天：待會兒蓋運休（運休角印＋整張轉淡樣本）
    const weekly = add("ticket", "寫週報", null);
    this.applyRule(weekly.id, fixedRule("weekly", addDays(today, -14), { byweekday: [dow(0)] }), today, SEED_DAY_START_HOUR);
    // ⑤ legacy 自由文字規則（0003 migration 在真機會把它搬進 description；記憶體版沒有 migration，
    //    直接留著驗 parseRule 容錯＝「壞字串→視為沒有規則」，這張票就是一般乘車券、不會被引擎碰到）
    const legacy = add("ticket", "量體重記錄", running.id, { scheduledOn: today });
    this.mutate(legacy.id, (n) => ({ ...n, repeat_rule: "每天早上量一次，週日不用" }));

    // ── 日曆情境（M3 ⑤ WP1）：整月都要有東西看，不只今天±3 天 ──
    // 日子一律相對今天算、再夾進本月（月初／月底開 app 也保證看得到分散的票）。
    // ⚠ 夾邊界的副作用：今天是 1 號時「過期未済」會被夾到 1 號＝今天，那一格就不是赭的（mock 的邊角，不影響語義）。
    const monthEnd = addDays(`${today.slice(0, 7)}-01`, 31).slice(0, 7) + "-01"; // 下個月 1 日
    const lastOfMonth = addDays(monthEnd, -1);
    const firstOfMonth = `${today.slice(0, 7)}-01`;
    const inMonth = (key: string) => (key < firstOfMonth ? firstOfMonth : key > lastOfMonth ? lastOfMonth : key);

    // 本月分散的單發票五張：一張已済（過去）、一張過期未済（赭）、三張在未來
    const calDone = add("ticket", "把書架整理一遍", null, { scheduledOn: inMonth(addDays(today, -5)) });
    C(calDone.id, true, false); // 假時鐘還開著＝完成時刻在一週前，不會混進今日視窗
    add("ticket", "寄回借的書", null, { scheduledOn: inMonth(addDays(today, -8)) }); // 過期未済＝赭
    const closet = add("ticket", "換季衣物收納", null, { scheduledOn: inMonth(addDays(today, 2)) });
    add("ticket", "寫明信片給朋友", null, { scheduledOn: inMonth(addDays(today, 6)), routeTagId: jp.id });
    add("ticket", "校正單字表", teForm.id, { scheduledOn: inMonth(addDays(today, 11)) });

    // 締切三樣本（決策 11＋D-⑤-5-2）：有執行日／無執行日（只在締切日浮出）／執行＝締切同日
    const dueA = add("ticket", "報稅資料整理", null, { scheduledOn: inMonth(addDays(today, 4)) });
    P(dueA.id, { due_on: inMonth(addDays(today, 6)) });
    const dueB = add("train", "續約健身房", fitness.id); // 沒排執行日，只有締切
    P(dueB.id, { due_on: inMonth(addDays(today, 8)) });
    const dueC = add("ticket", "繳信用卡帳單", null, { scheduledOn: inMonth(addDays(today, 17)) });
    P(dueC.id, { due_on: inMonth(addDays(today, 17)) }); // 執行＝締切同日

    // 月底一張＋下個月一張（驗換月、驗 `.out` 格不畫內容）
    add("ticket", "月結對帳", null, { scheduledOn: lastOfMonth });
    add("ticket", "下個月的體檢預約", null, { scheduledOn: addDays(monthEnd, 9) });

    // 多資料量模式：今天再塞一批，看留白 token 在 25 張下有沒有被擠壓（輕盈感錨點）
    if (opts.many) {
      const chores = [
        "回信給編輯", "訂下週車票", "整理桌面檔案", "繳電費", "預約牙醫",
        "把讀書筆記謄一頁", "洗運動服", "查一下保險條款", "備份手機照片", "寫週報",
        "買貓砂", "整理相簿", "退掉沒在看的訂閱", "打電話給媽", "量體重記錄",
        "收衣服", "把冰箱清一輪", "排下週的行程",
      ];
      chores.forEach((n, i) => add("ticket", n, i % 3 === 0 ? null : running.id, { scheduledOn: today }));
    }

    // ── 預定時刻樣本（主線② 契約 §6.4；營業日表記，日界線 06:00）──
    // 今日頁：有時刻的照幾點排在前、沒時刻的接在後維持手排；已過 ⇒ 赭、入鋏／済不赭、25:00 排最後
    P(landlord.id, { scheduled_time: "09:00" }); // 排序；已過 ⇒ 赭
    P(inbox.id, { scheduled_time: "08:30" }); // 下面收尾會蓋済：已済不赭、留在時刻位
    P(readGrammar.id, { scheduled_time: "16:30", estimate_min: 60, status: "doing" }); // 入鋏不赭；「下一班」；「16:30 発・60 分」
    const nightReport = add("ticket", "夜班回報", null, { scheduledOn: today });
    P(nightReport.id, { scheduled_time: "25:00", estimate_min: 30 }); // 25:00 排最後；「隔天 01:00」
    // 定期券：每班 07:00，今天這班覆寫成 09:30（繼承＋本班覆寫＋「本班」字）
    P(dailyVocab.id, { scheduled_time: "07:00" });
    this.writeRunTime(dailyVocab.id, today, { time: "09:30", dayStartHour: SEED_DAY_START_HOUR });
    P(jog.id, { scheduled_time: "06:30" }); // 漏班兩天：誤點區照樣印原時刻（赭）
    // 時段視圖：長度、「長度未定」、同時刻並排
    P(closet.id, { scheduled_time: "14:00", estimate_min: 90 });
    const backup = add("ticket", "補眠前備份", null, { scheduledOn: addDays(today, 1) });
    P(backup.id, { scheduled_time: "14:00" }); // 無預計＝45 分高、底邊虛線
    const sameA = add("ticket", "整理發票", null, { scheduledOn: addDays(today, 3) });
    P(sameA.id, { scheduled_time: "10:00", estimate_min: 45 });
    const sameB = add("ticket", "取包裹", null, { scheduledOn: addDays(today, 3) });
    P(sameB.id, { scheduled_time: "10:00" }); // 同時刻、一張有預計一張沒有 ⇒ 並排兩 lane

    this.seedClock = null;

    // 收尾：這兩張的「済」要蓋在真實的今天（落在日界線視窗內），才驗得到
    // r2「當日完成留原位」與誤點票補済——所以刻意放在假時鐘關掉之後才完成。
    C(fixWrong.id, true, false); // 昨天排、今天補済＝誤點區留原位
    C(inbox.id, true, false); // 今天排、今天完成＝留原位淡化

    // 定期券的兩個「今天已經交代過」樣本（結局的時刻戳要落在真實的今日視窗內，才驗得到第五條 OR）
    C(dailyVocab.id, true, false, today); // 每日：今天已済、留原位；scheduled_on 推到明天
    {
      // 每週（今天）：本班運休——與 skipOccurrence 同一條路徑（stamp + 重跑同步）
      const w = this.nodes.get(weekly.id);
      if (w?.scheduled_on) {
        this.stampOccurrence(weekly.id, w.scheduled_on, "skipped", null);
        this.syncNode(weekly.id, today, SEED_DAY_START_HOUR);
      }
    }

    // ── 評審截圖用的端點狀態（見上方 opts 說明）──
    if (opts.empty) {
      // 今日視圖的五條 OR（執行日＝今天／執行日過期未完成／締切過期未完成／今天完成的／定期券今天的班次）
      // 全部斷掉——定期券連規則與班次記錄一起清，否則第五條 OR 還會把它們留在畫面上
      this.alive().forEach((n) => {
        this.mutate(n.id, (x) => ({
          ...x,
          scheduled_on: null, due_on: null, completed_at: null, today_position: null, repeat_rule: null,
          time_overrides: null, // 不變式：沒有規則就沒有覆寫表（§0-1 第 13 條）
        }));
      });
      for (const o of this.occ.values()) this.dropOccurrence(o.id);
      for (const n of this.nodes.values()) this.dropOverrides(n.id); // 覆寫列跟著規則一起清（同上的不變式）
    } else if (opts.allDone) {
      // 今日視窗的四條 OR 就是這三種：排今天／執行日過期／締切過期（完成的那條本來就是 done）
      this.alive()
        .filter(
          (n) =>
            n.status !== "done" &&
            n.kind !== "line" &&
            n.kind !== "route" &&
            n.kind !== "station" &&
            ((n.scheduled_on !== null && n.scheduled_on <= today) ||
              (n.scheduled_on === null && n.due_on !== null && n.due_on <= today)),
        )
        .map((n) => n.id)
        .forEach((id) => {
          if (this.nodes.get(id)?.status !== "done") C(id, true, true);
        });
    }
  }
}

export class MemorySettingsRepository implements SettingsRepository {
  private readonly store = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }

  async set(key: string, value: string): Promise<void> {
    this.store.set(key, value);
  }
}
