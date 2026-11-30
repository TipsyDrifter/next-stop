/**
 * PeriodJump——全站大一統「點擊期間標題秒跳」彈出面板（v1.40 D-1.40-3，雙端同等）：
 *   - `unit="day"`  ：桌機開錨定 `DatePicker`、手機開底部 `MobileDatePicker`
 *   - `unit="week"` ：「精準選週面板（WeekJump）」——迷你月曆以「一整橫排（7 天）」高亮選週，頂部點年月可一鍵切 12 月份網格跨遠期跳轉
 *   - `unit="month"`：「選年月面板（MonthJump）」——年份步進／直敲數字 ＋ 3×4 月份格（支援 `maxMonth` 禁選未來月）
 *   - `unit="year"` ：「選年份面板（YearJump）」——12 年分頁網格 ＋ 年份輸入（支援 `maxYear` 禁選未來年）
 *
 * 桌機使用 `createPortal` 錨定 `.techo-card`（`placeBelow` ＋ `useOutsideDismiss` ＋ Esc 攔截不連關外層）；
 * 手機使用共用 `MSheet`（自動掛載 `useBackLayer` 返回層）。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import {
  JUMP_YEAR_MAX,
  JUMP_YEAR_MIN,
  buildWeekJumpRows,
  buildYearJumpGrid,
  clampJumpYear,
  weekdayHeadersOf,
  yearPageStartOf,
} from "../../../domain/periodJump";
import { placeBelow, useOutsideDismiss } from "../anchorPop";
import { DatePicker, type DateQuick } from "../DatePicker";
import { MobileDatePicker } from "../MobileDatePicker";
import { MSheet } from "../MSheet";
import { IconBack, IconChevron } from "../icons";
import { useShell } from "../../mobile/useShell";
import "./periodJump.css";

const MONTHS_12 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;
const pad2 = (n: number): string => (n < 10 ? `0${n}` : String(n));

export type PeriodJumpProps =
  | {
      unit: "day";
      anchor: HTMLElement | null;
      value: string;
      today: string;
      minDate?: string;
      maxDate?: string;
      marks?: ReadonlySet<string>;
      quick?: readonly DateQuick[];
      onPickDay(dayKey: string): void;
      onClose(): void;
      shell?: "desktop" | "mobile";
      backId?: string;
    }
  | {
      unit: "week";
      anchor: HTMLElement | null;
      /** 目前選中的週首日（或該週內任一日 YYYY-MM-DD） */
      value: string;
      today: string;
      weekStart: 0 | 1;
      minDate?: string;
      maxDate?: string;
      onPickWeek(weekStartKey: string): void;
      onToday?(): void;
      onClose(): void;
      shell?: "desktop" | "mobile";
      backId?: string;
    }
  | {
      unit: "month";
      anchor: HTMLElement | null;
      /** 目前選中的月份 `YYYY-MM` */
      value: string;
      /** 目前今天所在月份 `YYYY-MM`（預設取 `today.slice(0, 7)`） */
      currentMonth?: string;
      today: string;
      minMonth?: string;
      maxMonth?: string;
      onPickMonth(ym: string): void;
      onToday?(): void;
      onClose(): void;
      shell?: "desktop" | "mobile";
      backId?: string;
    }
  | {
      unit: "year";
      anchor: HTMLElement | null;
      /** 目前選中的年份（如 `2026`） */
      value: number;
      currentYear: number;
      minYear?: number;
      maxYear?: number;
      onPickYear(year: number): void;
      onToday?(): void;
      onClose(): void;
      shell?: "desktop" | "mobile";
      backId?: string;
    };

