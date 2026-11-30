/**
 * LinkPicker——「連到…」選擇器與時刻表共用「彩色圓牌＋幹線分組＋路線樹展開」挑選器（v1.40 D-1.40-4／回饋 12）。
 *
 * 三個面板（發車、改一塊／補記、運行列）共用 `LinkPicker`，並匯出：
 *   - `RoutePickerField`：單選路線（或路線／支線）手帳挑選器（供 `PlanPanel`、`AdhocPanel` 取代純文字 Select）
 *   - `RouteScopePicker`：多選路線＋路線樹展開＋搜尋挑選器（供 `GoalPanel`、`TopicPanel` 指定統計／目標範圍）
 *   - `LinkRow`／`LinkChip`／`RouteRoundel`／`NodeKindMark`／`useRouteById`／`useLiveBranches`／`useLastCategories`／`useLastCategory`
 *
 * 分層守門：UI 不直接碰 `nodeRepo`，展開路線樹一律經 `useTimetableStore.getState().routeNodes(routeId)`，
 * 搜尋一律經 `useNodeStore.getState().searchNodes(query)`。
 */
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import type { TodayRow } from "../../../data";
import { KIND_LABEL, type NodeKind, type NodeRow } from "../../../domain/node";
import type { BlockLink } from "../../../domain/timetable";
import { LINKABLE_KINDS, linkDeletedText, LINK_MISSING_TEXT, type LinkInfo } from "../../../domain/timetableLink";
import { useNodeStore } from "../../../store/nodeStore";
import { TT_TEXT, useTimetableStore } from "../../../store/timetableStore";
import { placeBelow, useOutsideDismiss } from "../../common/anchorPop";
import { EmptyState } from "../../common/EmptyState";
import { MSheet } from "../../common/MSheet";
import { roundelStyle } from "../../common/roundel";
import { useShell } from "../../mobile/useShell";
import {
  flattenAttachTree,
  groupRoutesByLine,
  type AttachKind,
  type AttachOption,
} from "../../notes/useAttachOptions";
import { useTodayTicketRows } from "./TodayTickets";

/**
 * 已交代的標記（判法同 `settledRow`：定期券看這一班的結局、其餘看 status）——選擇器列出已交代的票時標字：
 * 済＝蓋済、運休＝這一班停駛；沒交代＝null
 */
function settledMark(r: TodayRow): "済" | "運休" | null {
  if (r.occurrence) return r.occurrence.status === "done" ? "済" : "運休";
  return r.status === "done" ? "済" : null;
}

const KIND_GLYPH: Record<AttachKind, string> = {
  branch: "支",
  train: "列",
  car: "廂",
  ticket: "票",
};

/* ───────── 路線與節點圓牌 ───────── */

/** nodeStore.routes → id 對照（路線色、代碼、名稱） */
export function useRouteById(): Record<string, NodeRow> {
  const routes = useNodeStore((s) => s.routes);
  return useMemo(() => {
    const m: Record<string, NodeRow> = {};
    for (const r of routes) m[r.id] = r;
    return m;
  }, [routes]);
}

/** 路線圓牌：亮盤深字（顏色換算走核心的 roundelStyle）；沒代碼＝圓點；沒路線（臨時車票）＝虛線「臨」 */
export function RouteRoundel({
  route,
  gone = false,
  emptyGlyph = "臨",
}: {
  route: NodeRow | null;
  gone?: boolean;
  emptyGlyph?: string;
}) {
  if (gone) {
    return (
      <span className="ns-tt-roundel is-temp" aria-hidden="true">
        －
      </span>
    );
  }
  if (!route) {
    return (
      <span className={"ns-tt-roundel is-temp" + (emptyGlyph === "" ? " is-blank" : "")} aria-hidden="true">
        {emptyGlyph}
      </span>
    );
  }
  const disc = roundelStyle(route.color);
  if (!route.code) {
    return (
      <span className="ns-tt-roundel" aria-hidden="true">
        <i className="ns-tt-roundel-dot" style={{ background: disc.background }} />
      </span>
    );
  }
  return (
    <span className="ns-tt-roundel" style={disc as CSSProperties} aria-hidden="true">
      {route.code}
    </span>
  );
}

/** 路線樹內的節點種類小章（對齊 AttachPicker：支／列／廂為虛線圓、票為實線圓，吃路線色） */
export function NodeKindMark({ kind, color }: { kind: AttachKind | NodeKind; color?: string | null }) {
  const glyph = KIND_GLYPH[(kind as AttachKind) in KIND_GLYPH ? (kind as AttachKind) : "ticket"];
  return (
    <span
      className={"ns-tt-node-kind" + (kind === "ticket" ? " is-ticket" : "")}
      style={{ color: color ?? "var(--route-none)" }}
      aria-hidden="true"
    >
      {glyph}
    </span>
  );
}

/* ───────── 連結的顯示 ───────── */

/** 選擇器裡挑過的節點（搜尋結果或展開路線樹不在 linkInfo、也不一定在今日切片）：面板的「連到」列要畫得出名字 */
interface KnownNode {
  name: string;
  kind: string;
  routeId: string | null;
}
const known = new Map<string, KnownNode>();
function remember(n: { id: string; name: string; kind: string; route_id: string | null }): void {
  known.set(n.id, { name: n.name, kind: n.kind, routeId: n.route_id });
}

export interface LinkDesc {
  /** 沒連 */
  none: boolean;
  /** 只連路線 */
  routeOnly: boolean;
  /** 名稱；刪掉／找不到時是「（原X已刪除）」 */
  label: string;
  /** 種類字（車票／列車／車廂；只連路線＝「只連路線」） */
  kindLabel: string;
  /** 圓牌用的路線 id（節點所屬路線；只連路線＝那條路線） */
  routeId: string | null;
  gone: boolean;
}

