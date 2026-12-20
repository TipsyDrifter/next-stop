/**
 * timetableStatsStore——時刻表線③ 統計頁與週視圖的資料（③ 契約 §3.3、0-6、0-7、0-9、0-10；甲席）。
 *
 * **只讀**：向 repository 要 `listBlocksSlim(最早那期的開始 → 現在)` 一次，交給 `domain/timetableStats.ts` 的純函式算完，存結果。
 * 不塞進 `timetableStore` 的 state（統計頁沒開時不載）。寫入（目標的新增／編輯／刪除）走 `timetableStore` 的 `createGoal` 等。
 *
 * 載入時機：
 *   - `load()`／`loadWeek()` 由統計頁／週視圖掛上時叫（叫了就算「開著」）；離開時叫 `release("stats" | "week")`（忘了叫只是多重算幾次）。
 *   - 開著的期間，下列變了就自動重算（合併成一趟、重算期間舊結果留著，不閃成空）：`timetableStore.rev`／`ready`
 *     （寫入、同步、reload 都會讓它變）、`longRunMaxMin`（設定、同步）、運行中那班的任務預計時間（`linkInfo`）、`uiStore.dayStartHour`／`weekStart`、
 *     `nodeStore.routes`／`tree`（**只在窗內用到的路線／節點有變時**；評審 #10）。
 *   - 目標（`goals`）跟正在看的期無關，資料另讀、不做節點查詢；它要的歷史比趨勢窗還早時（since 目標起點一年前），
 *     那一份只在 `rev` 變時才重抓（翻期不重抓；評審 #4）。
 *   - 正在看的期存「參考日」`ref`／`weekRef`（那一期裡的某一天），`key`／`weekKey` 是依目前設定對齊過的第一天（給顯示用）；
 *     對齊後的 key 不寫回 `ref`，週起點來回改才不漂移（評審 #7）。
 *   - 換日（#72）：`checkDay()` 比對「算的時候的今天」，不同就重算；停在「本期／本週」的跟著換，翻到過去某一期的留在原地。
 *     統計頁開著時 UI 每分鐘用 `useNow` 叫一次（只比字串，不重算）；`timetableStore.ensureFreshDay` → `refresh` → `rev` 變也會帶動重算。
 * `period` 存本機鍵 `timetable_stats_period`（手機 `_mobile`，兩殼各記）；第一次＝週。
 *
 * ⑥（⑥ 契約 0-9、§3.3）：過濾 `filter: {kind:"cat"|"tag", id} | null`、
 * 占比卡的面 `shareBy`＋`setShareBy`（本機鍵 `timetable_stats_share_by`／`_mobile`；切面清另一種過濾，D-時-130）。
 * 統計算之前：`tagStore.index` 沒載過（或 repository 剛寫過 taggings）就 `loadIndex()`；用 `tagMapsOf`＋`blockTags` 填每個
 * `StatsSpan.tagKeys`、`Goal.tagKeys` 從 `timetable:goal` 的 taggings 填（不看 scope 版本）、`buildStats` 的 `tagRows`＝`tagShareRows`。
 * 訂 `useTagStore` 的 `index`：換了只重算、不重讀塊（沿用上一趟讀的塊）；`filter.kind==="tag"` 的 key 已經不在 index 裡
 * （改名＝換 key、刪除）⇒ 清掉過濾（評審第 8 條）。週視圖不畫荷札（D-時-117），不填。
 */
import { create } from "zustand";
import { timetableRepo } from "../data/timetableRepository";
import { nodeRepo, settingsRepo } from "../data";
import { addDays, todayKey } from "../lib/date";
import { MIN, blockThresholdOf, isoOf, pendingDeadlineMs } from "../domain/timetable";
import { taskEstimateOf } from "../domain/timetableLink";
import { resolveBlockSchedule } from "../domain/timetableScheduledEnd";
import {
  ROUTE_GONE,
  ROUTE_NONE,
  ROUTE_NOROUTE,
  UNTAGGED_TAG_KEY,
  buildGoals,
  buildStatTopics,
  buildStats,
  buildWeek,
  customPeriodWindows,
  dayRolledOver,
  goalsFromMs,
  normalizeCustomStatsRange,
  parseGoal,
  parseStatTopic,
  periodWindow,
  resolveViewKey,
  routeKeyOf,
  routesChanged,
  staleNodeIds,
  statsFromMsForMode,
  stepView,
  toStatsSpan,
  topicsEndMs,
  topicsFromMs,
  viewChangedSince,
  type Goal,
  type GoalView,
  type NodeRoute,
  type RouteTreeNodeInput,
  type StatTopic,
  type StatTopicView,
  type StatsPeriod,
  type StatsResult,
  type StatsSortBy,
  type StatsSpan,
  type TimetableStatsMode,
  type TimetableStatsStepMode,
  type WeekResult,
} from "../domain/timetableStats";
import { EMPTY_TAG_MAPS, blockTags, tagMapsOf, tagShareRows, type TimetableTagMaps } from "../domain/timetableTags";
import type { TimeCategoryRow } from "../domain/timetable";
import { useNodeStore } from "./nodeStore";
import { timetableShell, useTimetableStore } from "./timetableStore";
import { useTagStore } from "./tagStore";
import { useUiStore } from "./uiStore";

export type {
  CustomStatsRange,
  Goal,
  GoalView,
  RouteTreeNode,
  StatTopic,
  StatTopicView,
  StatsResult,
  StatsSortBy,
  StatsTagRow,
  TimetableStatsMode,
  TimetableStatsStepMode,
  WeekResult,
} from "../domain/timetableStats";

export const KEY_STATS_PERIOD = "timetable_stats_period"; // 本地；手機加 `_mobile`
/** ⑥ D-時-118：占比卡「分類｜荷札」記住上次（本地；手機加 `_mobile`，兩殼各記）；沒有列＝分類 */
export const KEY_STATS_SHARE_BY = "timetable_stats_share_by";
/** v1.33 功能 1：統計排序「依時數｜依次數」記住上次（本地；手機加 `_mobile`） */
export const KEY_STATS_SORT_BY = "timetable_stats_sort_by";

