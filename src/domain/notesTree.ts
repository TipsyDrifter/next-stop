/**
 * 📝 旅客筆記多層子頁面樹純領域模型（第九本第三梯 v1.42 · 3A；D-1.42-1）。
 *
 * 鐵則：
 *   - 零 React／Store／Tauri 執行期依賴；相對引用一律帶 `.ts` 副檔名，供 `node --test` 直接載入。
 *   - 資料庫 `notes.parent_id` 不設 SQLite 外鍵，雙機亂序同步或離線併發互掛時，
 *     凡孤兒（母列不存在／已刪／非已整理筆記）或環節點皆由 `buildNoteTree` 無損升回頂層顯示（零掉包）。
 */
import { isValidKey, keyForSlot } from "./fracIndex.ts";
import { compareNotesBySort, type NoteSort } from "./notesFilter.ts";

export const MAX_NOTE_DISPLAY_DEPTH = 6;

export interface NoteTreeItemLike {
  id: string;
  kind: "note" | "diary";
  inbox: number;
  parent_id: string | null;
  sort_key: string | null;
  noted_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  title?: string | null;
  body?: string;
}

export type NoteLookup<T extends NoteTreeItemLike> =
  | ReadonlyMap<string, T>
  | Readonly<Record<string, T | undefined>>;

export type CollapsedSetLike = ReadonlySet<string> | Readonly<Record<string, boolean | undefined>> | null | undefined;

export interface FlatNoteTreeRow<T extends NoteTreeItemLike = NoteTreeItemLike> {
  item: T;
  depth: number;
  /** 視覺縮排上限 `Math.min(depth, 6)` */
  displayDepth: number;
  hasChildren: boolean;
  /** 直接子頁面數 */
  childCount: number;
  /** 含所有層級子孫頁面的總數 */
  descendantCount: number;
  collapsed: boolean;
  /** 由頂層根母頁一路到直接母頁的祖先 id 陣列（不含自己） */
  ancestorIds: string[];
}

export interface NoteTreeResult<T extends NoteTreeItemLike = NoteTreeItemLike> {
  byId: Map<string, T>;
  /** 有效母筆記 id（頂層為 `null`）→ 已排序的直接子筆記陣列 */
  childrenByParent: Map<string | null, T[]>;
  /** 頂層筆記（等同 `childrenByParent.get(null) ?? []`） */
  roots: T[];
  /** 每個節點經防環與孤兒升頂後的有效母筆記 id */
  effectiveParentById: Map<string, string | null>;
  /** 依 `collapsedSet` 收合狀態攤平的可視列（DFS 前序） */
  flatRows: FlatNoteTreeRow<T>[];
}

export interface NoteMovePatch {
  id: string;
  parent_id: string | null;
  sort_key: string | null;
}

function lookupNote<T extends NoteTreeItemLike>(byId: NoteLookup<T>, id: string): T | undefined {
  if (byId instanceof Map) return byId.get(id);
  return (byId as Readonly<Record<string, T | undefined>>)[id];
}

function isCollapsed(collapsedSet: CollapsedSetLike, id: string): boolean {
  if (!collapsedSet) return false;
  if (collapsedSet instanceof Set) return collapsedSet.has(id);
  return !!(collapsedSet as Readonly<Record<string, boolean | undefined>>)[id];
}

/** 僅已整理且存活的筆記（`kind === "note" && inbox === 0 && deleted_at === null`）可參與子頁面樹 */
export function isEligibleTreeNote<
  T extends Pick<NoteTreeItemLike, "kind" | "inbox" | "deleted_at">,
>(n: T | null | undefined): n is T {
  return !!n && n.kind === "note" && n.inbox === 0 && n.deleted_at === null;
}

function normalizedSortKey(k: string | null | undefined): string | null {
  return typeof k === "string" && k.length > 0 ? k : null;
}

/**
 * 同層兄弟排序：
 *   1. `sort_key !== null`（手動排過順序）排前，依字串碼點（ASCII binary）升冪；
 *   2. `sort_key === null` 排後，沿用 `sortMode`（`"updated"` 看 `updated_at DESC`，`"created"` 看 `noted_at DESC`）。
 */
export function compareNoteSiblings<
  T extends Pick<NoteTreeItemLike, "id" | "sort_key" | "noted_at" | "created_at" | "updated_at">,
>(a: T, b: T, sortMode: NoteSort): number {
  const ak = normalizedSortKey(a.sort_key);
  const bk = normalizedSortKey(b.sort_key);
  if (ak !== null && bk !== null) {
    if (ak !== bk) return ak < bk ? -1 : 1;
    return compareNotesBySort(a, b, sortMode);
  }
  if (ak !== null) return -1;
  if (bk !== null) return 1;
  return compareNotesBySort(a, b, sortMode);
}

/**
 * 檢查是否允許將 `noteId` 掛到 `targetParentId` 底下（`null` 代表移回頂層）：
 *   - `noteId` 本身必須是存活的已整理筆記
 *   - 禁止自指（`targetParentId === noteId`）
 *   - `targetParentId` 非空時必須存在且為存活的已整理筆記
 *   - 禁止掛入自己的子孫底下（含 `visited` 集合防範既有髒環無限迴圈）
 */
