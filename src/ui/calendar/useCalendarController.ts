/**
 * useCalendarController——日曆頁的**插槽契約**（M3 ⑤ WP2）。
 *
 * 一個頁面只呼叫一次（CalendarView），其餘元件（MonthGrid／WeekGrid／DayPopover／DueTip／
 * MonthHeaderNotes）一律用 `useCalendar()` 從 context 取同一份 api——Wave C 三席只填自己的檔，
 * 不改本檔的簽名。
 *
 * 它管的東西（草案 §3 WP2「控制器插槽」）：
 *   游標（在看哪個月／週；**不記憶**，進頁一律落今天＝D-⑤-1）、視圖（讀 uiStore.calendarView）、
 *   區間與載入（loadCalendar）、日界線今天（todayKey＋跨日 timer）、選取格、浮層目標、tip 目標、
 *   月／年跳轉小卡的開關與錨（⑤-b 追加 1）、依日期分組的 memo、格層鍵盤動作。
 *
 * 幾條刻意的設計：
 *   - **游標存的是「錨點日」`anchor`（YYYY-MM-DD），不是月份字串**：切月／週視圖時同一個錨點日
 *     自動落到「那一天所在的月／週」，不必為兩種視圖各存一份游標。
 *   - 區間＝月視圖當月 1 日～月底、週視圖該週七天（週首讀 uiStore.weekStart；技術自決，草案 §1 末段）；**前後月的 `.out`
 *     格不進區間**（原型 :1027-1028 只畫日數）。
 *   - 「今天」＝`todayKey(dayStartHour)`（D9 日界線 03:00），沿 ③ 的每分鐘 timer（雷區 8）：
 *     key 變了才 setState，不變完全不動。
 *   - 資料一律由 `nodeStore.calendar` 來；本檔不自己查 repository。
 *
 * ── UI 丙-3（契約 §1 D2／D3／D4、§5 P4）──
 *   - 浮層目標多帶 `draft`／`seq`：`addOn(day)`（格內「＋」）與 `addTicket()`（頁首「＋ 車票」）開的浮層底端直接是草稿列；
 *     點格子本身照舊只開浮層（底端一顆「＋ 車票」文字鈕）。`seq` 讓「同一天再按一次＋」也重開草稿。
 *   - `addTicket()`：今天不在目前的月／週 ⇒ 先回今天所在的月／週，等格畫好再開（`pendingDraft`；錨＝今天那一格）。
 *   - 格改用共用 DayCell（點擊面是格內一顆 `.ns-daycell-hit`）：鍵盤落點與浮層錨一律走 `cellOf(day)`
 *     （格裡的點擊面優先，找不到才退回 `[data-day]`——時段視圖的欄頭也掛 data-day）。
 *   - `loaded`＝store 的日曆切片就是目前區間（載入完才判斷空狀態，規範 §1.8）；`empty`＝載入完、區間內沒有班次也沒有締切。
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { NodeRow } from "../../domain";
import type { DateCount, DueEntry, ScheduleEntry } from "../../data";
import { countByDate, DEV_FLAGS } from "../../data";
import { addDays, todayKey } from "../../lib/date";
import { useNodeStore } from "../../store/nodeStore";
import { useUiStore } from "../../store/uiStore";
import { lineCalendarMarks } from "../../lines/runtime";
import type { LineId } from "../../lines/types";
import { useScheduleUiStore } from "../schedule/scheduleUiStore";
import { clearIfAny } from "../common/selection/desktopSelection";
import type { CalendarKeyActions } from "./useCalendarKeyboard";
import { useAimLanding } from "../search/aimLanding";

/** 日期的 periodOfKey＝week：行程表收「落在哪一天」的請求 */
const AIM_LANDS_ON = ["week"] as const;

/**
 * 四種排列（主線車次① D-主-2＋主線② D-主-13）：月格／週格／時段／串流。
 * `stream`＝StreamView 自己管視窗與載入（useStream）；本控制器在串流時**不載入、不算格**，
 * 頁首的月份字吃 scroll-spy 的 `focusDay`，‹ ›／今日／MonthJump 都改成發捲動請求（契約 §2.2-1）。
 * `time`＝**週的另一種排法**（WeekTimeGrid：七天照幾點排）：游標、區間、格、‹ ›、PageUp/Down 全部走週的分支。
 */