/** ⑥：占比卡看哪一面 */
export type StatsShareBy = "cat" | "tag";
/** ⑥：趨勢只看什麼——分類（頂層或子分類 id）或荷札（name_key，含虛資料夾父層） */
export interface StatsFilter {
  kind: "cat" | "tag";
  id: string;
}

/** 路線的顯示名（來自 nodeStore.routes；已刪除或找不到的另標） */
export interface RouteName {
  name: string;
  deleted: boolean;
}

/** v1.29 D-時-192：目標綁定的任務節點（支線／列車／車廂／車票）顯示資訊 */
export interface GoalNodeName {
  name: string;
  kind: string;
  routeId: string | null;
  deleted: boolean;
}

export interface StatsState {
  /** 舊三段別名（供 navHistoryStore / timetableStore 向下相容） */
  period: StatsPeriod;
  /** v1.40 D-1.40-4：五段期間模式（日｜週｜月｜年｜自訂） */
  mode: TimetableStatsMode;
  /** `mode === "custom"` 時的自訂區間起迄日（含頭含尾，`YYYY-MM-DD`） */
  customFrom: string;
  customTo: string;
  /** 正在看的期的第一天（依目前週起點／日界線對齊過；followCurrent 時每次重算都會跟著今天）。**顯示用**，別拿它當「看哪一期」的依據 */
  key: string;
  /** 正在看的期的參考日（那一期裡的某一天；翻期時設成新那期的第一天）。設定改了不會動它——`key` 由它重新對齊 */
  ref: string;
  /** 停在「本期」（0-7）：換日時跟著換；使用者翻到過去某一期就是 false */
  followCurrent: boolean;
  /** 週視圖正在看的週的第一天（對齊過，顯示用）與參考日（同 key／ref） */
  weekKey: string;
  weekRef: string;
  weekFollow: boolean;
  /** D-時-51／⑥：趨勢只看這一類或這個荷札；null＝全部 */
  filter: StatsFilter | null;
  /** ⑥ D-時-118：占比卡看「分類」還是「荷札」那一面（本機記住，兩殼各記） */
  shareBy: StatsShareBy;
  /** v1.33 功能 1：統計列表排序依據（"ms" 依時數 ｜ "count" 依次數） */
  sortBy: StatsSortBy;
  loading: boolean;
  error: string | null;
  result: StatsResult | null;
  week: WeekResult | null;
  /** 沒封存的目標的進度（永遠是「現在」所在的那一期，跟 period／key 無關） */
  goals: GoalView[];
  /** 目標面板用：沒封存、讀得懂的目標（原樣，含編輯用欄位）／封存的目標（「已封存的目標」區叫回用） */
  goalList: Goal[];
  archivedGoals: Goal[];
  /** v1.33 功能 2＋G1：釘選自訂統計專題卡（隨當期與專題專屬切日線計算） */
  topics: StatTopicView[];
  topicList: StatTopic[];
  archivedTopics: StatTopic[];
  /** result.routes 與目標用到的路線 id → 名字 */
  routeNames: Record<string, RouteName>;
  /** 目標綁定的支線／列車／車廂／車票節點 id → 名字與種類 */
  goalNodeNames: Record<string, GoalNodeName>;

  setPeriod(p: TimetableStatsMode): void;
  /** 精準跳到某日／週／月／年（夾在不超過本期） */
  jumpTo(targetKey: string): void;
  /** 設定自訂區間並切入 `custom` 模式 */
  setCustomRange(from: string, to: string): void;
  /** 翻期：+1 下一期、−1 上一期；不能翻到未來（到本期就停；custom 時安全無動作） */
  step(delta: number): void;
  toCurrent(): void;
  /** 字串＝分類 id（③ 的舊呼叫法，讀成 `{kind:"cat"}`）；null＝取消 */
  setFilter(f: StatsFilter | string | null): void;
  /** ⑥ D-時-118／130：切占比卡的面；切面時清掉另一種過濾（切回分類就清荷札過濾，反之亦然）；記到本機鍵 */
  setShareBy(v: StatsShareBy): void;
  /** v1.33 功能 1：切換統計排序依據（依時數｜依次數） */
  setSortBy(v: StatsSortBy): void;
  weekStep(delta: number): void;
  weekToCurrent(): void;
  /** 週視圖精準跳到指定週（夾在不超過本週） */
  setWeekKey(weekStartKey: string): void;
  /** 統計頁掛上／需要重算時叫；叫了就算「開著」。回傳的 promise 在這一輪（含合併進來的重算）算完時 resolve */
  load(): Promise<void>;
  /** 週視圖同上 */
  loadWeek(): Promise<void>;
  /** 離開統計頁／週視圖時叫，停止自動重算 */
  release(kind: "stats" | "week"): void;
  /** #72：算的時候的今天跟現在的今天不同 ⇒ 重算（只比字串；沒開著就什麼都不做） */
  checkDay(): void;
}

/* ───────── 模組層狀態 ───────── */

const attached = { stats: false, week: false };
let periodRestored = false;

/** node_id → 所屬路線（`rev` 變不清；nodeStore 的 tree 裡那個節點解出來的路線變了才清，見訂閱） */
const nodeRouteCache = new Map<string, NodeRoute>();
/** 上一趟統計「趨勢窗內」出現過的節點 id、結果裡用到的路線 id（nodeStore 變動只在跟這兩組有關時才重算；評審 #10） */
let windowNodeIds = new Set<string>();
let usedRouteKeys: string[] = [];
/** 目標需要的歷史比趨勢窗還早時，那一份 listBlocks 的快取（只在 rev 變、或換日時重抓；評審 #4） */
let goalSpansCache: { rev: number; today: string; from: number; spans: StatsSpan[] } | null = null;