export function PeriodJump(props: PeriodJumpProps) {
  const autoShell = useShell();
  const shell = props.shell ?? autoShell;

  if (props.unit === "day") {
    if (shell === "mobile") {
      return (
        <MobileDatePicker
          title="選擇日期"
          value={props.value}
          today={props.today}
          min={props.minDate}
          max={props.maxDate}
          marks={props.marks}
          quick={props.quick ?? []}
          onPick={(d) => {
            props.onClose();
            props.onPickDay(d);
          }}
          onClose={props.onClose}
          backId={props.backId ?? "common.periodJump.day"}
        />
      );
    }
    return (
      <DatePicker
        anchor={props.anchor}
        label="選擇日期"
        value={props.value}
        today={props.today}
        min={props.minDate}
        max={props.maxDate}
        marks={props.marks}
        quick={props.quick}
        onPick={(d) => {
          props.onClose();
          props.onPickDay(d);
        }}
        onClose={props.onClose}
      />
    );
  }

  const title =
    props.unit === "week" ? "跳轉至指定週" : props.unit === "month" ? "跳轉至指定月份" : "跳轉至指定年份";

  const body =
    props.unit === "week" ? (
      <WeekJumpBody
        value={props.value}
        today={props.today}
        weekStart={props.weekStart}
        minDate={props.minDate}
        maxDate={props.maxDate}
        onPick={(wk) => {
          props.onClose();
          props.onPickWeek(wk);
        }}
        onToday={() => {
          props.onClose();
          if (props.onToday) props.onToday();
          else props.onPickWeek(props.today);
        }}
        isMobile={shell === "mobile"}
      />
    ) : props.unit === "month" ? (
      <MonthJumpBody
        value={props.value}
        currentMonth={props.currentMonth ?? props.today.slice(0, 7)}
        minMonth={props.minMonth}
        maxMonth={props.maxMonth}
        onPick={(ym) => {
          props.onClose();
          props.onPickMonth(ym);
        }}
        onToday={() => {
          const cur = props.currentMonth ?? props.today.slice(0, 7);
          props.onClose();
          if (props.onToday) props.onToday();
          else props.onPickMonth(cur);
        }}
        isMobile={shell === "mobile"}
      />
    ) : (
      <YearJumpBody
        value={props.value}
        currentYear={props.currentYear}
        minYear={props.minYear}
        maxYear={props.maxYear}
        onPick={(y) => {
          props.onClose();
          props.onPickYear(y);
        }}
        onToday={() => {
          props.onClose();
          if (props.onToday) props.onToday();
          else props.onPickYear(props.currentYear);
        }}
        isMobile={shell === "mobile"}
      />
    );

  if (shell === "mobile") {
    return (
      <MSheet
        title={title}
        onClose={props.onClose}
        backId={props.backId ?? `common.periodJump.${props.unit}`}
      >
        <div className="ns-pjump-msheet">{body}</div>
      </MSheet>
    );
  }

  return (
    <DesktopJumpPopover anchor={props.anchor} label={title} onClose={props.onClose}>
      {body}
    </DesktopJumpPopover>
  );
}

/* ───────────── 桌機錨定浮層外框 ───────────── */

function DesktopJumpPopover({
  anchor,
  label,
  onClose,
  children,
}: {
  anchor: HTMLElement | null;
  label: string;
  onClose(): void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useOutsideDismiss(ref, onClose, anchor);

  useEffect(() => {
    const onWinKey = (e: globalThis.KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        onClose();
        anchor?.focus({ preventScroll: true });
      }
    };
    window.addEventListener("keydown", onWinKey, true);
    return () => window.removeEventListener("keydown", onWinKey, true);
  }, [onClose, anchor]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!anchor) {
      const vw = document.documentElement.clientWidth || window.innerWidth;
      const vh = document.documentElement.clientHeight || window.innerHeight;
      setPos({ top: Math.round(vh * 0.2), left: Math.round((vw - el.offsetWidth) / 2) });
      return;
    }
    const p = placeBelow(anchor, el);
    if (p) setPos(p);
  }, [anchor, children]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      anchor?.focus({ preventScroll: true });
    }
  };

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      onKeyDown={onKeyDown}
      onMouseDown={(e) => e.stopPropagation()}
      className="techo-card ns-pjump"
      style={{
        top: pos?.top ?? 0,
        left: pos?.left ?? 0,
        visibility: pos ? "visible" : "hidden",
      }}
    >
      <p className="techo-overline ns-pjump-overline">
        <span className="theme-pastel-only">Jump</span>
        <span className="theme-galaxy-only">跳轉 — JUMP</span>
      </p>
      {children}
    </div>,
    document.body,
  );
}

/* ───────────── 1. 精準選週（WeekJump） ───────────── */

