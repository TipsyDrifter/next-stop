/**
 * TicketCalendar——售票口桌機的月曆視圖（②契約 §5.1【日曆】；《回饋專卷二》4A · D-1.47-7 升級）。
 *
 *   div.ns-tk-cal（一張霧面紙，同 .ns-tk-book）
 *   ├─ .ns-tk-cal-heads   七個週名（weekdayHeads(weekStart)；六日 .we）
 *   └─ .ns-tk-cal-grid.ns-daycells  5–6 列 × 7 格共用 DayCell
 *         - 收支總額維持清爽素箋留白（有收入上方暖金 `＋N`，支出墨色襯線數字在右下，不疊筆數中文字或格底橫條）
 *         - 純轉帳／餘額精算日（收支皆 0 但有帳務動作）：右下呈現淡墨 `⇄` 微記號，消除空日盲區
 *         - 點擊任一日期格（含空日、含跨帳務月補齊格）⇒ 展開右側 340px 常駐 `TicketCalendarDayPanel`（跨月自動 `setMonth`）
 */
import { useEffect, useMemo, useRef } from "react";
import { create } from "zustand";
import { isTicketAmountMasked, useTicketStore } from "../../../store/ticketStore";
import { useUiStore } from "../../../store/uiStore";
import { todayKey } from "../../../lib/date";
import { DEFAULT_MONTH_START_DAY, mainCurrencyOf, monthOf, monthRange } from "../../../domain/ticket";
import {
  buildDayNewSeed,
  calendarCellAriaLabel,
  dayStepKey,
  enrichCalendarMonthCells,
} from "../../../domain/ticketCalendarDay";
import { cellText, weekdayHeads } from "../../../domain/ticketView";
import { useCalendarTodayFresh } from "../resume";
import { DayCell } from "../../common/DayCell";
import "../ticket-cal-panel.css";

export interface CalFocusState {
  /** 鍵盤方向鍵游標所在的日期（YYYY-MM-DD） */
  day: string | null;
  /** 目前於桌機右側一日帳目側板／手機底部抽屜檢視中的日期（YYYY-MM-DD；null＝收起） */
  openDay: string | null;
  setDay(d: string | null): void;
  setOpenDay(d: string | null): void;
  closeOpenDay(): void;
}

/** 月曆視圖的鍵盤游標與常駐「一日帳目側板／底部抽屜」開啟日狀態（僅在月曆視圖有效，不持久化） */
export const useCalFocus = create<CalFocusState>((set) => ({
  day: null,
  openDay: null,
  setDay: (day) => set({ day }),
  setOpenDay: (openDay) => set((s) => ({ openDay, day: openDay ?? s.day })),
  closeOpenDay: () => set({ openDay: null }),
}));

// 離開月曆分頁、帳本上鎖、或由頂部月份導覽外部翻離目前檢視日所屬帳務月時，自動收起 openDay（不污染清單／統計／帳戶頁）
useTicketStore.subscribe((state, prev) => {
  const { openDay, closeOpenDay } = useCalFocus.getState();
  if (openDay === null) return;
  const locked = state.hasLockPin && !state.lockUnlocked;
  if (state.view !== "calendar" || locked) {
    closeOpenDay();
    return;
  }
  if (state.month !== prev.month || state.monthStartDay !== prev.monthStartDay) {
    if (monthOf(openDay, state.monthStartDay) !== state.month) {
      closeOpenDay();
    }
  }
});

/** 某個帳務月的預設焦點日：今天在這個帳務月 ⇒ 今天；否則該帳務月起日 */
export function defaultFocusDay(month: string, today: string, startDay: number = DEFAULT_MONTH_START_DAY): string {
  return monthOf(today, startDay) === month ? today : monthRange(month, startDay).from;
}

async function activateCalendarDay(day: string): Promise<void> {
  useCalFocus.setState({ day, openDay: day });
  const st = useTicketStore.getState();
  const targetMonth = monthOf(day, st.monthStartDay);
  if (targetMonth !== st.month) {
    await st.setMonth(targetMonth);
  }
}

/**
 * 點選或於月曆格按 Enter 開啟該日「一日帳目側板／底部抽屜」：
 *   - 若正停留在另一筆帳目／新票詳情板，先走 `requestEscape()`（未存新票草稿會安全詢問確認，點「放棄」後自動切往目標日）
 *   - 若點選跨帳務月補齊格，先更新 `openDay` 再 `setMonth` 載入該帳務月完整帳目
 */
export async function pickCalendarDay(day: string): Promise<void> {
  const st0 = useTicketStore.getState();
  if (st0.panel.kind !== "none") {
    let nextP: Promise<void> | undefined;
    st0.requestEscape(() => {
      nextP = activateCalendarDay(day);
    });
    await nextP;
    return;
  }
  await activateCalendarDay(day);
}

/** 一日帳目側板／抽屜頂部 `‹`／`›` 前後翻日（跨帳務月自動 `setMonth` 載入，不中斷側板） */
export async function stepCalendarOpenDay(delta: -1 | 1): Promise<void> {
  const cur = useCalFocus.getState().openDay;
  if (!cur) return;
  const next = dayStepKey(cur, delta);
  const st0 = useTicketStore.getState();
  if (st0.panel.kind !== "none") {
    let nextP: Promise<void> | undefined;
    st0.requestEscape(() => {
      nextP = activateCalendarDay(next);
    });
    await nextP;
    return;
  }
  await activateCalendarDay(next);
}