export type CalendarViewMode = "month" | "week" | "time" | "stream";

/** 週那一族（週格與時段）：游標／區間／格／換頁一律以週為單位 */
const isWeekish = (v: CalendarViewMode): boolean => v === "week" || v === "time";

/**
 * 跳轉可及的年份範圍（⑤-b 追加 1 派工指定 1970–2100）。
 * 手帳不是萬年曆——上下界一是給年份輸入欄一個防呆，二是讓 Ctrl+↑↓ 按到底時原地停住而不是無限往外飛。
 */
export const YEAR_MIN = 1970;
export const YEAR_MAX = 2100;

function clamp(n: number, lo: number, hi: number): number {
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo;
}

/** 浮層／tip 的目標：哪一天＋定位錨（格元素或格角〆） */
export interface CalendarDayTarget {
  day: string;
  anchor: HTMLElement | null;
  /** 浮層開著就帶草稿列（格內「＋」、頁首「＋ 車票」；UI 丙-3 P4） */
  draft?: boolean;
  /** 每次開浮層遞增：同一天再按一次「＋」也要重開草稿 */
  seq?: number;
}

/** 依日期分組的三張表（同一個 memo 出，WP3／WP4／WP5 共用） */
export interface CalendarByDate {
  entries: Record<string, ScheduleEntry[]>;
  dues: Record<string, DueEntry[]>;
  /** `countByDate(entries)`——每格「N 班」與頁首統計同一把尺（r4：含臨時車票與重複班次） */
  counts: Record<string, DateCount>;
}

export interface CalendarStats {
  /** 區間內班次總數（＝格內「N 班」的加總） */
  total: number;
  done: number;
  skipped: number;
  /** 還沒交代的（total − done − skipped）＝銀河統計的「還有 N 班」 */
  open: number;
  /** 區間內未完成的締切件數（D-⑤-5-2） */
  dues: number;
}

export interface CalendarControllerApi {
  view: CalendarViewMode;
  setView(view: CalendarViewMode): void;

  /** 月視圖＝該月 1 日 key；週視圖＝該週第一天（週首＝uiStore.weekStart）key */
  cursor: string;
  /** ±1 月（月視圖）／±1 週（週視圖） */
  go(delta: number): void;
  /**
   * 跳到指定年月（⑤-b 追加 1）：月視圖＝該月，週視圖＝該月 1 日所在的那一週。
   * 年份夾在 1970–2100、月份夾在 1–12（呼叫端不必自己夾）。
   */
  jumpTo(year: number, month: number): void;
  /**
   * 跳到指定週（v1.40 D-1.40-3）：週／時段視圖直接切到所選那一週，不強制拉回該月 1 日。
   * 年份夾在 1970–2100。
   */
  jumpToWeek(weekStartKey: string): void;
  /** 全域每週起始星期（0＝週日，1＝週一） */
  firstDow: 0 | 1;
  /** 回到今天所在的月／週，並選取今天 */
  goToday(): void;
  /** 這個視圖要載的資料區間（月＝1 日～月底；週＝一～日） */
  range: { from: string; to: string };
  /** 畫出來的格（月＝35／42 格含前後月；週＝7 格），一律 YYYY-MM-DD */
  days: string[];
  /** 日界線今天（跨 03:00 自動重算） */
  today: string;

  selectedDay: string | null;
  selectDay(day: string | null): void;

  /** 右側常駐「一日行路日頁」目前開啟的那一天（panelOpen && calendarDayPanel ? day : null） */
  openDayKey: string | null;
  /** 相容欄位（舊 DayPopover 已升格為右側常駐 CalendarDayPanel） */
  popTarget: CalendarDayTarget | null;
  openDay(day: string, anchor: HTMLElement | null, opts?: { draft?: boolean }): void;
  closeDay(): void;
  /** 目前月／週格內可見車票的畫面順序（供 Ctrl/Shift 多選與 SelectionBar 全選共用） */
  scheduleOrder: readonly string[];
  /** 格內「＋」：開那一天的浮層＋草稿列（錨＝那一格） */
  addOn(day: string): void;
  /** 頁首「＋ 車票」（月／週／時段）：開今天的浮層＋草稿列；今天不在目前區間就先回今天所在的月／週 */
  addTicket(): void;
  /** 那一天的格（共用 DayCell 的點擊面；沒有就 `[data-day]`）——鍵盤落點與浮層錨 */
  cellOf(day: string): HTMLElement | null;

