/**
 * ReportFilterBar——運行報告的跨模組篩選列（幹線／路線 ＋ `#荷札` 多選 AND）與彈性期間控制列（v1.33 3A-2）。
 *
 * 雙殼對等：
 *   - 跨模組篩選列：依「幹線／路線（含車庫已到站路線與未掛路線）」與「`#荷札`（多選 AND 交集，父含子）」即時過濾全頁統計
 *   - 期間維度升級：`今日 ｜ 近 7 天 ｜ 近 30 天 ｜ 按月翻頁（‹ YYYY-MM ›） ｜ 自訂區間（起日～迄日，複用 DatePicker / MobileDatePicker）`
 *   - 桌機使用錨定 `.techo-card` 浮層（`placeBelow` ＋ `useOutsideDismiss`）；手機使用共用 `MSheet` ＋ `useBackLayer` 返回層
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { NodeRow } from "../../domain";
import { collectAvailableTags } from "../../domain/notesFilter";
import {
  isReportFilterActive,
  shiftReportMonth,
  shiftReportYear,
  stepReportDay,
  weekStartOf,
  weekdayOf,
  type ReportPeriodMode,
  type ReportPeriodSpec,
  type ReportScopeFilter,
  type ResolvedReportRange,
} from "../../domain/report";
import { addDays } from "../../lib/date";
import { useReportStore } from "../../store/reportStore";
import { useTagStore } from "../../store/tagStore";
import { useUiStore } from "../../store/uiStore";
import { placeBelow, useOutsideDismiss } from "../common/anchorPop";
import { DateNav } from "../common/DateNav";
import { DatePicker, shortDayKey, type DateQuick } from "../common/DatePicker";
import { IconCalendar, IconChevron, IconClose, IconSearch } from "../common/icons";
import { MobileDatePicker } from "../common/MobileDatePicker";
import { MSheet } from "../common/MSheet";
import { PeriodJump } from "../common/periodJump/PeriodJump";
import { Tabs, type TabItem } from "../common/Tabs";
import { useBackLayer } from "../mobile/backStack";
import { RouteBadge } from "./ReportParts";
import type { ReportShellKind } from "./reportJumps";

const REPORT_TAG_ENTITY_TYPES: readonly string[] = [
  "node",
  "note",
  "timetable:block",
  "timetable:category",
  "ticket:entry",
  "ticket:repeat",
];

const PERIOD_TABS: readonly TabItem<ReportPeriodMode>[] = [
  { key: "day", label: "日" },
  { key: "week", label: "週" },
  { key: "month", label: "月" },
  { key: "year", label: "年" },
  { key: "custom", label: "自訂" },
];

const REPORT_WEEK_ZH = "日一二三四五六";

interface AnchoredPopProps {
  anchor: HTMLElement | null;
  label: string;
  onClose: () => void;
  children: ReactNode;
}

function AnchoredPop({ anchor, label, onClose, children }: AnchoredPopProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useOutsideDismiss(ref, onClose, anchor);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !anchor) return;
    const p = placeBelow(anchor, el);
    if (p) setPos(p);
  }, [anchor, children]);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.ctrlKey || e.metaKey) return;
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      anchor?.focus({ preventScroll: true });
    }
  };

  return createPortal(
    <div
      ref={ref}
      role="group"
      aria-label={label}
      onKeyDown={onKeyDown}
      onMouseDown={(e) => e.stopPropagation()}
      className="techo-card ns-rp-pop"
      style={{
        top: pos?.top ?? 0,
        left: pos?.left ?? 0,
        visibility: pos ? "visible" : "hidden",
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

function scopeSame(a: ReportScopeFilter, b: ReportScopeFilter): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "line" && b.kind === "line") return a.lineId === b.lineId;
  if (a.kind === "route" && b.kind === "route") return a.routeId === b.routeId;
  return true;
}

/* ═══════════ 頂部跨模組篩選列（幹線／路線 ＋ #荷札 多選 AND） ═══════════ */