const uiNow = () => useUiStore.getState();

function currentKeyOf(p: TimetableStatsStepMode): string {
  const { dayStartHour: h, weekStart } = uiNow();
  return periodWindow(p, todayKey(h, new Date()), h, weekStart).key;
}

function currentTodayKey(): string {
  const { dayStartHour: h } = uiNow();
  return todayKey(h, new Date());
}

function currentWeekKey(): string {
  return currentKeyOf("week");
}

function storageKey(): string {
  return timetableShell() === "mobile" ? `${KEY_STATS_PERIOD}_mobile` : KEY_STATS_PERIOD;
}

function shareByKey(): string {
  return timetableShell() === "mobile" ? `${KEY_STATS_SHARE_BY}_mobile` : KEY_STATS_SHARE_BY;
}

function sortByKey(): string {
  return timetableShell() === "mobile" ? `${KEY_STATS_SORT_BY}_mobile` : KEY_STATS_SORT_BY;
}

/** 過濾正規化：字串＝分類（③ 的舊格式）；空 id＝null */
function toFilter(f: StatsFilter | string | null): StatsFilter | null {
  if (f === null) return null;
  if (typeof f === "string") return f ? { kind: "cat", id: f } : null;
  return f.id ? { kind: f.kind, id: f.id } : null;
}

/** 過濾欄的 patch（③ 的相容欄 `filterCategoryId` 在整合時拿掉了：讀的地方都改讀 `filter`） */
function filterPatch(f: StatsFilter | null): { filter: StatsFilter | null } {
  return { filter: f };
}

let shareByRestored = false;
/** 使用者已經自己切過面（本機鍵還沒讀回來也一樣）⇒ 讀回來的舊值不蓋掉 */
let shareByTouched = false;
let sortByRestored = false;
let sortByTouched = false;

/** ⑥：占比卡的面讀本機鍵（只讀一次；使用者在讀到之前就切了面 ⇒ 不蓋掉） */
async function restoreShareByOnce(): Promise<void> {
  if (shareByRestored) return;
  shareByRestored = true;
  try {
    const raw = await settingsRepo.get(shareByKey());
    if (shareByTouched) return;
    if ((raw === "cat" || raw === "tag") && raw !== useTimetableStatsStore.getState().shareBy) {
      useTimetableStatsStore.setState({ shareBy: raw });
    }
  } catch {
    /* 讀不到就用預設（分類） */
  }
}

async function restoreSortByOnce(): Promise<void> {
  if (sortByRestored) return;
  sortByRestored = true;
  try {
    const raw = await settingsRepo.get(sortByKey());
    if (sortByTouched) return;
    if ((raw === "ms" || raw === "count") && raw !== useTimetableStatsStore.getState().sortBy) {
      useTimetableStatsStore.setState({ sortBy: raw });
    }
  } catch {
    /* 讀不到就用預設（依時數） */
  }
}

let periodTouched = false;

function serializePeriodPref(mode: TimetableStatsMode, customFrom: string, customTo: string): string {
  if (mode === "custom") {
    return JSON.stringify({ mode: "custom", from: customFrom, to: customTo });
  }
  return mode;
}

async function restorePeriodOnce(): Promise<void> {
  void restoreShareByOnce();
  void restoreSortByOnce();
  if (periodRestored) return;
  periodRestored = true;
  try {
    const raw = await settingsRepo.get(storageKey());
    if (periodTouched || !raw) return;
    const s = useTimetableStatsStore.getState();
    const { dayStartHour: h, weekStart } = uiNow();
    const today = todayKey(h, new Date());
    if (raw === "day" || raw === "week" || raw === "month" || raw === "year") {
      if (raw !== s.mode) {
        useTimetableStatsStore.setState({
          mode: raw,
          period: raw === "year" ? s.period : raw,
          key: resolveViewKey(raw, s.followCurrent, s.ref, today, h, weekStart),
        });
      }
      return;
    }
    if (raw === "custom" || raw.startsWith("{")) {
      let from = addDays(today, -6);
      let to = today;
      if (raw.startsWith("{")) {
        const parsed = JSON.parse(raw) as { mode?: unknown; from?: unknown; to?: unknown };
        if (parsed.mode !== "custom") return;
        if (typeof parsed.from === "string") from = parsed.from;
        if (typeof parsed.to === "string") to = parsed.to;
      }
      const norm = normalizeCustomStatsRange({ from, to }, today);
      useTimetableStatsStore.setState({
        mode: "custom",
        customFrom: norm.from,
        customTo: norm.to,
        key: norm.from,
        followCurrent: false,
      });
    }
  } catch {
    /* 本機鍵讀不到就用預設（週） */
  }
}

/** 把窗內出現過的 node_id 解成所屬路線（逐一 getNode，Promise.all；快取；讀失敗當找不到） */
async function resolveNodeRoutes(spans: readonly StatsSpan[]): Promise<void> {
  const want = new Set<string>();
  for (const s of spans) if (s.nodeId !== null && !nodeRouteCache.has(s.nodeId)) want.add(s.nodeId);
  if (!want.size) return;
  const ids = Array.from(want);
  const nodes = await Promise.all(ids.map((id) => nodeRepo.getNode(id).catch(() => null)));
  ids.forEach((id, i) => {
    const n = nodes[i];
    if (!n || n.deleted_at !== null) nodeRouteCache.set(id, { gone: true, routeId: null });
    else nodeRouteCache.set(id, { gone: false, routeId: n.kind === "route" ? n.id : n.route_id });
  });
}

/** 0-9 依路線（規則在純函式 `routeKeyOf`；這裡只負責餵它快取的節點解析結果） */
function routeOf(s: StatsSpan): string {
  return routeKeyOf(s, s.nodeId === null ? undefined : nodeRouteCache.get(s.nodeId));
}