function WeekJumpBody({
  value,
  today,
  weekStart,
  minDate,
  maxDate,
  onPick,
  onToday,
  isMobile,
}: {
  value: string;
  today: string;
  weekStart: 0 | 1;
  minDate?: string;
  maxDate?: string;
  onPick(weekStartKey: string): void;
  onToday(): void;
  isMobile: boolean;
}) {
  const initY = clampJumpYear(Number(value.slice(0, 4)) || Number(today.slice(0, 4)));
  const initM = Math.max(1, Math.min(12, Number(value.slice(5, 7)) || Number(today.slice(5, 7))));
  const [viewY, setViewY] = useState(initY);
  const [viewM, setViewM] = useState(initM);
  const [pickingMonth, setPickingMonth] = useState(false);

  const maxYM = maxDate ? maxDate.slice(0, 7) : null;
  const minYM = minDate ? minDate.slice(0, 7) : null;
  const nextMonthYM = viewM === 12 ? `${viewY + 1}-01` : `${viewY}-${pad2(viewM + 1)}`;
  const prevMonthYM = viewM === 1 ? `${viewY - 1}-12` : `${viewY}-${pad2(viewM - 1)}`;
  const canPrevMonth = viewY > JUMP_YEAR_MIN || viewM > 1 ? (!minYM || prevMonthYM >= minYM) : false;
  const canNextMonth = viewY < JUMP_YEAR_MAX || viewM < 12 ? (!maxYM || nextMonthYM <= maxYM) : false;

  const stepMonth = (delta: -1 | 1) => {
    let m = viewM + delta;
    let y = viewY;
    if (m < 1) {
      m = 12;
      y -= 1;
    } else if (m > 12) {
      m = 1;
      y += 1;
    }
    if (y < JUMP_YEAR_MIN || y > JUMP_YEAR_MAX) return;
    setViewY(y);
    setViewM(m);
  };

  const headers = useMemo(() => weekdayHeadersOf(weekStart), [weekStart]);
  const rows = useMemo(
    () =>
      buildWeekJumpRows(viewY, viewM, weekStart, {
        selectedWeekStart: value,
        today,
        minDate,
        maxDate,
      }),
    [viewY, viewM, weekStart, value, today, minDate, maxDate],
  );

  if (pickingMonth) {
    return (
      <MonthJumpBody
        value={`${viewY}-${pad2(viewM)}`}
        currentMonth={today.slice(0, 7)}
        minMonth={minYM ?? undefined}
        maxMonth={maxYM ?? undefined}
        onPick={(ym) => {
          setViewY(Number(ym.slice(0, 4)));
          setViewM(Number(ym.slice(5, 7)));
          setPickingMonth(false);
        }}
        onToday={onToday}
        isMobile={isMobile}
        subNote="選好月份即返回挑週"
      />
    );
  }

  return (
    <div className="ns-pjump-week">
      <div className="ns-pjump-bar">
        <button
          type="button"
          className="ns-iconbtn"
          aria-label="上個月"
          title="上個月"
          disabled={!canPrevMonth}
          onClick={() => stepMonth(-1)}
        >
          <IconBack />
        </button>
        <button
          type="button"
          className="ns-pjump-ymbtn"
          title="點擊快速切換年／月"
          onClick={() => setPickingMonth(true)}
        >
          <span>
            {viewY}年 {viewM}月
          </span>
          <span className="ns-pjump-caret" aria-hidden="true">
            ▾
          </span>
        </button>
        <button
          type="button"
          className="ns-iconbtn"
          aria-label="下個月"
          title="下個月"
          disabled={!canNextMonth}
          onClick={() => stepMonth(1)}
        >
          <IconChevron />
        </button>
      </div>

      <div className="ns-pjump-wkhead" aria-hidden="true">
        <span className="ns-pjump-wklbl-col">週區間</span>
        {headers.map((h) => (
          <span key={h} className="ns-pjump-wkdow">
            {h}
          </span>
        ))}
      </div>

      <div className="ns-pjump-wkrows" role="listbox" aria-label="選擇一週">
        {rows.map((r) => (
          <button
            key={r.weekStartKey}
            type="button"
            role="option"
            aria-selected={r.isSelected}
            disabled={r.disabled}
            className={
              "ns-pjump-wkrow" +
              (r.isSelected ? " is-sel" : "") +
              (r.hasToday ? " has-today" : "")
            }
            title={`跳轉至 ${r.rangeLabel} 週`}
            onClick={() => onPick(r.weekStartKey)}
          >
            <span className="ns-pjump-wkrange">{r.rangeLabel}</span>
            {r.days.map((d) => (
              <span
                key={d.key}
                className={
                  "ns-pjump-wkday" +
                  (d.inMonth ? "" : " is-out") +
                  (d.isToday ? " is-today" : "")
                }
              >
                {d.dayNum}
              </span>
            ))}
          </button>
        ))}
      </div>

      <div className="ns-pjump-foot">
        <button type="button" className="chip ns-chip" onClick={onToday}>
          本週
        </button>
        {!isMobile && <span className="ns-pjump-hint">點任一橫排即跳至該週</span>}
      </div>
    </div>
  );
}

/* ───────────── 2. 選年月（MonthJump） ───────────── */