export function canSetNoteParent<T extends NoteTreeItemLike>(
  byId: NoteLookup<T>,
  noteId: string,
  targetParentId: string | null,
): boolean {
  const self = lookupNote(byId, noteId);
  if (!isEligibleTreeNote(self)) return false;
  if (targetParentId === null) return true;
  if (targetParentId === noteId) return false;

  const target = lookupNote(byId, targetParentId);
  if (!isEligibleTreeNote(target)) return false;

  const visited = new Set<string>([noteId]);
  let cur: string | null = targetParentId;
  while (cur !== null) {
    if (visited.has(cur)) return false;
    visited.add(cur);
    const node: T | undefined = lookupNote(byId, cur);
    if (!isEligibleTreeNote(node)) break;
    cur = node.parent_id ?? null;
  }
  return true;
}

/**
 * 找出圖中所有位於有向環上的節點 id 集合（含自指 `A -> A` 與多節點環 `A <-> B`）。
 * 將環成員的母指標切為 `null` 後，所有環成員皆無損升回頂層，且掛在環成員上的合法子樹完整保留不遺失。
 */
function findCycleMemberIds<T extends NoteTreeItemLike>(byId: ReadonlyMap<string, T>): Set<string> {
  const cycleMembers = new Set<string>();
  // 0 = 未走訪, 1 = 當前路徑探索中, 2 = 已確認完畢
  const state = new Map<string, 0 | 1 | 2>();

  for (const startId of byId.keys()) {
    if ((state.get(startId) ?? 0) !== 0) continue;
    const trail: string[] = [];
    const trailIdx = new Map<string, number>();
    let cur: string | null = startId;

    while (cur !== null && byId.has(cur)) {
      const st = state.get(cur) ?? 0;
      if (st === 2) break;
      if (st === 1) {
        const from = trailIdx.get(cur) ?? 0;
        for (let i = from; i < trail.length; i++) {
          cycleMembers.add(trail[i]);
        }
        break;
      }
      state.set(cur, 1);
      trailIdx.set(cur, trail.length);
      trail.push(cur);
      cur = byId.get(cur)!.parent_id ?? null;
    }

    for (const visitedId of trail) {
      state.set(visitedId, 2);
    }
  }
  return cycleMembers;
}

/**
 * 取得某則筆記的祖先麵包屑陣列（由最外層根母頁排到直接母頁，不含 `noteId` 本身）。
 * 內建防環與孤兒邊界保護：遇到不存在／非整理筆記或環時安全停在有效頂層。
 */
export function noteBreadcrumbs<T extends NoteTreeItemLike>(
  byId: NoteLookup<T>,
  noteId: string,
): T[] {
  const self = lookupNote(byId, noteId);
  if (!isEligibleTreeNote(self)) return [];

  // 若傳入 Map 可精準排除環節點；一般 Record 亦以 visited 集合防無窮迴圈
  const mapView: Map<string, T> =
    byId instanceof Map
      ? new Map(Array.from(byId.entries()).filter(([, v]) => isEligibleTreeNote(v)))
      : new Map(
          Object.entries(byId).filter((entry): entry is [string, T] => isEligibleTreeNote(entry[1])),
        );
  const cycleIds = findCycleMemberIds(mapView);
  if (cycleIds.has(noteId)) return [];

  const chain: T[] = [];
  const seen = new Set<string>([noteId]);
  let curId = self.parent_id ?? null;
  while (curId !== null) {
    if (seen.has(curId)) break;
    seen.add(curId);
    const parent = mapView.get(curId);
    if (!parent) break;
    chain.push(parent);
    if (cycleIds.has(curId)) break;
    curId = parent.parent_id ?? null;
  }
  return chain.reverse();
}

/**
 * 收集 `rootId` 底下所有子孫筆記 id（前序 DFS，不含 `rootId` 本身；內建 `seen` 防環）。
 */
export function collectNoteSubtreeIds<T extends { id: string } | string>(
  childrenByParent:
    | ReadonlyMap<string | null, readonly T[]>
    | Readonly<Record<string, readonly T[] | undefined>>,
  rootId: string,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>([rootId]);
  const getKids = (pid: string): readonly T[] => {
    if (childrenByParent instanceof Map) return childrenByParent.get(pid) ?? [];
    return (childrenByParent as Readonly<Record<string, readonly T[] | undefined>>)[pid] ?? [];
  };
  const walk = (cur: string): void => {
    for (const child of getKids(cur)) {
      const cid = typeof child === "string" ? child : child.id;
      if (seen.has(cid)) continue;
      seen.add(cid);
      out.push(cid);
      walk(cid);
    }
  };
  walk(rootId);
  return out;
}

/** 收集 `[rootId, ...descendantIds]` 整棵子樹 id 陣列 */
export function collectNoteSubtreeWithRootIds<T extends { id: string } | string>(
  childrenByParent:
    | ReadonlyMap<string | null, readonly T[]>
    | Readonly<Record<string, readonly T[] | undefined>>,
  rootId: string,
): string[] {
  return [rootId, ...collectNoteSubtreeIds(childrenByParent, rootId)];
}

