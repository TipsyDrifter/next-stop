/**
 * CalendarView——日曆視圖（UI Flow ⑤；M3 ⑤ WP2）。結構與 class 逐字移植自
 *   prototypes/m3-ext-calendar.html（頁首 :879-915、月卡 :917-923、頁尾 :942-945）。
 *
 * ── UI 丙-3（契約 §1 D1～D4、§5 P4）：頁首換共用 PageHeader 身分式 ──
 *   眉標 {行程表, Schedule}・大標＝DateNav（« ‹ 月份／週區間 › » ＋「今天」；« » 只在月、週；標題點開 MonthJump）・
 *   補述＝年份＋拉丁小字＋（粉彩）頁邊手寫・統計列＝MonthStats（串流不畫）・日付印 92 -6°・
 *   工具列［分頁籤 月／週／時段／串流］［＋ 車票］［搜尋］，第四格空著（行程表沒有線內管理）。
 *   「＋ 車票」（P4＝B 底端）：月／週／時段＝開今天的日浮層、底端草稿列已聚焦（在別的月份先回本月）；串流＝今天的日列草稿。
 *   空狀態（D3）：載入完、整個區間沒有班次也沒有締切 ⇒ 內容區中央一張 EmptyState，頁首「＋ 車票」藏起來（規範 §2.7）。
 *   舊 header.day／.cal-ctl／.seg／.mj-trigger 一併退役。
 *
 * 版面（由上而下）：PageHeader → 月卡一張紙（MonthGrid）／週（WeekGrid）／時段（WeekTimeGrid）／串流（StreamView）→ page-foot
 *
 * 頁面殼契約（沿 TodayView 的 WP0 慣例）：根節點帶 `.page`（z-index 蓋過 SkyLayer）與 `.ns-calendar`
 *   （CSS 前綴，權重抬一級，避免被 techo.css 同權重蓋掉；雷區 4）；星空由 App.tsx 統一掛
 *   （非今日頁＝density "reduced"，日曆頁無流星無列車，決策 10／氛11），本檔不碰。
 *
 * 插槽（Wave C 三席只填自己的檔，不改契約，詳見各檔檔頭）：
 *   `DayPopover`（WP3）＝當日清單兩段，`popTarget` 非 null 時掛載（`popTarget.draft`＝底端草稿列開著）
 *   `WeekGrid`（WP4）＝週視圖，`view==="week"` 時掛載
 *   `DueTip`／`MonthMarginNote`／`MonthStats`（WP5）＝〆 hover 明細／頁邊手寫／統計列
 *   `MonthJump`（⑤-b 追加 1）＝月／年快速跳轉小卡，`jumpOpen` 時掛載；入口＝DateNav 的標題鈕
 *   `StreamView`（主線車次①）＝「串流」排列，`view==="stream"` 時掛載：頁面本身不捲（`.is-stream`），
 *     串流自己捲、頁尾也畫在捲動內容裡；頁首的 ‹ ›／今天／月份字改走 scroll-spy（控制器 §2.2-1）
 *   `WeekTimeGrid`（主線②）＝「時段」排列（週的另一種排法，D-主-13 第四段），`view==="time"` 時掛載：
 *     頁面本身不捲（`.is-time`），畫布自己捲；頁首、‹ ›、鍵盤全照週
 * 資料一律經 `useCalendar()`（＝`useCalendarController` 的 context），不各自查 store。
 *
 * 使用者可見的頁名「行程表」（D-主-2／P2）：`PageId`／scope／settings key 仍叫 calendar，只改字。
 */