function describe(
  link: BlockLink | null,
  linkInfo: Record<string, LinkInfo>,
  routeById: Record<string, NodeRow>,
  todayById: Record<string, TodayRow>,
  treeById: Record<string, NodeRow>,
): LinkDesc {
  if (!link || (link.nodeId === null && link.routeId === null)) {
    return { none: true, routeOnly: false, label: "", kindLabel: "", routeId: null, gone: false };
  }
  if (link.nodeId !== null) {
    const id = link.nodeId;
    const info = linkInfo[id];
    if (info) {
      if (info.missing) return { none: false, routeOnly: false, label: LINK_MISSING_TEXT, kindLabel: "", routeId: null, gone: true };
      if (info.deleted)
        return { none: false, routeOnly: false, label: linkDeletedText(info.kindLabel), kindLabel: "", routeId: null, gone: true };
      return { none: false, routeOnly: false, label: info.name, kindLabel: info.kindLabel, routeId: info.routeId, gone: false };
    }
    const n: KnownNode | undefined =
      known.get(id) ??
      (todayById[id] ? { name: todayById[id].name, kind: todayById[id].kind, routeId: todayById[id].route_id } : undefined) ??
      (treeById[id] ? { name: treeById[id].name, kind: treeById[id].kind, routeId: treeById[id].route_id } : undefined);
    if (n) return { none: false, routeOnly: false, label: n.name, kindLabel: KIND_LABEL[n.kind as NodeKind] ?? "", routeId: n.routeId, gone: false };
    return { none: false, routeOnly: false, label: "…", kindLabel: "", routeId: null, gone: false };
  }
  const rid = link.routeId as string;
  const r = routeById[rid];
  const info = linkInfo[rid];
  if (info && (info.deleted || info.missing))
    return { none: false, routeOnly: true, label: linkDeletedText("路線"), kindLabel: TT_TEXT.LINK_ROUTE_ONLY, routeId: null, gone: true };
  return { none: false, routeOnly: true, label: r?.name ?? info?.name ?? "…", kindLabel: TT_TEXT.LINK_ROUTE_ONLY, routeId: rid, gone: false };
}

/** 連結的顯示（hook 版：自己讀 store） */
export function useLinkDesc(link: BlockLink | null): LinkDesc {
  const linkInfo = useTimetableStore((s) => s.linkInfo);
  const today = useNodeStore((s) => s.today);
  const tree = useNodeStore((s) => s.tree);
  const routeById = useRouteById();
  return describe(link, linkInfo, routeById, today.byId, tree.byId);
}

/** 連結 chip：路線圓牌＋名稱＋種類字；沒連＝「未指定任務・只記分類」；刪掉＝斜體淡字 */
export function LinkChip({ link }: { link: BlockLink | null }) {
  const d = useLinkDesc(link);
  const routeById = useRouteById();
  if (d.none) {
    return (
      <span className="ns-tt-link-chip is-none">
        <span className="ns-tt-link-chip-t">未指定任務</span>
        <span className="ns-tt-link-chip-k">只記分類</span>
      </span>
    );
  }
  return (
    <span className={"ns-tt-link-chip" + (d.gone ? " is-gone" : "")}>
      <RouteRoundel route={d.routeId ? (routeById[d.routeId] ?? null) : null} gone={d.gone} />
      <span className="ns-tt-link-chip-t">{d.label}</span>
      {d.kindLabel && <span className="ns-tt-link-chip-k">{d.kindLabel}</span>}
    </span>
  );
}

/** 面板裡「連到」那一列（發車、改一塊、補記）：收起時顯示目前選的＋›，點了 `onOpen`（面板換成選擇器子頁） */
export function LinkRow({ value, onOpen }: { value: BlockLink | null; onOpen(): void }) {
  return (
    <div className="ns-tt-row ns-tt-link-row">
      <span className="ns-tt-row-k">連到</span>
      <span className="ns-tt-row-v">
        <button type="button" className="ns-tt-link-btn" onClick={onOpen} aria-label="指定任務">
          <LinkChip link={value} />
          <span className="ns-tt-link-chev" aria-hidden="true">
            ›
          </span>
        </button>
      </span>
    </div>
  );
}

/* ───────── 上次的分類 ───────── */

export interface LastCat {
  categoryId: string;
  from: "node" | "route";
}

export interface LastCatTarget {
  nodeId: string | null;
  routeId: string | null;
}

const keyOf = (t: LastCatTarget): string => `${t.nodeId ?? ""}|${t.routeId ?? ""}`;