  tipTarget: CalendarDayTarget | null;
  showTip(day: string, anchor: HTMLElement | null): void;
  hideTip(): void;

  /** 月／年快速跳轉小卡（⑤-b 追加 1）：null＝關；非 null＝開，值是定位錨（頁首的月份大字鈕） */
  jumpAnchor: HTMLElement | null;
  jumpOpen: boolean;
  openJump(anchor: HTMLElement | null): void;
  closeJump(): void;

  byDate: CalendarByDate;
  /** entries／dues 提到的節點（票名、route_id、scheduled_on…） */
  nodes: Record<string, NodeRow>;
  routes: NodeRow[];
  /** 節點的路線（無路線＝undefined，呼叫端用 `--route-none`） */
  routeOf(nodeId: string): NodeRow | undefined;

  stats: CalendarStats;
  /** store 的日曆切片＝目前區間（串流恆 false：串流自己管視窗） */
  loaded: boolean;
  /** 載入完、區間內沒有班次也沒有締切（D3 空狀態） */
  empty: boolean;
  /** 三線的格內記號（`lineCalendarMarks()`，0-2 乙插槽）：日 key → 有記號的線（固定順序）；三線零登記＝恆空物件 */
  marks: Readonly<Record<string, readonly LineId[]>>;
  /** 欄序（`getDay()` 值，長度 7）：依 `uiStore.weekStart` 排；MonthGrid 的 wk-head、WeekGrid 的欄頭都讀這一份 */
  weekOrder: readonly number[];
  /** 覆蓋層開著＝格層鍵盤表停用（只留 Esc） */
  blocked: boolean;
  keys: CalendarKeyActions;
  focusContainer(): void;
}

/* ═══════════ 日期小工具（本地日期，不經 Date.parse 以免 date-only 被當 UTC） ═══════════ */

