/**
 * MobileSchedule——手機今日 tab 內的「行程表」子頁（主線車次①；D-主-2／5，契約 §4.4）。
 *
 * 版面（由上而下；根 `div.m-sch` 取代 .m-page 的位置、不加 .m-page）：
 *   WeekStrip                 週條（月份鈕＝開合月曆覆蓋層；點日＝requestScroll）
 *   .m-sch-main               ├ .m-sch-stream  唯一捲動容器（useStream 的 scrollRef；overflow-anchor:none）
 *                             └ MonthOverlay   月曆覆蓋層（absolute 蓋在串流上）
 *   MobileTicketSheet         ⋯ 開著時（兩子頁共用那一支）
 *
 * 串流長什麼樣由 `useStream`／`streamModel` 決定（唯一真相），這裡只把 sections 畫出來：
 *   day 段   ＝ 日期標題列（今天／未來可點＝在那天底下開草稿，D-主-8；過去不可點，P10）＋ MobileTicket × rows
 *              ＋（有 dues）「締切」小段：沒乘車日的票畫完整卡（可蓋済／⋯）、有乘車日的畫一行 .m-sch-due（點＝捲到乘車日；§0-1 第 14 條）
 *              ＋（draftDay＝這天）草稿列 ＋（今日且全交代）「今天的班次都到站了」；今日段上方另有「誤點 N 件」一列（P8）
 *              回饋甲（D-主-127、128）：日期標題列右端畫一顆看得見的「＋」（點整列照舊）；草稿列換成共用的手機建票列（DayQuickAdd，乘車日＝那一天）
 *   gap 段   ＝ 連續空白日一行（點＝攤開逐日／收起，D-主-7）；before／after 邊界行（P5）
 * 列的身分走日曆同一把尺 `dayRowModel`，卡的欄位由 `cardFromDayRow`／`cardFromDue` 摺好；動作走 `makeScheduleActions("mobile")`
 *   （守門與收據全在那裡；本檔不碰 repository、不自己判口徑）。
 *
 * 週條與月曆的點／〆從 `nodeStore.calendar`（串流視窗）自己算，不登記 calendarDayMarks（契約 §5.3）；
 *   停週／開月曆／翻月 ⇒ `ensureLoaded`（視窗補到那一週／月，點才畫得出來；不捲動）。
 * 票號：`nodeStore.serials` 在手機多半是空的 ⇒ serial 為 null、卡上不畫票號（§0-1 第 12 條，已接受）。
 *
 * **主線②（D-主-11、契約 §4.8）**：週條頂列「清單｜時段」（`scheduleUiStore.mobileLayout`，session 記憶）。
 *   時段＝`MobileTimeDays`（3 天一頁、從今天對齊、左右換頁）**疊在**串流上面（`.m-sch-tg` absolute 蓋住 `.m-sch-stream`）；
 *   串流不卸載、只 `visibility:hidden`＋`inert`——useStream 的捲動監聽、錨點、ResizeObserver 都綁在那個容器上，卸掉再掛回來
 *   會綁在死掉的節點上；藏著它也保住清單的捲動位置。（契約寫「取代」，這是等價且不拆 useStream 的做法。）
 *   時段排法下，週條的選中日／月份字／月曆的 focus 改吃「時段那一頁的第一天」（`tgPage`），不吃 store 的 focusDay——
 *   藏著的串流在資料刷新時仍會 spy 寫 focusDay，跟著它會讓週條跳週。週條點日、月曆點日、「今日」在時段排法下改走
 *   MobileTimeDays 的 goToDay／goToday；切回「清單」時，若在時段裡換過頁，才把串流瞬移到那一頁的第一天。
 *   卡上的時刻與赭色吃 `useMinuteTick()`（一頁一個節拍，傳進每張卡）。⋯ sheet 的時刻項接 scheduleActions 的三個動作。
 *
 * **磨光①（契約 §1.5、§9.5）**：⋯ sheet 與月曆覆蓋層各登記一層 sheet 返回層（返回＝同按 ×／收起）；
 *   ⋯ sheet 加改名…／記乘務記錄…／刪除（useMobileToday 的模組函式，同今日子頁）——串流不是手排清單，不出上移下移。
 *   草稿列是行內、不登記（返回先收鍵盤，再按就回今日段，草稿列跟著卸載）。
 *
 * **回饋乙（D-主-152／153；契約 §0 ☎2、☎3①④、§4）**：
 *   - 多選：長按原地放開＝選起來（scope "schedule"，存節點 id——定期券同一張在好幾天出現時一起標，批量動作本來就是對節點）；
 *     多選中點卡片＝加選／取消；選取列＝MobileSelectionBar。
 *   - 拖到另一天的日期標頭＝改期（標頭帶 `data-drop-target={日期}`、`data-drop-type="date"`；串流是推導順序，`slots:false`）；
 *     寫入＝batchSetDate（一則「已改期」＋復原）；只拖一張定期券＝只改這一班（⑥ D-主-295，moveRunFlow；來源那天就是那一班），多選維持不動定期券。
 *     拖不動的：已交代、唯讀班次、締切卡的定期券（講不出哪一班）——長按照樣選得起來。
 *     拖到過去的日子不收（單發票補記走 ⋯「日期…」）；收合的空白區間要先攤開才有那天的標頭。
 *   - 滑動手勢：右滑＝蓋済（同検印 actions.stamp）、左滑＝⋯ 第一格（明天／晚一天；定期券＝本班運休）。
 *   - 每天各有自己的清單容器（DragList）：共用元件把「清單自己裡面的落點」當縫不當外部落點，所以容器不能是整條串流。
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { isTaskKind, WEEKDAY_LABEL, type NodeRow } from "../../domain";
import {
  compareRangeDrawerRows,
  formatDateRangeBadge,
  hasDateSpan,
  isFlexibleRangeTicket,
  isMultiDayTicket,
} from "../../domain/dateRange";
import { effectiveEstimateMin } from "../../domain/scheduledTime";
import { dayCount, dayCountParts } from "../../domain/dayCount";
import { formatReportMoney } from "../../domain/report";
import { blockThresholdOf, fmtDur } from "../../domain/timetable";
import { toStatsSpan } from "../../domain/timetableStats";
import { REPEAT_RESCHEDULE_MSG, type DueEntry, type ScheduleEntry } from "../../data";
import { reportQueries } from "../../data/reportQueries";
import { ticketRepo } from "../../data/ticketRepository";
import { timetableRepo } from "../../data/timetableRepository";
import { useNodeStore } from "../../store/nodeStore";
import { isTicketAmountMasked, useTicketStore } from "../../store/ticketStore";
import { LONG_RUN_MAX_DEFAULT } from "../../store/timetableStore";
import { useUiStore } from "../../store/uiStore";
import { useWeekAimStore } from "../../store/weekAimStore";
import { addDays, dayWindow } from "../../lib/date";
import { dayEstimateMinutesWithMultiDay } from "../calendar/CalendarDayPanel";
import { dayRowModel, dropScheduleDragItems, mmdd, scheduleEntryKey } from "../calendar/DayRow";
import { formatEstHours } from "../calendar/multiDayRibbon";
import { addMonths, dateOf, monthEnd, monthStart, weekStart } from "../calendar/useCalendarController";
import { useStream } from "../schedule/useStream";
import { useScheduleUiStore, type MobileLayout } from "../schedule/scheduleUiStore";
import { mdw, type StreamDaySection, type StreamEdgeSection, type StreamGapSection } from "../schedule/streamModel";
import { cardFromDayRow, cardFromDue, type TicketCardModel } from "../schedule/ticketCard";
import { makeScheduleActions, type ScheduleTarget } from "../schedule/scheduleActions";
import { WeekStrip, type DayMark } from "../schedule/WeekStrip";
import { useMinuteTick } from "../schedule/useMinuteTick";
import { MobileTimeDays, pageStartOf, type MobileTimeDaysHandle } from "./MobileTimeDays";
import { MonthOverlay } from "../schedule/MonthOverlay";
import { PeriodJump } from "../common/periodJump/PeriodJump";
import { MobileTicket } from "./MobileTicket";
import { MobileTicketSheet } from "./MobileTicketSheet";
import { NodeCrumb } from "../common/NodeCrumb";
import { EntityTagPills } from "../common/TagPills";
import { moveNodeTo } from "../common/moveTo";
import { moveRunFlow, toggleStopoverFlow } from "../outline/nodeFlows";
import { useSubSwipe } from "./MobileSegmentedBar";
import { useBackLayer } from "./backStack";
import { logTicket, renameTicket } from "./useMobileToday";
import { confirmAndDeleteNode } from "../common/deleteNodeFlow";
import { useSelectionStore } from "../../store/selectionStore";
import { useDragReorder, type DropPlace, type Verdict } from "../common/dragReorder";
import { sheetDeferItems } from "../schedule/streamModel";
import { SETTLED_DEFER_MSG } from "./useMobileToday";
import { MobileSelectionBar } from "./MobileSelectionBar";
import { dismissSelectionOnBlankClick } from "../common/selection/desktopSelection";
import { isSelecting, pressSelect, tapSelect, usePressedSwipe, usePruneSelection, useScopeSelection, type SwipePair } from "./mobileSelect";
import { IconBack, IconChevron, IconPlus } from "../common/icons";
import { RouteRoundel } from "../common/RouteRoundel";
import { MobileQuickAdd, NO_DEST, type QuickDefaults, type QuickHere } from "../common/quickadd";
import { goDiaryDay, goTicketDay, goTimetableDay, isLineOpen } from "../report/reportJumps";
import "../schedule/schedule-mobile.css";
import "../calendar/calendarDayPanel.css";
import { MobileWeekAims } from "../weekAims/MobileWeekAims";
import { AimStamp, StationMark } from "../weekAims/parts";
import { useStationCard } from "../weekAims/StationCard";
import { useAimView } from "../weekAims/useWeekAims";
import { WeekAimsEditorHost } from "../weekAims/WeekAimsEditor";
import { aimNumeral, periodOfKey, periodRangeOf, stationDayMarks, weekOnOf, type AimPeriod, type StationDayMark } from "../../domain/weekAims";
import { useAimLanding } from "../search/aimLanding";
import { compareSiblings } from "../../domain/nodeOrder";
import { MobileAimsLine } from "../weekAims/MobileAimsLine";

/**
 * 行程表清單的拖曳／多選／滑動（回饋乙）：MobileSchedule 做一份穩定的物件（函式讀 ref 裡的最新狀態），每天的 DragList 吃它。
 * 列的拖曳 id＝卡片 key（`日期-節點`／`due-日期-節點`；同一張定期券在好幾天出現，key 才分得開）。
 */