import { useCallback, useEffect, useRef, type KeyboardEvent } from "react";
import { useHotkeyRevision } from "../shell/useHotkeyRevision";
import { capsOfHotkey, isEditableTarget } from "../shell/hotkeys";
import { addDays } from "../../lib/date";
import { runAtomicNav } from "../../store/navHistoryStore";
import { useNodeStore } from "../../store/nodeStore";
import { selectedIn, useSelectionStore } from "../../store/selectionStore";
import { useUiStore } from "../../store/uiStore";
import { jumpToTimetableSchedule } from "../../store/timetableScheduleStore";
import { hotkeyCaps } from "../common/PopMenu";
import { PageHeader } from "../common/PageHeader";
import { WeekAimsBand } from "../weekAims/WeekAimsBand";
import { AimsBand } from "../weekAims/AimsBand";
import { monthKeyOf } from "../../domain/weekAims";
import { DateNav } from "../common/DateNav";
import { EmptyState } from "../common/EmptyState";
import { IconPlus } from "../common/icons";
import type { TabItem } from "../common/Tabs";
import { DateSeal } from "../stamps";
import { StreamView } from "../schedule/StreamView";
import { WeekTimeGrid } from "../schedule/WeekTimeGrid";
import { useScheduleUiStore } from "../schedule/scheduleUiStore";
import { getCalendarDayCachedNode } from "./CalendarDayPanel";
import { DueTip } from "./DueTip";
import { MonthGrid } from "./MonthGrid";
import { MonthMarginNote, MonthStats } from "./MonthHeaderNotes";
import { PeriodJump } from "../common/periodJump/PeriodJump";
import { WeekGrid } from "./WeekGrid";
import {
  CalendarProvider,
  YEAR_MAX,
  YEAR_MIN,
  dateOf,
  useCalendarController,
  type CalendarViewMode,
} from "./useCalendarController";
import { useCalendarKeyboard } from "./useCalendarKeyboard";
import { SelectionBar } from "../common/selection/SelectionBar";
import { dismissOnBlankClick, selectAll } from "../common/selection/desktopSelection";
import { useMarqueeSelection } from "../common/selection/useMarqueeSelection";
import "./calendar.css";

const MONTH_EN = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** 工具列第一格：三種排列（第三梯 v1.29 時段排程大一統：時段已搬至「時刻表 › 日程」） */
const VIEW_TABS: readonly TabItem<CalendarViewMode>[] = [
  { key: "month", label: "月", hotkeyTitle: "按月看" },
  { key: "week", label: "週", hotkeyTitle: "按週看" },
  { key: "stream", label: "串流", hotkeyTitle: "串流：從今天往上下捲" },
];

/**
 * 週視圖頁首的三段文字（主人拍板 ⑤-c：週視圖頁首大字＝該週日期區間，不再寫週一所在的月）。
 *   同月   `9月7日 – 13日`／`2026年`／`Sep 7 – 13`
 *   跨月   `4月26日 – 5月2日`／`2027年`／`Apr 26 – May 2`
 *   跨年   `12月28日 – 1月3日`／`2026年 – 2027年`／`Dec 28 – Jan 3`
 *          （跨年只在年份欄標兩個年份——大字維持「M月D日 – M月D日」一種形狀，不另生一套格式）
 * 月視圖不走這裡（維持「9月・2026年・September」）。
 */
export function weekHeading(weekStartKey: string): { d: string; w: string; latin: string } {
  const a = dateOf(weekStartKey);
  const b = dateOf(addDays(weekStartKey, 6));
  const sameYear = a.getFullYear() === b.getFullYear();
  const sameMonth = sameYear && a.getMonth() === b.getMonth();
  const abbr = (d: Date) => MONTH_EN[d.getMonth()].slice(0, 3);
  return {
    d: sameMonth
      ? `${a.getMonth() + 1}月${a.getDate()}日 – ${b.getDate()}日`
      : `${a.getMonth() + 1}月${a.getDate()}日 – ${b.getMonth() + 1}月${b.getDate()}日`,
    w: sameYear ? `${a.getFullYear()}年` : `${a.getFullYear()}年 – ${b.getFullYear()}年`,
    latin: sameMonth
      ? `${abbr(a)} ${a.getDate()} – ${b.getDate()}`
      : `${abbr(a)} ${a.getDate()} – ${abbr(b)} ${b.getDate()}`,
  };
}