function MonthJumpBody({
  value,
  currentMonth,
  minMonth,
  maxMonth,
  onPick,
  onToday,
  isMobile,
  subNote,
}: {
  value: string;
  currentMonth: string;
  minMonth?: string;
  maxMonth?: string;
  onPick(ym: string): void;
  onToday(): void;
  isMobile: boolean;
  subNote?: string;
}) {
  const selY = clampJumpYear(Number(value.slice(0, 4)) || Number(currentMonth.slice(0, 4)));
  const selM = Number(value.slice(5, 7)) || 1;
  const curY = Number(currentMonth.slice(0, 4));
  const curM = Number(currentMonth.slice(5, 7));

  const minY = minMonth ? Number(minMonth.slice(0, 4)) : JUMP_YEAR_MIN;
  const maxY = maxMonth ? Number(maxMonth.slice(0, 4)) : JUMP_YEAR_MAX;

  const [year, setYear] = useState(selY);
  const [draft, setDraft] = useState(String(selY));
  useEffect(() => setDraft(String(year)), [year]);

  const applyDraft = () => {
    const n = Number(draft);
    if (!Number.isInteger(n) || n < minY || n > maxY) {
      setDraft(String(year));
      return;
    }
    setYear(n);
  };

  return (
    <div className="ns-pjump-month">
      <div className="ns-pjump-bar">
        <button
          type="button"
          className="ns-iconbtn"
          aria-label="上一年"
          title="上一年"
          disabled={year <= minY}
          onClick={() => setYear((y) => Math.max(minY, y - 1))}
        >
          <IconBack />
        </button>
        <input
          type="number"
          className="ns-pjump-yin"
          aria-label="年份"
          min={minY}
          max={maxY}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={applyDraft}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              applyDraft();
            }
          }}
        />
        <button
          type="button"
          className="ns-iconbtn"
          aria-label="下一年"
          title="下一年"
          disabled={year >= maxY}
          onClick={() => setYear((y) => Math.min(maxY, y + 1))}
        >
          <IconChevron />
        </button>
      </div>

      <div className="opts ns-pjump-grid4" role="group" aria-label="月份">
        {MONTHS_12.map((m) => {
          const ym = `${year}-${pad2(m)}`;
          const on = year === selY && m === selM;
          const isCur = year === curY && m === curM;
          const disabled = (minMonth !== undefined && ym < minMonth) || (maxMonth !== undefined && ym > maxMonth);
          return (
            <button
              key={m}
              type="button"
              disabled={disabled}
              aria-pressed={on}
              className={
                "status ns-pjump-cell" +
                (on ? " on" : "") +
                (isCur ? " has-today" : "")
              }
              onClick={() => onPick(ym)}
            >
              {m}月
            </button>
          );
        })}
      </div>

      <div className="ns-pjump-foot">
        <button type="button" className="chip ns-chip" onClick={onToday}>
          本月
        </button>
        {(subNote || !isMobile) && <span className="ns-pjump-hint">{subNote ?? "點選月份即跳轉"}</span>}
      </div>
    </div>
  );
}

/* ───────────── 3. 選年份（YearJump） ───────────── */

function YearJumpBody({
  value,
  currentYear,
  minYear,
  maxYear,
  onPick,
  onToday,
  isMobile,
}: {
  value: number;
  currentYear: number;
  minYear?: number;
  maxYear?: number;
  onPick(year: number): void;
  onToday(): void;
  isMobile: boolean;
}) {
  const [pageStart, setPageStart] = useState(() => yearPageStartOf(value));
  const minY = minYear ?? JUMP_YEAR_MIN;
  const maxY = maxYear ?? JUMP_YEAR_MAX;
  const page = useMemo(
    () => buildYearJumpGrid(pageStart, { selectedYear: value, currentYear, minYear: minY, maxYear: maxY }),
    [pageStart, value, currentYear, minY, maxY],
  );

  return (
    <div className="ns-pjump-year">
      <div className="ns-pjump-bar">
        <button
          type="button"
          className="ns-iconbtn"
          aria-label="前 12 年"
          title="前 12 年"
          disabled={page.startYear <= minY}
          onClick={() => setPageStart((s) => Math.max(JUMP_YEAR_MIN, s - 12))}
        >
          <IconBack />
        </button>
        <span className="ns-pjump-yrange">
          {page.startYear} – {page.endYear}
        </span>
        <button
          type="button"
          className="ns-iconbtn"
          aria-label="後 12 年"
          title="後 12 年"
          disabled={page.endYear >= maxY}
          onClick={() => setPageStart((s) => Math.min(JUMP_YEAR_MAX - 11, s + 12))}
        >
          <IconChevron />
        </button>
      </div>

      <div className="opts ns-pjump-grid3" role="group" aria-label="年份">
        {page.cells.map((c) => (
          <button
            key={c.year}
            type="button"
            disabled={c.disabled}
            aria-pressed={c.isSelected}
            className={
              "status ns-pjump-cell" +
              (c.isSelected ? " on" : "") +
              (c.isCurrent ? " has-today" : "")
            }
            onClick={() => onPick(c.year)}
          >
            {c.year}年
          </button>
        ))}
      </div>

      <div className="ns-pjump-foot">
        <button type="button" className="chip ns-chip" onClick={onToday}>
          今年
        </button>
        {!isMobile && <span className="ns-pjump-hint">點選年份即跳轉</span>}
      </div>
    </div>
  );
}
