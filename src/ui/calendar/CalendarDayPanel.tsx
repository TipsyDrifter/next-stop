/**
 * CalendarDayPanel——桌機右側常駐「一日行路日頁（側板模式）」（v1.41 回饋 16 · D-1.41-2）。
 *
 * 退役舊 332px 窄浮層 DayPopover（不再遮擋鄰近日期格、不再捲動即關）：
 *   1. 抬頭負荷儀表：日期星期、前後日微翻頁、`已完成 / 總班次`、當日預估總時數（含設時刻之多日乘車券）、
 *      預定到站車站銘牌，以及 `［全選未完］`（一鍵選取當日未結案車票，可直接往左拖進月曆／週曆／串流日期格整批改期！）
 *      與 `［排時段 ›］`（經 `runAtomicNav` 直跳時刻表當日日程）。
 *   2. 中段當日行路清單：複用 `DayRow` ＋ `QuickAddRow` ＋ 當日締切區，完整支援 `daylist.*` 鍵盤流、
 *      `Ctrl/⌘/Shift` 點選、空白處拉框多選、行內蓋済／途中下車／改期與跨面板拖曳改期。
 *      若左側月曆翻到其他月份，側板自動補撈該日獨立切片，確保來源日車票不消失、跨月整批拖曳順暢無阻。
 *   3. 底端三線足跡摘要：緊湊呈現當日時刻表專注時數／已排時段摘要、旅客日記預覽／快速補寫入口，
 *      以及售票口當日收支（嚴格尊重 `isTicketAmountMasked` 隱私遮罩），點擊一律經 `runAtomicNav` 直達該線。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { nodeRepo, REPEAT_ONLY_MSG, type DueEntry, type ScheduleEntry } from "../../data";
import { noteRepo } from "../../data/noteRepo";
import { ticketRepo } from "../../data/ticketRepository";
import { timetableRepo } from "../../data/timetableRepository";
import { isTaskKind, WEEKDAY_LABEL, type NodeRow } from "../../domain";
import { hasDateSpan, isMultiDayTicket, isNonFinalMultiDay } from "../../domain/dateRange";
import { dayCount, dayCountParts } from "../../domain/dayCount";
import { compareSiblings } from "../../domain/nodeOrder";
import { formatReportMoney, oneLine } from "../../domain/report";
import { effectiveEstimateMin } from "../../domain/scheduledTime";
import { blockThresholdOf, fmtDur } from "../../domain/timetable";
import { toStatsSpan } from "../../domain/timetableStats";
import { stationDayMarks } from "../../domain/weekAims";
import { addDays, dayWindow, todayKey } from "../../lib/date";
import { runAtomicNav } from "../../store/navHistoryStore";
import { scheduleSnapshot, useNodeStore } from "../../store/nodeStore";
import { selectedIn, useSelectionStore } from "../../store/selectionStore";
import { isTicketAmountMasked, useTicketStore } from "../../store/ticketStore";
import { jumpToTimetableSchedule } from "../../store/timetableScheduleStore";
import { LONG_RUN_MAX_DEFAULT } from "../../store/timetableStore";
import { useUiStore } from "../../store/uiStore";
import { useDragReorder } from "../common/dragReorder";
import { IconPlus } from "../common/icons";
import type { PopMenuItem } from "../common/PopMenu";
import { NO_DEST, QuickAddRow, type QuickDefaults } from "../common/quickadd";
import { clearIfAny, dragBatch, extendBy, pickClick, selectAll } from "../common/selection/desktopSelection";
import { useMarqueeSelection } from "../common/selection/useMarqueeSelection";
import { moveRunFlow, toggleStopoverFlow } from "../outline/nodeFlows";
import { goDiaryDay, goTicketDay, goTimetableDay, isLineOpen } from "../report/reportJumps";
import { HISTORY_MSG, makeScheduleActions, scheduleRowMenu } from "../schedule/scheduleActions";
import { mdw } from "../schedule/streamModel";
import { useMinuteTick } from "../schedule/useMinuteTick";
import { isEditableTarget, isGuideKey, resolveHotkey } from "../shell/hotkeys";
import { useHotkeyRevision } from "../shell/useHotkeyRevision";
import { DeferPopover, type DeferRow } from "../today/DeferPopover";
import { whenText } from "../today/useTodayController";
import { StationMark } from "../weekAims/parts";
import { useStationCard } from "../weekAims/StationCard";
import {
  canStampRow,
  DayRow,
  dayRowModel,
  dropScheduleDragItems,
  DueRow,
  mmdd,
  parseScheduleDragKey,
  type DayRowModel,
} from "./DayRow";
import { formatEstHours } from "./multiDayRibbon";
import { dateOf } from "./useCalendarController";
import "./calendarDayPanel.css";

const EMPTY_ENTRIES: ScheduleEntry[] = [];
const EMPTY_DUES: DueEntry[] = [];

/** 記錄最後一次已自動展開草稿列的 seq，避免從單票詳情返回日頁時重複彈開輸入框 */
let consumedDraftSeq = -1;

/** 暫存側板獨立補撈到的節點，讓左側翻月時 SelectionBar.lookup 仍能解析已選車票 */
const cachedFallbackNodes = new Map<string, NodeRow>();
export function getCalendarDayCachedNode(id: string): NodeRow | undefined {
  return cachedFallbackNodes.get(id);
}