export function CalendarView() {
  useHotkeyRevision();
  const containerRef = useRef<HTMLElement>(null);
  const c = useCalendarController(containerRef);
  const stream = c.view === "stream";
  const weekView = c.view === "week";
  /** 時段（主線②）：週的另一種排法——頁首／‹ ›／統計全照週 */
  const timeView = c.view === "time";
  // 串流時格層表只剩 Esc（StreamView 自己吃 daylist 那張表）
  const calKeyDown = useCalendarKeyboard(c.keys, c.blocked || stream);
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (
      !stream &&
      !timeView &&
      !c.blocked &&
      !e.nativeEvent.isComposing &&
      e.keyCode !== 229 &&
      (e.ctrlKey || e.metaKey) &&
      !e.altKey &&
      !e.shiftKey &&
      e.key.toLowerCase() === "a" &&
      !isEditableTarget(e.target) &&
      c.scheduleOrder.length > 0
    ) {
      e.preventDefault();
      selectAll("schedule", c.scheduleOrder);
      return;
    }
    calKeyDown(e);
  };
  const streamEmpty = useScheduleUiStore((st) => st.streamEmpty);
  const focusDay = useScheduleUiStore((st) => st.focusDay);

  // 月／週視圖同步更新 schedule 範圍的可見順序；若右側日頁停在其他月份，保留其已選 id 以支援跨月整批拖曳
  const scheduleOrderKey = c.scheduleOrder.join("|");
  useEffect(() => {
    if (stream) return;
    const ui = useUiStore.getState();
    const sel = useSelectionStore.getState();
    const dayOut =
      ui.panelOpen &&
      ui.calendarDayPanel &&
      (ui.calendarDayPanel.day < c.range.from || ui.calendarDayPanel.day > c.range.to);
    const allowed =
      dayOut && sel.scope === "schedule" && sel.ids.length > 0
        ? [...new Set([...c.scheduleOrder, ...sel.ids])]
        : c.scheduleOrder;
    sel.prune("schedule", allowed);
  }, [stream, scheduleOrderKey, c.range.from, c.range.to, c.scheduleOrder]);

  useEffect(() => {
    return () => {
      if (useSelectionStore.getState().scope === "schedule") {
        useSelectionStore.getState().clear();
      }
    };
  }, []);

  useMarqueeSelection({
    containerRef,
    itemSelector: ".cal-cell .it[data-marquee-id], .wk-card[data-marquee-id]",
    getSelectedIds: () => selectedIn("schedule"),
    onSelectIds: (ids) => useSelectionStore.getState().set("schedule", ids),
    disabled: stream || timeView,
    excludeSelector: ".ns-weekaims, .ns-aims, .wk-summary",
  });

  const lookupScheduleNode = useCallback((id: string) => {
    const st = useNodeStore.getState();
    return st.calendar.nodes[id] ?? getCalendarDayCachedNode(id) ?? st.tree.byId[id] ?? st.today.byId[id];
  }, []);

  const cur = dateOf(c.cursor);
  const monthEn = MONTH_EN[cur.getMonth()];
  // 頁首三段：月視圖＝月／年／英文月名；週視圖＝日期區間／年／latin 區間（標題仍是 MonthJump 的觸發鈕，
  // 小卡的「目前月」照舊由 cursor（週視圖＝該週週一；串流＝focusDay 的月）決定，契約不動）
  const week = weekView || timeView ? weekHeading(c.cursor) : null;
  /** 頁首「« »」換年鈕只在月、週（磨光⑤ K4） */
  const yearCtl = c.view === "month" || weekView;
  /** 空狀態（D3）：月／時段＝控制器載入完的區間；週視圖（2×4 見開き）自帶第 8 格總覽與每日快捷建票，不壓蓋空卡；串流＝StreamView 查到的邊界 */
  const empty = stream ? streamEmpty : weekView ? false : c.empty;
  /** 「今天」chip 的 title 用：目前看的區間含今天（串流＝捲到的那天就是今天） */
  const atToday = stream ? (focusDay ?? c.today) === c.today : c.today >= c.range.from && c.today <= c.range.to;

  /** 「＋ 車票」（P4）：串流＝今天的日列草稿（捲回今天）；其餘＝今天的日浮層＋底端草稿列 */
  const addTicket = () => {
    if (stream) {
      const st = useScheduleUiStore.getState();
      st.setDraftDay(c.today);
      // 今天那一段已經在畫面上：草稿列（在那一段最後）一聚焦瀏覽器就會捲進視野，不另發捲動——
      // 發了反而會把畫面拉回今天的標題列、草稿列被推到視窗外。不在（捲遠了）才請串流先回到今天。
      const sec = containerRef.current?.querySelector(`.ns-sch-day[data-day="${c.today}"]`);
      if (!sec) st.requestScroll(c.today);
      return;
    }
    c.addTicket();
  };
  const openSearch = () => useUiStore.getState().setQuickJumpOpen(true);

  const titleText = week ? week.d : `${cur.getMonth() + 1}月`;

  return (
    <section
      ref={containerRef}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onClick={dismissOnBlankClick}
      onScroll={() => {
        if (c.tipTarget) c.hideTip();
      }}
      aria-label="行程表"
      className={
        stream
          ? "page ns-calendar is-stream"
          : timeView
            ? "page ns-calendar is-time"
            : weekView
              ? "page ns-calendar is-week"
              : "page ns-calendar"
      }
    >
      <CalendarProvider value={c}>
        <div className="sheet">
          <PageHeader
            variant="identity"
            className={week ? "ns-cal-head is-week-head" : "ns-cal-head"}
            overline={{ zh: "行程表", latin: "Schedule" }}
            title={
              <DateNav
                unit={c.view === "month" ? "month" : "week"}
                label={c.view === "month" ? "翻月份" : "翻週"}
                todayLabel={week ? "本週" : "今天"}
                // 標題＝月／週快速跳轉入口（v1.40 D-1.40-3：週／時段視圖直接開精準選週面板，不再強制回月初 1 日）
                title={
                  <span
                    title={
                      week
                        ? `跳到指定週（${capsOfHotkey("calendar.month.prev")} ${capsOfHotkey("calendar.month.next")} 換月・${capsOfHotkey("calendar.year.prev")} ${capsOfHotkey("calendar.year.next")} 換年）`
                        : `跳到其他月份（${capsOfHotkey("calendar.month.prev")} ${capsOfHotkey("calendar.month.next")} 換月・${capsOfHotkey("calendar.year.prev")} ${capsOfHotkey("calendar.year.next")} 換年）`
                    }
                  >
                    {titleText}
                  </span>
                }
                onPrev={() => c.go(-1)}
                onNext={() => c.go(1)}
                // 換年（磨光⑤ K4、D-主-60）：月、週才有「« »」；時段、串流不加（串流按週捲）
                onPrevYear={yearCtl ? () => c.keys.jumpYear(-1) : undefined}
                onNextYear={yearCtl ? () => c.keys.jumpYear(1) : undefined}
                onToday={c.goToday}
                isToday={atToday}
                onTitle={(a) => (c.jumpOpen ? c.closeJump() : c.openJump(a))}
                titleExpanded={c.jumpOpen}
              />
            }
            aside={
              <>
                <span>{week ? week.w : `${cur.getFullYear()}年`}</span>
                <span className="ns-pagehead-latin">{week ? week.latin : monthEn}</span>
                {/* 頁邊手寫（粉彩；銀河 calendar.css 藏）。串流沒有「本區間」⇒ 不畫 */}
                {!stream && <MonthMarginNote range={c.range} today={c.today} />}
                <button
                  type="button"
                  className="ns-cal-jump-tt"
                  title="前往時刻表 › 日程排時段"
                  onClick={() => {
                    void runAtomicNav(() => {
                      jumpToTimetableSchedule(
                        stream ? (focusDay ?? c.today) : (c.openDayKey ?? c.selectedDay ?? c.today),
                        "desktop",
                        c.view === "week" ? "week" : "day",
                      );
                    });
                  }}
                >
                  排時段 ›
                </button>
              </>
            }
            stats={stream ? undefined : <MonthStats />}
            reserveStats
            addReserve="車票"
            // 日付印一枚示意（92px＝Q8、-6°＝原型 :485；每格日付印不做＝D-⑤-5-1）
            stamp={<DateSeal date={dateOf(c.today)} size={92} rotate={-6} title={`日付印 ${c.today}`} />}
            tabs={{ items: VIEW_TABS, value: c.view, onChange: c.setView, "aria-label": "切換檢視" }}
            // 空狀態出現時藏起來：同一個動作同頁一個入口（規範 §2.7，空狀態自己有「＋ 車票」）
            add={empty ? undefined : { label: "車票", onClick: addTicket, title: "在今天新增車票" }}
            search={{ onOpen: openSearch, title: `搜尋（${hotkeyCaps("global.quickjump")}）` }}
          />

          {/* 方針（戊 D-主-262；辛 §7）：月＝畫面那個月、時段＝那一週固定收合（D-主-379）；週視圖已內嵌於 2×4 第 8 格本週總覽專欄，頂部不重複顯示 */}
          {c.view === "month" && <AimsBand aimKey={monthKeyOf(c.cursor)} wide />}
          {timeView && <WeekAimsBand day={c.cursor} wide pinFolded />}

          {/* ═══ 月間頁／週視圖／時段／串流 ═══ */}
          {stream ? (
            <StreamView />
          ) : (
            <div className="ns-cal-body">
              {timeView ? (
                <WeekTimeGrid />
              ) : weekView ? (
                <WeekGrid weekStart={c.cursor} days={c.days} />
              ) : (
                <MonthGrid />
              )}
              {/* D3：載入完、整個區間空 ⇒ 內容區中央（週見開き第 8 格與每日快捷建票常駐，不壓空卡） */}
              {c.empty && !weekView && (
                <div className="ns-cal-empty">
                  <EmptyState
                    className="techo-card"
                    tone="first"
                    stamp={
                      <span className="stamp">
                        <span className="hint">検印</span>
                      </span>
                    }
                    title={c.view === "month" ? "這個月還沒有車票" : "這週還沒有車票"}
                    desc="點格子右上的＋，在那天建一張。"
                    action={{ label: "車票", icon: <IconPlus />, onClick: addTicket }}
                  />
                </div>
              )}
            </div>
          )}

          {/* 串流的頁尾畫在捲動內容的最後（StreamView），這裡不畫 */}
          {!stream && (
            <footer className="page-foot">
              <span>私鐵手帳・行程表</span>
              <span className="fr">
                {monthEn} {cur.getFullYear()}
              </span>
            </footer>
          )}
        </div>

        {/* 全行程表共用底部批量操作列（月／週／串流／右側一日行路日頁共用） */}
        <SelectionBar scope="schedule" lookup={lookupScheduleNode} />
        {/* 〆 hover 明細（WP5 填內容） */}
        {c.tipTarget && <DueTip day={c.tipTarget.day} anchor={c.tipTarget.anchor} />}
        {/* 期間快速跳轉（v1.40 D-1.40-3：月／串流選月份、週／時段選整週） */}
        {c.jumpOpen &&
          (weekView || timeView ? (
            <PeriodJump
              unit="week"
              anchor={c.jumpAnchor}
              value={c.cursor}
              today={c.today}
              weekStart={c.firstDow}
              minDate={`${YEAR_MIN}-01-01`}
              maxDate={`${YEAR_MAX}-12-31`}
              onPickWeek={(wk) => c.jumpToWeek(wk)}
              onToday={c.goToday}
              onClose={c.closeJump}
              shell="desktop"
            />
          ) : (
            <PeriodJump
              unit="month"
              anchor={c.jumpAnchor}
              value={c.cursor.slice(0, 7)}
              currentMonth={c.today.slice(0, 7)}
              today={c.today}
              minMonth={`${YEAR_MIN}-01`}
              maxMonth={`${YEAR_MAX}-12`}
              onPickMonth={(ym) => c.jumpTo(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)))}
              onToday={c.goToday}
              onClose={c.closeJump}
              shell="desktop"
            />
          ))}
      </CalendarProvider>
    </section>
  );
}