/** YYYY-MM-DD → 本地 Date */
export function dateOf(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function keyOf(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

/** 該月 1 日 */
export function monthStart(key: string): string {
  return `${key.slice(0, 7)}-01`;
}

/** 該月最後一天 */
export function monthEnd(key: string): string {
  const d = dateOf(key);
  return keyOf(new Date(d.getFullYear(), d.getMonth() + 1, 0));
}

/** ±N 月（日固定落 1 日，不會有 31 日溢位問題） */
export function addMonths(key: string, n: number): string {
  const d = dateOf(monthStart(key));
  return keyOf(new Date(d.getFullYear(), d.getMonth() + n, 1));
}

/**
 * 依週首排出的星期序（`getDay()` 值）：firstDow=1 ⇒ [1,2,3,4,5,6,0]（一…六・日）；0 ⇒ [0,1,…,6]（日…六）。
 * 週首讀 `uiStore.weekStart`（settings 鍵 week_start；旅客筆記車次② D-筆-29）。
 * 定期券 chip 的排序仍用 domain 的固定 `WEEKDAY_ORDER`（那是「規則的寫法」，不跟著週首變）。
 */
export function weekdayOrderOf(firstDow: number): readonly number[] {
  return Array.from({ length: 7 }, (_, i) => (firstDow + i) % 7);
}

/** 該週的第一天（週首＝firstDow，與 wk-head 同序） */
export function weekStart(key: string, firstDow: number): string {
  return addDays(key, -columnOf(key, firstDow));
}

/** 這一天在 wk-head 的第幾欄（0＝週首那天 … 6） */
export function columnOf(key: string, firstDow: number): number {
  return (dateOf(key).getDay() - firstDow + 7) % 7;
}

/* ═══════════ context（一頁一份 api，子元件不再各自建 state） ═══════════ */

const Ctx = createContext<CalendarControllerApi | null>(null);

export const CalendarProvider = Ctx.Provider;

/** 子元件取控制器；沒有 Provider 就是接線錯了，直接丟以免默默畫出空頁 */
export function useCalendar(): CalendarControllerApi {
  const api = useContext(Ctx);
  if (!api) throw new Error("useCalendar 必須在 <CalendarProvider> 之內使用");
  return api;
}

/* ═══════════ 控制器本體 ═══════════ */

export function useCalendarController(containerRef: RefObject<HTMLElement | null>): CalendarControllerApi {
  const calendar = useNodeStore((s) => s.calendar);
  const routes = useNodeStore((s) => s.routes);
  const loadCalendar = useNodeStore((s) => s.loadCalendar);
  // 月／週／時段／串流四種都記在 settings key calendar_view（☎3；`?view=` 在 dev／mock 蓋過、不寫回）
  const view: CalendarViewMode = useUiStore((s) => s.calendarView);
  const setCalendarView = useUiStore((s) => s.setCalendarView);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const firstDow = useUiStore((s) => s.weekStart);
  // 線通知「記號資料變了」（接縫 #62）：只當記號 effect 的重查依賴
  const marksTick = useUiStore((s) => s.calendarMarksTick);
  // 串流的 scroll-spy：頁首月份與 MonthJump 的「目前月」吃它（StreamView 沒掛時為 null）
  const focusDay = useScheduleUiStore((s) => s.focusDay);

  const [today, setToday] = useState(() => todayKey(dayStartHour));
  // 游標＝錨點日；月／週由 view 推。`?day=YYYY-MM-DD`（dev／mock 專用）＝直接落在那一天所在的月／週
  const [anchor, setAnchor] = useState(DEV_FLAGS.day ?? today);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  // 完整搜尋點一句週、月方針 ⇒ 落在那一期（方針擴充 D-主-382；請求放的是那一天）
  useAimLanding(AIM_LANDS_ON, (day) => {
    setAnchor(day);
    setSelectedDay(null);
  });
  const panelOpen = useUiStore((s) => s.panelOpen);
  const calendarDayPanel = useUiStore((s) => s.calendarDayPanel);
  const openDayKey = panelOpen && calendarDayPanel ? calendarDayPanel.day : null;
  const popTarget = useMemo<CalendarDayTarget | null>(
    () =>
      openDayKey && calendarDayPanel
        ? { day: openDayKey, anchor: null, draft: calendarDayPanel.draft, seq: calendarDayPanel.seq }
        : null,
    [openDayKey, calendarDayPanel],
  );
  /** 頁首「＋ 車票」要回到今天所在的月／週之後才開的那一天（格畫好、錨找得到才開） */
  const [pendingDraft, setPendingDraft] = useState<string | null>(null);
  const [tipTarget, setTipTarget] = useState<CalendarDayTarget | null>(null);
  // 月／年跳轉小卡：一份 state 同時管「開沒開」與「錨在哪」（外層 null＝關；內層 anchor 可為 null＝置中落位）
  const [jump, setJump] = useState<{ anchor: HTMLElement | null } | null>(null);

  /* ───────── 日界線今天：設定改了立刻重算，之後每分鐘看一次（雷區 8） ───────── */
  useEffect(() => {
    setToday(todayKey(dayStartHour));
  }, [dayStartHour]);

  useEffect(() => {
    const timer = setInterval(() => {
      const key = todayKey(useUiStore.getState().dayStartHour);
      setToday((prev) => (prev === key ? prev : key)); // 不變就完全不動（不觸發 render）
    }, 60_000);
    return () => clearInterval(timer);
  }, []);

  /* ───────── 游標 → 區間與格 ───────── */
  const cursor =
    view === "stream"
      ? monthStart(focusDay ?? today)
      : view === "month"
        ? monthStart(anchor)
        : weekStart(anchor, firstDow); // week／time
  const weekOrder = useMemo(() => weekdayOrderOf(firstDow), [firstDow]);
  // 串流的 range 只給頁首用（不載入；視窗由 useStream 管）
  const range = useMemo(
    () => (isWeekish(view) ? { from: cursor, to: addDays(cursor, 6) } : { from: cursor, to: monthEnd(cursor) }),
    [view, cursor],
  );

  const days = useMemo(() => {
    if (view === "stream") return [];
    if (isWeekish(view)) return Array.from({ length: 7 }, (_, i) => addDays(cursor, i));
    // 月：前置 lead 格（上個月）＋當月＋補滿整列（原型 :997-999 同一套算法）
    const lead = columnOf(cursor, firstDow);
    const daysInMonth = dateOf(monthEnd(cursor)).getDate();
    const total = Math.ceil((lead + daysInMonth) / 7) * 7;
    return Array.from({ length: total }, (_, i) => addDays(cursor, i - lead));
  }, [view, cursor, firstDow]);

  /* ───────── 載入（同區間去重由 store 負責；today 變了也要重撈 is_late） ───────── */
  // 串流時不載：nodeStore.calendar 只有一個切片、loadCalendar 整段取代，月／週的 range 會蓋掉串流視窗（契約 §0-1 第 5 條）
  useEffect(() => {
    if (view === "stream") return;
    void loadCalendar(range.from, range.to);
  }, [view, loadCalendar, range.from, range.to, today, dayStartHour]);

  // 三線格內記號（0-2 乙）：沒有線登記就直接返回——不查、不 setState，DOM 與地基前相同
  const [marks, setMarks] = useState<Record<string, LineId[]>>({});
  useEffect(() => {
    if (view === "stream") return;
    const ps = lineCalendarMarks();
    if (!ps.length) return;
    let alive = true;
    void Promise.all(ps.map((p) => p.marks(range.from, range.to).catch(() => [] as readonly string[]))).then((lists) => {
      const next: Record<string, LineId[]> = {};
      lists.forEach((days, i) => days.forEach((d) => (next[d] ??= []).push(ps[i].id)));
      if (alive) setMarks(next);
    });
    return () => {
      alive = false;
    };
  }, [view, range.from, range.to, today, marksTick]);

  /* ───────── 依日期分組 ───────── */
  const byDate = useMemo<CalendarByDate>(() => {
    const entries: Record<string, ScheduleEntry[]> = {};
    const dues: Record<string, DueEntry[]> = {};
    for (const e of calendar.entries) (entries[e.date] ??= []).push(e);
    for (const d of calendar.dues) (dues[d.date] ??= []).push(d);
    return { entries, dues, counts: countByDate(calendar.entries) };
  }, [calendar.entries, calendar.dues]);

  // 換月的那一瞬間 store 還是上一個區間的資料——統計只認落在本區間內的，免得數字閃一下錯的
  const stats = useMemo<CalendarStats>(() => {
    let total = 0;
    let done = 0;
    let skipped = 0;
    for (const e of calendar.entries) {
      if (e.date < range.from || e.date > range.to) continue;
      total++;
      if (e.is_done) done++;
      else if (e.occurrence_status === "skipped") skipped++;
    }
    const dues = calendar.dues.filter((d) => d.date >= range.from && d.date <= range.to).length;
    return { total, done, skipped, open: total - done - skipped, dues };
  }, [calendar.entries, calendar.dues, range.from, range.to]);

  const loaded = view !== "stream" && calendar.from === range.from && calendar.to === range.to;
  const empty = loaded && stats.total === 0 && stats.dues === 0;

  const scheduleOrder = useMemo(() => {
    if (view === "stream") return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const day of days) {
      if (day < range.from || day > range.to) continue;
      for (const e of byDate.entries[day] ?? []) {
        if (!seen.has(e.node_id)) {
          seen.add(e.node_id);
          out.push(e.node_id);
        }
      }
    }
    return out;
  }, [view, days, range.from, range.to, byDate.entries]);

  const routeOf = useCallback(
    (nodeId: string): NodeRow | undefined => {
      const rid = calendar.nodes[nodeId]?.route_id;
      return rid ? routes.find((r) => r.id === rid) : undefined;
    },
    [calendar.nodes, routes],
  );

  /* ───────── 動作 ───────── */
  const focusContainer = useCallback(() => containerRef.current?.focus(), [containerRef]);

  const selectDay = useCallback((day: string | null) => setSelectedDay(day), []);

  const closeDay = useCallback(() => {
    const ui = useUiStore.getState();
    ui.closeCalendarDay();
    ui.setPanelOpen(false);
    focusContainer();
  }, [focusContainer]);

  const openDay = useCallback((day: string, _el: HTMLElement | null, opts?: { draft?: boolean }) => {
    setTipTarget(null);
    setSelectedDay(day);
    useUiStore.getState().openCalendarDay(day, opts);
  }, []);

  /** 那一天的格：共用 DayCell 的點擊面優先（它才是可聚焦、蓋滿整格的那顆），退回任何掛 data-day 的元素 */
  const cellOf = useCallback(
    (day: string): HTMLElement | null => {
      const host = containerRef.current;
      if (!host) return null;
      const sel = `[data-day="${CSS.escape(day)}"]`;
      return (
        host.querySelector<HTMLElement>(`${sel} .ns-daycell-hit`) ??
        host.querySelector<HTMLElement>(`${sel} .wk-day-datebtn`) ??
        host.querySelector<HTMLElement>(sel)
      );
    },
    [containerRef],
  );

  const addOn = useCallback((day: string) => openDay(day, cellOf(day), { draft: true }), [openDay, cellOf]);

  const showTip = useCallback((day: string, el: HTMLElement | null) => setTipTarget({ day, anchor: el }), []);
  const hideTip = useCallback(() => setTipTarget(null), []);

  const openJump = useCallback((el: HTMLElement | null) => {
    setTipTarget(null);
    setJump({ anchor: el });
  }, []);

  const closeJump = useCallback(() => {
    setJump(null);
    focusContainer();
  }, [focusContainer]);

  const setView = useCallback(
    (next: CalendarViewMode) => {
      if (next === view) return;
      // 記憶＝settings key calendar_view（r4）；`stream`、`time` 也記
      void setCalendarView(next);
      setTipTarget(null);
    },
    [view, setCalendarView],
  );

  /** 串流時頁首鈕不動 anchor，改發捲動請求（useStream 訂閱 scrollReq） */
  const requestScroll = (day: string) => useScheduleUiStore.getState().requestScroll(day);

  const go = useCallback(
    (delta: number) => {
      setTipTarget(null);
      if (view === "stream") {
        requestScroll(addDays(focusDay ?? today, 7 * delta)); // ‹ › ＝ ±7 天
        return;
      }
      setAnchor((prev) => (view === "month" ? addMonths(prev, delta) : addDays(prev, delta * 7)));
      setSelectedDay(null); // 換月＝焦點回格層起點，由 moveDay 重新落點
    },
    [view, focusDay, today],
  );

  /**
   * 跳到指定年月（⑤-b 追加 1）。錨點日落該月 1 日 → 月視圖＝該月、週視圖＝含 1 日的那一週（拍板文字）。
   * 夾範圍在這一層做，呼叫端（小卡年份欄、Ctrl 方向鍵）不必各夾一次。
   */
  const jumpTo = useCallback((year: number, month: number) => {
    const y = clamp(Math.round(year), YEAR_MIN, YEAR_MAX);
    const m = clamp(Math.round(month), 1, 12);
    setTipTarget(null);
    const first = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-01`;
    if (view === "stream") {
      requestScroll(first);
      return;
    }
    setAnchor(first);
    setSelectedDay(null); // 與 go 同：換月＝焦點回格層起點，由 moveDay 重新落點
  }, [view]);

  /**
   * 跳到指定週（v1.40 D-1.40-3）：直接把錨點日落到所選週的週首（不強制拉回月初 1 日）。
   */
  const jumpToWeek = useCallback(
    (weekStartKey: string) => {
      const rawYear = Number(weekStartKey.slice(0, 4));
      const y = clamp(Math.round(rawYear), YEAR_MIN, YEAR_MAX);
      const target =
        y === rawYear
          ? weekStartKey
          : `${String(y).padStart(4, "0")}${weekStartKey.slice(4)}`;
      setTipTarget(null);
      if (view === "stream") {
        requestScroll(target);
        return;
      }
      setAnchor(target);
      setSelectedDay(null);
    },
    [view],
  );

  /**
   * Ctrl+←→（±1 月）／Ctrl+↑↓（±1 年）——**月／年為單位，兩個視圖同語義**（拍板文字）。
   * 與 `jumpTo` 不同的是這裡保留日數（1/31 → 2/28 由 clampToMonth 夾），週視圖才會落在「下個月的同一天那一週」
   * 而不是每次都被拉回月初。年份出界就原地不動（不靜默繞回 1970）。
   */
  const shiftMonths = useCallback(
    (months: number) => {
      setTipTarget(null);
      if (view === "stream") {
        const next = addMonths(monthStart(focusDay ?? today), months);
        const y = Number(next.slice(0, 4));
        if (y >= YEAR_MIN && y <= YEAR_MAX) requestScroll(next);
        return;
      }
      setAnchor((prev) => {
        const next = addMonths(prev, months);
        const y = Number(next.slice(0, 4));
        if (y < YEAR_MIN || y > YEAR_MAX) return prev;
        return clampToMonth(next, Number(prev.slice(8, 10)));
      });
      setSelectedDay(null);
    },
    [view, focusDay, today],
  );

  const goToday = useCallback(() => {
    setTipTarget(null);
    if (view === "stream") {
      requestScroll(today); // 捲回今天（不動 anchor、不選格）
      return;
    }
    setAnchor(today);
    setSelectedDay(today);
  }, [view, today]);

  const addTicket = useCallback(() => {
    if (view === "stream") return; // 串流由 CalendarView 直接開今天的日列草稿
    setTipTarget(null);
    setJump(null);
    if (today >= range.from && today <= range.to) {
      openDay(today, cellOf(today), { draft: true });
      return;
    }
    // 在別的月份／週：先回今天所在的月／週（P4），格畫好之後由下面的 effect 開
    setAnchor(today);
    setSelectedDay(today);
    setPendingDraft(today);
  }, [view, today, range.from, range.to, openDay, cellOf]);

  // 回到今天的格畫好了（days 換成新區間）⇒ 開那一天的右側日頁＋草稿
  useEffect(() => {
    if (!pendingDraft) return;
    if (pendingDraft < range.from || pendingDraft > range.to) return; // 區間還沒換過來
    setPendingDraft(null);
    openDay(pendingDraft, cellOf(pendingDraft), { draft: true });
  }, [pendingDraft, days, range.from, range.to, openDay, cellOf]);

  // ⑨ 提醒點開「這天有好幾個締切」：換到那一天並選中（串流＝捲過去）；頁面可能剛掛上，所以從 store 收
  const dayReq = useScheduleUiStore((st) => st.dayReq);
  useEffect(() => {
    if (!dayReq) return;
    useScheduleUiStore.getState().requestDay(null);
    if (view === "stream") {
      useScheduleUiStore.getState().requestScroll(dayReq);
      return;
    }
    setAnchor(dayReq);
    setSelectedDay(dayReq);
  }, [dayReq, view]);

  /** 鍵盤移動的落點：選取格 → 今天（若在區間內）→ 區間第一天 */
  const cursorDay = useCallback((): string => {
    if (selectedDay && selectedDay >= range.from && selectedDay <= range.to) return selectedDay;
    if (today >= range.from && today <= range.to) return today;
    return range.from;
  }, [selectedDay, today, range.from, range.to]);

  const moveDay = useCallback(
    (delta: number) => {
      const next = addDays(cursorDay(), delta);
      if (next < range.from || next > range.to) {
        // 跨出本月／本週＝把游標推過去（錨點日就是落點，月／週自動跟著換）
        setAnchor(next);
      }
      setSelectedDay(next);
    },
    [cursorDay, range.from, range.to],
  );

  const movePage = useCallback(
    (delta: 1 | -1) => {
      const base = cursorDay();
      const next = view === "month" ? addMonths(base, delta) : addDays(base, delta * 7);
      setAnchor(next);
      // 月：落在新月的同一個日數（月底溢位由 addMonths 落 1 日→改取同日數保底）
      const day = view === "month" ? clampToMonth(next, Number(base.slice(8, 10))) : next;
      setSelectedDay(day);
      setTipTarget(null);
    },
    [cursorDay, view],
  );

  const openSelected = useCallback(() => {
    const day = cursorDay();
    openDay(day, cellOf(day));
  }, [cursorDay, cellOf, openDay]);

  const escape = useCallback(() => {
    if (clearIfAny("schedule")) return;
    if (jump) {
      closeJump();
      return;
    }
    if (tipTarget) {
      hideTip();
      return;
    }
    const ui = useUiStore.getState();
    if (ui.panelOpen && ui.selectedId && ui.calendarDayPanel) {
      ui.select(null);
      return;
    }
    if (ui.panelOpen) closeDay();
  }, [jump, closeJump, tipTarget, hideTip, closeDay]);

  const keys: CalendarKeyActions = useMemo(
    () => ({
      moveDay,
      movePage,
      jumpMonth: (d: number) => shiftMonths(d),
      jumpYear: (d: number) => shiftMonths(d * 12),
      goToday,
      openSelected,
      escape,
    }),
    [moveDay, movePage, shiftMonths, goToday, openSelected, escape],
  );

  /* ───────── 焦點：選取格變了就把焦點跟過去 ─────────
   * 只在「焦點本來就在日曆頁內」或「焦點掉到 body」時才搶——後者是換月的必然：
   * 舊格被卸載，瀏覽器把焦點丟回 body，不接住的話鍵盤流就在 PageDown 之後斷掉。
   * 焦點在別處（側欄、側板、搜尋）時一律不動，免得日曆偷走使用者正在打的地方。 */
  useEffect(() => {
    if (!selectedDay) return;
    const host = containerRef.current;
    const active = document.activeElement;
    if (!host || !(active === document.body || host.contains(active))) return;
    // 焦點在頁首分頁籤上（←→ 換排列＝days 換了）：留在籤上，不搶到格（UI 丙-3：分頁籤自己吃方向鍵）
    if (active instanceof Element && active.closest('[role="tablist"]')) return;
    const cell = cellOf(selectedDay);
    if (cell && cell !== active) cell.focus();
  }, [selectedDay, days, containerRef, cellOf]);

  // 沒人持有焦點時把焦點給日曆頁，鍵盤流立刻可用（沿 useTodayController 的做法）
  useEffect(() => {
    if (document.activeElement === document.body) containerRef.current?.focus();
  }, [containerRef]);

  /* ───────── `?day=YYYY-MM-DD`：進頁直開該日的當日清單（dev／mock 專用，DEV_FLAGS） ───────── */
  const devDayOpened = useRef(false);
  useEffect(() => {
    if (devDayOpened.current || !DEV_FLAGS.day) return;
    devDayOpened.current = true;
    openDay(DEV_FLAGS.day, cellOf(DEV_FLAGS.day));
  }, [openDay, cellOf]);

  return {
    view,
    setView,
    cursor,
    go,
    jumpTo,
    jumpToWeek,
    firstDow,
    goToday,
    range,
    days,
    today,
    selectedDay,
    selectDay,
    openDayKey,
    popTarget,
    openDay,
    closeDay,
    scheduleOrder,
    addOn,
    addTicket,
    cellOf,
    tipTarget,
    showTip,
    hideTip,
    jumpAnchor: jump?.anchor ?? null,
    jumpOpen: jump !== null,
    openJump,
    closeJump,
    byDate,
    nodes: calendar.nodes,
    routes,
    routeOf,
    stats,
    loaded,
    empty,
    marks,
    weekOrder,
    // 只有月／週快速跳轉小卡開著時停用格層鍵盤表；右側常駐 CalendarDayPanel 不阻擋格層方向鍵走訪
    blocked: jump !== null,
    keys,
    focusContainer,
  };
}

/** 換月時把日數夾回新月的範圍（1/31 PageDown → 2/28） */
function clampToMonth(monthKey: string, day: number): string {
  const last = dateOf(monthEnd(monthKey)).getDate();
  return `${monthKey.slice(0, 7)}-${String(Math.min(day, last)).padStart(2, "0")}`;
}
