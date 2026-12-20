/**
 * MobileTicketCalendar——售票口手機的月曆視圖（②契約 §5.3【日曆】；《回饋專卷二》4A · D-1.47-7 升級）。
 *
 * 7 欄、格高 ≥ 58px：
 *   - 日號左上；有收入的天先一行小字「＋N」（`--color-gold-ink`），支出一個數在右下（`compactMoney`），素箋留白不塞筆數或底條
 *   - 純轉帳／餘額精算日（收支皆 0 但有帳務動作）：右下呈現淡墨 `⇄` 微記號，消除空日盲區
 *   - 點選任一日期格（含空日、含跨帳務月補齊格）⇒ 彈出 `MobileTicketCalendarDaySheet` 一日帳目底部抽屜（不再直接踢回清單）
 */
import { useMemo, useRef } from "react";
import { isTicketAmountMasked, useTicketStore } from "../../../store/ticketStore";
import { useUiStore } from "../../../store/uiStore";
import { todayKey } from "../../../lib/date";
import { mainCurrencyOf } from "../../../domain/ticket";
import {
  calendarCellAriaLabel,
  enrichCalendarMonthCells,
  type EnrichedCalendarCell,
} from "../../../domain/ticketCalendarDay";
import { cellText, weekdayHeads } from "../../../domain/ticketView";
import { useViewSwipe } from "./MobileViewBar";
import { useCalendarTodayFresh } from "../resume";
import { DayCell } from "../../common/DayCell";
import { pickCalendarDay, useCalFocus } from "../view/TicketCalendar";
import "../ticket-cal-panel.css";

export function MobileTicketCalendar() {
  const calendar = useTicketStore((s) => s.calendar);
  const entries = useTicketStore((s) => s.entries);
  const entriesVersion = useTicketStore((s) => s.entriesVersion);
  const month = useTicketStore((s) => s.month);
  const monthStartDay = useTicketStore((s) => s.monthStartDay);
  const filterAccountId = useTicketStore((s) => s.filterAccountId);
  const overDay = useTicketStore((s) => s.overDay);
  const mainCur = useTicketStore((s) => mainCurrencyOf(s.curByCode));
  const masked = useTicketStore(isTicketAmountMasked);
  const openDay = useCalFocus((s) => s.openDay);
  const dec = mainCur.decimals;
  const weekStart = useUiStore((s) => s.weekStart);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const today = todayKey(dayStartHour);
  const ref = useRef<HTMLDivElement | null>(null);
  useViewSwipe(ref);
  useCalendarTodayFresh();

  const enriched = useMemo(() => {
    void entriesVersion;
    return enrichCalendarMonthCells(calendar, entries, month, monthStartDay, filterAccountId);
  }, [calendar, entries, entriesVersion, month, monthStartDay, filterAccountId]);

  const heads = weekdayHeads(weekStart);
  const isWeekend = (i: number) => (weekStart === 1 ? i >= 5 : i === 0 || i === 6);

  const pick = (day: string) => {
    void pickCalendarDay(day);
  };

  return (
    <div className="ns-tk-mcal" ref={ref}>
      <div className="ns-tk-mcal-sheet">
        <div className="ns-tk-mcal-heads" aria-hidden>
          {heads.map((h, i) => (
            <span key={h} className={isWeekend(i) ? "we" : undefined}>
              {h}
            </span>
          ))}
        </div>
        {calendar === null ? (
          <p className="ns-tk-mcal-wait">正在排月曆…</p>
        ) : (
          <div className="ns-tk-mcal-grid ns-daycells" role="group" aria-label={`${Number(month.slice(5, 7))}月每天的收支`}>
            {enriched.weeks.flatMap((week) =>
              week.map((c) => (
                <Cell
                  key={c.dayKey}
                  c={c}
                  dec={dec}
                  mainCode={mainCur.code}
                  masked={masked}
                  future={c.dayKey > today}
                  over={c.inMonth && c.dayKey === overDay}
                  selected={openDay === c.dayKey}
                  onPick={pick}
                />
              )),
            )}
          </div>
        )}
      </div>
      <p className="ns-tk-mcal-hint">點日期查看當天帳目</p>
    </div>
  );
}

function Cell({
  c,
  dec,
  mainCode,
  masked,
  future,
  over,
  selected,
  onPick,
}: {
  c: EnrichedCalendarCell;
  dec: number;
  mainCode: string;
  masked: boolean;
  future: boolean;
  over: boolean;
  selected: boolean;
  onPick(day: string): void;
}) {
  const t = c.inMonth ? cellText(c, dec, true, masked) : { expense: "", income: null };
  const showXfer = c.inMonth && c.onlyNonFlow;
  const label = calendarCellAriaLabel(c, dec, mainCode, { masked, whole: true, over });
  const cls =
    "ns-tk-mcalday" +
    (future ? " is-future" : "") +
    (over ? " is-over" : "") +
    (selected ? " is-open-day" : "");

  return (
    <DayCell date={c.dayKey} today={c.isToday} out={!c.inMonth} selected={selected} ariaLabel={label} className={cls} onClick={onPick}>
      {over && <small className="over">超</small>}
      {(t.income !== null || t.expense !== "" || showXfer) && (
        <span className="vals">
          {t.income !== null && <span className="i">{t.income}</span>}
          {t.expense !== "" && <span className="x">{t.expense}</span>}
          {showXfer && (
            <span className="ns-tk-cal-xfer" aria-hidden>
              ⇄
            </span>
          )}
        </span>
      )}
    </DayCell>
  );
}