/** 這一塊的門檻分鐘：已結束的＝預估 → 全域（磨光⑦ D-時-151）；運行中那班＝預估 → 任務的預計時間 → 分類預設 → 全域（與 `blockIsLongRun` 一致，0-8；2B-1 表定時段順延至 max(表定結束, 開始+預計)） */
function thresholdFn(): (s: StatsSpan) => number | null {
  const { catById, longRunMaxMin, linkInfo } = useTimetableStore.getState();
  const h = uiNow().dayStartHour;
  return (s) => {
    const ended = s.end !== null;
    const sched = ended
      ? null
      : resolveBlockSchedule(
          { started_at: isoOf(s.start), estimate_min: s.estimateMin, node_id: s.nodeId, route_id: s.routeId },
          linkInfo,
          h,
        );
    const taskEst = ended ? null : (sched ? sched.durationMin : taskEstimateOf({ node_id: s.nodeId, route_id: s.routeId }, linkInfo));
    const th = blockThresholdOf(ended, s.estimateMin, catById[s.categoryId] ?? null, longRunMaxMin, taskEst);
    if (!th) return null;
    if (!ended && th.source === "task" && sched) {
      const deadline = pendingDeadlineMs(s.start, th, sched.scheduledEndMs);
      if (deadline !== null) return Math.max(0, (deadline - s.start) / MIN);
    }
    return th.min;
  };
}

async function routeNamesOf(result: StatsResult, extraRouteIds: readonly string[] = []): Promise<Record<string, RouteName>> {
  const out: Record<string, RouteName> = {};
  const live = new Map(useNodeStore.getState().routes.filter((r) => r.deleted_at === null).map((r) => [r.id, r.name] as const));
  const missing: string[] = [];
  const want = new Set<string>();
  for (const r of result.routes) {
    if (r.key === ROUTE_NONE || r.key === ROUTE_GONE || r.key === ROUTE_NOROUTE) continue;
    want.add(r.key);
  }
  for (const rid of extraRouteIds) if (rid) want.add(rid);
  for (const rid of want) {
    const name = live.get(rid);
    if (name !== undefined) out[rid] = { name, deleted: false };
    else missing.push(rid);
  }
  if (missing.length) {
    const nodes = await Promise.all(missing.map((id) => nodeRepo.getNode(id).catch(() => null)));
    missing.forEach((id, i) => {
      const n = nodes[i];
      out[id] = n ? { name: n.name, deleted: n.deleted_at !== null } : { name: "（已刪除的路線）", deleted: true };
    });
  }
  return out;
}

/** v1.29 D-時-192 ＋ v1.33：解析目標與統計專題綁定的路線與任務節點（含向上匯總祖先鏈） */
async function resolveGoalLinks(
  allScopes: readonly { routeIds?: readonly string[]; nodeIds?: readonly string[] }[],
  allSpans: readonly StatsSpan[],
): Promise<{
  goalNodeNames: Record<string, GoalNodeName>;
  extraRouteIds: string[];
  ancestorsOfNode: (nodeId: string) => readonly string[];
  liveRouteIds: ReadonlySet<string>;
  liveNodeIds: ReadonlySet<string>;
}> {
  const extraRouteSet = new Set<string>();
  const goalNodeSet = new Set<string>();
  let anyRouteGoal = false;
  let anyNodeGoal = false;
  for (const g of allScopes) {
    for (const rid of g.routeIds ?? []) {
      extraRouteSet.add(rid);
      anyRouteGoal = true;
    }
    for (const nid of g.nodeIds ?? []) {
      goalNodeSet.add(nid);
      anyNodeGoal = true;
    }
  }
  if (anyRouteGoal) {
    await resolveNodeRoutes(allSpans);
  }
  const byId = useNodeStore.getState().tree.byId;
  const fetchedNodes = new Map<string, Awaited<ReturnType<typeof nodeRepo.getNode>>>();
  const ensureNode = async (id: string) => {
    if (byId[id]) return byId[id];
    if (fetchedNodes.has(id)) return fetchedNodes.get(id) ?? null;
    const n = await nodeRepo.getNode(id).catch(() => null);
    fetchedNodes.set(id, n);
    return n;
  };
  const goalNodeNames: Record<string, GoalNodeName> = {};
  for (const nid of goalNodeSet) {
    const n = await ensureNode(nid);
    if (n) {
      goalNodeNames[nid] = {
        name: n.name,
        kind: n.kind,
        routeId: n.kind === "route" ? n.id : n.route_id,
        deleted: n.deleted_at !== null,
      };
      if (n.route_id) extraRouteSet.add(n.route_id);
    } else {
      goalNodeNames[nid] = { name: "（已刪除的項目）", kind: "ticket", routeId: null, deleted: true };
    }
  }
  const ancestorMap = new Map<string, string[]>();
  if (anyNodeGoal) {
    const spanNodeIds = new Set<string>();
    for (const s of allSpans) if (s.nodeId !== null) spanNodeIds.add(s.nodeId);
    for (const startId of spanNodeIds) {
      const chain: string[] = [];
      let curId: string | null = startId;
      let guard = 0;
      while (curId && guard++ < 16) {
        chain.push(curId);
        const node = await ensureNode(curId);
        if (!node || !node.parent_id) break;
        curId = node.parent_id;
      }
      ancestorMap.set(startId, chain);
    }
  }
  const liveRouteIds = new Set<string>(
    useNodeStore.getState().routes.filter((r) => r.deleted_at === null).map((r) => r.id),
  );
  for (const rid of extraRouteSet) {
    if (!liveRouteIds.has(rid)) {
      const n = await ensureNode(rid);
      if (n && n.deleted_at === null) liveRouteIds.add(rid);
    }
  }
  const liveNodeIds = new Set<string>();
  for (const [nid, info] of Object.entries(goalNodeNames)) {
    if (!info.deleted) liveNodeIds.add(nid);
  }
  return {
    goalNodeNames,
    extraRouteIds: Array.from(extraRouteSet),
    ancestorsOfNode: (nid: string) => ancestorMap.get(nid) ?? [nid],
    liveRouteIds,
    liveNodeIds,
  };
}