export function useLastCategories(targets: readonly LastCatTarget[]): Record<string, LastCat | null> {
  const rev = useTimetableStore((s) => s.rev);
  const lastCategoryFor = useTimetableStore((s) => s.lastCategoryFor);
  const sig = targets.map(keyOf).join(",");
  const [out, setOut] = useState<Record<string, LastCat | null>>({});
  useEffect(() => {
    let alive = true;
    const seen = new Set<string>();
    const list = targets.filter((t) => {
      const k = keyOf(t);
      if (seen.has(k) || (t.nodeId === null && t.routeId === null)) return false;
      seen.add(k);
      return true;
    });
    if (list.length === 0) {
      setOut({});
      return;
    }
    void (async () => {
      const res: Record<string, LastCat | null> = {};
      const hits = await Promise.all(list.map((t) => lastCategoryFor(t.nodeId, t.routeId).then((h) => h, () => undefined)));
      list.forEach((t, k) => {
        const h = hits[k];
        if (h === undefined) return;
        res[keyOf(t)] = h;
      });
      if (alive) setOut(res);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, rev, lastCategoryFor]);
  return out;
}

/** 一個連結的「上次的分類」（undefined＝不知道／還在讀；null＝沒有） */
export function useLastCategory(link: BlockLink | null): LastCat | null | undefined {
  const d = useLinkDesc(link);
  const target = useMemo<LastCatTarget[]>(() => {
    if (!link || d.none || d.gone) return [];
    if (link.nodeId !== null) return [{ nodeId: link.nodeId, routeId: d.routeId }];
    return [{ nodeId: null, routeId: link.routeId }];
  }, [link, d.none, d.gone, d.routeId]);
  const res = useLastCategories(target);
  if (target.length === 0) return null;
  return res[keyOf(target[0])];
}

/* ───────── 路線樹懶載入與階層攤平（經 timetableStore.routeNodes） ───────── */

const SEARCH_MAX = 20;
const SEARCH_DEBOUNCE_MS = 160;

/** v1.29 D-時-192：還在跑的路線底下的活躍支線（不直接碰 repository，經 timetableStore.routeNodes） */
export function useLiveBranches(routes: readonly NodeRow[]): NodeRow[] {
  const tree = useNodeStore((s) => s.tree);
  const routeNodes = useTimetableStore((s) => s.routeNodes);
  const [branches, setBranches] = useState<NodeRow[]>([]);
  const routeSig = routes.map((r) => r.id).join(",");
  useEffect(() => {
    let alive = true;
    if (routes.length === 0) {
      setBranches([]);
      return;
    }
    void Promise.all(routes.map((r) => routeNodes(r.id).catch(() => []))).then((lists) => {
      if (!alive) return;
      const out: NodeRow[] = [];
      for (const ns of lists) {
        for (const n of ns) {
          if (n.kind === "branch" && n.deleted_at === null && n.status !== "done" && n.status !== "paused") {
            out.push(n);
          }
        }
      }
      setBranches(out);
    });
    return () => {
      alive = false;
    };
  }, [routeSig, tree, routeNodes, routes]);
  return branches;
}

interface RouteTreeEntry {
  opt: AttachOption;
  row: NodeRow;
  settledMark: "済" | "下車" | null;
}

interface LazyRouteState {
  loading: boolean;
  entries: RouteTreeEntry[];
}

function buildRouteTreeEntries(routeId: string, rows: readonly NodeRow[]): RouteTreeEntry[] {
  const byId = new Map<string, NodeRow>();
  for (const r of rows) {
    if (r.deleted_at === null) {
      byId.set(r.id, r);
      remember(r);
    }
  }
  const flat = flattenAttachTree(routeId, rows);
  const out: RouteTreeEntry[] = [];
  for (const opt of flat) {
    const row = byId.get(opt.id);
    if (!row) continue;
    const mark: "済" | "下車" | null =
      row.status === "done" ? "済" : row.status === "paused" ? "下車" : null;
    out.push({ opt, row, settledMark: mark });
  }
  return out;
}

/** 過濾路線樹：預設只顯示未結案項目（及其上層容器、與目前已選中的項目），隱藏的已結案數回傳供一鍵展開 */
function splitVisibleTreeEntries(
  entries: readonly RouteTreeEntry[],
  keepIds: ReadonlySet<string>,
  showSettled: boolean,
): { shown: RouteTreeEntry[]; hiddenCount: number } {
  if (showSettled || entries.length === 0) {
    return { shown: entries.slice(), hiddenCount: 0 };
  }
  const keep = new Array<boolean>(entries.length).fill(false);
  // 由下往上掃：若自身未結案、或在 keepIds 內、或有被保留的子孫節點 ⇒ 一併保留其父層脈絡
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.settledMark === null || keepIds.has(e.opt.id)) {
      keep[i] = true;
      continue;
    }
    const myDepth = e.opt.depth;
    for (let j = i + 1; j < entries.length && entries[j].opt.depth > myDepth; j++) {
      if (keep[j]) {
        keep[i] = true;
        break;
      }
    }
  }
  const shown = entries.filter((_, idx) => keep[idx]);
  return { shown, hiddenCount: entries.length - shown.length };
}

function useLazyRouteTrees() {
  const tree = useNodeStore((s) => s.tree);
  const [cache, setCache] = useState<Record<string, LazyRouteState>>({});
  const inflight = useRef<Set<string>>(new Set());

  // 任務樹變更時清空快取，下次展開或已展開列即時重抓
  useEffect(() => {
    inflight.current.clear();
    setCache({});
  }, [tree]);

  const loadRoute = useCallback((routeId: string) => {
    if (inflight.current.has(routeId)) return;
    inflight.current.add(routeId);
    setCache((prev) => (prev[routeId] && !prev[routeId].loading ? prev : { ...prev, [routeId]: { loading: true, entries: [] } }));
    void useTimetableStore
      .getState()
      .routeNodes(routeId)
      .then((rows) => {
        inflight.current.delete(routeId);
        setCache((prev) => ({
          ...prev,
          [routeId]: { loading: false, entries: buildRouteTreeEntries(routeId, rows) },
        }));
      })
      .catch(() => {
        inflight.current.delete(routeId);
        setCache((prev) => ({
          ...prev,
          [routeId]: { loading: false, entries: [] },
        }));
      });
  }, []);

  return { cache, loadRoute };
}

function SearchIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden="true">
      <circle cx="7" cy="7" r="4.3" />
      <path d="M10.2 10.2 13.5 13.5" />
    </svg>
  );
}

/* ───────── 1. LinkPicker 本體（連到車票／列車／支線／路線） ───────── */

export interface LinkPickerProps {
  value: BlockLink | null;
  onPick(link: BlockLink | null): void;
  /** 面板裡的子頁才給：頂端畫「‹ 連到…」回上一步 */
  onBack?(): void;
}