/** 於月曆／一日帳目側板對指定日期發起「記一筆」（預填日期並帶入當前篩選帳戶） */
export function openNewForCalendarDay(dayKey: string): void {
  const st = useTicketStore.getState();
  st.openNew(buildDayNewSeed(dayKey, st.filterAccountId, st.accById));
}

/** 一日帳目側板／抽屜次要入口「在帳簿查看 ›」：收起日頁並跳轉至清單對應日期區段 */
export async function jumpFromCalendarDayToLedger(dayKey: string, shell: "desktop" | "mobile"): Promise<void> {
  useCalFocus.getState().closeOpenDay();
  const st = useTicketStore.getState();
  await st.jumpToDay(dayKey);
  if (shell === "mobile") {
    const after = useTicketStore.getState();
    if (after.panel.kind === "entry") after.closePanel();
  }
}

export function TicketCalendar() {
  const calendar = useTicketStore((s) => s.calendar);
  const entries = useTicketStore((s) => s.entries);
  const entriesVersion = useTicketStore((s) => s.entriesVersion);
  const month = useTicketStore((s) => s.month);
  const monthStartDay = useTicketStore((s) => s.monthStartDay);
  const filterAccountId = useTicketStore((s) => s.filterAccountId);
  const mainCur = useTicketStore((s) => mainCurrencyOf(s.curByCode));
  const masked = useTicketStore(isTicketAmountMasked);
  const dec = mainCur.decimals;
  const weekStart = useUiStore((s) => s.weekStart);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const focus = useCalFocus((s) => s.day);
  const openDay = useCalFocus((s) => s.openDay);
  const overDay = useTicketStore((s) => s.overDay);
  const today = todayKey(dayStartHour);
  useCalendarTodayFresh();

  // 換月（[ ]、‹ ›）或改月起算日 ⇒ 焦點不在這個帳務月就重設
  useEffect(() => {
    const d = useCalFocus.getState().day;
    if (d === null || monthOf(d, monthStartDay) !== month) {
      useCalFocus.getState().setDay(defaultFocusDay(month, today, monthStartDay));
    }
  }, [month, today, monthStartDay]);

  // 游標換格時，DOM 焦點若在格線裡就跟著搬（鍵盤從格上按方向鍵）；焦點不在格線裡（頁根／側板）就不動，不搶焦點
  const gridRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid || focus === null || !grid.contains(document.activeElement)) return;
    grid.querySelector<HTMLElement>(`[data-day="${focus}"] .ns-daycell-hit`)?.focus({ preventScroll: true });
  }, [focus, calendar]);

  const enriched = useMemo(() => {
    void entriesVersion;
    return enrichCalendarMonthCells(calendar, entries, month, monthStartDay, filterAccountId);
  }, [calendar, entries, entriesVersion, month, monthStartDay, filterAccountId]);

  const heads = weekdayHeads(weekStart);
  return (
    <div className="ns-tk-cal" role="group" aria-label="月曆">
      <div className="ns-tk-cal-heads" aria-hidden>
        {heads.map((h) => (
          <span key={h} className={h === "六" || h === "日" ? "we" : undefined}>
            {h}
          </span>
        ))}
      </div>
      <div
        ref={gridRef}
        className="ns-tk-cal-grid ns-daycells"
        onMouseDown={(e) => e.preventDefault() /* 焦點不強制鎖死在單格，方便頁根與側板鍵盤流銜接 */}
      >
        {enriched.weeks.map((week) =>
          week.map((c) => {
            const t = c.inMonth ? cellText(c, dec, false, masked) : { expense: "", income: null };
            const showXfer = c.inMonth && c.onlyNonFlow;
            const over = c.inMonth && overDay === c.dayKey;
            const isOpenDay = openDay === c.dayKey;
            const isSelected = openDay !== null ? isOpenDay : focus === c.dayKey;
            const isKbCursor = openDay !== null && focus === c.dayKey && !isOpenDay;
            const cls =
              "ns-tk-calday" +
              (c.dayKey > today ? " is-future" : "") +
              (over ? " is-over" : "") +
              (isOpenDay ? " is-open-day" : "") +
              (isKbCursor ? " is-kb-cursor" : "");
            return (
              <DayCell
                key={c.dayKey}
                date={c.dayKey}
                today={c.isToday}
                out={!c.inMonth}
                selected={isSelected}
                ariaLabel={calendarCellAriaLabel(c, dec, mainCur.code, { masked, over })}
                tabIndex={focus === c.dayKey ? 0 : -1}
                className={cls}
                onClick={(day) => {
                  void pickCalendarDay(day);
                }}
              >
                {over && <small className="over">超</small>}
                {(t.income || t.expense || showXfer) && (
                  <span className="vals">
                    {t.income && <span className="i">{t.income}</span>}
                    {t.expense && <span className="x">{t.expense}</span>}
                    {showXfer && (
                      <span className="ns-tk-cal-xfer" aria-hidden>
                        ⇄
                      </span>
                    )}
                  </span>
                )}
              </DayCell>
            );
          }),
        )}
      </div>
    </div>
  );
}