/* ───────── 計算（一趟一趟排隊，重算請求合併） ───────── */

let statsRunning: Promise<void> | null = null;
let statsDirty = false;
let weekRunning: Promise<void> | null = null;
let weekDirty = false;

/**
 * 目標要用的時間塊（不做節點查詢）：起點不早於趨勢窗那一份（`statsSpans` 已涵蓋到現在）⇒ 直接用；
 * 更早（since 目標起點一年前）⇒ 另讀 `[goalFrom, now]`，同一個 `rev`＋同一天內重用（翻期不重抓）。
 */
async function goalSpansFor(
  goalFrom: number | null,
  statsFrom: number,
  statsSpans: StatsSpan[],
  now: number,
  today: string,
  rev: number,
): Promise<StatsSpan[]> {
  if (goalFrom === null) return [];
  if (goalFrom >= statsFrom) return statsSpans;
  const c = goalSpansCache;
  if (c && c.rev === rev && c.today === today && c.from <= goalFrom) return c.spans;
  const rows = await timetableRepo.listBlocksSlim(isoOf(goalFrom), isoOf(now));
  const spans = rows.map(toStatsSpan);
  goalSpansCache = { rev, today, from: goalFrom, spans };
  return spans;
}

/* ───────── ⑥ 荷札（0-9、§3.3） ───────── */

/** 同一個 index 物件只濾一次四張對照 */
const tagMapsCache = new WeakMap<object, TimetableTagMaps>();
function currentTagMaps(): TimetableTagMaps {
  const idx = useTagStore.getState().index;
  if (!idx) return EMPTY_TAG_MAPS;
  let m = tagMapsCache.get(idx);
  if (!m) {
    m = tagMapsOf(idx.ents);
    tagMapsCache.set(idx, m);
  }
  return m;
}

/** 0-9：每塊的 tagKeys＝手動 ∪ 分類推導（`blockTags`；分類清單含封存）。沒有任何塊／分類荷札 ⇒ 原陣列（tagKeys 都是空的） */
function withTagKeys(spans: StatsSpan[], cats: readonly TimeCategoryRow[], m: TimetableTagMaps): StatsSpan[] {
  if (!Object.keys(m.block).length && !Object.keys(m.category).length) return spans;
  return spans.map((s) => {
    const k = blockTags(s, cats, m);
    return k.length ? { ...s, tagKeys: k } : s;
  });
}

/** 0-4：Goal.tagKeys 一律從 taggings（`timetable:goal`）填，不看 scope 是 v1 還是 v2 */
function withGoalTags(goals: Goal[], m: TimetableTagMaps): Goal[] {
  return goals.map((g) => {
    const k = m.goal[g.id];
    return k && k.length ? { ...g, tagKeys: k.slice() } : g;
  });
}

/** 我們自己叫的 loadIndex 進行中（它換 index 時訂閱不必再排一趟：這一趟 await 完就會讀到新的） */
let selfIndexLoad = false;

/** 0-9：統計要用荷札——index 沒載過、或時刻表 repository 剛寫過 taggings（搬手動荷札、目標荷札、mock 種子）⇒ loadIndex */
async function ensureTagIndex(): Promise<void> {
  const wrote = timetableRepo.consumeTagWrites();
  const ts = useTagStore.getState();
  if (ts.index && !wrote) return;
  selfIndexLoad = true;
  try {
    await ts.loadIndex();
  } finally {
    selfIndexLoad = false;
  }
}

/**
 * 荷札 index 換了只重算、不重讀塊（§3.3）：上一趟讀的塊（未填 tagKeys）留著；`blocksStale`＝下一趟要不要重讀。
 * 除了荷札訂閱，所有排重算的路徑（rev、設定、翻期、load、換日、節點）都把它設成 true（`runStats()` 預設）。
 */
let blocksStale = true;
let statsBlocksCache: { rev: number; fromIso: string; winEnd: number; spans: StatsSpan[] } | null = null;