export function ReportFilterBar({
  shell,
  lines,
  routes,
  notesOpen,
}: {
  shell: ReportShellKind;
  lines: readonly NodeRow[];
  routes: readonly NodeRow[];
  notesOpen: boolean;
}) {
  const filter = useReportStore((s) => s.filter);
  const setScopeFilter = useReportStore((s) => s.setScopeFilter);
  const toggleTagKey = useReportStore((s) => s.toggleTagKey);
  const clearFilter = useReportStore((s) => s.clearFilter);

  const tagIndex = useTagStore((s) => s.index);
  const tagLoading = useTagStore((s) => s.loading);
  const tagLoadError = useTagStore((s) => s.loadError);

  const [scopeOpen, setScopeOpen] = useState(false);
  const [tagOpen, setTagOpen] = useState(false);
  const [tagQuery, setTagQuery] = useState("");
  const tagComposingRef = useRef(false);

  const scopeBtnRef = useRef<HTMLButtonElement>(null);
  const tagBtnRef = useRef<HTMLButtonElement>(null);

  const mobile = shell === "mobile";
  useBackLayer("report.filter.scope", mobile && scopeOpen, () => setScopeOpen(false), "sheet");
  useBackLayer("report.filter.tags", mobile && tagOpen, () => setTagOpen(false), "sheet");

  // 當 tagStore.index 更新且目前有啟用 #荷札 篩選時，自動重載事實以同步最新荷札索引
  useEffect(() => {
    if (!notesOpen) return;
    return useTagStore.subscribe((s, p) => {
      if (s.index !== p.index && useReportStore.getState().filter.tagKeys.length > 0) {
        void useReportStore.getState().load(shell);
      }
    });
  }, [notesOpen, shell]);

  const aliveLines = useMemo(() => lines.filter((l) => l.deleted_at === null), [lines]);
  const aliveRoutes = useMemo(() => routes.filter((r) => r.deleted_at === null), [routes]);

  const routeById = useMemo(() => {
    const out: Record<string, NodeRow> = {};
    for (const r of aliveRoutes) out[r.id] = r;
    return out;
  }, [aliveRoutes]);

  const lineByIdMap = useMemo(() => {
    const out: Record<string, NodeRow> = {};
    for (const l of aliveLines) out[l.id] = l;
    return out;
  }, [aliveLines]);

  const groupedRoutes = useMemo(() => {
    const liveByLine = new Map<string, NodeRow[]>();
    const ungroupedLive: NodeRow[] = [];
    const depotRoutes: NodeRow[] = [];

    for (const r of aliveRoutes) {
      if (r.arrived_on !== null) {
        depotRoutes.push(r);
        continue;
      }
      const lid = r.line_id ?? r.parent_id;
      if (lid && lineByIdMap[lid]) {
        const arr = liveByLine.get(lid);
        if (arr) arr.push(r);
        else liveByLine.set(lid, [r]);
      } else {
        ungroupedLive.push(r);
      }
    }
    return { liveByLine, ungroupedLive, depotRoutes };
  }, [aliveRoutes, lineByIdMap]);

  const tagOptions = useMemo(
    () =>
      collectAvailableTags(tagIndex, {
        entityTypes: REPORT_TAG_ENTITY_TYPES,
        selectedKeys: filter.tagKeys,
      }),
    [tagIndex, filter.tagKeys],
  );

  const visibleTagOptions = useMemo(() => {
    const q = tagQuery.trim().toLowerCase().replace(/^#/, "");
    if (!q) return tagOptions;
    return tagOptions.filter((o) => o.name.toLowerCase().includes(q) || o.key.includes(q));
  }, [tagOptions, tagQuery]);

  const tagNameOf = (key: string) => tagIndex?.byKey[key]?.name ?? key;
  const active = isReportFilterActive(filter);

  const pickScope = (next: ReportScopeFilter) => {
    setScopeFilter(next);
    setScopeOpen(false);
  };

  const renderScopeLabel = () => {
    const sc = filter.scope;
    if (sc.kind === "all") return <span>全部幹線・路線</span>;
    if (sc.kind === "none") return <span>未掛路線／臨時</span>;
    if (sc.kind === "line") {
      const l = lineByIdMap[sc.lineId];
      return <span>幹線：{l?.name ?? "未知幹線"}</span>;
    }
    const r = routeById[sc.routeId] ?? null;
    return (
      <>
        <RouteBadge route={r} temp={!r} />
        <span>{r?.name ?? "未知路線"}</span>
      </>
    );
  };

  const scopePickerBody = (
    <div className="ns-rp-pop-body">
      <div className="ns-rp-pop-list" role="listbox" aria-label="選擇幹線或路線">
        <button
          type="button"
          role="option"
          aria-selected={filter.scope.kind === "all"}
          className={"ns-rp-pop-opt" + (filter.scope.kind === "all" ? " is-on" : "")}
          onClick={() => pickScope({ kind: "all" })}
        >
          <span className="ns-rp-pop-check" aria-hidden="true">
            {filter.scope.kind === "all" ? "✓" : ""}
          </span>
          <span className="ns-rp-pop-name">全部幹線・路線</span>
        </button>

        <button
          type="button"
          role="option"
          aria-selected={filter.scope.kind === "none"}
          className={"ns-rp-pop-opt" + (filter.scope.kind === "none" ? " is-on" : "")}
          onClick={() => pickScope({ kind: "none" })}
        >
          <span className="ns-rp-pop-check" aria-hidden="true">
            {filter.scope.kind === "none" ? "✓" : ""}
          </span>
          <RouteBadge route={null} temp />
          <span className="ns-rp-pop-name">未掛路線／臨時車票</span>
        </button>

        {aliveLines.map((line) => {
          const lineRoutes = groupedRoutes.liveByLine.get(line.id) ?? [];
          const lineSpec: ReportScopeFilter = { kind: "line", lineId: line.id };
          const lineSelected = scopeSame(filter.scope, lineSpec);
          return (
            <div key={line.id} className="ns-rp-pop-group">
              <button
                type="button"
                role="option"
                aria-selected={lineSelected}
                className={"ns-rp-pop-opt is-line" + (lineSelected ? " is-on" : "")}
                onClick={() => pickScope(lineSpec)}
              >
                <span className="ns-rp-pop-check" aria-hidden="true">
                  {lineSelected ? "✓" : ""}
                </span>
                <span className="ns-rp-pop-name">{line.name}</span>
                <span className="ns-rp-pop-sub">幹線全部</span>
              </button>
              {lineRoutes.map((r) => {
                const rSpec: ReportScopeFilter = { kind: "route", routeId: r.id };
                const rSelected = scopeSame(filter.scope, rSpec);
                return (
                  <button
                    key={r.id}
                    type="button"
                    role="option"
                    aria-selected={rSelected}
                    className={"ns-rp-pop-opt is-indent" + (rSelected ? " is-on" : "")}
                    onClick={() => pickScope(rSpec)}
                  >
                    <span className="ns-rp-pop-check" aria-hidden="true">
                      {rSelected ? "✓" : ""}
                    </span>
                    <RouteBadge route={r} />
                    <span className="ns-rp-pop-name">{r.name}</span>
                  </button>
                );
              })}
            </div>
          );
        })}

        {groupedRoutes.ungroupedLive.length > 0 && (
          <div className="ns-rp-pop-group">
            <div className="ns-rp-pop-group-hd">其他路線</div>
            {groupedRoutes.ungroupedLive.map((r) => {
              const rSpec: ReportScopeFilter = { kind: "route", routeId: r.id };
              const rSelected = scopeSame(filter.scope, rSpec);
              return (
                <button
                  key={r.id}
                  type="button"
                  role="option"
                  aria-selected={rSelected}
                  className={"ns-rp-pop-opt" + (rSelected ? " is-on" : "")}
                  onClick={() => pickScope(rSpec)}
                >
                  <span className="ns-rp-pop-check" aria-hidden="true">
                    {rSelected ? "✓" : ""}
                  </span>
                  <RouteBadge route={r} />
                  <span className="ns-rp-pop-name">{r.name}</span>
                </button>
              );
            })}
          </div>
        )}

        {groupedRoutes.depotRoutes.length > 0 && (
          <div className="ns-rp-pop-group">
            <div className="ns-rp-pop-group-hd">車庫（已到站路線）</div>
            {groupedRoutes.depotRoutes.map((r) => {
              const rSpec: ReportScopeFilter = { kind: "route", routeId: r.id };
              const rSelected = scopeSame(filter.scope, rSpec);
              return (
                <button
                  key={r.id}
                  type="button"
                  role="option"
                  aria-selected={rSelected}
                  className={"ns-rp-pop-opt" + (rSelected ? " is-on" : "")}
                  onClick={() => pickScope(rSpec)}
                >
                  <span className="ns-rp-pop-check" aria-hidden="true">
                    {rSelected ? "✓" : ""}
                  </span>
                  <RouteBadge route={r} />
                  <span className="ns-rp-pop-name">{r.name}</span>
                  <span className="ns-rp-pop-sub">車庫</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );

  const tagPickerBody = (
    <div className="ns-rp-pop-body">
      <div className="ns-rp-pop-search">
        <IconSearch size={14} />
        <input
          type="search"
          className="techo-input"
          placeholder="搜尋 #荷札…"
          aria-label="搜尋荷札"
          defaultValue={tagQuery}
          onCompositionStart={() => {
            tagComposingRef.current = true;
          }}
          onCompositionEnd={(e) => {
            tagComposingRef.current = false;
            setTagQuery(e.currentTarget.value);
          }}
          onChange={(e) => {
            if (!tagComposingRef.current) setTagQuery(e.currentTarget.value);
          }}
        />
      </div>

      {filter.tagKeys.length > 1 && (
        <p className="ns-rp-pop-hint">多選採 AND 交集：同時掛有所選荷札的紀錄才計入</p>
      )}

      <div className="ns-rp-pop-list" role="listbox" aria-multiselectable="true" aria-label="荷札清單">
        {tagLoading && !tagIndex ? (
          <p className="ns-rp-pop-empty">載入荷札…</p>
        ) : tagLoadError && !tagIndex ? (
          <p className="ns-rp-pop-empty">
            荷札尚未載入{" "}
            <button type="button" className="ns-rp-inline-btn" onClick={() => void useTagStore.getState().loadIndex()}>
              重試
            </button>
          </p>
        ) : visibleTagOptions.length === 0 ? (
          <p className="ns-rp-pop-empty">{tagQuery.trim() ? "找不到符合的荷札" : "目前尚無荷札紀錄"}</p>
        ) : (
          visibleTagOptions.map((opt) => {
            const checked = filter.tagKeys.includes(opt.key);
            return (
              <button
                key={opt.key}
                type="button"
                role="option"
                aria-selected={checked}
                className={"ns-rp-pop-opt" + (checked ? " is-on" : "")}
                style={opt.depth > 0 ? { paddingInlineStart: `${10 + opt.depth * 14}px` } : undefined}
                onClick={() => toggleTagKey(opt.key)}
              >
                <span className="ns-rp-pop-check" aria-hidden="true">
                  {checked ? "✓" : ""}
                </span>
                <span className="ns-rp-pop-hash" aria-hidden="true">
                  #
                </span>
                <span className="ns-rp-pop-name">{opt.depth > 0 ? opt.seg : opt.name}</span>
                <span className="ns-rp-pop-sub">{opt.count}</span>
              </button>
            );
          })
        )}
      </div>

      {filter.tagKeys.length > 0 && (
        <div className="ns-rp-pop-foot">
          <span className="ns-rp-pop-sub">已選 {filter.tagKeys.length} 枚（AND 交集）</span>
          <button
            type="button"
            className="ns-rp-inline-btn"
            onClick={() => {
              for (const k of [...filter.tagKeys]) toggleTagKey(k);
            }}
          >
            清除荷札
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div className="ns-rp-fbar" role="region" aria-label="運行報告篩選">
      <div className="ns-rp-fbar-row">
        <span className="ns-rp-fbar-k">篩選</span>
        <button
          ref={scopeBtnRef}
          type="button"
          data-pop-toggle="1"
          className={"chip ns-chip ns-rp-fbtn" + (filter.scope.kind !== "all" ? " is-on" : "")}
          aria-expanded={scopeOpen}
          aria-haspopup="dialog"
          onClick={() => {
            setTagOpen(false);
            setScopeOpen((v) => !v);
          }}
        >
          {renderScopeLabel()}
          <IconChevron size={12} className={"ns-rp-chev" + (scopeOpen ? " is-open" : "")} />
        </button>

        {notesOpen && (
          <button
            ref={tagBtnRef}
            type="button"
            data-pop-toggle="1"
            className={"chip ns-chip ns-rp-fbtn" + (filter.tagKeys.length > 0 ? " is-on" : "")}
            aria-expanded={tagOpen}
            aria-haspopup="dialog"
            onClick={() => {
              setScopeOpen(false);
              setTagOpen((v) => {
                if (v) setTagQuery("");
                return !v;
              });
            }}
          >
            <span className="ns-rp-hash" aria-hidden="true">
              #
            </span>
            <span>荷札</span>
            {filter.tagKeys.length > 0 && <span className="ns-rp-fcount">{filter.tagKeys.length}</span>}
            <IconChevron size={12} className={"ns-rp-chev" + (tagOpen ? " is-open" : "")} />
          </button>
        )}

        {filter.tagKeys.map((key) => {
          const name = tagNameOf(key);
          return (
            <button
              key={key}
              type="button"
              className="ns-rp-tag-pill"
              title={`移除 #${name} 篩選`}
              aria-label={`移除 #${name} 篩選`}
              onClick={() => toggleTagKey(key)}
            >
              <span className="h" aria-hidden="true">
                #
              </span>
              <span className="n">{name}</span>
              <IconClose size={11} />
            </button>
          );
        })}

        {active && (
          <button type="button" className="ns-rp-clear-btn" onClick={clearFilter}>
            清除篩選
          </button>
        )}
      </div>

      {scopeOpen &&
        (mobile ? (
          <MSheet
            title="依幹線・路線篩選"
            overline="篩選"
            backId="report.filter.scope"
            backKind="sheet"
            height="half"
            onClose={() => setScopeOpen(false)}
          >
            {scopePickerBody}
          </MSheet>
        ) : (
          <AnchoredPop anchor={scopeBtnRef.current} label="依幹線或路線篩選" onClose={() => setScopeOpen(false)}>
            {scopePickerBody}
          </AnchoredPop>
        ))}

      {tagOpen &&
        (mobile ? (
          <MSheet
            title="依 #荷札 組合篩選"
            overline="荷札篩選（AND）"
            backId="report.filter.tags"
            backKind="sheet"
            height="half"
            onClose={() => {
              setTagOpen(false);
              setTagQuery("");
            }}
          >
            {tagPickerBody}
          </MSheet>
        ) : (
          <AnchoredPop
            anchor={tagBtnRef.current}
            label="依荷札組合篩選"
            onClose={() => {
              setTagOpen(false);
              setTagQuery("");
            }}
          >
            {tagPickerBody}
          </AnchoredPop>
        ))}
    </div>
  );
}

/* ═══════════ 五段統一期間切換列（日｜週｜月｜年｜自訂；v1.40 D-1.40-4） ═══════════ */

export function ReportPeriodControls({
  shell,
  today,
  period,
  range,
  onChange,
}: {
  shell: ReportShellKind;
  today: string;
  period: ReportPeriodSpec;
  range: ResolvedReportRange;
  onChange: (spec: ReportPeriodSpec) => void;
}) {
  const mobile = shell === "mobile";
  const weekStart = useUiStore((s) => s.weekStart);
  const curMonth = today.slice(0, 7);
  const curYear = today.slice(0, 4);
  const thisWeek = useMemo(() => weekStartOf(today, weekStart), [today, weekStart]);

  const [jumpAnchor, setJumpAnchor] = useState<HTMLElement | null>(null);
  const [pickSide, setPickSide] = useState<"from" | "to" | null>(null);
  const fromBtnRef = useRef<HTMLButtonElement>(null);
  const toBtnRef = useRef<HTMLButtonElement>(null);

  const preset7From = addDays(today, -6);
  const preset30From = addDays(today, -29);
  const isPreset7 = range.mode === "custom" && range.from === preset7From && range.to === today;
  const isPreset30 = range.mode === "custom" && range.from === preset30From && range.to === today;

  const quickFrom: DateQuick[] = useMemo(
    () => [
      { label: "7 天前", day: preset7From },
      { label: "30 天前", day: preset30From },
      { label: "月初", day: `${curMonth}-01` },
    ],
    [preset7From, preset30From, curMonth],
  );

  const quickTo: DateQuick[] = useMemo(
    () => [
      { label: "今天", day: today },
      { label: "昨天", day: addDays(today, -1) },
    ],
    [today],
  );

  const activeMode: ReportPeriodMode = range.mode;

  const selectMode = (mode: ReportPeriodMode) => {
    setJumpAnchor(null);
    setPickSide(null);
    if (mode === activeMode) return;
    if (mode === "day") {
      onChange({ mode: "day", day: today });
      return;
    }
    if (mode === "week") {
      onChange({ mode: "week", week: thisWeek });
      return;
    }
    if (mode === "month") {
      onChange({ mode: "month", month: period.month ?? curMonth });
      return;
    }
    if (mode === "year") {
      onChange({ mode: "year", year: period.year ?? curYear });
      return;
    }
    onChange({
      mode: "custom",
      customFrom: period.customFrom ?? preset7From,
      customTo: period.customTo ?? today,
    });
  };

  const fmtMd = (k: string) => `${Number(k.slice(5, 7))}/${Number(k.slice(8, 10))}`;
  const fmtMdw = (k: string) => `${fmtMd(k)}（${REPORT_WEEK_ZH[weekdayOf(k)] ?? ""}）`;
  const [yy, mm] = range.month.split("-").map(Number);

  const navConfig = useMemo(() => {
    if (activeMode === "day") {
      const isCur = range.day === today;
      return {
        unit: "day" as const,
        title: isCur ? `${fmtMdw(range.day)} · 今天` : range.day === addDays(today, -1) ? `${fmtMdw(range.day)} · 昨天` : fmtMdw(range.day),
        todayLabel: "今天",
        isToday: isCur,
        nextDisabled: range.day >= today,
        onPrev: () => onChange({ mode: "day", day: stepReportDay(range.day, -1, today) }),
        onNext: () => onChange({ mode: "day", day: stepReportDay(range.day, 1, today) }),
        onToday: () => onChange({ mode: "day", day: today }),
      };
    }
    if (activeMode === "week") {
      const isCur = range.week === thisWeek;
      const wkEnd = addDays(range.week, 6);
      const tag = isCur ? " · 本週" : range.week === addDays(thisWeek, -7) ? " · 上週" : "";
      return {
        unit: "week" as const,
        title: `${fmtMd(range.week)}–${fmtMd(wkEnd)}${tag}`,
        todayLabel: "本週",
        isToday: isCur,
        nextDisabled: range.week >= thisWeek,
        onPrev: () => onChange({ mode: "week", week: addDays(range.week, -7) }),
        onNext: () => {
          const next = addDays(range.week, 7);
          onChange({ mode: "week", week: next > thisWeek ? thisWeek : next });
        },
        onToday: () => onChange({ mode: "week", week: thisWeek }),
      };
    }
    if (activeMode === "month") {
      const isCur = range.month === curMonth;
      return {
        unit: "month" as const,
        title: `${yy}年${mm}月`,
        todayLabel: "本月",
        isToday: isCur,
        nextDisabled: range.month >= curMonth,
        onPrev: () => onChange({ mode: "month", month: shiftReportMonth(range.month, -1) }),
        onNext: () => {
          const next = shiftReportMonth(range.month, 1);
          if (next <= curMonth) onChange({ mode: "month", month: next });
        },
        onToday: () => onChange({ mode: "month", month: curMonth }),
      };
    }
    const isCur = range.year === curYear;
    return {
      unit: "year" as const,
      title: `${range.year}年`,
      todayLabel: "今年",
      isToday: isCur,
      nextDisabled: range.year >= curYear,
      onPrev: () => onChange({ mode: "year", year: shiftReportYear(range.year, -1) }),
      onNext: () => {
        const next = shiftReportYear(range.year, 1);
        if (next <= curYear) onChange({ mode: "year", year: next });
      },
      onToday: () => onChange({ mode: "year", year: curYear }),
    };
  }, [activeMode, range, today, thisWeek, curMonth, curYear, yy, mm, onChange]);

  return (
    <div className="ns-rp-period">
      <Tabs
        items={PERIOD_TABS}
        value={activeMode}
        onChange={selectMode}
        size={mobile ? undefined : "md"}
        scroll
        aria-label="統計期間"
        className="ns-rp-days"
      />

      {activeMode !== "custom" ? (
        <div className="ns-rp-period-sub">
          <DateNav
            unit={navConfig.unit}
            title={navConfig.title}
            isToday={navConfig.isToday}
            todayLabel={navConfig.todayLabel}
            nextDisabled={navConfig.nextDisabled}
            onPrev={navConfig.onPrev}
            onNext={navConfig.onNext}
            onToday={navConfig.onToday}
            onTitle={(el) => setJumpAnchor(el)}
            titleExpanded={jumpAnchor !== null}
          />
          {activeMode !== "day" && (
            <span className="ns-rp-period-span">
              {shortDayKey(range.from)} – {shortDayKey(range.to)}
            </span>
          )}
        </div>
      ) : (
        <div className="ns-rp-period-sub is-custom">
          <div className="ns-rp-period-presets">
            <button
              type="button"
              className={"chip ns-chip" + (isPreset7 ? " is-on" : "")}
              aria-pressed={isPreset7}
              onClick={() => onChange({ mode: "custom", customFrom: preset7From, customTo: today })}
            >
              近 7 天
            </button>
            <button
              type="button"
              className={"chip ns-chip" + (isPreset30 ? " is-on" : "")}
              aria-pressed={isPreset30}
              onClick={() => onChange({ mode: "custom", customFrom: preset30From, customTo: today })}
            >
              近 30 天
            </button>
          </div>
          <button
            ref={fromBtnRef}
            type="button"
            data-pop-toggle="1"
            className={"chip ns-chip ns-rp-datebtn" + (pickSide === "from" ? " is-on" : "")}
            aria-haspopup="dialog"
            aria-expanded={pickSide === "from"}
            onClick={() => setPickSide((s) => (s === "from" ? null : "from"))}
          >
            <IconCalendar size={13} />
            <span>起 {range.from}</span>
          </button>
          <span className="ns-rp-period-tilde" aria-hidden="true">
            ～
          </span>
          <button
            ref={toBtnRef}
            type="button"
            data-pop-toggle="1"
            className={"chip ns-chip ns-rp-datebtn" + (pickSide === "to" ? " is-on" : "")}
            aria-haspopup="dialog"
            aria-expanded={pickSide === "to"}
            onClick={() => setPickSide((s) => (s === "to" ? null : "to"))}
          >
            <IconCalendar size={13} />
            <span>迄 {range.to}</span>
          </button>
        </div>
      )}

      {jumpAnchor !== null && activeMode === "day" && (
        <PeriodJump
          unit="day"
          anchor={jumpAnchor}
          value={range.day}
          today={today}
          maxDate={today}
          onPickDay={(d) => onChange({ mode: "day", day: d })}
          onClose={() => setJumpAnchor(null)}
          shell={shell}
          backId="report.period.jump"
        />
      )}
      {jumpAnchor !== null && activeMode === "week" && (
        <PeriodJump
          unit="week"
          anchor={jumpAnchor}
          value={range.week}
          today={today}
          weekStart={weekStart}
          maxDate={today}
          onPickWeek={(wk) => onChange({ mode: "week", week: wk })}
          onToday={() => onChange({ mode: "week", week: thisWeek })}
          onClose={() => setJumpAnchor(null)}
          shell={shell}
          backId="report.period.jump"
        />
      )}
      {jumpAnchor !== null && activeMode === "month" && (
        <PeriodJump
          unit="month"
          anchor={jumpAnchor}
          value={range.month}
          currentMonth={curMonth}
          today={today}
          maxMonth={curMonth}
          onPickMonth={(ym) => onChange({ mode: "month", month: ym })}
          onToday={() => onChange({ mode: "month", month: curMonth })}
          onClose={() => setJumpAnchor(null)}
          shell={shell}
          backId="report.period.jump"
        />
      )}
      {jumpAnchor !== null && activeMode === "year" && (
        <PeriodJump
          unit="year"
          anchor={jumpAnchor}
          value={Number(range.year)}
          currentYear={Number(curYear)}
          maxYear={Number(curYear)}
          onPickYear={(y) => onChange({ mode: "year", year: String(y).padStart(4, "0") })}
          onToday={() => onChange({ mode: "year", year: curYear })}
          onClose={() => setJumpAnchor(null)}
          shell={shell}
          backId="report.period.jump"
        />
      )}

      {activeMode === "custom" &&
        pickSide === "from" &&
        (mobile ? (
          <MobileDatePicker
            title="選擇起始日"
            value={range.from}
            max={range.to}
            today={today}
            quick={quickFrom}
            backId="report.period.from"
            backKind="sheet"
            onPick={(d) => {
              onChange({ mode: "custom", customFrom: d, customTo: range.to });
              setPickSide(null);
            }}
            onClose={() => setPickSide(null)}
          />
        ) : (
          <DatePicker
            label="選擇起始日"
            value={range.from}
            max={range.to}
            today={today}
            quick={quickFrom}
            markValue
            anchor={fromBtnRef.current}
            onPick={(d) => {
              onChange({ mode: "custom", customFrom: d, customTo: range.to });
              setPickSide(null);
            }}
            onClose={() => setPickSide(null)}
          />
        ))}

      {activeMode === "custom" &&
        pickSide === "to" &&
        (mobile ? (
          <MobileDatePicker
            title="選擇結束日"
            value={range.to}
            min={range.from}
            max={today}
            today={today}
            quick={quickTo}
            backId="report.period.to"
            backKind="sheet"
            onPick={(d) => {
              onChange({ mode: "custom", customFrom: range.from, customTo: d });
              setPickSide(null);
            }}
            onClose={() => setPickSide(null)}
          />
        ) : (
          <DatePicker
            label="選擇結束日"
            value={range.to}
            min={range.from}
            max={today}
            today={today}
            quick={quickTo}
            markValue
            anchor={toBtnRef.current}
            onPick={(d) => {
              onChange({ mode: "custom", customFrom: range.from, customTo: d });
              setPickSide(null);
            }}
            onClose={() => setPickSide(null)}
          />
        ))}
    </div>
  );
}