/**
 * 由平面筆記清單建立完整階層樹、子頁面映射與扁平可視列 `FlatNoteTreeRow[]`。
 *   - 孤兒（母列不存在、已軟刪、在收件匣或為日記）與環節點一律自動升回頂層顯示，保證 100% 零掉列。
 */
export function buildNoteTree<T extends NoteTreeItemLike>(
  items: readonly T[],
  sortMode: NoteSort = "created",
  collapsedSet?: CollapsedSetLike,
): NoteTreeResult<T> {
  const byId = new Map<string, T>();
  for (const it of items) {
    if (isEligibleTreeNote(it)) {
      byId.set(it.id, it);
    }
  }

  const cycleIds = findCycleMemberIds(byId);
  const effectiveParentById = new Map<string, string | null>();
  const childrenByParent = new Map<string | null, T[]>();

  for (const it of byId.values()) {
    const rawParent = it.parent_id ?? null;
    const effParent =
      rawParent !== null && !cycleIds.has(it.id) && byId.has(rawParent) ? rawParent : null;
    effectiveParentById.set(it.id, effParent);
    const list = childrenByParent.get(effParent);
    if (list) list.push(it);
    else childrenByParent.set(effParent, [it]);
  }

  for (const list of childrenByParent.values()) {
    list.sort((a, b) => compareNoteSiblings(a, b, sortMode));
  }

  const roots = childrenByParent.get(null) ?? [];
  const descCountCache = new Map<string, number>();
  const countDescendants = (id: string, guard: Set<string>): number => {
    const cached = descCountCache.get(id);
    if (cached !== undefined) return cached;
    const kids = childrenByParent.get(id) ?? [];
    let total = 0;
    for (const k of kids) {
      if (guard.has(k.id)) continue;
      guard.add(k.id);
      total += 1 + countDescendants(k.id, guard);
    }
    descCountCache.set(id, total);
    return total;
  };

  const flatRows: FlatNoteTreeRow<T>[] = [];
  const emitted = new Set<string>();
  const walk = (nodes: readonly T[], depth: number, ancestorIds: readonly string[]): void => {
    for (const node of nodes) {
      if (emitted.has(node.id)) continue;
      emitted.add(node.id);
      const kids = childrenByParent.get(node.id) ?? [];
      const hasChildren = kids.length > 0;
      const collapsed = hasChildren && isCollapsed(collapsedSet, node.id);
      const descendantCount = hasChildren ? countDescendants(node.id, new Set([node.id])) : 0;
      flatRows.push({
        item: node,
        depth,
        displayDepth: Math.min(depth, MAX_NOTE_DISPLAY_DEPTH),
        hasChildren,
        childCount: kids.length,
        descendantCount,
        collapsed,
        ancestorIds: [...ancestorIds],
      });
      if (hasChildren && !collapsed) {
        walk(kids, depth + 1, [...ancestorIds, node.id]);
      }
    }
  };
  walk(roots, 0, []);

  return {
    byId,
    childrenByParent,
    roots,
    effectiveParentById,
    flatRows,
  };
}

/**
 * 計算將 `noteId` 搬移／排序到 `targetParentId` 底下第 `targetIndex` 格（扣除自身後的 0-based 插槽）
 * 所需寫入的最小 `{ id, parent_id, sort_key }[]` 變更集（複用 `fracIndex.keyForSlot`）。
 *   - 若違反防自指／防環規則，回傳空陣列 `[]`。
 */
export function computeNoteMovePatch<T extends NoteTreeItemLike>(
  items: readonly T[],
  sortMode: NoteSort,
  noteId: string,
  targetParentId: string | null,
  targetIndex: number,
): NoteMovePatch[] {
  const tree = buildNoteTree(items, sortMode);
  if (!canSetNoteParent(tree.byId, noteId, targetParentId)) return [];
  const self = tree.byId.get(noteId);
  if (!self) return [];

  const siblings = tree.childrenByParent.get(targetParentId) ?? [];
  const order = siblings.map((s) => ({
    id: s.id,
    key: s.sort_key && isValidKey(s.sort_key) ? s.sort_key : null,
  }));
  const restLen = order.filter((x) => x.id !== noteId).length;
  const clampedIdx = Number.isFinite(targetIndex)
    ? Math.max(0, Math.min(Math.floor(targetIndex), restLen))
    : restLen;

  const assigned = keyForSlot(order, noteId, clampedIdx);
  const out: NoteMovePatch[] = [];
  for (const entry of assigned) {
    const cur = tree.byId.get(entry.id);
    if (!cur) continue;
    const prevParent = cur.parent_id ?? null;
    const prevKey = cur.sort_key ?? null;
    if (prevParent !== targetParentId || prevKey !== entry.key) {
      out.push({
        id: entry.id,
        parent_id: targetParentId,
        sort_key: entry.key,
      });
    }
  }
  return out;
}