async function computeStats(): Promise<void> {
  const tt = useTimetableStore.getState();
  if (!tt.ready) return; // 起手分類與第一次 refresh 還沒好：等 ready／rev 變了再來（訂閱會叫）
  const st = useTimetableStatsStore.getState();
  const { dayStartHour: h, weekStart } = uiNow();
  const { mode, period, followCurrent: follow, ref, customFrom, customTo } = st;
  const now = Date.now();
  const today = todayKey(h, new Date(now));
  const normCustom = mode === "custom" ? normalizeCustomStatsRange({ from: customFrom, to: customTo }, today) : undefined;
  const key = mode === "custom" ? normCustom!.from : resolveViewKey(mode, follow, ref, today, h, weekStart);
  useTimetableStatsStore.setState({ loading: true });
  try {
    const [goalRows, topicRows] = await Promise.all([
      timetableRepo.listGoals(),
      timetableRepo.listStatTopics(),
    ]);
    const all: Goal[] = [];
    for (const r of goalRows) {
      const g = parseGoal(r, h);
      if (g) all.push(g);
    }
    const allTopics: StatTopic[] = [];
    for (const r of topicRows) {
      const t = parseStatTopic(r);
      if (t) allTopics.push(t);
    }
    const activeTopics = allTopics.filter((t) => !t.archived);
    const archivedTopics = allTopics.filter((t) => t.archived);

    const baseFrom = statsFromMsForMode(mode, key, h, weekStart, normCustom, today);
    const topicFrom = topicsFromMs(activeTopics, mode, follow, ref, now, h, weekStart, normCustom);
    const from = topicFrom !== null ? Math.min(baseFrom, topicFrom) : baseFrom;
    const win =
      mode === "custom"
        ? customPeriodWindows(normCustom!, now, h).cur
        : periodWindow(mode, key, h, weekStart);
    const topicEnd = topicsEndMs(activeTopics, mode, follow, ref, now, h, weekStart, normCustom);
    const queryEnd = Math.max(now, win.end, topicEnd ?? 0);
    const fromIso = isoOf(from);
    const c = statsBlocksCache;
    const reuse = !blocksStale && c !== null && c.rev === tt.rev && c.fromIso === fromIso && c.winEnd === queryEnd;
    blocksStale = false;
    let spans: StatsSpan[];
    if (reuse) {
      spans = c.spans;
    } else {
      const rows = await timetableRepo.listBlocksSlim(fromIso, isoOf(queryEnd));
      spans = rows.map(toStatsSpan);
      statsBlocksCache = { rev: tt.rev, fromIso, winEnd: queryEnd, spans };
    }
    // ⑥ 0-9：讀完塊（mock 的示範荷札在第一次讀時種）再確保荷札 index，然後填 tagKeys
    await ensureTagIndex();
    const tagIndex = useTagStore.getState().index;
    const maps = currentTagMaps();
    const withTags = withGoalTags(all, maps);
    const active = withTags.filter((g) => !g.archived);
    const archivedGoals = withTags.filter((g) => g.archived);
    // 節點只解趨勢窗內的塊（目標另算、不查節點）
    await resolveNodeRoutes(spans);
    windowNodeIds = new Set(spans.flatMap((s) => (s.nodeId === null ? [] : [s.nodeId])));

    // v1.33 操作 2：載入窗內實際用到的路線之節點樹，以供「依路線」原地手風琴階層展開
    const usedRealRoutes = new Set<string>();
    for (const s of spans) {
      const rk = routeOf(s);
      if (rk !== ROUTE_NONE && rk !== ROUTE_GONE && rk !== ROUTE_NOROUTE) usedRealRoutes.add(rk);
    }
    const nodesByRoute: Record<string, readonly RouteTreeNodeInput[]> = {};
    if (usedRealRoutes.size > 0) {
      const rids = Array.from(usedRealRoutes);
      const routeNodeLists = await Promise.all(
        rids.map((rid) => useTimetableStore.getState().routeNodes(rid).catch(() => [])),
      );
      rids.forEach((rid, idx) => {
        nodesByRoute[rid] = routeNodeLists[idx];
      });
    }

    const th = thresholdFn();
    const cats = useTimetableStore.getState().categories;
    const tagged = withTagKeys(spans, cats, maps);
    const result = buildStats({
      spans: tagged,
      cats,
      goals: active,
      period,
      mode,
      customRange: normCustom,
      key,
      now,
      h,
      weekStart,
      thresholdMin: th,
      routeOf,
      tagRows: (cur, prev) => tagShareRows(cur, prev, (k) => tagIndex?.byKey[k]),
      nodesByRoute,
    });
    const goalRaw = await goalSpansFor(goalsFromMs(active, now, h, weekStart), from, spans, now, today, tt.rev);
    const goalSpans = goalRaw === spans ? tagged : withTagKeys(goalRaw, cats, maps);
    const combinedSpansForLinks =
      goalSpans === tagged
        ? tagged
        : (() => {
            const seen = new Set(goalSpans.map((s) => s.id));
            return [...goalSpans, ...tagged.filter((s) => !seen.has(s.id))];
          })();
    const goalLinks = await resolveGoalLinks([...withTags, ...allTopics], combinedSpansForLinks);
    const goals = buildGoals(active, goalSpans, cats, {
      now,
      h,
      weekStart,
      thresholdMin: th,
      routeOf,
      ancestorsOfNode: goalLinks.ancestorsOfNode,
      liveRouteIds: goalLinks.liveRouteIds,
      liveNodeIds: goalLinks.liveNodeIds,
    });
    const topics = buildStatTopics(activeTopics, tagged, cats, {
      period,
      mode,
      customRange: normCustom,
      followCurrent: follow,
      ref,
      now,
      h,
      weekStart,
      thresholdMin: th,
      routeOf,
      ancestorsOfNode: goalLinks.ancestorsOfNode,
      liveRouteIds: goalLinks.liveRouteIds,
      liveNodeIds: goalLinks.liveNodeIds,
    });
    const routeNames = await routeNamesOf(result, goalLinks.extraRouteIds);
    // 算的期間使用者又換了期 ⇒ 這份作廢（下一趟已經排好；沒排下一趟〔例如已 release〕就把 loading 放下）
    const cur = useTimetableStatsStore.getState();
    if (
      viewChangedSince(
        { period: mode, follow, key, customTo: normCustom?.to },
        {
          period: cur.mode,
          follow: cur.followCurrent,
          ref: cur.ref,
          customFrom: cur.customFrom,
          customTo: cur.customTo,
        },
        today,
        h,
        weekStart,
      )
    ) {
      if (!statsDirty) useTimetableStatsStore.setState({ loading: false });
      return;
    }
    usedRouteKeys = [...result.routes.map((r) => r.key), ...goalLinks.extraRouteIds];
    useTimetableStatsStore.setState({
      key,
      result,
      goals,
      goalList: active,
      archivedGoals,
      topics,
      topicList: activeTopics,
      archivedTopics,
      routeNames,
      goalNodeNames: goalLinks.goalNodeNames,
      loading: false,
      error: null,
    });
  } catch (e) {
    useTimetableStatsStore.setState({ loading: false, error: e instanceof Error ? e.message : String(e) });
  }
}