interface SchedDrag {
  scrollRef: RefObject<HTMLDivElement | null>;
  canDrag(key: string): Verdict;
  dragIds(key: string): string[];
  resolve(keys: readonly string[], place: DropPlace): Verdict;
  onDrop(keys: readonly string[], place: DropPlace): void;
  onPressRelease(key: string): void;
  onRefuse(key: string, why: string): void;
  swipeFor(key: string): SwipePair;
}

/** 一張可以拖、可以滑的票卡清單（每天、締切各一張） */
function DragList({ keys, drag, label, children }: { keys: string[]; drag: SchedDrag; label: string; children: ReactNode }) {
  const [el, setEl] = useState<HTMLUListElement | null>(null);
  const swipe = usePressedSwipe(el, drag.swipeFor);
  useDragReorder({
    root: el,
    scrollRef: drag.scrollRef,
    items: keys.map((id) => ({ id })),
    slots: false,
    canDrag: drag.canDrag,
    onRefuse: drag.onRefuse,
    dragIds: drag.dragIds,
    resolve: drag.resolve,
    onDrop: drag.onDrop,
    onPressRelease: drag.onPressRelease,
    swipe,
  });
  return (
    <ul className="m-tk-list" aria-label={label} ref={setEl}>
      {children}
    </ul>
  );
}

/** ⋯ sheet 整個流程的返回層 id（本頁登記、MobileTicketSheet 的每張 MSheet 用同一個 id 合併） */
const SCHEDULE_SHEET_LAYER = "core.scheduleSheet";

/** ⋯ 開在哪一張（存座標不存快照：資料變了用最新的 calendar 切片重算卡；找不到＝票搬走了，sheet 自己關） */
interface SheetRef {
  kind: "entry" | "due";
  nodeId: string;
  date: string;
}

interface YearMonth {
  y: number;
  /** 0 起 */
  m: number;
}

const AIM_LANDS_ON: readonly AimPeriod[] = ["week", "month"];

interface MobileDayFootprint {
  recordedMs: number;
  diary: { id: string; text: string } | null;
  spentMinor: number;
}

const EMPTY_FOOTPRINTS: Readonly<Record<string, MobileDayFootprint>> = {};

function ymOf(day: string): YearMonth {
  return { y: Number(day.slice(0, 4)), m: Number(day.slice(5, 7)) - 1 };
}