const popDefaults = new Map<string, QuickDefaults>();
function dayDraftDefaults(day: string): QuickDefaults {
  let d = popDefaults.get(day);
  if (!d) {
    d = { dest: NO_DEST, scheduledOn: day, noDateLabel: true };
    popDefaults.set(day, d);
  }
  return d;
}

/**
 * 計算單日預估總分鐘數（v1.41 跨線對接 2A）：
 *   - 排除已運休、已途中下車與期間自由券（無固定單日時段）
 *   - 納入設有 `scheduled_time` 的連續多日乘車券（`is_multi_day === 1` 每日同段執行）
 */
export function dayEstimateMinutesWithMultiDay(
  entries: readonly ScheduleEntry[],
  nodes: Readonly<Record<string, NodeRow>>,
): number {
  let sum = 0;
  for (const e of entries) {
    if (e.occurrence_status === "skipped") continue;
    const node = nodes[e.node_id];
    if (!node || node.status === "paused") continue;
    if (hasDateSpan(node) && !(isMultiDayTicket(node) && Boolean(node.scheduled_time))) continue;
    const est = effectiveEstimateMin({
      estimate_min: node.estimate_min,
      seated_into: e.seated_into ?? null,
    });
    if (est && est > 0) sum += est;
  }
  return sum;
}

interface DayFootprintSummary {
  day: string;
  recordedMs: number | null;
  diary: { count: number; firstId: string | null; preview: string | null } | null;
  money: { spentMinor: number; incomeMinor: number; decimals: number } | null;
}