export function LinkPicker({ value, onPick, onBack }: LinkPickerProps) {
  const rows = useTodayTicketRows(true);
  const lines = useNodeStore((s) => s.liveLines);
  const routes = useNodeStore((s) => s.liveRoutes);
  const routeGroups = useMemo(() => groupRoutesByLine(routes, lines), [routes, lines]);
  const routeById = useRouteById();
  const catById = useTimetableStore((s) => s.catById);
  const cur = value && (value.nodeId !== null || value.routeId !== null) ? value : null;
  const curDesc = useLinkDesc(cur);

  const [lineFilter, setLineFilter] = useState<string>("all");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [showSettled, setShowSettled] = useState<Record<string, boolean>>({});
  const { cache, loadRoute } = useLazyRouteTrees();

  // 若目前連結的是某條路線底下的節點，進來時自動展開該路線方便定位
  useEffect(() => {
    const rid = cur?.nodeId ? curDesc.routeId : null;
    if (rid && routes.some((r) => r.id === rid)) {
      setExpanded((prev) => (prev[rid] ? prev : { ...prev, [rid]: true }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cur?.nodeId, curDesc.routeId]);

  // 確保所有處於展開狀態的路線都已載入（含 tree 更新後自動補載）
  useEffect(() => {
    for (const [rid, open] of Object.entries(expanded)) {
      if (open && !cache[rid]) loadRoute(rid);
    }
  }, [expanded, cache, loadRoute]);

  const [q, setQ] = useState("");
  const [composing, setComposing] = useState(false);
  const [results, setResults] = useState<NodeRow[] | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // 桌機：搜尋框直接拿焦點；手機不搶（避免軟鍵盤遮住清單）
  useEffect(() => {
    const el = inputRef.current;
    if (el && !el.closest('[data-shell="mobile"]')) el.focus({ preventScroll: true });
  }, []);

  const query = q.trim();
  useEffect(() => {
    if (composing) return;
    if (!query) {
      setResults(null);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      void useNodeStore
        .getState()
        .searchNodes(query)
        .then((ns) => {
          if (!alive) return;
          setResults(ns.filter((n) => LINKABLE_KINDS.includes(n.kind) && n.deleted_at === null).slice(0, SEARCH_MAX));
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [query, composing]);

  const targets = useMemo(() => rows.map((r) => ({ nodeId: r.id, routeId: r.route_id })), [rows]);
  const mem = useLastCategories(targets);

  const pickNode = (n: { id: string; name: string; kind: string; route_id: string | null }): void => {
    remember(n);
    onPick({ nodeId: n.id, routeId: null });
  };
  const routeName = (rid: string | null): string => (rid ? (routeById[rid]?.name ?? "路線") : "臨時車票");

  const keepIds = useMemo(() => {
    const s = new Set<string>();
    if (cur?.nodeId) s.add(cur.nodeId);
    return s;
  }, [cur?.nodeId]);

  const filteredGroups = useMemo(() => {
    if (lineFilter === "all") return routeGroups;
    return routeGroups.filter((g) => (g.lineId ?? "__other__") === lineFilter);
  }, [routeGroups, lineFilter]);

  const toggleExpand = (routeId: string) => {
    setExpanded((prev) => {
      const nextOpen = !prev[routeId];
      if (nextOpen && !cache[routeId]) loadRoute(routeId);
      return { ...prev, [routeId]: nextOpen };
    });
  };

  return (
    <div className="ns-tt-link-pick">
      {onBack && (
        <div className="ns-tt-link-head">
          <button type="button" className="ns-tt-link-back" onClick={onBack} aria-label="回上一步">
            ‹
          </button>
          <span>{TT_TEXT.LINK_TITLE}</span>
        </div>
      )}
      {cur && (
        <p className="ns-tt-link-now">
          <span className="ns-tt-link-now-k">現在</span>
          <LinkChip link={cur} />
        </p>
      )}
      <label className="ns-tt-link-search">
        <SearchIcon />
        <input
          ref={inputRef}
          type="search"
          value={q}
          placeholder="搜尋車票、列車、車廂、支線"
          autoComplete="off"
          aria-label="搜尋全部任務"
          onChange={(e) => setQ(e.target.value)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={(e) => {
            setComposing(false);
            setQ((e.target as HTMLInputElement).value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.stopPropagation();
          }}
        />
      </label>

      {query ? (
        <div className="ns-tt-link-list">
          {results === null ? null : results.length === 0 ? (
            <EmptyState
              tone="nores"
              className="ns-tt-link-empty"
              title={`找不到「${query}」`}
              desc="換個字，可以搜尋車票、列車、車廂、支線。"
              secondary={{
                label: "清除搜尋",
                onClick: () => {
                  setQ("");
                  inputRef.current?.focus({ preventScroll: true });
                },
              }}
            />
          ) : (
            results.map((n) => {
              const on = cur?.nodeId === n.id;
              const r = n.route_id ? (routeById[n.route_id] ?? null) : null;
              return (
                <button type="button" key={n.id} className={"ns-tt-link-pk" + (on ? " is-on" : "")} onClick={() => pickNode(n)}>
                  <RouteRoundel route={r} />
                  <NodeKindMark kind={n.kind} color={r?.color} />
                  <span className="ns-tt-link-pk-main">
                    <span className="ns-tt-link-pk-t">{n.name}</span>
                    <span className="ns-tt-link-pk-s">
                      {KIND_LABEL[n.kind]}・{routeName(n.route_id)}
                    </span>
                  </span>
                  {on && (
                    <span className="ns-tt-link-pk-on" aria-label="目前的連結">
                      ✓
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      ) : (
        <>
          {rows.length > 0 && (
            <>
              <div className="ns-tt-link-sec">{TT_TEXT.TODAY_TICKETS}</div>
              <div className="ns-tt-link-list">
                {rows.map((r) => {
                  const on = cur?.nodeId === r.id;
                  const m = mem[`${r.id}|${r.route_id ?? ""}`];
                  const cat = m ? catById[m.categoryId] : undefined;
                  const mark = settledMark(r);
                  return (
                    <button type="button" key={r.id} className={"ns-tt-link-pk" + (on ? " is-on" : "")} onClick={() => pickNode(r)}>
                      <RouteRoundel route={r.route_id ? (routeById[r.route_id] ?? null) : null} />
                      <span className="ns-tt-link-pk-main">
                        <span className="ns-tt-link-pk-t">
                          {r.name}
                          {mark ? <em className={"ns-tt-link-pk-done" + (mark === "運休" ? " is-skip" : "")}> {mark}</em> : null}
                        </span>
                        <span className="ns-tt-link-pk-s">
                          {routeName(r.route_id)}
                          {cat ? `・上次 ${cat.name}` : ""}
                        </span>
                      </span>
                      {on && (
                        <span className="ns-tt-link-pk-on" aria-label="目前的連結">
                          ✓
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </>
          )}
          {routes.length > 0 && (
            <>
              <div className="ns-tt-link-sec">
                路線與車票
                <span>點路線連整條；點 ▸ 展開列車與車票</span>
              </div>
              {routeGroups.length >= 2 && (
                <div className="ns-tt-link-linechips" role="group" aria-label="幹線篩選">
                  <button
                    type="button"
                    className={"ns-tt-opt" + (lineFilter === "all" ? " is-on" : "")}
                    aria-pressed={lineFilter === "all"}
                    onClick={() => setLineFilter("all")}
                  >
                    全部
                  </button>
                  {routeGroups.map((g) => {
                    const key = g.lineId ?? "__other__";
                    const on = lineFilter === key;
                    return (
                      <button
                        type="button"
                        key={key}
                        className={"ns-tt-opt" + (on ? " is-on" : "")}
                        aria-pressed={on}
                        onClick={() => setLineFilter(on ? "all" : key)}
                      >
                        {g.lineName}
                      </button>
                    );
                  })}
                </div>
              )}
              <div className="ns-tt-link-rtgroups">
                {filteredGroups.map((g) => (
                  <div key={g.lineId ?? "other"} className="ns-tt-link-rtgrp">
                    <div className="ns-tt-link-linehead">{g.header}</div>
                    {g.routes.map((r) => {
                      const routeOn = cur?.nodeId === null && cur?.routeId === r.id;
                      const isExp = !!expanded[r.id];
                      const treeState = cache[r.id];
                      const { shown, hiddenCount } = treeState
                        ? splitVisibleTreeEntries(treeState.entries, keepIds, !!showSettled[r.id])
                        : { shown: [], hiddenCount: 0 };
                      return (
                        <div key={r.id} className={"ns-tt-link-rtwrap" + (isExp ? " is-open" : "")}>
                          <div className={"ns-tt-link-rtrow" + (routeOn ? " is-on" : "")}>
                            <button
                              type="button"
                              className="ns-tt-link-rtmain"
                              aria-pressed={routeOn}
                              onClick={() => onPick({ nodeId: null, routeId: r.id })}
                            >
                              <RouteRoundel route={r} />
                              <span className="ns-tt-link-rtname">{r.name}</span>
                              <span className="ns-tt-link-rthint">{routeOn ? "✓ 只連路線" : TT_TEXT.LINK_ROUTE_ONLY}</span>
                            </button>
                            <button
                              type="button"
                              className={"ns-tt-link-rtexp" + (isExp ? " is-open" : "")}
                              aria-expanded={isExp}
                              aria-label={isExp ? `收起「${r.name}」的項目` : `展開「${r.name}」的支線、列車與車票`}
                              title={isExp ? "收起路線內容" : "展開支線、列車與車票"}
                              onClick={() => toggleExpand(r.id)}
                            >
                              <span aria-hidden="true">{isExp ? "▾" : "▸"}</span>
                            </button>
                          </div>
                          {isExp && (
                            <div className="ns-tt-link-tree" role="group" aria-label={`「${r.name}」內的項目`}>
                              {!treeState || treeState.loading ? (
                                <div className="ns-tt-link-tree-empty">載入中…</div>
                              ) : shown.length === 0 && hiddenCount === 0 ? (
                                <div className="ns-tt-link-tree-empty">這條路線還沒有支線、列車或車票</div>
                              ) : (
                                <>
                                  {shown.map(({ opt, row, settledMark: sm }) => {
                                    const nodeOn = cur?.nodeId === opt.id;
                                    return (
                                      <button
                                        type="button"
                                        key={opt.id}
                                        className={
                                          "ns-tt-link-tnode" +
                                          (nodeOn ? " is-on" : "") +
                                          (sm ? " is-settled" : "")
                                        }
                                        style={{ paddingLeft: 10 + opt.depth * 16 }}
                                        onClick={() => pickNode(row)}
                                      >
                                        <NodeKindMark kind={opt.kind} color={r.color} />
                                        <span className="ns-tt-link-tnode-nm">
                                          {opt.name}
                                          {sm && (
                                            <em className={"ns-tt-link-pk-done" + (sm !== "済" ? " is-skip" : "")}>
                                              {" "}
                                              {sm}
                                            </em>
                                          )}
                                        </span>
                                        {nodeOn && (
                                          <span className="ns-tt-link-pk-on" aria-label="目前的連結">
                                            ✓
                                          </span>
                                        )}
                                      </button>
                                    );
                                  })}
                                  {hiddenCount > 0 && !showSettled[r.id] && (
                                    <button
                                      type="button"
                                      className="ns-tt-link-tree-more"
                                      onClick={() => setShowSettled((prev) => ({ ...prev, [r.id]: true }))}
                                    >
                                      ＋ 顯示已結案項目（{hiddenCount}）
                                    </button>
                                  )}
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            </>
          )}
        </>
      )}

      <div className="ns-tt-link-foot">
        {cur ? (
          <button type="button" className="ns-btn btn-ghost ns-tt-link-clear" onClick={() => onPick(null)}>
            {TT_TEXT.LINK_CLEAR}（只記分類）
          </button>
        ) : (
          <span className="ns-tt-link-dim">目前未指定任務</span>
        )}
      </div>
    </div>
  );
}

/* ───────── 共用浮層外框（桌機錨定 .techo-card z-90 ／ 手機 MSheet backKind="dialog"） ───────── */

function AnchoredRoutePopover({
  anchor,
  label,
  wide = false,
  onClose,
  children,
}: {
  anchor: HTMLElement | null;
  label: string;
  wide?: boolean;
  onClose(): void;
  children: React.ReactNode;
}) {
  const popRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; minWidth: number } | null>(null);

  useOutsideDismiss(popRef, onClose, anchor);

  const place = useCallback(() => {
    const pop = popRef.current;
    if (!pop) return;
    if (!anchor) {
      const vw = document.documentElement.clientWidth || window.innerWidth;
      const vh = document.documentElement.clientHeight || window.innerHeight;
      setPos({ top: Math.round(vh * 0.2), left: Math.round((vw - pop.offsetWidth) / 2), minWidth: 260 });
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const at = placeBelow(anchor, pop);
    const minWidth = Math.max(Math.round(rect.width), wide ? 320 : 240);
    setPos(at ? { ...at, minWidth } : { top: rect.bottom + 4, left: rect.left, minWidth });
  }, [anchor, wide]);

  useLayoutEffect(() => {
    place();
  }, [place, children]);

  useEffect(() => {
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [place]);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        anchor?.focus({ preventScroll: true });
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, anchor]);

  return createPortal(
    <div
      ref={popRef}
      role="dialog"
      aria-label={label}
      className={"techo-card ns-tt-rtpop" + (wide ? " is-wide" : "")}
      style={{
        top: pos?.top ?? 0,
        left: pos?.left ?? 0,
        minWidth: pos?.minWidth ?? 240,
        visibility: pos ? "visible" : "hidden",
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {children}
    </div>,
    document.body,
  );
}

/* ───────── 2. RoutePickerField：單選路線／支線手帳挑選器（PlanPanel、AdhocPanel 用） ───────── */

export interface RoutePickerFieldProps {
  routeId: string | null;
  branchId?: string | null;
  /** 是否允許挑路線底下的活躍支線（AdhocPanel＝true；PlanPanel 預留席路線＝false） */
  allowBranch?: boolean;
  /** 清空選項的文字（例：「不掛路線」「不綁定路線」） */
  emptyLabel: string;
  /** 已選路線已歸檔或不在活躍清單時的後備顯示字 */
  fallbackLabel?: string;
  ariaLabel: string;
  /** 是否掛 `data-tt-drop-draft=""`（供時刻表日程面板丟棄未送出的時刻草稿） */
  dropDraft?: boolean;
  disabled?: boolean;
  onPick(next: { routeId: string | null; branchId: string | null }): void;
}

export function RoutePickerField({
  routeId,
  branchId = null,
  allowBranch = false,
  emptyLabel,
  fallbackLabel,
  ariaLabel,
  dropDraft = false,
  disabled = false,
  onPick,
}: RoutePickerFieldProps) {
  const shell = useShell();
  const mobile = shell === "mobile";
  const layerId = "timetable.routeField." + useId();
  const btnRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");

  const liveLines = useNodeStore((s) => s.liveLines);
  const liveRoutes = useNodeStore((s) => s.liveRoutes);
  const routeById = useRouteById();
  const liveBranches = useLiveBranches(allowBranch ? liveRoutes : []);

  const branchesByRoute = useMemo(() => {
    const m = new Map<string, NodeRow[]>();
    if (!allowBranch) return m;
    for (const b of liveBranches) {
      if (!b.route_id) continue;
      const list = m.get(b.route_id);
      if (list) list.push(b);
      else m.set(b.route_id, [b]);
    }
    return m;
  }, [allowBranch, liveBranches]);

  const curBranch = branchId ? (liveBranches.find((b) => b.id === branchId) ?? null) : null;
  const effRouteId = routeId ?? curBranch?.route_id ?? null;
  const curRoute = effRouteId ? (routeById[effRouteId] ?? null) : null;
  const hasSelection = branchId !== null || routeId !== null;
  const displayLabel = curBranch
    ? `${curRoute ? `${curRoute.name} › ` : ""}${curBranch.name}`
    : branchId !== null && fallbackLabel
      ? fallbackLabel
      : curRoute
        ? curRoute.name
        : hasSelection && fallbackLabel
          ? fallbackLabel
          : emptyLabel;

  const close = useCallback(() => {
    setOpen(false);
    setQ("");
  }, []);

  const choose = (next: { routeId: string | null; branchId: string | null }) => {
    close();
    onPick(next);
  };

  const kw = q.trim().toLowerCase();
  const groups = useMemo(() => {
    const matched = liveRoutes.filter((r) => {
      if (!kw) return true;
      if (`${r.code ?? ""} ${r.name}`.toLowerCase().includes(kw)) return true;
      if (allowBranch) {
        return (branchesByRoute.get(r.id) ?? []).some((b) => b.name.toLowerCase().includes(kw));
      }
      return false;
    });
    return groupRoutesByLine(matched, liveLines);
  }, [liveRoutes, liveLines, kw, allowBranch, branchesByRoute]);

  const body = (
    <div className="ns-tt-rtpop-body">
      {(liveRoutes.length >= 5 || allowBranch) && (
        <label className="ns-tt-rtpop-search">
          <SearchIcon />
          <input
            type="search"
            value={q}
            placeholder={allowBranch ? "篩選路線或支線…" : "篩選路線…"}
            aria-label={allowBranch ? "篩選路線或支線" : "篩選路線"}
            autoComplete="off"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.stopPropagation();
            }}
          />
        </label>
      )}
      <div className="ns-tt-rtpop-scroll" role="listbox" aria-label={ariaLabel}>
        {!kw && (
          <button
            type="button"
            role="option"
            aria-selected={!hasSelection}
            className={"ns-tt-rtpop-opt is-clear" + (!hasSelection ? " is-on" : "")}
            data-tt-drop-draft={dropDraft ? "" : undefined}
            onClick={() => choose({ routeId: null, branchId: null })}
          >
            <RouteRoundel route={null} emptyGlyph="－" />
            <span className="ns-tt-rtpop-nm">{emptyLabel}</span>
            {!hasSelection && <span className="ns-tt-link-pk-on">✓</span>}
          </button>
        )}
        {groups.length === 0 ? (
          <div className="ns-tt-link-tree-empty">找不到符合的路線</div>
        ) : (
          groups.map((g) => (
            <div key={g.lineId ?? "other"} className="ns-tt-link-rtgrp">
              <div className="ns-tt-link-linehead">{g.header}</div>
              {g.routes.map((r) => {
                const rOn = branchId === null && routeId === r.id;
                const rBranches = allowBranch
                  ? (branchesByRoute.get(r.id) ?? []).filter(
                      (b) => !kw || `${r.code ?? ""} ${r.name}`.toLowerCase().includes(kw) || b.name.toLowerCase().includes(kw),
                    )
                  : [];
                return (
                  <div key={r.id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={rOn}
                      className={"ns-tt-rtpop-opt" + (rOn ? " is-on" : "")}
                      data-tt-drop-draft={dropDraft ? "" : undefined}
                      onClick={() => choose({ routeId: r.id, branchId: null })}
                    >
                      <RouteRoundel route={r} />
                      <span className="ns-tt-rtpop-nm">{r.name}</span>
                      {rOn && <span className="ns-tt-link-pk-on">✓</span>}
                    </button>
                    {rBranches.map((b) => {
                      const bOn = branchId === b.id;
                      return (
                        <button
                          type="button"
                          key={b.id}
                          role="option"
                          aria-selected={bOn}
                          className={"ns-tt-rtpop-opt is-branch" + (bOn ? " is-on" : "")}
                          data-tt-drop-draft={dropDraft ? "" : undefined}
                          onClick={() => choose({ routeId: b.route_id ?? r.id, branchId: b.id })}
                        >
                          <NodeKindMark kind="branch" color={r.color} />
                          <span className="ns-tt-rtpop-nm">{b.name}</span>
                          <span className="ns-tt-rtpop-sub">支線</span>
                          {bOn && <span className="ns-tt-link-pk-on">✓</span>}
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>
    </div>
  );

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        disabled={disabled}
        className={"ns-tt-rtfield-btn" + (open ? " is-open" : "") + (!hasSelection ? " is-empty" : "")}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${ariaLabel}：${displayLabel}`}
        data-tt-drop-draft={dropDraft ? "" : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        <RouteRoundel route={curRoute} emptyGlyph={hasSelection ? "臨" : "－"} />
        <span className="ns-tt-rtfield-txt">{displayLabel}</span>
        <span className="ns-tt-rtfield-chev" aria-hidden="true">
          ▾
        </span>
      </button>
      {open &&
        (mobile ? (
          <MSheet title={ariaLabel} backId={layerId} backKind="dialog" onClose={close}>
            {body}
          </MSheet>
        ) : (
          <AnchoredRoutePopover anchor={btnRef.current} label={ariaLabel} onClose={close}>
            {body}
          </AnchoredRoutePopover>
        ))}
    </>
  );
}

/* ───────── 3. RouteScopePicker：多選路線＋路線樹展開＋搜尋挑選器（GoalPanel、TopicPanel 用） ───────── */

export interface RouteScopePickerProps {
  selectedRoutes: readonly string[];
  selectedNodes: readonly string[];
  onToggleRoute(routeId: string): void;
  onToggleNode(node: { id: string; name?: string; kind?: string; route_id?: string | null }): void;
  resolveNodeLabel(nodeId: string): { name: string; kind: string; routeId: string | null };
  statRouteNames?: Record<string, { name: string }>;
  buttonLabel?: string;
  dialogTitle?: string;
}

export function RouteScopePicker({
  selectedRoutes,
  selectedNodes,
  onToggleRoute,
  onToggleNode,
  resolveNodeLabel,
  statRouteNames = {},
  buttonLabel = "＋ 選擇路線、支線或任務…",
  dialogTitle = "選擇路線或任務範圍",
}: RouteScopePickerProps) {
  const shell = useShell();
  const mobile = shell === "mobile";
  const layerId = "timetable.routeScope." + useId();
  const btnRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [composing, setComposing] = useState(false);
  const [lineFilter, setLineFilter] = useState<string>("all");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [showSettled, setShowSettled] = useState<Record<string, boolean>>({});
  const [searchHits, setSearchHits] = useState<NodeRow[]>([]);

  const liveLines = useNodeStore((s) => s.liveLines);
  const liveRoutes = useNodeStore((s) => s.liveRoutes);
  const routeById = useRouteById();
  const routeGroups = useMemo(() => groupRoutesByLine(liveRoutes, liveLines), [liveRoutes, liveLines]);
  const { cache, loadRoute } = useLazyRouteTrees();

  useEffect(() => {
    for (const [rid, isExp] of Object.entries(expanded)) {
      if (isExp && !cache[rid]) loadRoute(rid);
    }
  }, [expanded, cache, loadRoute]);

  const query = q.trim();
  useEffect(() => {
    if (!open || composing || !query) {
      setSearchHits([]);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      void useNodeStore
        .getState()
        .searchNodes(query)
        .then((ns) => {
          if (!alive) return;
          setSearchHits(ns.filter((n) => LINKABLE_KINDS.includes(n.kind) && n.deleted_at === null).slice(0, 16));
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [open, query, composing]);

  const keepIds = useMemo(() => new Set<string>(selectedNodes), [selectedNodes]);

  const close = useCallback(() => {
    setOpen(false);
    setQ("");
  }, []);

  const toggleExpand = (rid: string) => {
    setExpanded((prev) => {
      const next = !prev[rid];
      if (next && !cache[rid]) loadRoute(rid);
      return { ...prev, [rid]: next };
    });
  };

  const kw = query.toLowerCase();
  const matchedRoutes = useMemo(
    () => (kw ? liveRoutes.filter((r) => `${r.code ?? ""} ${r.name}`.toLowerCase().includes(kw)) : []),
    [liveRoutes, kw],
  );
  const filteredGroups = useMemo(() => {
    if (lineFilter === "all") return routeGroups;
    return routeGroups.filter((g) => (g.lineId ?? "__other__") === lineFilter);
  }, [routeGroups, lineFilter]);

  const totalPicked = selectedRoutes.length + selectedNodes.length;

  const pickerBody = (
    <div className="ns-tt-rtpop-body is-scope">
      <label className="ns-tt-rtpop-search">
        <SearchIcon />
        <input
          type="search"
          value={q}
          placeholder="搜尋路線、支線、列車、車廂、車票…"
          aria-label="搜尋路線或任務"
          autoComplete="off"
          onChange={(e) => setQ(e.target.value)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={(e) => {
            setComposing(false);
            setQ((e.target as HTMLInputElement).value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.stopPropagation();
          }}
        />
      </label>

      {!kw && routeGroups.length >= 2 && (
        <div className="ns-tt-link-linechips" role="group" aria-label="幹線篩選">
          <button
            type="button"
            className={"ns-tt-opt" + (lineFilter === "all" ? " is-on" : "")}
            aria-pressed={lineFilter === "all"}
            onClick={() => setLineFilter("all")}
          >
            全部
          </button>
          {routeGroups.map((g) => {
            const key = g.lineId ?? "__other__";
            const on = lineFilter === key;
            return (
              <button
                type="button"
                key={key}
                className={"ns-tt-opt" + (on ? " is-on" : "")}
                aria-pressed={on}
                onClick={() => setLineFilter(on ? "all" : key)}
              >
                {g.lineName}
              </button>
            );
          })}
        </div>
      )}

      <div className="ns-tt-rtpop-scroll">
        {kw ? (
          <>
            {matchedRoutes.length > 0 && (
              <div className="ns-tt-link-rtgrp">
                <div className="ns-tt-link-linehead">符合的路線</div>
                {matchedRoutes.map((r) => {
                  const on = selectedRoutes.includes(r.id);
                  return (
                    <button
                      type="button"
                      key={r.id}
                      aria-pressed={on}
                      className={"ns-tt-rtpop-opt" + (on ? " is-on" : "")}
                      onClick={() => onToggleRoute(r.id)}
                    >
                      <RouteRoundel route={r} />
                      <span className="ns-tt-rtpop-nm">{r.name}</span>
                      <span className="ns-tt-rtpop-sub">{on ? "✓ 已加入" : "整條路線"}</span>
                    </button>
                  );
                })}
              </div>
            )}
            {searchHits.length > 0 && (
              <div className="ns-tt-link-rtgrp">
                <div className="ns-tt-link-linehead">符合的支線／列車／車票</div>
                {searchHits.map((n) => {
                  const on = selectedNodes.includes(n.id);
                  const r = n.route_id ? (routeById[n.route_id] ?? null) : null;
                  return (
                    <button
                      type="button"
                      key={n.id}
                      aria-pressed={on}
                      className={"ns-tt-rtpop-opt" + (on ? " is-on" : "")}
                      onClick={() => onToggleNode(n)}
                    >
                      <RouteRoundel route={r} />
                      <NodeKindMark kind={n.kind} color={r?.color} />
                      <span className="ns-tt-rtpop-nm">{n.name}</span>
                      <span className="ns-tt-rtpop-sub">
                        {on ? "✓ 已加入" : `${KIND_LABEL[n.kind]}・${r?.name ?? "臨時車票"}`}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            {matchedRoutes.length === 0 && searchHits.length === 0 && (
              <div className="ns-tt-link-tree-empty">找不到符合「{query}」的路線或任務</div>
            )}
          </>
        ) : (
          filteredGroups.map((g) => (
            <div key={g.lineId ?? "other"} className="ns-tt-link-rtgrp">
              <div className="ns-tt-link-linehead">{g.header}</div>
              {g.routes.map((r) => {
                const routeOn = selectedRoutes.includes(r.id);
                const isExp = !!expanded[r.id];
                const treeState = cache[r.id];
                const { shown, hiddenCount } = treeState
                  ? splitVisibleTreeEntries(treeState.entries, keepIds, !!showSettled[r.id])
                  : { shown: [], hiddenCount: 0 };
                return (
                  <div key={r.id} className={"ns-tt-link-rtwrap" + (isExp ? " is-open" : "")}>
                    <div className={"ns-tt-link-rtrow" + (routeOn ? " is-on" : "")}>
                      <button
                        type="button"
                        className="ns-tt-link-rtmain"
                        aria-pressed={routeOn}
                        onClick={() => onToggleRoute(r.id)}
                      >
                        <RouteRoundel route={r} />
                        <span className="ns-tt-link-rtname">{r.name}</span>
                        <span className="ns-tt-link-rthint">{routeOn ? "✓ 已加入" : "整條路線"}</span>
                      </button>
                      <button
                        type="button"
                        className={"ns-tt-link-rtexp" + (isExp ? " is-open" : "")}
                        aria-expanded={isExp}
                        aria-label={isExp ? `收起「${r.name}」的項目` : `展開「${r.name}」的支線、列車與車票`}
                        title={isExp ? "收起路線內容" : "展開支線、列車與車票"}
                        onClick={() => toggleExpand(r.id)}
                      >
                        <span aria-hidden="true">{isExp ? "▾" : "▸"}</span>
                      </button>
                    </div>
                    {isExp && (
                      <div className="ns-tt-link-tree" role="group" aria-label={`「${r.name}」內的項目`}>
                        {!treeState || treeState.loading ? (
                          <div className="ns-tt-link-tree-empty">載入中…</div>
                        ) : shown.length === 0 && hiddenCount === 0 ? (
                          <div className="ns-tt-link-tree-empty">這條路線還沒有支線、列車或車票</div>
                        ) : (
                          <>
                            {shown.map(({ opt, row, settledMark: sm }) => {
                              const nodeOn = selectedNodes.includes(opt.id);
                              return (
                                <button
                                  type="button"
                                  key={opt.id}
                                  aria-pressed={nodeOn}
                                  className={
                                    "ns-tt-link-tnode" +
                                    (nodeOn ? " is-on" : "") +
                                    (sm ? " is-settled" : "")
                                  }
                                  style={{ paddingLeft: 10 + opt.depth * 16 }}
                                  onClick={() => onToggleNode(row)}
                                >
                                  <NodeKindMark kind={opt.kind} color={r.color} />
                                  <span className="ns-tt-link-tnode-nm">
                                    {opt.name}
                                    {sm && (
                                      <em className={"ns-tt-link-pk-done" + (sm !== "済" ? " is-skip" : "")}>
                                        {" "}
                                        {sm}
                                      </em>
                                    )}
                                  </span>
                                  {nodeOn && <span className="ns-tt-link-pk-on">✓</span>}
                                </button>
                              );
                            })}
                            {hiddenCount > 0 && !showSettled[r.id] && (
                              <button
                                type="button"
                                className="ns-tt-link-tree-more"
                                onClick={() => setShowSettled((prev) => ({ ...prev, [r.id]: true }))}
                              >
                                ＋ 顯示已結案項目（{hiddenCount}）
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>

      <div className="ns-tt-rtpop-foot">
        <span className="ns-tt-rtpop-count">
          {totalPicked > 0 ? `已加入 ${totalPicked} 項` : "可複選路線、支線、列車或車票"}
        </span>
        <button type="button" className="ns-btn btn-ghost ns-btn--sm" onClick={close}>
          完成
        </button>
      </div>
    </div>
  );

  return (
    <div className="ns-tt-scope-picker">
      {(selectedRoutes.length > 0 || selectedNodes.length > 0) && (
        <div className="ns-tt-scope-chips">
          {selectedRoutes.map((rid) => {
            const r = routeById[rid] ?? null;
            const label = r?.name ?? statRouteNames[rid]?.name ?? "路線";
            return (
              <button
                type="button"
                key={`r:${rid}`}
                className="ns-tt-link-rk is-on ns-tt-scope-chip"
                aria-pressed={true}
                onClick={() => onToggleRoute(rid)}
                title="點擊移除"
              >
                <RouteRoundel route={r} />
                <span>{label}</span>
                <small className="ns-tt-goal-rm" aria-hidden="true">
                  ×
                </small>
              </button>
            );
          })}
          {selectedNodes.map((nid) => {
            const info = resolveNodeLabel(nid);
            const r = info.routeId ? (routeById[info.routeId] ?? null) : null;
            const display = info.kind === "branch" && r ? `${r.name} › ${info.name}` : info.name;
            return (
              <button
                type="button"
                key={`n:${nid}`}
                className="ns-tt-link-rk is-on ns-tt-scope-chip"
                aria-pressed={true}
                onClick={() => onToggleNode({ id: nid })}
                title="點擊移除"
              >
                <RouteRoundel route={r} />
                <NodeKindMark kind={(info.kind as NodeKind) || "ticket"} color={r?.color} />
                <span>{display}</span>
                <small className="ns-tt-goal-rm" aria-hidden="true">
                  ×
                </small>
              </button>
            );
          })}
        </div>
      )}
      {liveRoutes.length > 0 && (
        <button
          ref={btnRef}
          type="button"
          className={"ns-tt-rtfield-btn is-scope" + (open ? " is-open" : "")}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <span className="ns-tt-roundel is-add" aria-hidden="true">
            ＋
          </span>
          <span className="ns-tt-rtfield-txt">{buttonLabel}</span>
          <span className="ns-tt-rtfield-chev" aria-hidden="true">
            ▾
          </span>
        </button>
      )}
      {open &&
        (mobile ? (
          <MSheet title={dialogTitle} backId={layerId} backKind="dialog" onClose={close}>
            {pickerBody}
          </MSheet>
        ) : (
          <AnchoredRoutePopover anchor={btnRef.current} label={dialogTitle} wide onClose={close}>
            {pickerBody}
          </AnchoredRoutePopover>
        ))}
    </div>
  );
}