function reducedMotion(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/** 印章動畫 .4s；0.8s 後清旗標（reduced-motion 不發 animationend，故一律用計時器兜底；useMobileToday 同款） */
const FRESH_MS = 800;
/** 月曆點日：等覆蓋層開始收起再捲，視線不會被兩個動作同時拉走（原型 :1620） */
const CAL_PICK_DELAY_MS = 120;
/** 草稿列 autoFocus 後等軟鍵盤再捲到中間（評審 S6） */
const DRAFT_REVEAL_MS = 250;

export function MobileSchedule() {
  const streamRef = useRef<HTMLDivElement | null>(null);
  const api = useStream({ shell: "mobile", scrollRef: streamRef });
  const { today, focusDay, sections, late, ensureLoaded, goTo, goToday, toggleRun, onScroll } = api;
  useSubSwipe(streamRef, "schedule");

  // 進頁起點＝今日段在頂端（D-主-6）：由 useStream 負責——初始捲動等 calendar 切片第一次涵蓋今天才做、字型晚到重排會擺回錨點
  // （修正席 2026-10-12：原本這裡的兩段繞法搬進 useStream，桌機 StreamView 冷開同病一起好）。
  // 誤點列畫在今日段 <section> 裡面，今日切片晚到只把段內標題往下推，今日段本身的頂端不動，不必另等。
  const calFrom = useNodeStore((s) => s.calendar.from);
  const calTo = useNodeStore((s) => s.calendar.to);

  const calendar = useNodeStore((s) => s.calendar);
  const routes = useNodeStore((s) => s.routes);
  const serials = useNodeStore((s) => s.serials);
  const currentOccurrences = useNodeStore((s) => s.currentOccurrences);
  const firstDow = useUiStore((s) => s.weekStart);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const draftDay = useScheduleUiStore((s) => s.draftDay);
  const layout = useScheduleUiStore((s) => s.mobileLayout);
  const now = useMinuteTick();

  /* ───────── 時段排法（主線②）與精練週檢視（v1.37 2A-3）：頁、切換、對齊串流 ───────── */
  const timeRef = useRef<MobileTimeDaysHandle | null>(null);
  /** 時段那一頁的第一天（從今天對齊）；切進時段時由串流的 focusDay 換算 */
  const [tgPage, setTgPage] = useState(() => pageStartOf(useScheduleUiStore.getState().focusDay ?? today, today));
  /** 精練週見開き目前看的錨點日 */
  const [weekAnchor, setWeekAnchor] = useState(() => useScheduleUiStore.getState().focusDay ?? today);
  const weekMovedRef = useRef(false);
  /** 在時段裡換過頁 ⇒ 切回清單時要把串流對齊過去 */
  const tgMovedRef = useRef(false);
  const isTime = layout === "time";
  const isWeek = layout === "week";
  const underStream = isTime || isWeek;
  /** 週條／月曆的「目前這天」：時段吃頁首、週見開き吃錨點日、清單吃 scroll-spy */
  const shownFocus = isTime ? tgPage : isWeek ? weekAnchor : focusDay;
  const activeWeekStart = useMemo(() => weekStart(weekAnchor, firstDow), [weekAnchor, firstDow]);

  // 週見開き切週時確保整週 7 天資料皆在切片內
  useEffect(() => {
    if (!isWeek) return;
    ensureLoaded(activeWeekStart, addDays(activeWeekStart, 6));
  }, [isWeek, activeWeekStart, ensureLoaded]);

  const actions = useMemo(() => makeScheduleActions("mobile"), []);
  const [freshKey, setFreshKey] = useState<string | null>(null);
  const [sheet, setSheet] = useState<SheetRef | null>(null);
  const [calOpen, setCalOpen] = useState(false);
  const [weekJumpAnchor, setWeekJumpAnchor] = useState<HTMLElement | null>(null);
  const [monthJumpAnchor, setMonthJumpAnchor] = useState<HTMLElement | null>(null);
  const [label, setLabel] = useState<YearMonth>(() => ymOf(today));

  // 跳到「還沒載進來」的日子（誤點列、週條、月曆都可能）：useStream.goTo 會先擴視窗、在空白區間裡攤開並捲過去，
  // 但那一天的資料隨後才到——sections 再換一次身分，錨點補償把畫面拉回原位、剛才的捲動等於沒發生（?mock=1 實測）。
  // 這裡記住目標，等 calendar 切片涵蓋它之後再 goTo 一次（第二次是對著真資料捲，不會再被補償吃掉）。
  // 目標早於 bounds.earliest 的先夾到 earliest（useStream 也是這樣落在 before 邊界行）。
  const pendingJumpRef = useRef<string | null>(null);
  const jump = useCallback(
    (raw: string, smooth = true) => {
      const b = api.bounds;
      const day = b && b.earliest !== null && raw < b.earliest ? b.earliest : raw;
      const cal = useNodeStore.getState().calendar;
      const loaded = cal.from !== null && cal.to !== null && day >= cal.from && day <= cal.to;
      pendingJumpRef.current = loaded ? null : day;
      goTo(day, { smooth });
    },
    [api.bounds, goTo],
  );
  useEffect(() => {
    const day = pendingJumpRef.current;
    if (!day || calFrom === null || calTo === null || day < calFrom || day > calTo) return;
    pendingJumpRef.current = null;
    goTo(day, { smooth: true });
  }, [calFrom, calTo, goTo]);

  const routeById = useMemo(() => new Map(routes.map((r) => [r.id, r] as const)), [routes]);
  const routeOf = useCallback(
    (node: NodeRow | undefined): NodeRow | undefined => (node?.route_id ? routeById.get(node.route_id) : undefined),
    [routeById],
  );

  /* ───────── 那天預定到站的車站（D-主-380）：月曆一枚 ◎，當日清單列出來、點了開車站小卡 ───────── */
  const allStations = useNodeStore((s) => s.stations);
  const stationMarks = useMemo(() => stationDayMarks([...allStations].sort(compareSiblings), routes), [allStations, routes]);
  const stationCard = useStationCard();

  /* ───────── 手機單日三線足跡摘要批次載入（v1.41 回饋 16 對等拉齊：零逐日 N+1 查詢風暴） ───────── */
  const marksTick = useUiStore((s) => s.calendarMarksTick);
  const amountMasked = useTicketStore(isTicketAmountMasked);
  const openTimetable = isLineOpen("timetable", "mobile");
  const openNotes = isLineOpen("notes", "mobile");
  const openTicket = isLineOpen("ticket", "mobile");
  const [footprintsByDay, setFootprintsByDay] = useState<Readonly<Record<string, MobileDayFootprint>>>(EMPTY_FOOTPRINTS);
  const [footprintDecimals, setFootprintDecimals] = useState(0);

  useEffect(() => {
    if (!calFrom || !calTo) return;
    let alive = true;
    if (openTicket && !useTicketStore.getState().ready) {
      void useTicketStore.getState().warm().catch(() => undefined);
    }

    const loadWindowFootprints = async () => {
      const startIso = dayWindow(calFrom, dayStartHour).start;
      const endWinMs = Date.parse(dayWindow(calTo, dayStartHour).end);
      const nowMs = Date.now();
      const endIso = new Date(Math.max(nowMs, endWinMs)).toISOString();
      const diaryTo = calTo <= today ? calTo : today;

      const [ttRes, diaryMap, tkRes] = await Promise.all([
        openTimetable
          ? Promise.all([timetableRepo.listBlocksSlim(startIso, endIso), timetableRepo.listCategories()]).catch(() => null)
          : Promise.resolve(null),
        openNotes && calFrom <= diaryTo
          ? reportQueries.diarySummariesIn(calFrom, diaryTo).catch(() => ({} as Record<string, { id: string; text: string }>))
          : Promise.resolve({} as Record<string, { id: string; text: string }>),
        openTicket
          ? Promise.all([ticketRepo.listEntries(calFrom, addDays(calTo, 1), null), ticketRepo.listCurrencies()]).catch(() => null)
          : Promise.resolve(null),
      ]);

      if (!alive) return;

      const out: Record<string, MobileDayFootprint> = {};
      const ensure = (d: string): MobileDayFootprint => {
        let cur = out[d];
        if (!cur) {
          cur = { recordedMs: 0, diary: null, spentMinor: 0 };
          out[d] = cur;
        }
        return cur;
      };

      if (ttRes) {
        const [blocks, cats] = ttRes;
        const catMap = new Map(cats.map((c) => [c.id, c] as const));
        const prepared = blocks.map((b) => {
          const span = toStatsSpan(b);
          const end =
            span.end !== null
              ? span.end
              : (() => {
                  const th = blockThresholdOf(false, span.estimateMin, catMap.get(span.categoryId) ?? null, LONG_RUN_MAX_DEFAULT, null);
                  return th ? Math.min(nowMs, span.start + th.min * 60_000) : nowMs;
                })();
          return { start: span.start, end };
        });
        if (prepared.length > 0) {
          for (let curDay = calFrom; curDay <= calTo; curDay = addDays(curDay, 1)) {
            const w = dayWindow(curDay, dayStartHour);
            const wStart = Date.parse(w.start);
            const wEnd = Date.parse(w.end);
            let sum = 0;
            for (const sp of prepared) {
              if (sp.end <= wStart || sp.start >= wEnd) continue;
              const lo = Math.max(sp.start, wStart);
              const hi = Math.min(sp.end, wEnd);
              if (hi > lo) sum += hi - lo;
            }
            if (sum > 0) ensure(curDay).recordedMs = sum;
          }
        }
      }

      for (const [d, summary] of Object.entries(diaryMap)) {
        ensure(d).diary = summary;
      }

      let decimals = 0;
      if (tkRes) {
        const [ents, curs] = tkRes;
        decimals = curs.find((c) => c.is_main === 1)?.decimals ?? 0;
        for (const e of ents) {
          if (e.deleted_at !== null || e.kind !== "expense") continue;
          if (e.occurred_on < calFrom || e.occurred_on > calTo) continue;
          ensure(e.occurred_on).spentMinor += e.main_minor + (e.fee_main_minor ?? 0);
        }
      }

      setFootprintsByDay(out);
      setFootprintDecimals(decimals);
    };

    void loadWindowFootprints();
    return () => {
      alive = false;
    };
  }, [calFrom, calTo, dayStartHour, today, openTimetable, openNotes, openTicket, marksTick]);

  /* ───────── 週條／月曆的點與〆（從串流視窗的切片算） ───────── */
  const marks = useMemo(() => {
    const m = new Map<string, DayMark>();
    const at = (d: string) => {
      let mk = m.get(d);
      if (!mk) {
        mk = { dots: [], due: false };
        m.set(d, mk);
      }
      return mk;
    };
    for (const e of calendar.entries) {
      const mk = at(e.date);
      if (mk.dots.length >= 3) continue;
      const route = routeOf(calendar.nodes[e.node_id]);
      mk.dots.push({ color: route?.color ?? "var(--route-none)", done: e.is_done || e.occurrence_status === "skipped" });
    }
    for (const d of calendar.dues) at(d.date).due = true;
    for (const [day, list] of stationMarks) at(day).stations = list.map((x) => x.station.name);
    return m;
  }, [calendar.entries, calendar.dues, calendar.nodes, routeOf, stationMarks]);

  /* ───────── 月份字：月曆關著跟串流（focusDay）走、停到別週時用那週；開著跟月曆走 ───────── */
  useEffect(() => {
    if (!calOpen) setLabel(ymOf(shownFocus));
  }, [shownFocus, calOpen]);

  const onWeekSettle = useCallback(
    (first: string) => {
      const last = addDays(first, 6);
      if (isWeek) {
        if (weekAnchor < first || weekAnchor > last) {
          weekMovedRef.current = true;
          setWeekAnchor(first);
        }
        if (!calOpen) setLabel(ymOf(addDays(first, 3)));
        ensureLoaded(first, last);
        return;
      }
      const focus = isTime ? tgPage : (useScheduleUiStore.getState().focusDay ?? today);
      if (!calOpen && (focus < first || focus > last)) setLabel(ymOf(addDays(first, 3)));
      ensureLoaded(first, last);
    },
    [calOpen, ensureLoaded, today, isTime, isWeek, tgPage, weekAnchor],
  );

  const showMonth = useCallback(
    (ym: YearMonth) => {
      setLabel(ym);
      const first = `${ym.y}-${String(ym.m + 1).padStart(2, "0")}-01`;
      ensureLoaded(monthStart(first), monthEnd(first));
    },
    [ensureLoaded],
  );
  const openCal = useCallback(() => {
    setCalOpen(true);
    showMonth(ymOf(isTime ? tgPage : (useScheduleUiStore.getState().focusDay ?? today)));
  }, [showMonth, today, isTime, tgPage]);
  const closeCal = useCallback(() => {
    setCalOpen(false);
    setLabel(ymOf(isTime ? tgPage : (useScheduleUiStore.getState().focusDay ?? today)));
  }, [today, isTime, tgPage]);
  const toggleCal = useCallback(() => (calOpen ? closeCal() : openCal()), [calOpen, closeCal, openCal]);
  // 完整搜尋點了一句方針（辛 D-主-382）：月方針＝打開月曆翻到那個月，那一行看那個月；週方針＝月曆收起來，那一行才是週（搜尋疊在這頁上，月曆可能開著）
  useAimLanding(AIM_LANDS_ON, (key) => {
    if (periodOfKey(key) === "month") {
      setCalOpen(true);
      showMonth(ymOf(periodRangeOf(key).from));
    } else if (calOpen) closeCal();
  });
  const shiftMonth = useCallback(
    (n: number) => {
      const first = `${label.y}-${String(label.m + 1).padStart(2, "0")}-01`;
      showMonth(ymOf(addMonths(first, n)));
    },
    [label, showMonth],
  );
  /** 跳到某天：清單＝串流 goTo；週見開き＝對齊該日所在週；時段＝捲到含那天的頁 */
  const goDay = useCallback(
    (day: string) => {
      const curLayout = useScheduleUiStore.getState().mobileLayout;
      if (curLayout === "time") {
        // 時段排法也夾到資料下界（同 jump）：週條往回捲很遠時不落在沒有資料的空白頁，兩種排法落點一致
        const b = api.bounds;
        tgMovedRef.current = true;
        timeRef.current?.goToDay(b && b.earliest !== null && day < b.earliest ? b.earliest : day);
      } else if (curLayout === "week") {
        weekMovedRef.current = true;
        setWeekAnchor(day);
        const ws = weekStart(day, firstDow);
        ensureLoaded(ws, addDays(ws, 6));
      } else jump(day);
    },
    [jump, api.bounds, firstDow, ensureLoaded],
  );
  const pickFromCal = useCallback(
    (day: string) => {
      closeCal();
      window.setTimeout(() => goDay(day), CAL_PICK_DELAY_MS);
    },
    [closeCal, goDay],
  );
  const onToday = useCallback(() => {
    if (calOpen) closeCal();
    const curLayout = useScheduleUiStore.getState().mobileLayout;
    if (curLayout === "time") {
      tgMovedRef.current = true;
      timeRef.current?.goToday();
    } else if (curLayout === "week") {
      weekMovedRef.current = true;
      setWeekAnchor(today);
    } else goToday();
  }, [calOpen, closeCal, goToday, today]);

  /** 切回清單時要把串流對齊到的那一天（null＝不動） */
  const streamAlignRef = useRef<string | null>(null);
  const onLayout = useCallback(
    (v: MobileLayout) => {
      const ui = useScheduleUiStore.getState();
      if (v === ui.mobileLayout) return;
      if (v === "time") {
        // 進時段：落在含串流目前那天的頁（從今天對齊）
        tgMovedRef.current = false;
        setTgPage(pageStartOf(ui.focusDay ?? today, today));
      } else if (v === "week") {
        if (calOpen) setCalOpen(false);
        weekMovedRef.current = false;
        const base = ui.mobileLayout === "time" ? tgPage : (ui.focusDay ?? today);
        setWeekAnchor(base);
      } else if (ui.mobileLayout === "time" && tgMovedRef.current) {
        // 回清單：在時段裡換過頁才把串流對齊過去（沒動就留在原本的位置）；等串流露出來（下面的 effect）再捲
        streamAlignRef.current = tgPage;
      } else if (ui.mobileLayout === "week" && weekMovedRef.current) {
        streamAlignRef.current = weekAnchor;
      }
      ui.setMobileLayout(v);
    },
    [today, tgPage, weekAnchor],
  );
  /** 從手機精練週見開き點任一天：切回串流並定位到那一天 */
  const openDayFromWeek = useCallback((day: string) => {
    streamAlignRef.current = day;
    useScheduleUiStore.getState().setMobileLayout("stream");
  }, []);
  useEffect(() => {
    if (layout !== "stream" || !streamAlignRef.current) return;
    const day = streamAlignRef.current;
    streamAlignRef.current = null;
    jump(day, false);
  }, [layout, jump]);
  // ⑨ 提醒點開「這天有好幾個締切」：頁面可能剛掛上，從 store 收
  const dayReq = useScheduleUiStore((st) => st.dayReq);
  useEffect(() => {
    if (!dayReq) return;
    useScheduleUiStore.getState().requestDay(null);
    jump(dayReq, false);
  }, [dayReq, jump]);
  /** 時段畫布籤帶的「＋N」：切回清單並把串流對齊到那一天（未定時的票只有清單看得全） */
  const onTgMore = useCallback((day: string) => {
    streamAlignRef.current = day;
    useScheduleUiStore.getState().setMobileLayout("stream");
  }, []);
  const onTgPage = useCallback((first: string) => {
    tgMovedRef.current = true;
    setTgPage(first);
    useScheduleUiStore.getState().setFocusDay(first);
  }, []);
  const tgVisible = useMemo(() => [tgPage, addDays(tgPage, 1), addDays(tgPage, 2)], [tgPage]);

  /* ───────── 卡的動作（守門在 scheduleActions） ───────── */
  const stamp = useCallback(
    (target: ScheduleTarget, card: TicketCardModel) => {
      if (!actions.stamp(target)) return;
      setFreshKey(card.key);
      window.setTimeout(() => setFreshKey((cur) => (cur === card.key ? null : cur)), FRESH_MS);
    },
    [actions],
  );
  const openSheet = useCallback((ref: SheetRef) => setSheet(ref), []);
  const pickBlock = useCallback(
    (date: string, nodeId: string) => {
      // 定期券的歷史班次唯讀（§6.1 #11）：不開 ⋯ sheet（單發票那組推遲／幾點…對它不成立），吐一句 toast 就好
      const { calendar: cal, currentOccurrences: occ } = useNodeStore.getState();
      const node = cal.nodes[nodeId];
      const entry = cal.entries.find((e) => e.date === date && e.node_id === nodeId);
      if (node && entry) {
        const row = dayRowModel(entry, node, routeOf(node), occ[nodeId]?.due_on ?? null, today);
        if (row.isHistory) {
          const hint = cardFromDayRow(row, null, today).stampHint ?? "過去的班次不能改";
          useUiStore.getState().showToast({ message: hint }, 3000);
          return;
        }
      }
      setSheet({ kind: "entry", nodeId, date });
    },
    [routeOf, today],
  );
  const closeSheet = useCallback(() => setSheet(null), []);

  // sheet 指的那張票，用最新切片重算（票搬走／改期後找不到 ⇒ 關）
  const sheetView = useMemo(() => {
    if (!sheet) return null;
    const node = calendar.nodes[sheet.nodeId];
    if (!node) return null;
    const serial = serials[sheet.nodeId] ?? null;
    if (sheet.kind === "due") {
      return { card: cardFromDue(node, sheet.date, serial, today), target: { kind: "due", node } as ScheduleTarget };
    }
    const entry = calendar.entries.find((e) => e.date === sheet.date && e.node_id === sheet.nodeId);
    if (!entry) return null;
    const row = dayRowModel(entry, node, routeOf(node), currentOccurrences[sheet.nodeId]?.due_on ?? null, today);
    return { card: cardFromDayRow(row, serial, today), target: { kind: "entry", row } as ScheduleTarget };
  }, [sheet, calendar, serials, currentOccurrences, routeOf, today]);
  useEffect(() => {
    if (sheet && !sheetView) setSheet(null);
  }, [sheet, sheetView]);

  /* ───────── 回饋乙：多選、拖到日期、滑動手勢 ───────── */
  /** 畫面上每張卡的 key → 節點與日期（日期段的班次＋締切段沒乘車日的完整卡）；順序＝畫面順序 */
  const keyIndex = useMemo(() => {
    const m = new Map<string, { nodeId: string; date: string; kind: "entry" | "due"; slotPlanId: string | null }>();
    for (const sec of sections) {
      if (sec.kind !== "day") continue;
      for (const r of sec.rows) {
        m.set(scheduleEntryKey(r.entry), {
          nodeId: r.entry.node_id,
          date: sec.date,
          kind: "entry",
          slotPlanId: r.entry.slot_plan_id ?? null,
        });
      }
      for (const d of sec.dues) {
        if (calendar.nodes[d.node_id]?.scheduled_on === null) {
          m.set(`due-${sec.date}-${d.node_id}`, { nodeId: d.node_id, date: sec.date, kind: "due", slotPlanId: null });
        }
      }
    }
    return m;
  }, [sections, calendar.nodes]);
  const nodeOrder = useMemo(() => [...new Set([...keyIndex.values()].map((v) => v.nodeId))], [keyIndex]);
  const picked = useScopeSelection("schedule");
  usePruneSelection("schedule", nodeOrder);
  const live = useRef({ keyIndex, nodeOrder, today, stamp, actions, routeOf });
  live.current = { keyIndex, nodeOrder, today, stamp, actions, routeOf };

  const drag = useMemo<SchedDrag>(() => {
    /** key → 用最新切片重算的卡與動作目標（同 sheetView 的算法） */
    const viewOf = (key: string): { card: TicketCardModel; target: ScheduleTarget } | null => {
      const L = live.current;
      const at = L.keyIndex.get(key);
      if (!at) return null;
      const { calendar: cal, serials: ser, currentOccurrences: occ } = useNodeStore.getState();
      const node = cal.nodes[at.nodeId];
      if (!node) return null;
      if (at.kind === "due") return { card: cardFromDue(node, at.date, ser[at.nodeId] ?? null, L.today), target: { kind: "due", node } };
      const entry = cal.entries.find(
        (e) => e.date === at.date && e.node_id === at.nodeId && (e.slot_plan_id ?? null) === at.slotPlanId,
      );
      if (!entry) return null;
      const row = dayRowModel(entry, node, L.routeOf(node), occ[at.nodeId]?.due_on ?? null, L.today);
      return { card: cardFromDayRow(row, ser[at.nodeId] ?? null, L.today), target: { kind: "entry", row } };
    };
    return {
      scrollRef: streamRef,
      canDrag: (key) => {
        const v = viewOf(key);
        if (!v) return "找不到這張票";
        if (v.card.readOnly) return v.card.stampHint ?? "過去的班次不能改";
        if (v.card.done || v.card.suspended) return SETTLED_DEFER_MSG;
        // 班次列的來源那天就是那一班；締切卡講的是締切日，不是某一班
        if (v.card.isRepeat && v.target.kind === "due") return REPEAT_RESCHEDULE_MSG;
        return true;
      },
      // 選中的那張被拖＝選到的每一張（同一個節點只取畫面上第一張卡）
      dragIds: (key) => {
        const L = live.current;
        const at = L.keyIndex.get(key);
        if (!at || !isSelecting("schedule")) return [key];
        const sel = new Set(useSelectionStore.getState().ids);
        if (!sel.has(at.nodeId)) return [key];
        const seen = new Set<string>([at.nodeId]);
        const out = [key];
        for (const [k, v] of L.keyIndex) {
          if (!sel.has(v.nodeId) || seen.has(v.nodeId)) continue;
          seen.add(v.nodeId);
          out.push(k);
        }
        return out;
      },
      resolve: (keys, place) => {
        if (place.kind !== "target" || place.type !== "date") return "拖到日期標頭上＝改到那天";
        if (place.target < live.current.today) {
          return keys.length === 1 && viewOf(keys[0])?.card.isRepeat ? "只能改到今天以後" : "過去的日子要用 ⋯「日期…」補記";
        }
        if (keys.every((k) => live.current.keyIndex.get(k)?.date === place.target)) return "已經排在這一天";
        return true;
      },
      onDrop: (keys, place) => {
        if (place.kind !== "target" || place.type !== "date") return;
        const at = keys.length === 1 ? live.current.keyIndex.get(keys[0]) : undefined;
        if (at && !at.slotPlanId && viewOf(keys[0])?.card.isRepeat) {
          void moveRunFlow(at.nodeId, at.date, place.target);
          return;
        }
        const normalized = keys.map((k) => {
          const info = live.current.keyIndex.get(k);
          if (info?.kind === "due") return info.nodeId;
          return k;
        });
        void dropScheduleDragItems(normalized, place.target);
      },
      onPressRelease: (key) => {
        const at = live.current.keyIndex.get(key);
        if (at) pressSelect("schedule", at.nodeId, live.current.nodeOrder);
      },
      onRefuse: (_key, why) => useUiStore.getState().showToast({ message: why }, 3600),
      swipeFor: (key) => {
        if (isSelecting("schedule")) return {};
        const v = viewOf(key);
        if (!v) return {};
        const { card, target } = v;
        if (card.readOnly || card.done || card.suspended) return {};
        const L = live.current;
        const out: SwipePair = {};
        if (card.stampable) out.right = { label: "蓋済", tone: "seal", run: () => L.stamp(target, card) };
        if (card.isRepeat) {
          // ⋯ 定期券那一格「本班運休」只給班次列（締切段的定期券卡沒有那一班）
          if (target.kind === "entry") out.left = { label: "運休", tone: "ink", run: () => L.actions.suspend(target.row) };
        } else {
          const { first } = sheetDeferItems(card.railDate, card.scheduledOn, L.today);
          out.left = { label: first.label === "往後推一天" ? "晚一天" : "明天", tone: "ink", run: () => L.actions.defer(target, first.day) };
        }
        return out;
      },
    };
  }, []);
  const onPick = useCallback((nodeId: string) => {
    tapSelect("schedule", nodeId, live.current.nodeOrder);
  }, []);

  // 返回層（磨光① §1.5）：⋯ sheet（含子面板）＝返回同按 ×；月曆覆蓋層＝返回同收起。行程表段本身的子頁層登記在 MobileToday
  // UI 丙-3 F3：⋯ sheet 換成 MSheet 後它也會自己登記——同一個 id 傳進去（backId），refcount 合併成一層、返回鍵按一次就關
  useBackLayer(SCHEDULE_SHEET_LAYER, sheetView !== null, closeSheet);
  useBackLayer("core.scheduleCal", calOpen, closeCal);

  // 回饋甲：建票走共用建票列（DayQuickAdd → MobileQuickAdd → useQuickAdd 一筆寫完）
  const closeDraft = useCallback(() => useScheduleUiStore.getState().setDraftDay(null), []);

  // sheet 放在 .m-sch **之外**（Fragment 的第二個子節點＝根 flex column 的直接子節點）：.m-sch 是 z-index:1 的疊放脈絡，
  // fixed 的 sheet 暗幕（z 45；UI 丙-3 起是 MSheet、本來就 portal 到 body）困在裡面會被 tab bar（z 3）蓋住——今日子頁的 sheet 本來就是 .m-page 的兄弟，這裡同款。
  return (
    <>
    <div className="m-sch">
      <WeekStrip
        today={today}
        focusDay={shownFocus}
        firstDow={firstDow}
        marks={marks}
        label={label}
        calOpen={calOpen}
        onToggleCal={toggleCal}
        onShiftMonth={shiftMonth}
        onPickDay={goDay}
        onToday={onToday}
        onWeekSettle={onWeekSettle}
        layout={layout}
        onLayout={onLayout}
        visibleDays={isTime ? tgVisible : null}
        onOpenWeekJump={(el) => setWeekJumpAnchor(el)}
        weekJumpOpen={weekJumpAnchor !== null}
        onOpenMonthJump={(el) => setMonthJumpAnchor(el)}
        monthJumpOpen={monthJumpAnchor !== null}
      />
      {/* 方針（戊 D-主-262；辛 §7）：串流看週條那一週；展開月曆看月曆翻到的那個月；週見開き已內嵌於第 8 卡，不重複顯示 */}
      {calOpen ? (
        <MobileAimsLine aimKey={`M${label.y}-${String(label.m + 1).padStart(2, "0")}`} />
      ) : !isWeek ? (
        <MobileWeekAims day={shownFocus ?? today} />
      ) : null}
      <div className="m-sch-main">
        <div
          className={"m-sch-stream" + (underStream ? " is-under" : "")}
          ref={streamRef}
          onScroll={onScroll}
          onClick={dismissSelectionOnBlankClick}
          tabIndex={-1}
          aria-label="行程表列表"
          aria-hidden={underStream || undefined}
          inert={underStream || undefined}
        >
          {sections.map((sec) => {
            if (sec.kind === "edge" && sec.side === "before") {
              return (
                <div key={sec.key} className="m-sch-edge sec is-past" data-sec-key={sec.key}>
                  <h3>
                    <span className="dt">{mdw(sec.to)} 以前</span>
                  </h3>
                  <span className="rule" />
                  <span className="note">— 無班次</span>
                </div>
              );
            }
            if (sec.kind !== "day") {
              return <RunHead key={sec.key} section={sec} today={today} onToggle={toggleRun} />;
            }
            return (
              <DaySection
                key={sec.key}
                section={sec}
                today={today}
                nodes={calendar.nodes}
                serials={serials}
                currentOccurrences={currentOccurrences}
                routeOf={routeOf}
                freshKey={freshKey}
                now={now}
                draft={draftDay === sec.date}
                lateCount={sec.rel === "today" ? late.count : 0}
                lateEarliest={late.earliest}
                onStamp={stamp}
                onMore={openSheet}
                onGoTo={jump}
                drag={drag}
                picked={picked}
                onPick={onPick}
                onCloseDraft={closeDraft}
                isProgramScrolling={api.isProgramScrolling}
                stationsOfDay={stationMarks.get(sec.date)}
                onOpenStation={stationCard.open}
                footprint={footprintsByDay[sec.date]}
                footprintDecimals={footprintDecimals}
                amountMasked={amountMasked}
                openTimetable={openTimetable}
                openNotes={openNotes}
                openTicket={openTicket}
              />
            );
          })}
          <div className="m-sch-foot" aria-hidden>
            ・・・
          </div>
        </div>
        {isWeek && (
          <MobileWeekSpread
            weekStart={activeWeekStart}
            today={today}
            firstDow={firstDow}
            entries={calendar.entries}
            dues={calendar.dues}
            nodes={calendar.nodes}
            routeById={routeById}
            onShiftWeek={(delta) => {
              weekMovedRef.current = true;
              setWeekAnchor((cur) => addDays(cur, delta * 7));
            }}
            onOpenWeekJump={(el) => setWeekJumpAnchor(el)}
            weekJumpOpen={weekJumpAnchor !== null}
            onOpenDay={openDayFromWeek}
            onOpenTicket={openSheet}
          />
        )}
        {isTime && (
          <MobileTimeDays
            handleRef={timeRef}
            today={today}
            dayStartHour={dayStartHour}
            now={now}
            entries={calendar.entries}
            dues={calendar.dues}
            nodes={calendar.nodes}
            routes={routes}
            initialDay={tgPage}
            selectedKey={sheet && sheet.kind === "entry" ? `${sheet.date}-${sheet.nodeId}` : null}
            ensureLoaded={ensureLoaded}
            onPage={onTgPage}
            onPick={pickBlock}
            onMore={onTgMore}
          />
        )}
        <MonthOverlay
          open={calOpen}
          year={label.y}
          month={label.m}
          today={today}
          focusDay={shownFocus}
          firstDow={firstDow}
          marks={marks}
          onPick={pickFromCal}
          onClose={closeCal}
        />
      </div>
    </div>

      {stationCard.node}

      {monthJumpAnchor !== null && (
        <PeriodJump
          unit="month"
          anchor={monthJumpAnchor}
          value={`${label.y}-${String(label.m + 1).padStart(2, "0")}`}
          currentMonth={today.slice(0, 7)}
          today={today}
          onPickMonth={(ym) => {
            showMonth(ymOf(`${ym}-01`));
          }}
          onToday={() => {
            showMonth(ymOf(today));
          }}
          onClose={() => setMonthJumpAnchor(null)}
          shell="mobile"
          backId="core.scheduleMonthJump"
        />
      )}

      {weekJumpAnchor !== null && (
        <PeriodJump
          unit="week"
          anchor={weekJumpAnchor}
          value={activeWeekStart}
          today={today}
          weekStart={firstDow}
          minDate="1970-01-01"
          maxDate="2100-12-31"
          onPickWeek={(wk) => {
            weekMovedRef.current = true;
            setWeekAnchor(wk);
            ensureLoaded(wk, addDays(wk, 6));
          }}
          onToday={onToday}
          onClose={() => setWeekJumpAnchor(null)}
          shell="mobile"
          backId="core.scheduleWeekJump"
        />
      )}

      {sheetView && (
        <MobileTicketSheet
          card={sheetView.card}
          today={today}
          onDefer={(d) => actions.defer(sheetView.target, d)}
          onDeferRange={(s, e) => actions.deferRange(sheetView.target, s, e)}
          onSkip={() => {
            if (sheetView.target.kind === "entry") actions.suspend(sheetView.target.row);
          }}
          onSetTime={(t, est) => actions.setTime(sheetView.card.nodeId, t, est)}
          onSetRunTime={(t) => {
            if (sheetView.card.railDate) actions.setRunTime(sheetView.card.nodeId, sheetView.card.railDate, t);
          }}
          onClearRunTime={() => {
            if (sheetView.card.railDate) actions.clearRunTime(sheetView.card.nodeId, sheetView.card.railDate);
          }}
          // 磨光① 加工單：改名／記乘務記錄／刪除同今日子頁；串流不是手排清單，不給上移下移
          onRename={(name) => renameTicket(sheetView.card.nodeId, name, sheetView.card.name)}
          onLog={(body) => logTicket(sheetView.card.nodeId, body)}
          onMove={(dest) => void moveNodeTo(sheetView.card.nodeId, dest)}
          onDelete={() => void confirmAndDeleteNode(sheetView.card.nodeId)}
          backId={SCHEDULE_SHEET_LAYER}
          onClose={closeSheet}
        />
      )}
      {/* 選取列（回饋乙）：殼根節點的直接子節點、tab bar 之上 */}
      <MobileSelectionBar scope="schedule" />
    </>
  );
}

/* ═══════════════════════════════════════════════════════
 * 區間列／「以後」邊界（一行按鈕：點了攤開逐日、再點收起）
 * ═══════════════════════════════════════════════════════ */

const RunHead = memo(function RunHead({
  section,
  today,
  onToggle,
}: {
  section: StreamGapSection | StreamEdgeSection;
  today: string;
  onToggle(section: StreamGapSection | StreamEdgeSection): void;
}) {
  const isAfter = section.kind === "edge";
  const label = isAfter ? `${mdw(section.from)} 以後` : `${mdw(section.from)} – ${mdw(section.to)}`;
  const past = section.kind === "gap" ? section.past : section.to < today;
  const note = section.open ? "收起" : isAfter ? "— 還沒有班次" : "— 無班次";
  return (
    <section className={"m-sch-run" + (section.open ? " is-open" : "") + (isAfter ? " is-edge" : "")} data-sec-key={section.key}>
      <button
        type="button"
        className={"sec m-sch-run-head" + (past ? " is-past" : "")}
        aria-expanded={section.open}
        aria-label={`${label}${isAfter ? "尚無班次" : "無班次"}，${section.open ? "收起" : "逐日攤開"}`}
        onClick={() => onToggle(section)}
      >
        <h3>
          <span className="dt">{label}</span>
        </h3>
        <span className="rule" />
        <span className="note">
          {note}
          <span className="caret" aria-hidden>
            ▸
          </span>
        </span>
      </button>
    </section>
  );
});

/* ═══════════════════════════════════════════════════════
 * 一天的段落
 * ═══════════════════════════════════════════════════════ */

interface DaySectionProps {
  section: StreamDaySection;
  today: string;
  nodes: Record<string, NodeRow>;
  serials: Record<string, string>;
  currentOccurrences: Record<string, { due_on: string }>;
  routeOf(node: NodeRow | undefined): NodeRow | undefined;
  freshKey: string | null;
  /** useMinuteTick() 的現在（卡上時刻轉赭） */
  now: number;
  /** 草稿列開在這天 */
  draft: boolean;
  /** 只有今日段非 0：誤點列（P8） */
  lateCount: number;
  lateEarliest: string | null;
  onStamp(target: ScheduleTarget, card: TicketCardModel): void;
  onMore(ref: SheetRef): void;
  onGoTo(day: string): void;
  /** 回饋乙：拖曳／滑動（穩定物件）、這一頁選到的節點、多選中點卡片 */
  drag: SchedDrag;
  picked: string[];
  onPick(nodeId: string): void;
  onCloseDraft(): void;
  isProgramScrolling(): boolean;
  /** 那天預定到站的車站（D-主-380）：清單最上面列出來，點了開車站小卡 */
  stationsOfDay: readonly StationDayMark<NodeRow, NodeRow>[] | undefined;
  onOpenStation(stationId: string): void;
  footprint: MobileDayFootprint | undefined;
  footprintDecimals: number;
  amountMasked: boolean;
  openTimetable: boolean;
  openNotes: boolean;
  openTicket: boolean;
}

/** 日期標題（今日／明日帶 .rel；其餘只有 .dt） */
function dayLabel(section: StreamDaySection) {
  const dt = <span className="dt">{mdw(section.date)}</span>;
  if (section.rel === "today")
    return (
      <>
        <span className="rel">今日</span>
        {dt}
      </>
    );
  if (section.rel === "tomorrow")
    return (
      <>
        <span className="rel">明日</span>
        {dt}
      </>
    );
  return dt;
}

const DaySection = memo(function DaySection({
  section,
  today,
  nodes,
  serials,
  currentOccurrences,
  routeOf,
  freshKey,
  now,
  draft,
  lateCount,
  lateEarliest,
  onStamp,
  onMore,
  onGoTo,
  drag,
  picked,
  onPick,
  onCloseDraft,
  isProgramScrolling,
  stationsOfDay,
  onOpenStation,
  footprint,
  footprintDecimals,
  amountMasked,
  openTimetable,
  openNotes,
  openTicket,
}: DaySectionProps) {
  const selecting = picked.length > 0;
  const { date, rows, dues, past, empty, inRun } = section;
  const isToday = section.rel === "today";

  // 列的身分＝日曆同一把尺（dayRowModel）；卡的欄位由 cardFromDayRow 摺好
  const models = useMemo(
    () =>
      rows.map((r) => {
        const node = nodes[r.entry.node_id];
        const route = routeOf(node);
        const row = dayRowModel(r.entry, node, route, currentOccurrences[r.entry.node_id]?.due_on ?? null, today);
        return { row, route, card: cardFromDayRow(row, serials[r.entry.node_id] ?? null, today) };
      }),
    [rows, nodes, routeOf, currentOccurrences, serials, today],
  );
  // 締切層：沒乘車日的票畫完整卡；有乘車日的畫一行（點＝捲到乘車日）
  const dueItems = useMemo(
    () =>
      dues
        .map((d: DueEntry) => {
          const node = nodes[d.node_id];
          if (!node) return null;
          return node.scheduled_on === null
            ? { kind: "card" as const, node, route: routeOf(node), card: cardFromDue(node, d.date, serials[d.node_id] ?? null, today) }
            : { kind: "line" as const, node, route: routeOf(node), when: node.scheduled_on };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null),
    [dues, nodes, routeOf, serials, today],
  );

  // 標題右側的 note（契約 §4.3）：済＋運休算交代；只數 rows（班次），不數 dues
  // 磨光⑤ N11／v1.36 D-1.36-6：済才算完成、済＋運休＋途中下車算結清
  const count = dayCount(
    rows.map((r) => ({
      done: r.entry.is_done,
      settled:
        r.entry.is_done ||
        r.entry.occurrence_status === "skipped" ||
        nodes[r.entry.node_id]?.status === "paused",
    })),
  );
  const { total, left } = count;
  const countParts = dayCountParts(count);
  const estMin = useMemo(
    () => dayEstimateMinutesWithMultiDay(rows.map((r) => r.entry), nodes),
    [rows, nodes],
  );
  const estLabel = formatEstHours(estMin);

  const unsettledNodeIds = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const { row } of models) {
      const n = row.node;
      if (!n || row.isHistory || row.done || row.skipped || n.status === "paused") continue;
      if (!seen.has(n.id)) {
        seen.add(n.id);
        out.push(n.id);
      }
    }
    return out;
  }, [models]);

  const allDayOpenPicked =
    unsettledNodeIds.length >= 2 && unsettledNodeIds.every((id) => picked.includes(id));

  const togglePickAllUnsettled = () => {
    if (unsettledNodeIds.length < 2) return;
    const sel = useSelectionStore.getState();
    const cur = sel.scope === "schedule" ? sel.ids : [];
    if (allDayOpenPicked) {
      const drop = new Set(unsettledNodeIds);
      const next = cur.filter((id) => !drop.has(id));
      if (next.length === 0) sel.clear();
      else sel.set("schedule", next);
    } else {
      sel.set("schedule", [...new Set([...cur, ...unsettledNodeIds])]);
    }
  };

  let baseNote: ReactNode;
  if (empty || (isToday && total === 0)) baseNote = "— 無班次";
  else if (isToday && countParts)
    baseNote = (
      <>
        完成 <b>{countParts.done}</b>/<b>{countParts.total}</b>
        <span className="left">・{countParts.tail}</span>
      </>
    );
  else if (past) baseNote = left > 0 ? <span className="late-n">誤點 {left} 件</span> : "已交代";
  else baseNote = `${total} 張`;

  const note = (
    <>
      {baseNote}
      {estLabel && <span className="m-sch-est-badge">{estLabel}</span>}
    </>
  );

  const hasRecorded = openTimetable && ((footprint?.recordedMs ?? 0) > 0 || isToday);
  const hasDiaryPill = openNotes && date <= today && (Boolean(footprint?.diary) || isToday || !empty);
  const hasMoneyPill = openTicket && (footprint?.spentMinor ?? 0) > 0;
  const showFootprints = (!inRun || Boolean(footprint)) && (hasRecorded || hasDiaryPill || hasMoneyPill);

  const clickable = !past;
  const openDraft = () => useScheduleUiStore.getState().setDraftDay(date);
  const onHeadKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openDraft();
    }
  };

  return (
    <section
      className={"m-sch-day" + (empty ? " is-empty" : "") + (inRun ? " is-run" : "") + (past ? " is-past" : "")}
      data-day={date}
      data-sec-key={section.key}
    >
      {isToday && lateCount > 0 && lateEarliest && (
        <button
          type="button"
          className="m-sch-latejump"
          aria-label={`誤點 ${lateCount} 件——跳到最早誤點的 ${mmdd(lateEarliest)}`}
          onClick={() => onGoTo(lateEarliest)}
        >
          <span className="lj-t">誤點</span>
          <span className="rule" />
          <span className="lj-n">
            {lateCount} 件
            <span className="caret" aria-hidden>
              ▴
            </span>
          </span>
        </button>
      )}

      {/* 日期標頭＝拖曳的外部落點（回饋乙：拖到這裡＝改到這天；過去的日子由 resolve 擋下並說理由） */}
      {clickable ? (
        <div
          className={"sec is-clickable" + (isToday ? " is-today" : "") + (draft ? " is-drafting" : "")}
          data-drop-target={date}
          data-drop-type="date"
          role="button"
          tabIndex={0}
          aria-label={`在 ${mdw(date)} 新增車票`}
          aria-expanded={draft}
          onClick={openDraft}
          onKeyDown={onHeadKey}
        >
          <h3>{dayLabel(section)}</h3>
          <span className="rule" />
          <span className="note">{note}</span>
          {unsettledNodeIds.length >= 2 && (
            <button
              type="button"
              className={"m-sch-pickopen-btn" + (allDayOpenPicked ? " is-active" : "")}
              onClick={(e) => {
                e.stopPropagation();
                togglePickAllUnsettled();
              }}
            >
              {allDayOpenPicked ? "取消全選" : "全選未完"}
            </button>
          )}
          {/* 回饋甲 D-主-128：看得見的「＋」（點整列照舊；這顆只是記號，讓人知道這裡點得下去） */}
          <span className="m-sch-add" aria-hidden>
            <IconPlus size={14} />
          </span>
        </div>
      ) : (
        <div className="sec is-past" title="過去的日子不能建票" data-drop-target={date} data-drop-type="date">
          <h3>{dayLabel(section)}</h3>
          <span className="rule" />
          <span className="note">{note}</span>
          {unsettledNodeIds.length >= 2 && (
            <button
              type="button"
              className={"m-sch-pickopen-btn" + (allDayOpenPicked ? " is-active" : "")}
              onClick={(e) => {
                e.stopPropagation();
                togglePickAllUnsettled();
              }}
            >
              {allDayOpenPicked ? "取消全選" : "全選未完"}
            </button>
          )}
        </div>
      )}

      {stationsOfDay?.map(({ station, route }) => (
        <button key={station.id} type="button" className="wa-m-daystn" aria-haspopup="dialog" onClick={() => onOpenStation(station.id)}>
          <StationMark />
          <span className="nm">預定到站 {station.name}</span>
          <span className="rt">{route.name}</span>
          <IconChevron size={13} />
        </button>
      ))}

      {models.length > 0 && (
        <DragList keys={models.map((m) => m.card.key)} drag={drag} label={`${mdw(date)} 的班次`}>
          {models.map(({ row, route, card }) => (
            <MobileTicket
              key={card.key}
              card={card}
              route={route}
              today={today}
              fresh={freshKey === card.key}
              now={now}
              onComplete={() => onStamp({ kind: "entry", row }, card)}
              onMore={() => onMore({ kind: "entry", nodeId: card.nodeId, date })}
              dragId={card.key}
              selecting={selecting}
              picked={picked.includes(card.nodeId)}
              onPick={() => onPick(card.nodeId)}
            />
          ))}
        </DragList>
      )}

      {dueItems.length > 0 && (
        <>
          <div className="m-sch-subhead">締切</div>
          {dueItems.some((x) => x.kind === "card") && (
            <DragList
              keys={dueItems.flatMap((x) => (x.kind === "card" ? [x.card.key] : []))}
              drag={drag}
              label={`${mdw(date)} 的締切`}
            >
              {dueItems.map((x) =>
                x.kind === "card" ? (
                  <MobileTicket
                    key={x.card.key}
                    card={x.card}
                    route={x.route}
                    today={today}
                    fresh={freshKey === x.card.key}
                    now={now}
                    onComplete={() => onStamp({ kind: "due", node: x.node }, x.card)}
                    onMore={() => onMore({ kind: "due", nodeId: x.node.id, date })}
                    dragId={x.card.key}
                    selecting={selecting}
                    picked={picked.includes(x.node.id)}
                    onPick={() => onPick(x.node.id)}
                  />
                ) : null,
              )}
            </DragList>
          )}
          {dueItems.map((x) =>
            x.kind === "line" ? (
              <button
                key={`dl-${x.node.id}`}
                type="button"
                className="m-sch-due"
                aria-label={`${x.node.name}，締切 ${mmdd(date)}，執行 ${mmdd(x.when)}——捲到乘車日`}
                onClick={() => onGoTo(x.when)}
              >
                <i className="m-sch-shime" aria-hidden>
                  〆
                </i>
                <RouteRoundel route={x.route ?? null} size={19} emptyMode="temp" className="m-sch-due-badge" />
                <span className="m-sch-due-main">
                  <NodeCrumb parentId={x.node.parent_id} compact />
                  <span className="m-sch-due-name">{x.node.name}</span>
                  <EntityTagPills entityType="node" entityId={x.node.id} max={2} compact onPick={false} />
                </span>
                <span className="m-sch-due-when">執行 {mmdd(x.when)}</span>
              </button>
            ) : null,
          )}
        </>
      )}

      {draft && <DayQuickAdd day={date} onClose={onCloseDraft} isProgramScrolling={isProgramScrolling} />}

      {isToday && total > 0 && left === 0 && <div className="m-sch-cheer">今天的班次都到站了</div>}

      {showFootprints && (
        <div className="m-sch-footprints" aria-label={`${mdw(date)} 三線足跡摘要`}>
          {hasRecorded && (
            <button
              type="button"
              className="m-sch-fp-pill"
              onClick={() => void goTimetableDay(date, "mobile")}
            >
              <span className="fp-k">專注</span>
              <span className="fp-v is-num">
                {footprint?.recordedMs && footprint.recordedMs > 0 ? fmtDur(footprint.recordedMs) : "0m"}
              </span>
              <span className="fp-arr" aria-hidden>›</span>
            </button>
          )}
          {hasDiaryPill && (
            <button
              type="button"
              className="m-sch-fp-pill"
              onClick={() =>
                void goDiaryDay(date, "mobile", {
                  openDraft: !footprint?.diary,
                  editEntryId: footprint?.diary?.id ?? null,
                })
              }
            >
              <span className="fp-k">日記</span>
              <span className="fp-v">
                {footprint?.diary ? footprint.diary.text || "（空白日記）" : "寫日記"}
              </span>
              <span className="fp-arr" aria-hidden>›</span>
            </button>
          )}
          {hasMoneyPill && footprint && (
            <button
              type="button"
              className="m-sch-fp-pill"
              onClick={() => void goTicketDay(date, "mobile")}
            >
              <span className="fp-k">支出</span>
              <span className="fp-v is-num">
                {formatReportMoney(footprint.spentMinor, footprintDecimals, amountMasked)}
              </span>
              <span className="fp-arr" aria-hidden>›</span>
            </button>
          )}
        </div>
      )}
    </section>
  );
});