export function CalendarDayPanel() {
  useHotkeyRevision();
  const panelState = useUiStore((s) => s.calendarDayPanel);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const marksTick = useUiStore((s) => s.calendarMarksTick);
  const today = todayKey(dayStartHour);
  const day = panelState?.day ?? today;
  const seq = panelState?.seq ?? 0;
  const wantDraft = Boolean(panelState?.draft);

  const calendar = useNodeStore((s) => s.calendar);
  const routes = useNodeStore((s) => s.routes);
  const stations = useNodeStore((s) => s.stations);
  const currentOccurrences = useNodeStore((s) => s.currentOccurrences);
  const amountMasked = useTicketStore(isTicketAmountMasked);
  const now = useMinuteTick();

  const rootRef = useRef<HTMLDivElement>(null);
  const [rowsEl, setRowsEl] = useState<HTMLDivElement | null>(null);
  const [freshKey, setFreshKey] = useState<string | null>(null);
  const [deferTarget, setDeferTarget] = useState<{ key: string; anchor: HTMLElement | null } | null>(null);
  const [draftOpen, setDraftOpen] = useState(() => {
    if (wantDraft && consumedDraftSeq !== seq) {
      consumedDraftSeq = seq;
      return true;
    }
    return false;
  });
  const draftSubmit = useRef<(() => void) | null>(null);

  // 左側月曆／週曆翻到別的區間時，若 day 不在 calendar.from..to 內，自動補撈該日獨立切片
  const inStoreRange = Boolean(calendar.from && calendar.to && day >= calendar.from && day <= calendar.to);
  type DayCalendarSlice = Awaited<ReturnType<typeof nodeRepo.listCalendar>>;
  const [fallbackSlice, setFallbackSlice] = useState<{ forDay: string; slice: DayCalendarSlice } | null>(null);

  useEffect(() => {
    if (inStoreRange) {
      setFallbackSlice(null);
      return;
    }
    let alive = true;
    void nodeRepo
      .listCalendar(day, day, { todayDateKey: today, dayStartHour })
      .then((slice) => {
        for (const [nid, n] of Object.entries(slice.nodes)) {
          cachedFallbackNodes.set(nid, n);
        }
        if (alive) setFallbackSlice({ forDay: day, slice });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [inStoreRange, day, today, dayStartHour, calendar]);

  const activeEntries = useMemo(() => {
    if (inStoreRange) return calendar.entries.filter((e) => e.date === day);
    if (fallbackSlice?.forDay === day) return fallbackSlice.slice.entries.filter((e) => e.date === day);
    return EMPTY_ENTRIES;
  }, [inStoreRange, calendar.entries, fallbackSlice, day]);

  const activeDues = useMemo(() => {
    if (inStoreRange) return calendar.dues.filter((d) => d.date === day);
    if (fallbackSlice?.forDay === day) return fallbackSlice.slice.dues.filter((d) => d.date === day);
    return EMPTY_DUES;
  }, [inStoreRange, calendar.dues, fallbackSlice, day]);

  const activeNodes = useMemo<Record<string, NodeRow>>(() => {
    if (inStoreRange) return calendar.nodes;
    if (fallbackSlice?.forDay === day) return { ...calendar.nodes, ...fallbackSlice.slice.nodes };
    return calendar.nodes;
  }, [inStoreRange, calendar.nodes, fallbackSlice, day]);

  const routeById = useMemo(() => new Map(routes.map((r) => [r.id, r] as const)), [routes]);
  const routeOf = useCallback(
    (nodeId: string) => {
      const rid = activeNodes[nodeId]?.route_id;
      return rid ? routeById.get(rid) : undefined;
    },
    [activeNodes, routeById],
  );

  const rows = useMemo<DayRowModel[]>(
    () =>
      activeEntries.map((e) =>
        dayRowModel(e, activeNodes[e.node_id], routeOf(e.node_id), currentOccurrences[e.node_id]?.due_on ?? null, today),
      ),
    [activeEntries, activeNodes, routeOf, currentOccurrences, today],
  );

  const nodeOrder = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const r of rows) {
      const id = r.node?.id;
      if (id && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  }, [rows]);

  const unsettledNodeIds = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const r of rows) {
      const n = r.node;
      if (!n || r.isHistory || r.done || r.skipped || n.status === "paused") continue;
      if (!seen.has(n.id)) {
        seen.add(n.id);
        out.push(n.id);
      }
    }
    return out;
  }, [rows]);

  const pickedIds = useSelectionStore((s) => (s.scope === "schedule" ? s.ids : null));
  const pickedSet = useMemo(() => (pickedIds?.length ? new Set(pickedIds) : null), [pickedIds]);
  const pickedInDayCount = useMemo(
    () => (pickedSet ? nodeOrder.filter((id) => pickedSet.has(id)).length : 0),
    [pickedSet, nodeOrder],
  );
  const allUnsettledPicked =
    unsettledNodeIds.length > 0 && unsettledNodeIds.every((id) => Boolean(pickedSet?.has(id)));

  // 車站到站銘牌
  const stationMarks = useMemo(() => {
    const map = stationDayMarks([...stations].sort(compareSiblings), routes);
    return map.get(day) ?? [];
  }, [stations, routes, day]);
  const stationCard = useStationCard();

  // 當日負荷儀表統計
  const countStats = useMemo(() => {
    const items = rows.map((r) => {
      const paused = r.node?.status === "paused" && !r.done && !r.skipped;
      const nonFinalMulti = r.node ? isNonFinalMultiDay(r.node, day) : false;
      return {
        done: r.done,
        settled: r.done || r.skipped || paused || nonFinalMulti,
      };
    });
    return dayCount(items);
  }, [rows, day]);
  const countParts = useMemo(() => dayCountParts(countStats), [countStats]);
  const estMin = useMemo(() => dayEstimateMinutesWithMultiDay(activeEntries, activeNodes), [activeEntries, activeNodes]);
  const estLabel = formatEstHours(estMin);
  const timedCount = useMemo(() => rows.filter((r) => r.entry.time !== null && !r.skipped).length, [rows]);

  // 鍵盤走訪順序
  const keys = useMemo(
    () => [...rows.map((r) => r.key), ...activeDues.map((d) => `due-${d.date}-${d.node_id}`)],
    [rows, activeDues],
  );
  const [selKey, setSelKey] = useState<string | null>(() => keys[0] ?? null);
  const lastIdx = useRef(0);

  useEffect(() => {
    lastIdx.current = 0;
    setSelKey(keys[0] ?? null);
  }, [day]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (wantDraft && consumedDraftSeq !== seq) {
      consumedDraftSeq = seq;
      setDraftOpen(true);
    } else if (!wantDraft && consumedDraftSeq !== seq) {
      consumedDraftSeq = seq;
      setDraftOpen(false);
    }
  }, [day, seq, wantDraft]);

  useEffect(() => {
    if (selKey && keys.includes(selKey)) {
      lastIdx.current = keys.indexOf(selKey);
      return;
    }
    setSelKey(keys[Math.min(lastIdx.current, Math.max(0, keys.length - 1))] ?? null);
  }, [keys, selKey]);

  const draftOpenRef = useRef(draftOpen);
  draftOpenRef.current = draftOpen;
  const selKeyRef = useRef(selKey);
  selKeyRef.current = selKey;

  // 從單票詳情（‹ 回 M/D 行路 或 Esc）退回日頁重掛時，若焦點在 body 或側板殼上，主動聚焦日頁內列／容器
  useEffect(() => {
    const id = window.setTimeout(() => {
      if (draftOpenRef.current) return;
      const host = rootRef.current;
      if (!host) return;
      const panelEl = host.closest("aside.panel");
      const active = document.activeElement;
      if (active === null || active === document.body || active === panelEl) {
        const k = selKeyRef.current;
        const rowEl = k ? host.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(k)}"]`) : null;
        (rowEl ?? host).focus({ preventScroll: true });
      }
    }, 0);
    return () => window.clearTimeout(id);
  }, [day]);

  const closePanel = useCallback(() => {
    draftSubmit.current?.();
    const ui = useUiStore.getState();
    ui.closeCalendarDay();
    ui.setPanelOpen(false);
  }, []);

  const collapseDraft = useCallback(() => {
    setDraftOpen(false);
    window.setTimeout(() => {
      const host = rootRef.current;
      if (!host) return;
      const el = selKey ? host.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(selKey)}"]`) : null;
      (el ?? host).focus({ preventScroll: true });
    }, 0);
  }, [selKey]);

  const actions = useMemo(() => makeScheduleActions("desktop"), []);

  const markFresh = useCallback((key: string) => {
    setFreshKey(key);
    window.setTimeout(() => setFreshKey((cur) => (cur === key ? null : cur)), 800);
  }, []);

  const stamp = useCallback(
    (row: DayRowModel) => {
      const node = row.node;
      if (!node) return;
      if (!canStampRow(row)) {
        useUiStore.getState().showToast(
          {
            message:
              row.isRepeat && (row.ahead || row.isFuture)
                ? `這班要到 ${mmdd(row.entry.date)} 才能蓋——済只蓋目前班次`
                : HISTORY_MSG,
          },
          3600,
        );
        return;
      }
      if (row.skipped) {
        void useNodeStore
          .getState()
          .skipOccurrence(node.id, false, row.entry.date)
          .then((r) => {
            if (!r.ok && r.reason) useUiStore.getState().showToast({ message: r.reason }, 3600);
          });
        return;
      }
      if (!row.done && node.status === "paused") {
        void toggleStopoverFlow(node.id);
        return;
      }
      const next = !row.done;
      if (next) markFresh(row.key);
      void useNodeStore.getState().setCompleted(node.id, next);
      const ui = useUiStore.getState();
      if (next && (isTaskKind(node.kind) || node.kind === "ticket")) ui.setCompleteCardFor(node.id);
      else if (!next && ui.completeCardFor === node.id) ui.setCompleteCardFor(null);
    },
    [markFresh],
  );

  const suspend = useCallback((row: DayRowModel) => {
    const node = row.node;
    if (!node) return;
    if (!row.isRepeat) {
      useUiStore.getState().showToast({ message: REPEAT_ONLY_MSG }, 3600);
      return;
    }
    void useNodeStore
      .getState()
      .skipOccurrence(node.id, !row.skipped, row.entry.date)
      .then((r) => {
        if (!r.ok && r.reason) useUiStore.getState().showToast({ message: r.reason }, 3600);
      });
  }, []);

  const scheduleOffset = useCallback(
    (row: DayRowModel, offset: 0 | 1) => {
      const node = row.node;
      if (!node) return;
      const next = offset ? addDays(today, 1) : today;
      if (row.entry.slot_plan_id) {
        if (next !== row.entry.date) {
          void dropScheduleDragItems([row.key], next, { singleLabel: `已推遲場次到 ${whenText(next)}` });
        }
        return;
      }
      if (row.isRepeat) {
        void moveRunFlow(node.id, row.entry.date, next);
        return;
      }
      const prev = {
        ...scheduleSnapshot(node),
        scheduledEnd: node.scheduled_end,
        isMultiDay: node.is_multi_day === 1,
        dueOn: node.due_on,
      };
      void useNodeStore.getState().reschedule(node.id, next);
      if (next !== day) {
        useUiStore.getState().showToast({
          message: `已推遲到 ${whenText(next)}`,
          actionLabel: "復原",
          onAction: () => {
            void (async () => {
              const dk = todayKey(useUiStore.getState().dayStartHour);
              const updateOpts = { dateKey: dk, dayStartHour: useUiStore.getState().dayStartHour };
              await nodeRepo
                .reschedule(node.id, prev.scheduled_on, dk, {
                  scheduledEnd: prev.scheduledEnd,
                  isMultiDay: prev.isMultiDay,
                })
                .catch(() => undefined);
              await nodeRepo
                .update(
                  node.id,
                  {
                    carried_from: prev.carried_from,
                    today_position: prev.today_position,
                  },
                  updateOpts,
                )
                .catch(() => undefined);
              await useNodeStore.getState().refresh();
            })();
          },
        });
      }
    },
    [today, day],
  );

  const openNodeDetail = useCallback((nodeId: string, runDate: string | null = null) => {
    const ui = useUiStore.getState();
    ui.select(nodeId, runDate);
    ui.setPanelOpen(true);
  }, []);

  const openDefer = useCallback((row: DayRowModel, el: HTMLElement) => {
    setSelKey(row.key);
    setDeferTarget((cur) => (cur?.key === row.key ? null : { key: row.key, anchor: el }));
  }, []);

  const closeDefer = useCallback(() => {
    setDeferTarget(null);
    const host = rootRef.current;
    const el = selKey ? host?.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(selKey)}"]`) : null;
    (el ?? host)?.focus({ preventScroll: true });
  }, [selKey]);

  const deferRow = useMemo<DeferRow | null>(() => {
    if (!deferTarget) return null;
    const row = rows.find((r) => r.key === deferTarget.key);
    if (!row?.node) return null;
    const st = row.entry.occurrence_status;
    return {
      ...row.node,
      occurrence: st ? { id: `${row.node.id}:${row.entry.date}`, status: st, due_on: row.entry.date } : null,
      railDate: row.entry.date,
    };
  }, [deferTarget, rows]);

  const menuFor = useCallback(
    (row: DayRowModel, el: HTMLElement | null): PopMenuItem[] =>
      scheduleRowMenu(actions, row, {
        today,
        picked: Boolean(row.node && pickedSet?.has(row.node.id)),
        order: nodeOrder,
        openDefer: () => {
          if (el) openDefer(row, el);
        },
      }),
    [actions, today, pickedSet, nodeOrder, openDefer],
  );

  // 跨面板拖曳：從右側一日行路直接往左拖進月曆／週曆／串流的任一日期格整批改期！
  const rowByKey = useMemo(() => new Map(rows.map((r) => [r.key, r] as const)), [rows]);
  const dragLatest = useRef({ rowByKey, nodeOrder, today, day });
  dragLatest.current = { rowByKey, nodeOrder, today, day };

  useDragReorder({
    root: rowsEl,
    items: rows.map((r) => ({ id: r.key })),
    slots: false,
    dragIds: (key) => {
      const grabbed = dragLatest.current.rowByKey.get(key);
      const nodeId = grabbed?.node?.id;
      if (!nodeId) return [key];
      const batchNodeIds = dragBatch("schedule", nodeId, dragLatest.current.nodeOrder, (id) => {
        const r = rows.find((x) => x.node?.id === id);
        return Boolean(r && !r.done && !r.skipped && !r.isHistory && !r.isRepeat);
      });
      if (batchNodeIds.length <= 1) return [key];
      return batchNodeIds.map((id) =>
        id === nodeId ? key : (rows.find((r) => r.node?.id === id)?.key ?? `${dragLatest.current.day}-${id}`),
      );
    },
    canDrag: (key) => {
      const row = dragLatest.current.rowByKey.get(key);
      if (!row?.node) return "這一列不能拖";
      if (row.done) return "已蓋済的票不能改期——要改先取消済章";
      if (row.skipped) return "運休中的班不能改期——要改先取消運休";
      if (row.isHistory) return HISTORY_MSG;
      return true;
    },
    onRefuse: (_k, why) => useUiStore.getState().showToast({ message: why }, 3500),
    resolve: (dragKeys, place) => {
      if (place.kind !== "target" || place.type !== "date") return "往左拖到月曆／週曆的日期格上，即可改期";
      if (place.target < dragLatest.current.today) return "不能排到過去的日子";
      if (dragKeys.every((k) => k.slice(0, 10) === place.target)) return "已經是這一天";
      return true;
    },
    onDrop: (dragKeys, place) => {
      if (place.kind !== "target" || place.type !== "date") return;
      const firstRow = dragLatest.current.rowByKey.get(dragKeys[0]);
      if (dragKeys.length === 1 && firstRow?.isRepeat && firstRow.node && !firstRow.entry.slot_plan_id) {
        void moveRunFlow(firstRow.node.id, firstRow.entry.date, place.target);
        return;
      }
      // 若側板外也有一併被選中的其他日期單發票，一併帶入整批改期；額外場次列僅搬移對應 time_plans 場次
      const sel = useSelectionStore.getState();
      const draggedNodeIds = dragKeys
        .map((k) => parseScheduleDragKey(k)?.nodeId ?? k)
        .filter(Boolean);
      const extraSelectedIds =
        sel.scope === "schedule" && draggedNodeIds.some((id) => sel.ids.includes(id))
          ? sel.ids
          : undefined;
      void dropScheduleDragItems(dragKeys, place.target, {
        extraSelectedIds,
        singleLabel: `已改到 ${mdw(place.target)}`,
      });
    },
  });

  // 側板內空白處亦可拉框多選
  useMarqueeSelection({
    containerRef: rootRef,
    itemSelector: ".ns-cdp-rows .prow[data-marquee-id]",
    getSelectedIds: () => selectedIn("schedule"),
    onSelectIds: (ids) => useSelectionStore.getState().set("schedule", ids),
    disabled: rows.length === 0,
  });

  const cursorNodeId = (): string | null => {
    if (!selKey || selKey.startsWith("due-")) return null;
    return rows.find((r) => r.key === selKey)?.node?.id ?? null;
  };

  const handleToggleSelectUnsettled = () => {
    if (!unsettledNodeIds.length) return;
    if (allUnsettledPicked) {
      useSelectionStore.getState().clear();
    } else {
      useSelectionStore.getState().set("schedule", unsettledNodeIds);
    }
  };

  const stepDay = (delta: -1 | 1) => {
    draftSubmit.current?.();
    const nextDay = addDays(day, delta);
    useUiStore.getState().openCalendarDay(nextDay);
  };

  /* ───────── 鍵盤導航（daylist.* 完整保留） ───────── */
  const moveCursor = (delta: 1 | -1) => {
    if (!keys.length) return;
    const i = selKey ? keys.indexOf(selKey) : -1;
    const j = i < 0 ? (delta > 0 ? 0 : keys.length - 1) : Math.min(Math.max(i + delta, 0), keys.length - 1);
    const nextKey = keys[j];
    setSelKey(nextKey);
    const el = rootRef.current?.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(nextKey)}"]`);
    el?.focus({ preventScroll: true });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (isGuideKey(e)) return;
    if (isEditableTarget(e.target)) return;
    if (deferTarget) return;

    const row = selKey ? rows.find((r) => r.key === selKey) : undefined;
    const due = selKey?.startsWith("due-") ? activeDues.find((d) => `due-${d.date}-${d.node_id}` === selKey) : undefined;
    let handled = true;
    const exact = resolveHotkey("daylist", e);
    const hit =
      exact ??
      resolveHotkey("daylist", {
        key: e.key,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        shiftKey: false,
      });

    switch (hit?.id) {
      case "daylist.move.down":
        if (useSelectionStore.getState().scope === "schedule") useSelectionStore.getState().clear();
        moveCursor(1);
        break;
      case "daylist.move.up":
        if (useSelectionStore.getState().scope === "schedule") useSelectionStore.getState().clear();
        moveCursor(-1);
        break;
      case "daylist.select.down":
      case "daylist.select.up": {
        const nextId = extendBy("schedule", hit.id.endsWith("down") ? 1 : -1, nodeOrder, cursorNodeId());
        const k = nextId ? rows.find((r) => r.node?.id === nextId)?.key : null;
        if (k) {
          setSelKey(k);
          rootRef.current?.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(k)}"]`)?.focus({ preventScroll: true });
        }
        break;
      }
      case "daylist.select.all":
        selectAll("schedule", nodeOrder);
        break;
      case "daylist.complete":
        if (row) stamp(row);
        else handled = false;
        break;
      case "daylist.schedule.today":
        if (row) scheduleOffset(row, 0);
        else handled = false;
        break;
      case "daylist.schedule.tomorrow":
        if (row) scheduleOffset(row, 1);
        else handled = false;
        break;
      case "daylist.suspend":
        if (row) suspend(row);
        else handled = false;
        break;
      case "daylist.panel":
        if (row?.node) openNodeDetail(row.node.id, row.isRepeat ? row.entry.date : null);
        else if (due) openNodeDetail(due.node_id, null);
        else handled = false;
        break;
      case "daylist.escape":
        if (draftOpen) collapseDraft();
        else if (!clearIfAny("schedule")) closePanel();
        break;
      default:
        handled = false;
    }

    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  /* ───────── 底端三線足跡摘要（時刻表專注 · 旅客日記 · 售票口收支） ───────── */
  const openTimetable = isLineOpen("timetable", "desktop");
  const openNotes = isLineOpen("notes", "desktop");
  const openTicket = isLineOpen("ticket", "desktop");
  const isFutureDay = day > today;

  const [footprint, setFootprint] = useState<DayFootprintSummary | null>(null);

  useEffect(() => {
    let alive = true;
    if (openTicket && !useTicketStore.getState().ready) {
      void useTicketStore.getState().warm().catch(() => undefined);
    }

    const loadFootprint = async () => {
      const win = dayWindow(day, dayStartHour);
      const nowMs = Date.now();
      const winStartMs = Date.parse(win.start);
      const winEndMs = Date.parse(win.end);

      const [recordedMs, diary, money] = await Promise.all([
        openTimetable
          ? (async () => {
              const endIso = new Date(Math.max(nowMs, winEndMs)).toISOString();
              const [blocks, cats] = await Promise.all([
                timetableRepo.listBlocksSlim(win.start, endIso),
                timetableRepo.listCategories(),
              ]);
              const catMap = new Map(cats.map((c) => [c.id, c] as const));
              let sumMs = 0;
              for (const b of blocks) {
                const span = toStatsSpan(b);
                const sMs = span.start;
                const rawEnd =
                  span.end !== null
                    ? span.end
                    : (() => {
                        const th = blockThresholdOf(
                          false,
                          span.estimateMin,
                          catMap.get(span.categoryId) ?? null,
                          LONG_RUN_MAX_DEFAULT,
                          null,
                        );
                        return th ? Math.min(nowMs, sMs + th.min * 60_000) : nowMs;
                      })();
                const lo = Math.max(sMs, winStartMs);
                const hi = Math.min(rawEnd, winEndMs);
                if (hi > lo) sumMs += hi - lo;
              }
              return sumMs;
            })().catch(() => null)
          : Promise.resolve(null),
        openNotes && !isFutureDay
          ? noteRepo
              .listDiary(day)
              .then((list) => {
                const first = list[0];
                return {
                  count: list.length,
                  firstId: first?.id ?? null,
                  preview: first ? oneLine(first.title, first.body) : null,
                };
              })
              .catch(() => ({ count: 0, firstId: null, preview: null }))
          : Promise.resolve(null),
        openTicket
          ? Promise.all([ticketRepo.listEntries(day, addDays(day, 1), null), ticketRepo.listCurrencies()])
              .then(([ents, curs]) => {
                const aliveEnts = ents.filter((e) => e.deleted_at === null && e.occurred_on === day);
                let spentMinor = 0;
                let incomeMinor = 0;
                for (const e of aliveEnts) {
                  if (e.kind === "expense") spentMinor += e.main_minor + (e.fee_main_minor ?? 0);
                  else if (e.kind === "income") incomeMinor += e.main_minor;
                }
                const decimals = curs.find((c) => c.is_main === 1)?.decimals ?? 0;
                return spentMinor > 0 || incomeMinor > 0 ? { spentMinor, incomeMinor, decimals } : null;
              })
              .catch(() => null)
          : Promise.resolve(null),
      ]);

      if (alive) {
        setFootprint({ day, recordedMs, diary, money });
      }
    };

    void loadFootprint();
    return () => {
      alive = false;
    };
  }, [day, dayStartHour, isFutureDay, openTimetable, openNotes, openTicket, marksTick, calendar]);

  const d = dateOf(day);
  const isToday = day === today;
  const pre = isToday ? "今日" : "當日";
  const headline = `${d.getMonth() + 1}月${d.getDate()}日`;
  const canAdd = day >= today;
  const fp = footprint?.day === day ? footprint : null;
  const showFootprint = Boolean(
    openTimetable || (openNotes && !isFutureDay) || (openTicket && fp?.money),
  );

  return (
    <>
      <div
        ref={rootRef}
        className="ns-cdp"
        tabIndex={-1}
        aria-label={`${headline}一日行路`}
        onKeyDown={onKeyDown}
      >
        {/* ═══ 抬頭負荷儀表 ═══ */}
        <header className="ns-cdp-head">
          <p className="ns-cdp-overline">
            <span>一日行路</span>
            <span aria-hidden>·</span>
            <span className="latin">Day Itinerary</span>
          </p>

          <div className="ns-cdp-titlebar">
            <span className={isToday ? "ns-cdp-date is-today" : "ns-cdp-date"}>{headline}</span>
            <span className="ns-cdp-dow">週{WEEKDAY_LABEL[d.getDay()]}</span>
            {isToday && <span className="ns-cdp-today-pill">今日</span>}
            <span className="ns-cdp-stepnav" role="group" aria-label="切換前後日">
              <button
                type="button"
                className="ns-cdp-stepbtn"
                title="前一天"
                aria-label="前一天"
                onClick={() => stepDay(-1)}
              >
                ‹
              </button>
              <button
                type="button"
                className="ns-cdp-stepbtn"
                title="後一天"
                aria-label="後一天"
                onClick={() => stepDay(1)}
              >
                ›
              </button>
            </span>
          </div>

          <div className="ns-cdp-meter">
            {countParts ? (
              <span className="ns-cdp-stat">
                完成 <b>{countParts.done}/{countParts.total}</b>
                <span>· {countParts.tail}</span>
              </span>
            ) : (
              <span className="ns-cdp-stat">尚無排定班次</span>
            )}
            {estLabel && (
              <>
                <span className="ns-cdp-dotsep" aria-hidden>·</span>
                <span className="ns-cdp-stat" title="當日預估總時數（含設有時刻之多日乘車券）">
                  預估 <b>{estLabel}</b>
                </span>
              </>
            )}
            {activeDues.length > 0 && (
              <>
                <span className="ns-cdp-dotsep" aria-hidden>·</span>
                <span className="ns-cdp-stat is-late">
                  締切 <b>{activeDues.length}</b> 件
                </span>
              </>
            )}
          </div>

          {stationMarks.length > 0 && (
            <div className="ns-cdp-stations" aria-label="預定到站車站">
              {stationMarks.map(({ station, route }) => (
                <button
                  key={station.id}
                  type="button"
                  className="ns-cdp-station-chip"
                  title={`查看車站小卡：${station.name}（${route.name}）`}
                  onClick={(e) => stationCard.open(station.id, e.currentTarget)}
                >
                  <StationMark />
                  <span className="ns-cdp-station-name">{station.name}</span>
                  <span className="ns-cdp-station-route">{route.name}</span>
                </button>
              ))}
            </div>
          )}

          <div className="ns-cdp-actions">
            <button
              type="button"
              className={`ns-btn btn-ghost ns-btn--sm${allUnsettledPicked ? " is-active" : ""}`}
              disabled={unsettledNodeIds.length === 0}
              aria-pressed={allUnsettledPicked}
              title={
                unsettledNodeIds.length === 0
                  ? "這天沒有待選取的未結案車票"
                  : allUnsettledPicked
                    ? "取消選取當日未完車票"
                    : `一鍵選取這天 ${unsettledNodeIds.length} 張未完車票，可直接往左拖進月曆／週曆格整批改期`
              }
              onClick={handleToggleSelectUnsettled}
            >
              {allUnsettledPicked
                ? "取消全選"
                : unsettledNodeIds.length > 0
                  ? `全選未完 ${unsettledNodeIds.length}`
                  : "全選未完"}
            </button>

            <button
              type="button"
              className="ns-btn btn-ghost ns-btn--sm ns-cdp-ttbtn"
              title="前往時刻表 › 日程排這天的時段"
              onClick={() => {
                void runAtomicNav(() => {
                  jumpToTimetableSchedule(day, "desktop", "day");
                });
              }}
            >
              排時段 ›
            </button>
          </div>

          {pickedInDayCount > 0 && (
            <p className="ns-cdp-draghint">
              已選 {pickedIds?.length ?? pickedInDayCount} 張 · 抓起任一列往左拖進日期格即可整批改期
            </p>
          )}
        </header>

        {/* ═══ 中段當日行路清單 ═══ */}
        <div className="ns-cdp-body">
          <section className="ns-cdp-sec" aria-label={`${pre}班次`}>
            <h4>
              {pre}班次<span className="rule" />
            </h4>
            {rows.length === 0 ? (
              <p className="ns-cdp-empty">— 無班次</p>
            ) : (
              <div ref={setRowsEl} className="ns-cdp-rows">
                {rows.map((row) => (
                  <DayRow
                    key={row.key}
                    row={row}
                    selected={selKey === row.key}
                    picked={Boolean(row.node && pickedSet?.has(row.node.id))}
                    dragId={row.key}
                    fresh={freshKey === row.key}
                    onFreshEnd={() => setFreshKey((cur) => (cur === row.key ? null : cur))}
                    onSelect={(e) => {
                      if (e && row.node && pickClick("schedule", row.node.id, nodeOrder, e, cursorNodeId())) {
                        setSelKey(row.key);
                        return;
                      }
                      setSelKey(row.key);
                    }}
                    onStamp={() => stamp(row)}
                    onDefer={(el) => openDefer(row, el)}
                    now={now}
                    menu={(el) => menuFor(row, el)}
                  />
                ))}
              </div>
            )}
          </section>

          {canAdd &&
            (draftOpen ? (
              <QuickAddRow
                key={`${day}:${seq}`}
                variant="compact"
                className="ns-cdp-draft-qa"
                defaults={dayDraftDefaults(day)}
                here={{ kind: "day", day }}
                placeholder={`在${headline}新增車票…`}
                submitRef={draftSubmit}
                onClose={collapseDraft}
              />
            ) : (
              <div className="ns-cdp-add">
                <button
                  type="button"
                  className="ns-btn ns-btn--sm btn-text"
                  title={`在${headline}新增車票`}
                  onClick={() => setDraftOpen(true)}
                >
                  <IconPlus size={12} />
                  <span>車票</span>
                </button>
              </div>
            ))}

          {activeDues.length > 0 && (
            <section className="ns-cdp-sec is-due" aria-label={`${pre}締切`}>
              <h4>
                {pre}締切<span className="rule" />
              </h4>
              {activeDues.map((x) => {
                const key = `due-${x.date}-${x.node_id}`;
                return (
                  <DueRow
                    key={key}
                    due={x}
                    node={activeNodes[x.node_id]}
                    route={routeOf(x.node_id)}
                    selected={selKey === key}
                    onSelect={() => setSelKey(key)}
                  />
                );
              })}
            </section>
          )}
        </div>

        {/* ═══ 底端三線足跡摘要 ═══ */}
        {showFootprint && (
          <footer className="ns-cdp-foot" aria-label="當日三線足跡摘要">
            <p className="ns-cdp-foot-head">當日足跡</p>
            <div className="ns-cdp-foot-list">
              {openTimetable && (
                <button
                  type="button"
                  className="ns-cdp-foot-row"
                  title="前往時刻表查看這天的時間軸與專注紀錄"
                  onClick={() => void goTimetableDay(day, "desktop")}
                >
                  <span className="ns-cdp-foot-tag">時刻</span>
                  <span className={`ns-cdp-foot-main${!fp?.recordedMs ? " is-muted" : ""}`}>
                    {fp?.recordedMs && fp.recordedMs > 0 ? (
                      <>
                        專注 <b>{fmtDur(fp.recordedMs)}</b>
                      </>
                    ) : (
                      "尚未記錄專注"
                    )}
                    {timedCount > 0 && (
                      <span className="ns-cdp-foot-sub">
                        · 已排時段 {timedCount} 班{estLabel ? `（${estLabel}）` : ""}
                      </span>
                    )}
                  </span>
                  <span className="ns-cdp-foot-arr" aria-hidden>›</span>
                </button>
              )}

              {openNotes && !isFutureDay && (
                <button
                  type="button"
                  className="ns-cdp-foot-row"
                  title={fp?.diary?.count ? "前往旅客筆記閱讀／編輯這天的日記" : "前往旅客筆記補寫這天的日記"}
                  onClick={() =>
                    void goDiaryDay(day, "desktop", {
                      openDraft: !fp?.diary?.count,
                      editEntryId: fp?.diary?.firstId ?? null,
                    })
                  }
                >
                  <span className="ns-cdp-foot-tag">日記</span>
                  <span className={`ns-cdp-foot-main${!fp?.diary?.count ? " is-muted" : ""}`}>
                    {fp?.diary?.count ? (
                      <>
                        {fp.diary.preview || "（空白日記）"}
                        {fp.diary.count > 1 && <span className="ns-cdp-foot-sub">· 共 {fp.diary.count} 篇</span>}
                      </>
                    ) : (
                      "寫這天的日記…"
                    )}
                  </span>
                  <span className="ns-cdp-foot-arr" aria-hidden>›</span>
                </button>
              )}

              {openTicket && fp?.money && (
                <button
                  type="button"
                  className="ns-cdp-foot-row"
                  title="前往售票口查看這天的收支明細"
                  onClick={() => void goTicketDay(day, "desktop")}
                >
                  <span className="ns-cdp-foot-tag">帳目</span>
                  <span className="ns-cdp-foot-main">
                    {fp.money.spentMinor > 0 && (
                      <>
                        支出 <b>{formatReportMoney(fp.money.spentMinor, fp.money.decimals, amountMasked)}</b>
                      </>
                    )}
                    {fp.money.spentMinor > 0 && fp.money.incomeMinor > 0 && (
                      <span className="ns-cdp-foot-sub"> · </span>
                    )}
                    {fp.money.incomeMinor > 0 && (
                      <>
                        收入 <b>{formatReportMoney(fp.money.incomeMinor, fp.money.decimals, amountMasked)}</b>
                      </>
                    )}
                  </span>
                  <span className="ns-cdp-foot-arr" aria-hidden>›</span>
                </button>
              )}
            </div>
          </footer>
        )}
      </div>

      {stationCard.node}
      {deferTarget &&
        deferRow &&
        createPortal(
          <DeferPopover row={deferRow} anchor={deferTarget.anchor} onClose={closeDefer} />,
          document.body,
        )}
    </>
  );
}
