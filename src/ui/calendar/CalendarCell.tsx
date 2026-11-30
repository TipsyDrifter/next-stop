/**
 * CalendarCell——行程表月格／週格的「一格」（UI 丙-3 D4；取代舊的 calendar/DayCell.tsx）。
 *
 * 外殼一律是共用 `common/DayCell`（視覺規範 §2.5「日曆格」：今天＝赭字＋赭菱形、選中＝--sel-bg、右上常駐淡態「＋」）；
 * 行程表自己的內容放進 children（`.ns-daycell-body`）：
 *
 *   div.ns-daycell.cal-cell[.is-today|.is-on|.is-out][data-day]
 *     button.ns-daycell-hit（蓋滿整格的點擊面＝鍵盤落點與浮層錨；aria-label「10月12日（今天），3 班，締切 1 件」）
 *     span.ns-daycell-num（日數；週視圖在數字前補星期字，week.css）
 *     button.ns-daycell-add「＋」（今天與未來才有：過去的日子不能建票，P10；不在 Tab 序裡，見 useAddOutOfTabOrder）
 *     div.ns-daycell-body
 *       span.wa-cal-stns（日數右邊，只有月格）：那天預定到站的車站各一枚 ◎，點了開車站小卡（D-主-380）
 *       span.cal-corner（右上、「＋」左邊）：三線記號 i.mark.mark-<line>…＋格角〆 span.sime（hover 出 DueTip）
 *       div.items > div.it[.done|.skipped|.late] > i.dot（路線色）＋票名 …／div.more「＋N 張」（只有月格截斷）
 *
 * 區間外（上／下個月）只畫日數：不可點、不可聚焦、沒有「＋」與清單（原型 `.cell.out` 的口徑不變）。
 * 選中（`.is-on`）＝當日浮層開著的那一天（原型 ui-c3 的 `.is-pop`）；鍵盤落點另由 `tabIndex` 管（roving：只有落點格 0）。
 *
 * 刻意的三件事（沿舊 DayCell）：
 *   - 路線色點取 `routes[].color`（`--route-preset-N` 或自訂 #hex），無路線＝`--route-none`。
 *   - 運休＝淡化不刪除線；已済＝淡＋刪除線；漏班＝赭（三者互斥，順序即優先權）。
 *   - 〆 只是標記，明細在 hover 的 tip（DueTip）與浮層締切段；點〆＝點格（〆 不吃 click，落到點擊面）。
 */
import { useLayoutEffect, useMemo, useState, type RefObject } from "react";
import { parseRule, type NodeRow } from "../../domain";
import { formatDateRangeBadge, isFlexibleRangeTicket } from "../../domain/dateRange";
import type { DateCount, DueEntry, ScheduleEntry } from "../../data";
import { useNodeStore } from "../../store/nodeStore";
import { useSelectionStore } from "../../store/selectionStore";
import { useUiStore } from "../../store/uiStore";
import { DayCell } from "../common/DayCell";
import { useDragReorder } from "../common/dragReorder";
import { pickClick, wasMarqueeJustEnded } from "../common/selection/desktopSelection";
import { moveRunFlow } from "../outline/nodeFlows";
import { HISTORY_MSG } from "../schedule/scheduleActions";
import { mdw } from "../schedule/streamModel";
import { dayRowModel, dropScheduleDragItems, parseScheduleDragKey, scheduleEntryKey } from "./DayRow";
import type { StationDayMark } from "../../domain/weekAims";
import { StationMark } from "../weekAims/parts";
import { useCalendar } from "./useCalendarController";

export interface CalendarCellProps {
  /** YYYY-MM-DD */
  day: string;
  /** 落在目前區間內（月視圖＝本月、週視圖＝本週） */
  inRange: boolean;
  isToday: boolean;
  /** 今天以前（不畫「＋」：過去的日子不能建票） */
  isPast: boolean;
  entries: ScheduleEntry[];
  dues: DueEntry[];
  nodes: Record<string, NodeRow>;
  routes: NodeRow[];
  /** 鍵盤落點（roving tabIndex） */
  focusable: boolean;
  /** 當日浮層開著的那一天（--sel-bg） */
  open: boolean;
  /** 月視圖 true＝前 3 筆＋「＋N 張」；週視圖 false＝全列 */
  truncate: boolean;
  count?: DateCount;
  onOpen(anchor: HTMLElement): void;
  onAdd(): void;
  /** 滑過／離開格角〆（DueTip）；離開時傳 null */
  onTip(anchor: HTMLElement | null): void;
  /** 那天預定到站的車站（D-主-380；只有月格傳） */
  stationMarks?: readonly StationDayMark<NodeRow, NodeRow>[];
  onStation?(stationId: string, anchor: HTMLElement): void;
  /** 本週已於跨日色帶呈現的多日乘車日 node_id 集合（不於單日格內小列重複刷滿） */
  hiddenNodeIds?: ReadonlySet<string>;
}