/* ═══════════════════════════════════════════════════════
 * 那一天的建票列（D-主-8：點日期標題列在那天底下開；一次一張，點別天就換過去）
 *   回饋甲（D-主-127、128）起＝共用的手機建票列 MobileQuickAdd（行內版）：乘車日預設＝這一天、掛到預設無路線，
 *   chips 與快速語法同今日頁；建到別天／別條路線才出收據（useQuickAdd leaveNote）。
 *   送出成功 ⇒ 清空、建票列留著（連打）；空白 Enter 或 Esc ⇒ 關（MobileQuickAdd onClose）；捲走不關。
 *   IME 三重守門在共用元件裡。外層沿用 `.m-sch-draft`（虛線小卡＋左右滑換子頁的豁免，useSubSwipe 認這個 class）。
 * ═══════════════════════════════════════════════════════ */

function DayQuickAdd({
  day,
  onClose,
  isProgramScrolling,
}: {
  day: string;
  onClose(): void;
  /** useStream 的守門：程式捲動飛行中不 scrollIntoView（串流 scrollTop 的寫入者全走同一個門） */
  isProgramScrolling(): boolean;
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const defaults = useMemo<QuickDefaults>(() => ({ dest: NO_DEST, scheduledOn: day, noDateLabel: true }), [day]);
  const here = useMemo<QuickHere>(() => ({ kind: "day", day }), [day]);

  // autoFocus，focus 後等軟鍵盤再把自己捲到中間（評審 S6）
  useEffect(() => {
    const el = wrapRef.current?.querySelector("input");
    if (!el) return;
    el.focus({ preventScroll: true });
    const t = window.setTimeout(() => {
      if (isProgramScrolling()) return; // goTo 還在飛：不截斷它，落點由 land 收尾
      wrapRef.current?.scrollIntoView({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" });
    }, DRAFT_REVEAL_MS);
    return () => window.clearTimeout(t);
  }, []);

  return (
    <div ref={wrapRef} className="m-sch-draft m-sch-qawrap">
      <MobileQuickAdd defaults={defaults} here={here} placeholder={`在 ${mmdd(day)} 新增車票…`} onClose={onClose} />
    </div>
  );
}

/* ═══════════════════════════════════════════════════════
 * 手機行程表精練週檢視（v1.37 2A-3）：雙欄跨頁 7 日卡 ＋ 第 8 張「本週總覽」卡
 * ═══════════════════════════════════════════════════════ */

const MOBILE_WEEK_MAX_ITEMS = 4;

type MobileCssVars = CSSProperties & Record<`--${string}`, string>;

function MobileWeekSpread({
  weekStart: ws,
  today,
  firstDow,
  entries,
  dues,
  nodes,
  routeById,
  onShiftWeek,
  onOpenWeekJump,
  weekJumpOpen,
  onOpenDay,
  onOpenTicket,
}: {
  weekStart: string;
  today: string;
  firstDow: 0 | 1;
  entries: readonly ScheduleEntry[];
  dues: readonly DueEntry[];
  nodes: Record<string, NodeRow>;
  routeById: ReadonlyMap<string, NodeRow>;
  onShiftWeek(delta: -1 | 1): void;
  onOpenWeekJump(anchor: HTMLElement): void;
  weekJumpOpen: boolean;
  onOpenDay(day: string): void;
  onOpenTicket(ref: SheetRef): void;
}) {
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(ws, i)), [ws]);
  const weekEnd = days[6];
  const weekAimKey = weekOnOf(ws, firstDow);
  const aimView = useAimView(weekAimKey);
  const openWorkbench = () => useWeekAimStore.getState().openEditor(weekAimKey);

  const allNodes = useMemo(() => Object.values(nodes), [nodes]);

  // 本週多日乘車日票（依起始日排序）
  const multiDayTickets = useMemo(
    () =>
      allNodes
        .filter(
          (n) =>
            n.deleted_at === null &&
            isMultiDayTicket(n) &&
            n.scheduled_on !== null &&
            n.scheduled_end !== null &&
            n.scheduled_on <= weekEnd &&
            n.scheduled_end >= ws,
        )
        .sort((a, b) => (a.scheduled_on ?? "").localeCompare(b.scheduled_on ?? "") || a.id.localeCompare(b.id)),
    [allNodes, ws, weekEnd],
  );

  // 本週期間自由券（未結案在前）
  const flexTickets = useMemo(() => {
    const list = allNodes.filter(
      (n) =>
        n.deleted_at === null &&
        isFlexibleRangeTicket(n) &&
        n.scheduled_on !== null &&
        n.scheduled_end !== null &&
        n.scheduled_on <= weekEnd &&
        n.scheduled_end >= ws,
    );
    const unsettled = list.filter((n) => n.status !== "done" && n.status !== "paused").sort(compareRangeDrawerRows);
    const settled = list.filter((n) => n.status === "done" || n.status === "paused").sort(compareRangeDrawerRows);
    return [...unsettled, ...settled];
  }, [allNodes, ws, weekEnd]);

  // 依日分組（班次、締切、預估分鐘、統計）
  const weekData = useMemo(() => {
    const entriesByDay = new Map<string, ScheduleEntry[]>();
    const duesByDay = new Map<string, DueEntry[]>();
    const estByDay = new Map<string, number>();
    let total = 0;
    let done = 0;
    let totalEstMin = 0;
    let totalDues = 0;

    for (const e of entries) {
      if (e.date < ws || e.date > weekEnd) continue;
      total++;
      if (e.is_done) done++;
      const node = nodes[e.node_id];
      const countsEst =
        e.occurrence_status !== "skipped" &&
        node &&
        node.status !== "paused" &&
        (!hasDateSpan(node) || (isMultiDayTicket(node) && Boolean(node.scheduled_time)));
      if (countsEst) {
        const est = effectiveEstimateMin({ estimate_min: node.estimate_min, seated_into: e.seated_into ?? null });
        if (est && est > 0) {
          estByDay.set(e.date, (estByDay.get(e.date) ?? 0) + est);
          totalEstMin += est;
        }
      }
      if (node && (isMultiDayTicket(node) || isFlexibleRangeTicket(node))) continue;
      const list = entriesByDay.get(e.date) ?? [];
      list.push(e);
      entriesByDay.set(e.date, list);
    }

    for (const d of dues) {
      if (d.date < ws || d.date > weekEnd) continue;
      totalDues++;
      const list = duesByDay.get(d.date) ?? [];
      list.push(d);
      duesByDay.set(d.date, list);
    }

    return { entriesByDay, duesByDay, estByDay, total, done, totalEstMin, totalDues };
  }, [entries, dues, nodes, ws, weekEnd]);

  const toggleFlexDone = (node: NodeRow) => {
    if (node.status === "paused") {
      void toggleStopoverFlow(node.id);
      return;
    }
    const next = node.status !== "done";
    void useNodeStore.getState().setCompleted(node.id, next);
    const ui = useUiStore.getState();
    if (next && (isTaskKind(node.kind) || node.kind === "ticket")) ui.setCompleteCardFor(node.id);
    else if (!next && ui.completeCardFor === node.id) ui.setCompleteCardFor(null);
  };

  const rangeHeading = formatDateRangeBadge(ws, weekEnd);
  const weekEstLabel = formatEstHours(weekData.totalEstMin);

  return (
    <div className="m-wk-spread" aria-label="本週精練見開き">
      {/* 週區間翻頁列（點擊區間標題可精準選週） */}
      <div className="m-wk-bar">
        <button
          type="button"
          className="m-wk-navbtn"
          aria-label="上一週"
          onClick={() => onShiftWeek(-1)}
        >
          <IconBack size={16} />
        </button>
        <button
          type="button"
          className="m-wk-range-title ns-pjump-ymbtn"
          aria-haspopup="dialog"
          aria-expanded={weekJumpOpen}
          aria-label={`選擇週區間（目前 ${rangeHeading}）`}
          onClick={(e) => onOpenWeekJump(e.currentTarget)}
        >
          <span>{rangeHeading}</span>
          <span className="ns-pjump-caret" aria-hidden="true">
            ▾
          </span>
        </button>
        <button
          type="button"
          className="m-wk-navbtn"
          aria-label="下一週"
          onClick={() => onShiftWeek(1)}
        >
          <IconChevron size={16} />
        </button>
      </div>

      {/* 本週多日乘車日色帶區 */}
      {multiDayTickets.length > 0 && (
        <div className="m-wk-ribbons" aria-label="本週多日行程">
          {multiDayTickets.map((node) => {
            const route = node.route_id ? routeById.get(node.route_id) : undefined;
            const range = node.scheduled_on ? formatDateRangeBadge(node.scheduled_on, node.scheduled_end) : "";
            const ribbonBadge =
              node.scheduled_time && range
                ? `${node.scheduled_time} · ${range}`
                : (range || node.scheduled_time || "");
            const firstInWeek = node.scheduled_on && node.scheduled_on > ws ? node.scheduled_on : ws;
            const done = node.status === "done";
            const paused = node.status === "paused";
            const late = !done && !paused && node.scheduled_end !== null && node.scheduled_end < today;
            return (
              <button
                key={node.id}
                type="button"
                className={
                  "m-wk-ribbon" + (done ? " is-done" : "") + (paused ? " is-paused" : "") + (late ? " is-late" : "")
                }
                style={{ "--ribbon-c": route?.color ?? "var(--route-none)" } as MobileCssVars}
                onClick={() => onOpenTicket({ kind: "entry", nodeId: node.id, date: firstInWeek })}
              >
                <span className="m-wk-ribbon-name">{node.name}</span>
                {ribbonBadge && <span className="m-wk-ribbon-range">{ribbonBadge}</span>}
                {done && <span className="m-wk-ribbon-seal">済</span>}
              </button>
            );
          })}
        </div>
      )}

      {/* 雙欄精練跨頁：7 日卡 ＋ 第 8 張本週總覽 */}
      <div className="m-wk-grid">
        {days.map((day, idx) => {
          const d = dateOf(day);
          const dow = d.getDay();
          const isToday = day === today;
          const isPast = day < today;
          const dayEntries = weekData.entriesByDay.get(day) ?? [];
          const dayDues = weekData.duesByDay.get(day) ?? [];
          const estLabel = formatEstHours(weekData.estByDay.get(day) ?? 0);
          const coveredMulti = multiDayTickets.filter(
            (n) => n.scheduled_on !== null && n.scheduled_end !== null && n.scheduled_on <= day && day <= n.scheduled_end,
          );
          const shown = dayEntries.slice(0, MOBILE_WEEK_MAX_ITEMS);
          const rest = dayEntries.length - shown.length;
          const numText = idx === 0 || day.endsWith("-01") ? `${d.getMonth() + 1}/${d.getDate()}` : `${d.getDate()}`;

          return (
            <article
              key={day}
              className={"m-wk-day" + (isToday ? " is-today" : "") + (isPast ? " is-past" : "")}
            >
              {coveredMulti.length > 0 && (
                <div className="m-wk-day-bands" aria-hidden>
                  {coveredMulti.slice(0, 3).map((n) => {
                    const rt = n.route_id ? routeById.get(n.route_id) : undefined;
                    return (
                      <span
                        key={n.id}
                        className="m-wk-day-band"
                        style={{ background: rt?.color ?? "var(--route-none)" }}
                      />
                    );
                  })}
                </div>
              )}

              <button
                type="button"
                className="m-wk-day-head"
                aria-label={`${d.getMonth() + 1}月${d.getDate()}日 週${WEEKDAY_LABEL[dow]}，切換到串流檢視`}
                onClick={() => onOpenDay(day)}
              >
                <span className="m-wk-day-date">
                  <span className="m-wk-day-wd">{WEEKDAY_LABEL[dow]}</span>
                  <span className="m-wk-day-num">{numText}</span>
                </span>
                <span className="m-wk-day-meta">
                  {estLabel && <span className="m-wk-day-est">{estLabel}</span>}
                  {dayEntries.length > 0 && <span className="m-wk-day-cnt">{dayEntries.length}</span>}
                  {dayDues.length > 0 && <span className="m-wk-day-due">〆{dayDues.length > 1 ? dayDues.length : ""}</span>}
                </span>
              </button>

              <div className="m-wk-day-body">
                {shown.length === 0 && dayDues.length === 0 ? (
                  <button
                    type="button"
                    className="m-wk-empty"
                    onClick={() => onOpenDay(day)}
                  >
                    —
                  </button>
                ) : (
                  <>
                    {shown.map((e) => {
                      const node = nodes[e.node_id];
                      const rt = node?.route_id ? routeById.get(node.route_id) : undefined;
                      const paused = node?.status === "paused" && !e.is_done && e.occurrence_status !== "skipped";
                      return (
                        <button
                          key={`${e.date}-${e.node_id}`}
                          type="button"
                          className={
                            "m-wk-item" +
                            (e.is_done ? " is-done" : "") +
                            (e.occurrence_status === "skipped" || paused ? " is-muted" : "") +
                            (e.is_late && !paused ? " is-late" : "")
                          }
                          onClick={() => onOpenTicket({ kind: "entry", nodeId: e.node_id, date: e.date })}
                        >
                          <i
                            className="m-wk-item-dot"
                            style={{ background: rt?.color ?? "var(--route-none)" }}
                            aria-hidden
                          />
                          {e.time && <span className="m-wk-item-tm">{e.time}</span>}
                          <span className="m-wk-item-nm">{e.custom_title || node?.name || ""}</span>
                        </button>
                      );
                    })}
                    {rest > 0 && (
                      <button type="button" className="m-wk-more" onClick={() => onOpenDay(day)}>
                        ＋{rest} 張
                      </button>
                    )}
                    {dayDues.slice(0, 2).map((due) => {
                      const node = nodes[due.node_id];
                      if (!node) return null;
                      return (
                        <button
                          key={`due-${due.date}-${due.node_id}`}
                          type="button"
                          className="m-wk-due-row"
                          onClick={() =>
                            node.scheduled_on
                              ? onOpenDay(node.scheduled_on)
                              : onOpenTicket({ kind: "due", nodeId: node.id, date: due.date })
                          }
                        >
                          <span className="m-wk-due-mk" aria-hidden>
                            〆
                          </span>
                          <span className="m-wk-due-nm">{node.name}</span>
                        </button>
                      );
                    })}
                  </>
                )}
              </div>
            </article>
          );
        })}

        {/* 第 8 張卡：本週總覽（方針・期間自由券・本週小結） */}
        <article className="m-wk-summary" aria-label="本週總覽">
          <div className="m-wk-sum-head">
            <span className="m-wk-sum-ttl">本週總覽</span>
            <button type="button" className="m-wk-sum-edit" onClick={openWorkbench}>
              {aimView.aims.length > 0 ? "改方針" : "寫方針"}
            </button>
          </div>

          <div className="m-wk-sum-sec">
            <div className="m-wk-sum-k">
              方針
              {aimView.count.total > 0 && (
                <span>
                  {" "}
                  済 {aimView.count.done}/{aimView.count.total}
                </span>
              )}
            </div>
            {aimView.aims.length === 0 ? (
              <p className="m-wk-sum-empty">還沒寫本週方針</p>
            ) : (
              <ol className="m-wk-aim-list">
                {aimView.aims.slice(0, 4).map((aim, i) => (
                  <li key={aim.id} className={"m-wk-aim-row" + (aim.done_at ? " is-done" : "")}>
                    <span className="m-wk-aim-num">{aimNumeral(i)}</span>
                    <span className="m-wk-aim-txt">{aim.text}</span>
                    <AimStamp aim={aim} />
                  </li>
                ))}
              </ol>
            )}
          </div>

          <div className="m-wk-sum-sec">
            <div className="m-wk-sum-k">
              期間自由券{flexTickets.length > 0 ? ` · ${flexTickets.length}` : ""}
            </div>
            {flexTickets.length === 0 ? (
              <p className="m-wk-sum-empty">本週無期間自由券</p>
            ) : (
              <ul className="m-wk-flex-list">
                {flexTickets.slice(0, 4).map((node) => {
                  const done = node.status === "done";
                  const range = node.scheduled_on ? formatDateRangeBadge(node.scheduled_on, node.scheduled_end) : "";
                  const firstInWeek = node.scheduled_on && node.scheduled_on > ws ? node.scheduled_on : ws;
                  return (
                    <li key={node.id} className={"m-wk-flex-row" + (done ? " is-done" : "")}>
                      <button
                        type="button"
                        className="m-wk-flex-st"
                        aria-pressed={done}
                        aria-label={done ? `取消完成：${node.name}` : `蓋章完成：${node.name}`}
                        onClick={() => toggleFlexDone(node)}
                      >
                        {done ? "済" : ""}
                      </button>
                      <button
                        type="button"
                        className="m-wk-flex-nm"
                        onClick={() => onOpenTicket({ kind: "entry", nodeId: node.id, date: firstInWeek })}
                      >
                        {node.name}
                      </button>
                      {range && <span className="m-wk-flex-rg">{range}</span>}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="m-wk-sum-stats">
            <span>
              済 <b>{weekData.done}</b>/{weekData.total}
            </span>
            <span>{weekEstLabel || "—"}</span>
            <span className={weekData.totalDues > 0 ? "is-due" : undefined}>〆 {weekData.totalDues}</span>
          </div>

          <button type="button" className="m-wk-sum-bookbtn" onClick={openWorkbench}>
            行路企劃書 ›
          </button>
        </article>
      </div>

      <WeekAimsEditorHost today={today} weekStart={firstDow} />
    </div>
  );
}