async function computeWeek(): Promise<void> {
  const tt = useTimetableStore.getState();
  if (!tt.ready) return;
  const st = useTimetableStatsStore.getState();
  const { dayStartHour: h, weekStart } = uiNow();
  const { weekFollow: follow, weekRef: ref } = st;
  const now = Date.now();
  const today = todayKey(h, new Date(now));
  const key = resolveViewKey("week", follow, ref, today, h, weekStart);
  try {
    const win = periodWindow("week", key, h, weekStart);
    const rows = await timetableRepo.listBlocksSlim(isoOf(win.start), isoOf(Math.max(now, win.end)));
    const spans = rows.map(toStatsSpan);
    const week = buildWeek({ spans, key, now, h, weekStart, thresholdMin: thresholdFn() });
    const cur = useTimetableStatsStore.getState();
    if (viewChangedSince({ period: "week", follow, key }, { period: "week", follow: cur.weekFollow, ref: cur.weekRef }, today, h, weekStart)) return;
    useTimetableStatsStore.setState({ weekKey: key, week, error: null });
  } catch (e) {
    useTimetableStatsStore.setState({ error: e instanceof Error ? e.message : String(e) });
  }
}

/**
 * 排一趟統計：正在算 ⇒ 標記「算完再來一趟」並回同一個 promise。
 * ⑥：`reuseBlocks`＝只有荷札 index 換了（沿用上一趟讀的塊）；其餘呼叫一律重讀。
 */
function runStats(reuseBlocks = false): Promise<void> {
  if (!reuseBlocks) blocksStale = true;
  if (statsRunning) {
    statsDirty = true;
    return statsRunning;
  }
  statsRunning = (async () => {
    try {
      do {
        statsDirty = false;
        await computeStats();
      } while (statsDirty);
    } finally {
      statsRunning = null;
    }
  })();
  return statsRunning;
}

function runWeek(): Promise<void> {
  if (weekRunning) {
    weekDirty = true;
    return weekRunning;
  }
  weekRunning = (async () => {
    try {
      do {
        weekDirty = false;
        await computeWeek();
      } while (weekDirty);
    } finally {
      weekRunning = null;
    }
  })();
  return weekRunning;
}

function reloadOpen(): void {
  if (attached.stats) void runStats();
  if (attached.week) void runWeek();
}

/* ───────── store ───────── */

export const useTimetableStatsStore = create<StatsState>((set, get) => ({
  period: "week",
  mode: "week",
  customFrom: addDays(currentTodayKey(), -6),
  customTo: currentTodayKey(),
  key: currentKeyOf("week"),
  ref: currentKeyOf("week"),
  followCurrent: true,
  weekKey: currentWeekKey(),
  weekRef: currentWeekKey(),
  weekFollow: true,
  filter: null,
  shareBy: "cat",
  sortBy: "ms",
  loading: false,
  error: null,
  result: null,
  week: null,
  goals: [],
  goalList: [],
  archivedGoals: [],
  topics: [],
  topicList: [],
  archivedTopics: [],
  routeNames: {},
  goalNodeNames: {},

  setPeriod(p) {
    periodTouched = true;
    const s = get();
    if (p === s.mode) return;
    const { dayStartHour: h, weekStart } = uiNow();
    const today = todayKey(h, new Date());
    if (p === "custom") {
      const norm = normalizeCustomStatsRange({ from: s.customFrom, to: s.customTo }, today);
      set({
        mode: "custom",
        customFrom: norm.from,
        customTo: norm.to,
        key: norm.from,
        followCurrent: false,
        ...filterPatch(null),
      });
      void settingsRepo.set(storageKey(), serializePeriodPref("custom", norm.from, norm.to)).catch(() => undefined);
      if (attached.stats) void runStats();
      return;
    }
    const curKey = currentKeyOf(p);
    // 停在本期就跟著今天；翻到過去某一期的，換成「包含那一天」的新期（參考日不動）。
    // 沒開著（已 release）也照改——下次 load() 會依這個狀態重算
    const key = resolveViewKey(p, s.followCurrent, s.ref, today, h, weekStart);
    const nextPeriod: StatsPeriod = p === "year" ? s.period : p;
    set({ mode: p, period: nextPeriod, key, followCurrent: key === curKey, ...filterPatch(null) });
    void settingsRepo.set(storageKey(), serializePeriodPref(p, s.customFrom, s.customTo)).catch(() => undefined);
    if (attached.stats) void runStats();
  },

  jumpTo(targetKey) {
    const s = get();
    if (s.mode === "custom") return;
    const { dayStartHour: h, weekStart } = uiNow();
    const today = todayKey(h, new Date());
    const curKey = periodWindow(s.mode, today, h, weekStart).key;
    const aligned = periodWindow(s.mode, targetKey, h, weekStart).key;
    const clamped = aligned > curKey ? curKey : aligned;
    const nextFollow = clamped === curKey;
    if (clamped === s.key && nextFollow === s.followCurrent) return;
    set({ key: clamped, ref: clamped, followCurrent: nextFollow });
    if (attached.stats) void runStats();
  },

  setCustomRange(from, to) {
    periodTouched = true;
    const { dayStartHour: h } = uiNow();
    const today = todayKey(h, new Date());
    const norm = normalizeCustomStatsRange({ from, to }, today);
    const s = get();
    if (s.mode === "custom" && s.customFrom === norm.from && s.customTo === norm.to) return;
    set({
      mode: "custom",
      customFrom: norm.from,
      customTo: norm.to,
      key: norm.from,
      followCurrent: false,
      ...filterPatch(s.mode === "custom" ? s.filter : null),
    });
    void settingsRepo.set(storageKey(), serializePeriodPref("custom", norm.from, norm.to)).catch(() => undefined);
    if (attached.stats) void runStats();
  },

  step(delta) {
    const s = get();
    if (s.mode === "custom") return;
    const { dayStartHour: h, weekStart } = uiNow();
    const r = stepView(s.mode, s.followCurrent, s.ref, todayKey(h, new Date()), delta, h, weekStart); // 未來的期不能翻
    if (!r) return;
    set({ key: r.key, ref: r.ref, followCurrent: r.follow });
    if (attached.stats) void runStats();
  },

  toCurrent() {
    const s = get();
    if (s.mode === "custom") return;
    const cur = currentKeyOf(s.mode);
    set({ key: cur, ref: cur, followCurrent: true });
    if (attached.stats) void runStats();
  },

  setFilter(f) {
    set(filterPatch(toFilter(f)));
  },

  setShareBy(v) {
    if (v !== "cat" && v !== "tag") return;
    shareByTouched = true;
    const s = get();
    if (v === s.shareBy) return;
    // D-時-130：切面時清掉另一種過濾
    const keep = s.filter && s.filter.kind === v ? s.filter : null;
    set({ shareBy: v, ...filterPatch(keep) });
    void settingsRepo.set(shareByKey(), v).catch(() => undefined);
  },

  setSortBy(v) {
    if (v !== "ms" && v !== "count") return;
    sortByTouched = true;
    if (v === get().sortBy) return;
    set({ sortBy: v });
    void settingsRepo.set(sortByKey(), v).catch(() => undefined);
  },

  weekStep(delta) {
    const s = get();
    const { dayStartHour: h, weekStart } = uiNow();
    const r = stepView("week", s.weekFollow, s.weekRef, todayKey(h, new Date()), delta, h, weekStart);
    if (!r) return;
    set({ weekKey: r.key, weekRef: r.ref, weekFollow: r.follow });
    if (attached.week) void runWeek();
  },

  weekToCurrent() {
    const cur = currentWeekKey();
    set({ weekKey: cur, weekRef: cur, weekFollow: true });
    if (attached.week) void runWeek();
  },

  setWeekKey(weekStartKey) {
    const { dayStartHour: h, weekStart } = uiNow();
    const today = todayKey(h, new Date());
    const cur = periodWindow("week", today, h, weekStart).key;
    const aligned = periodWindow("week", weekStartKey, h, weekStart).key;
    const clamped = aligned > cur ? cur : aligned;
    const nextFollow = clamped === cur;
    const s = get();
    if (clamped === s.weekKey && nextFollow === s.weekFollow) return;
    set({ weekKey: clamped, weekRef: clamped, weekFollow: nextFollow });
    if (attached.week) void runWeek();
  },

  async load() {
    attached.stats = true;
    await restorePeriodOnce();
    await runStats();
  },

  async loadWeek() {
    attached.week = true;
    await runWeek();
  },

  release(kind) {
    attached[kind] = false;
  },

  checkDay() {
    const { dayStartHour: h } = uiNow();
    const nowDate = new Date();
    const nowKey = todayKey(h, nowDate);
    if (attached.stats) {
      const r = get().result;
      const topicRolled =
        r !== null &&
        get().topics.some(
          (tv) => todayKey(tv.effectiveDayStartHour, nowDate) !== todayKey(tv.effectiveDayStartHour, new Date(r.now)),
        );
      if (r && (dayRolledOver(r.todayKey, nowKey) || topicRolled)) void runStats();
    }
    if (attached.week) {
      const w = get().week;
      if (w && dayRolledOver(w.todayKey, nowKey)) void runWeek();
    }
  },
}));