/**
 * 格線裡的「＋」一律退出 Tab 序（roving tabindex：整張格線只有落點格一個 Tab stop）。
 * 共用 DayCell 的「＋」是原生 button、預設 tabIndex 0，沒給呼叫端改 tabIndex 的口——不處理的話，
 * 從落點格按 Tab 會依序經過本月每個今天／未來的「＋」（月初多達三十幾站）才離開格線。
 * 鍵盤路徑另有：Enter 開當日浮層，浮層底端就是「＋ 車票」草稿列，所以「＋」只留給滑鼠／觸控。
 * 做法：格線容器每次 render 後把 `.ns-daycell-add` 的 tabIndex 設 −1（React 不管這個屬性，不會被蓋回去）。
 * ⚠ 暫行：等 common/DayCell 開 `addTabIndex` 之類的 prop 後改由 CalendarCell 傳 −1、刪掉本 hook。
 */
export function useAddOutOfTabOrder(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    ref.current?.querySelectorAll<HTMLElement>(".ns-daycell-add").forEach((b) => {
      if (b.tabIndex !== -1) b.tabIndex = -1;
    });
  });
}

/**
 * 拖到日期＝改期（回饋乙 ☎3①）：格線裡每個本區間的格子都是外部落點（`data-drop-target={日期}`、`data-drop-type="date"`）。
 * 共用 DayCell 沒有開 data 屬性的口，這裡跟上面 useAddOutOfTabOrder 同法：每次 render 後補在 `.ns-daycell[data-day]` 上
 * （區間外的 `.is-out` 不收）。格內的票各格自己掛 useDragReorder（root＝格內清單；格子是它的祖先，所以算外部落點）。
 */
export function useDateDropTargets(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    ref.current?.querySelectorAll<HTMLElement>(".ns-daycell[data-day]").forEach((el) => {
      if (el.classList.contains("is-out")) {
        delete el.dataset.dropTarget;
        delete el.dataset.dropType;
        return;
      }
      if (el.dataset.dropTarget !== el.dataset.day) el.dataset.dropTarget = el.dataset.day;
      if (el.dataset.dropType !== "date") el.dataset.dropType = "date";
    });
  });
}

/** 月格截斷：前 3 筆（原型 ui-c3 的月格 100px 放得下三列；舊版 2 筆＋「＋N」） */
const MONTH_SHOWN = 3;

const cx = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(" ");

/** 這一列在格內要用哪一種筆調：済＞運休＞漏班（三者互斥，順序即優先權） */
function toneOf(e: ScheduleEntry): string | undefined {
  if (e.is_done) return "done";
  if (e.occurrence_status === "skipped") return "skipped";
  if (e.is_late) return "late";
  return undefined;
}

export function CalendarCell({
  day,
  inRange,
  isToday,
  isPast,
  entries,
  dues,
  nodes,
  routes,
  focusable,
  open,
  truncate,
  count,
  onOpen,
  onAdd,
  onTip,
  stationMarks,
  onStation,
  hiddenNodeIds,
}: CalendarCellProps) {
  // 三線格內記號（0-2 乙插槽）：直接取控制器 context；三線零登記＝undefined
  const cal = useCalendar();
  const marks = cal.marks[day];
  const pickedIds = useSelectionStore((s) => (s.scope === "schedule" ? s.ids : null));
  const pickedSet = useMemo(() => (pickedIds?.length ? new Set(pickedIds) : null), [pickedIds]);
  const visibleEntries = hiddenNodeIds && hiddenNodeIds.size > 0
    ? entries.filter((e) => !hiddenNodeIds.has(e.node_id))
    : entries;
  const shown = truncate ? visibleEntries.slice(0, MONTH_SHOWN) : visibleEntries;

  // 回饋乙 ☎3① ＋ v1.41 回饋 15：格內的票支援多選與整批跨格拖曳改期（含額外場次列 -slot:<planId> 獨立改期，附復原）。
  const [itemsEl, setItemsEl] = useState<HTMLDivElement | null>(null);
  useDragReorder({
    root: itemsEl,
    items: shown.map((e) => ({ id: scheduleEntryKey(e) })),
    slots: false,
    disabled: !inRange,
    dragIds: (dragKey) => {
      const parsed = parseScheduleDragKey(dragKey);
      const nid = parsed?.nodeId ?? dragKey;
      const sel = useSelectionStore.getState();
      if (sel.scope !== "schedule" || !sel.ids.includes(nid)) return [dragKey];
      const batch = sel.ids.filter((x) => {
        const n = nodes[x] ?? useNodeStore.getState().calendar.nodes[x];
        return !n || !parseRule(n.repeat_rule);
      });
      if (batch.length === 0) return [dragKey];
      return batch.map((x) => {
        if (x === nid) return dragKey;
        const localHit = shown.find((e) => e.node_id === x);
        return localHit ? scheduleEntryKey(localHit) : x;
      });
    },
    canDrag: (dragKey) => {
      const parsed = parseScheduleDragKey(dragKey);
      const nid = parsed?.nodeId ?? dragKey;
      const n = nodes[nid];
      if (!n) return "這一張不能拖";
      const entry = entries.find(
        (e) => e.node_id === nid && (e.slot_plan_id ?? null) === (parsed?.slotPlanId ?? null),
      );
      if (entry?.is_done) return "已蓋済的票不能改期——要改先取消済章";
      if (entry && !entry.slot_plan_id && parseRule(n.repeat_rule)) {
        if (entry.occurrence_status === "skipped") return "運休中的班不能改期——要改先取消運休";
        const occDue = useNodeStore.getState().currentOccurrences[nid]?.due_on ?? null;
        if (dayRowModel(entry, n, undefined, occDue, cal.today).isHistory) return HISTORY_MSG;
      }
      return true;
    },
    onRefuse: (_id, why) => useUiStore.getState().showToast({ message: why }, 3500),
    resolve: (dragKeys, place) => {
      if (place.kind !== "target" || place.type !== "date") return "拖到某一天的格子上，就改到那一天";
      if (place.target < cal.today) return "不能排到過去的日子";
      if (dragKeys.length === 1 && place.target === day) return "已經是這一天";
      if (
        dragKeys.length > 1 &&
        dragKeys.every((k) => {
          const p = parseScheduleDragKey(k);
          if (p) return p.date === place.target;
          return nodes[k]?.scheduled_on === place.target;
        })
      ) {
        return "已經是這一天";
      }
      return true;
    },
    onDrop: (dragKeys, place) => {
      if (place.kind !== "target" || place.type !== "date") return;
      if (dragKeys.length === 1) {
        const p0 = parseScheduleDragKey(dragKeys[0]);
        const nid0 = p0?.nodeId ?? dragKeys[0];
        if (!p0?.slotPlanId && parseRule(nodes[nid0]?.repeat_rule ?? null)) {
          void moveRunFlow(nid0, day, place.target);
          return;
        }
      }
      void dropScheduleDragItems(dragKeys, place.target, {
        singleLabel: `已改到 ${mdw(place.target)}`,
      });
    },
  });

  if (!inRange) return <DayCell date={day} out className="cal-cell" />;

  const total = count?.total ?? entries.length;
  const rest = visibleEntries.length - shown.length;
  const restNames =
    rest > 0
      ? visibleEntries
          .slice(MONTH_SHOWN)
          .map((e) => nodes[e.node_id]?.name ?? "")
          .filter(Boolean)
      : [];
  const moreTitle =
    restNames.length > 0
      ? `還有 ${rest} 張：${restNames.join("、")}（點擊開啟右側一日行路）`
      : `還有 ${rest} 張（點擊開啟右側一日行路）`;
  const dnum = Number(day.slice(8, 10));
  const label =
    `${Number(day.slice(5, 7))}月${dnum}日` +
    (isToday ? "（今天）" : "") +
    (total ? `，${total} 班` : "") +
    (dues.length ? `，締切 ${dues.length} 件` : "") +
    (stationMarks?.length ? `，預定到站：${stationMarks.map((m) => m.station.name).join("、")}` : "");

  return (
    <DayCell
      date={day}
      today={isToday}
      selected={open}
      className={cx("cal-cell", open && "is-day-open")}
      ariaLabel={label}
      tabIndex={focusable ? 0 : -1}
      onClick={(_d, anchor) => {
        if (wasMarqueeJustEnded()) return;
        onOpen(anchor);
      }}
      onAdd={isPast ? undefined : () => onAdd()}
      addLabel="在這天新增車票"
    >
      {stationMarks && stationMarks.length > 0 && (
        <span className="wa-cal-stns">
          {stationMarks.map(({ station, route }) => (
            <button
              key={station.id}
              type="button"
              className="wa-cal-stn"
              aria-haspopup="dialog"
              aria-label={`車站 ${station.name}（${route.name}）`}
              title={`${station.name}（${route.name}）`}
              onClick={(e) => onStation?.(station.id, e.currentTarget)}
            >
              <StationMark />
            </button>
          ))}
        </span>
      )}
      {(marks?.length || dues.length > 0) && (
        <span className="cal-corner" aria-hidden>
          {marks?.map((id) => <i key={id} className={`mark mark-${id}`} />)}
          {dues.length > 0 && (
            <span
              // 相鄰錯開：偶數日 -8.5°（原型 :1016-1018）
              className={cx("sime", dnum % 2 === 0 && "alt")}
              title={`締切 ${dues.length} 件`}
              onMouseEnter={(e) => onTip(e.currentTarget)}
              onMouseLeave={() => onTip(null)}
            >
              〆{dues.length > 1 && <span className="n">{dues.length}</span>}
            </span>
          )}
        </span>
      )}
      {shown.length > 0 && (
        <div
          ref={setItemsEl}
          className="items"
          aria-hidden
          onClick={(e) => {
            if (wasMarqueeJustEnded() || e.ctrlKey || e.metaKey || e.shiftKey) {
              e.stopPropagation();
              return;
            }
            e.currentTarget.closest(".ns-daycell")?.querySelector<HTMLButtonElement>(".ns-daycell-hit")?.click();
          }}
        >
          {shown.map((e) => {
            const node = nodes[e.node_id];
            const route = node?.route_id ? routes.find((r) => r.id === node.route_id) : undefined;
            const isFlex = Boolean(node && isFlexibleRangeTicket(node));
            const isPicked = Boolean(pickedSet?.has(e.node_id));
            const flexLabel =
              isFlex && node?.scheduled_on ? formatDateRangeBadge(node.scheduled_on, node.scheduled_end) : null;
              const entryKey = scheduleEntryKey(e);
              return (
              <div
                key={entryKey}
                className={cx("it", toneOf(e), isFlex && "is-flex", isPicked && "is-picked")}
                title={flexLabel ? `${node?.name ?? ""}（期間自由券 ${flexLabel}）` : node?.name}
                data-drag-id={entryKey}
                data-marquee-id={e.node_id}
                onMouseDown={(ev) => {
                  if (ev.button !== 0) return;
                  if (ev.ctrlKey || ev.metaKey || ev.shiftKey) {
                    ev.preventDefault();
                    ev.stopPropagation();
                    pickClick("schedule", e.node_id, cal.scheduleOrder, ev, useUiStore.getState().selectedId);
                  }
                }}
                onClick={(ev) => {
                  if (wasMarqueeJustEnded() || ev.ctrlKey || ev.metaKey || ev.shiftKey) {
                    ev.preventDefault();
                    ev.stopPropagation();
                  }
                }}
              >
                <i className="dot" style={{ background: route?.color ?? "var(--route-none)" }} />
                <span className="nm">{node?.name ?? ""}</span>
                {flexLabel && <span className="it-range">{flexLabel}</span>}
              </div>
            );
          })}
          {rest > 0 && (
            <div className="more" title={moreTitle}>
              ＋{rest} 張
            </div>
          )}
        </div>
      )}
    </DayCell>
  );
}