/* ───────── 模組層訂閱：開著的期間，上游變了就重算 ───────── */

/** 運行中那班的任務預計時間與表定結束時刻（門檻的一層，只套運行中那班；0-8 ＋ 2B-1）：linkInfo 變了、跟統計有關的只有這個 */
function runningTaskEstimate(s: ReturnType<typeof useTimetableStore.getState>): string {
  if (!s.running) return "";
  const sched = resolveBlockSchedule(s.running, s.linkInfo, uiNow().dayStartHour);
  const est = sched ? sched.durationMin : taskEstimateOf(s.running, s.linkInfo);
  return `${est ?? ""}|${sched?.scheduledEndMs ?? ""}`;
}

useTimetableStore.subscribe((s, p) => {
  // 評審 #9：全域上限（設定、同步）與運行中那班的任務預計時間也是待確認的判定依據，變了就重算
  if (s.rev !== p.rev || s.ready !== p.ready || s.longRunMaxMin !== p.longRunMaxMin || runningTaskEstimate(s) !== runningTaskEstimate(p)) reloadOpen();
});

useUiStore.subscribe((s, p) => {
  if (s.dayStartHour !== p.dayStartHour || s.weekStart !== p.weekStart) {
    // 日界線、週起點變了：「停在本期」的 key 要跟著重算（computeStats 內處理）；翻到過去的期維持 key、窗跟著新設定走
    reloadOpen();
  }
});

useNodeStore.subscribe((s, p) => {
  // 評審 #10：nodeStore 任何編輯都會換 tree／routes 的物件；只在「窗內出現過的節點解出來的路線變了」或「用到的路線改名／刪除」時才重算
  let rerun = false;
  if (s.tree !== p.tree) {
    const stale = staleNodeIds(Array.from(nodeRouteCache.keys()), nodeRouteCache, p.tree.byId, s.tree.byId);
    for (const id of stale) {
      nodeRouteCache.delete(id);
      if (windowNodeIds.has(id)) rerun = true;
    }
  }
  if (s.routes !== p.routes && routesChanged(usedRouteKeys, p.routes, s.routes)) rerun = true;
  if (rerun && attached.stats) void runStats();
});

useTagStore.subscribe((s, p) => {
  if (s.index === p.index) return;
  // 評審第 8 條：趨勢正在只看的荷札已經不在了（改名＝換 key、刪除）⇒ 清掉過濾，不報錯
  const f = useTimetableStatsStore.getState().filter;
  if (f && f.kind === "tag" && s.index) {
    const keep =
      f.id === UNTAGGED_TAG_KEY ||
      Boolean(s.index.byKey[f.id]) ||
      Object.keys(s.index.byKey).some((k) => k.startsWith(f.id + "/"));
    if (!keep) useTimetableStatsStore.getState().setFilter(null);
  }
  // §3.3：index 換了只重算、不重讀塊；我們自己在 computeStats 裡載的那一次不必再排（那一趟 await 完就讀到新的）
  if (selfIndexLoad) return;
  if (attached.stats) void runStats(true);
});
