/**
 * PeriodBar——統計頁的期間列（③ 契約 §5.2-1；乙席）：分段鈕「日｜週｜月」＋ ‹ 期名 › ＋「今天」。
 * 期名以 store 的 `period`／`key` 為準（評審 #8：換期後到新結果回來之前，不能照舊結果畫出錯的期）。
 * 未來的期翻不過去（› 到本期就停，store 也夾）。桌機帶鍵帽 D／W／M 與「← → 換期」提示。
 * 鍵帽字照 manifest（`hotkeyById`＋`formatChord`，整合席登記 D-時-57 後接上；不手抄）。
 *
 * UI 丙-4 D9：自畫的 ‹ › 與「回到本期」膠囊換共用 DateNav（「今天」chip＝回到本期；箭頭的字跟著期：前一天／上一週／上個月）。
 * 動作＝鍵盤 ←／→／T 的同一支 `step`／`toCurrent`（TimetableView 的 KEY_ACTIONS 也是叫這兩支）；已在本期 › 停用、chip 原地不動。
 * 分段鈕與鍵位提示留在 DateNav 兩旁。
 */
import { useMemo, useRef, useState } from "react";
import {
  normalizeCustomStatsRange,
  periodWindow,
  type StatsPeriod,
  type StatsSortBy,
  type TimetableStatsMode,
} from "../../../domain/timetableStats";
import { addDays } from "../../../lib/date";
import { useHotkeyRevision } from "../../shell/useHotkeyRevision";
import { formatChord, hotkeyById } from "../../shell/hotkeys";
import { TT_TEXT } from "../../../store/timetableStore";
import { useTimetableStatsStore } from "../../../store/timetableStatsStore";
import { DateNav } from "../../common/DateNav";
import { DatePicker, type DateQuick } from "../../common/DatePicker";
import { IconCalendar } from "../../common/icons";
import { MobileDatePicker } from "../../common/MobileDatePicker";
import { PeriodJump } from "../../common/periodJump/PeriodJump";
import { Segmented, type SegmentedOption } from "../../common/Segmented";
import { DnTitle } from "../parts/DateNavTitle";
import { periodName, statsModeLabel, statsTodayLabel } from "./format";
import { Kbd } from "./parts";
import "./statsPeriod.css";

const MODES: readonly TimetableStatsMode[] = ["day", "week", "month", "year", "custom"];
const KEY_ID: Partial<Record<TimetableStatsMode, string>> = {
  day: "timetable.stats.day",
  week: "timetable.stats.week",
  month: "timetable.stats.month",
};
const SORT_OPTIONS: readonly SegmentedOption<StatsSortBy>[] = [
  { value: "ms", label: TT_TEXT.statsUi.sortByMs },
  { value: "count", label: TT_TEXT.statsUi.sortByCount },
];

/** 鍵帽字：manifest 有登記就照它；沒有就不畫 */
function capOf(id: string | undefined): string | null {
  if (!id) return null;
  const h = hotkeyById(id);
  return h ? formatChord(h.chords[0]).join("+") : null;
}

export function PeriodBar({ today, h, ws, desktop }: { today: string; h: number; ws: 0 | 1; desktop: boolean }) {
  useHotkeyRevision();
  const mode = useTimetableStatsStore((s) => s.mode);
  const key = useTimetableStatsStore((s) => s.key);
  const follow = useTimetableStatsStore((s) => s.followCurrent);
  const customFromRaw = useTimetableStatsStore((s) => s.customFrom);
  const customToRaw = useTimetableStatsStore((s) => s.customTo);
  const setPeriod = useTimetableStatsStore((s) => s.setPeriod);
  const jumpTo = useTimetableStatsStore((s) => s.jumpTo);
  const setCustomRange = useTimetableStatsStore((s) => s.setCustomRange);
  const sortBy = useTimetableStatsStore((s) => s.sortBy);
  const setSortBy = useTimetableStatsStore((s) => s.setSortBy);
  const step = useTimetableStatsStore((s) => s.step);
  const toCurrent = useTimetableStatsStore((s) => s.toCurrent);

  const [jumpAnchor, setJumpAnchor] = useState<HTMLElement | null>(null);
  const [pickSide, setPickSide] = useState<"from" | "to" | null>(null);
  const fromBtnRef = useRef<HTMLButtonElement>(null);
  const toBtnRef = useRef<HTMLButtonElement>(null);

  const T = TT_TEXT.statsUi;
  const shell = desktop ? "desktop" : "mobile";

  const stepMode = mode === "custom" ? ("week" as StatsPeriod) : mode;
  const curKey = periodWindow(stepMode, today, h, ws).key;
  const shownKey = follow ? curKey : key;
  const isCur = shownKey === curKey;
  const canNext = shownKey < curKey;
  const pn = periodName(stepMode, shownKey, today, h, ws);

  const normCustom = useMemo(
    () => normalizeCustomStatsRange({ from: customFromRaw, to: customToRaw }, today),
    [customFromRaw, customToRaw, today],
  );
  const preset7From = addDays(today, -6);
  const preset30From = addDays(today, -29);
  const isPreset7 = normCustom.from === preset7From && normCustom.to === today;
  const isPreset30 = normCustom.from === preset30From && normCustom.to === today;

  const quickFrom: DateQuick[] = useMemo(
    () => [
      { label: "7 天前", day: preset7From },
      { label: "30 天前", day: preset30From },
      { label: "月初", day: `${today.slice(0, 7)}-01` },
    ],
    [preset7From, preset30From, today],
  );
  const quickTo: DateQuick[] = useMemo(
    () => [
      { label: "今天", day: today },
      { label: "昨天", day: addDays(today, -1) },
    ],
    [today],
  );

  return (
    <div className="ns-tt-stats-pbar ns-washi-strip">
      <span className="ns-tt-stats-seg" role="group" aria-label={T.periodGroup}>
        {MODES.map((m) => {
          const cap = desktop ? capOf(KEY_ID[m]) : null;
          return (
            <button
              type="button"
              key={m}
              aria-pressed={mode === m}
              className={mode === m ? "is-on" : ""}
              onClick={() => {
                setJumpAnchor(null);
                setPickSide(null);
                setPeriod(m);
              }}
            >
              {statsModeLabel(m)}
              {cap && <Kbd k={cap} />}
            </button>
          );
        })}
      </span>

      {mode !== "custom" ? (
        <DateNav
          className="ns-tt-dnav"
          unit={mode}
          label="翻期間"
          todayLabel={statsTodayLabel(mode)}
          title={<DnTitle text={pn.name} tag={pn.tag} />}
          onPrev={() => step(-1)}
          onNext={() => step(1)}
          nextDisabled={!canNext}
          onToday={() => {
            if (!isCur) toCurrent();
          }}
          isToday={isCur}
          onTitle={(el) => setJumpAnchor(el)}
          titleExpanded={jumpAnchor !== null}
        />
      ) : (
        <div className="ns-tt-stats-custom" role="group" aria-label="自訂統計區間">
          <div className="ns-tt-stats-presets">
            <button
              type="button"
              className={"chip ns-chip ns-tt-preset" + (isPreset7 ? " is-on" : "")}
              aria-pressed={isPreset7}
              onClick={() => setCustomRange(preset7From, today)}
            >
              近 7 天
            </button>
            <button
              type="button"
              className={"chip ns-chip ns-tt-preset" + (isPreset30 ? " is-on" : "")}
              aria-pressed={isPreset30}
              onClick={() => setCustomRange(preset30From, today)}
            >
              近 30 天
            </button>
          </div>
          <div className="ns-tt-stats-range">
            <button
              ref={fromBtnRef}
              type="button"
              className={"chip ns-chip ns-tt-datebtn" + (pickSide === "from" ? " is-on" : "")}
              aria-haspopup="dialog"
              aria-expanded={pickSide === "from"}
              onClick={() => setPickSide((s) => (s === "from" ? null : "from"))}
            >
              <IconCalendar size={13} />
              <span>起 {normCustom.from}</span>
            </button>
            <span className="ns-tt-range-tilde" aria-hidden="true">
              ～
            </span>
            <button
              ref={toBtnRef}
              type="button"
              className={"chip ns-chip ns-tt-datebtn" + (pickSide === "to" ? " is-on" : "")}
              aria-haspopup="dialog"
              aria-expanded={pickSide === "to"}
              onClick={() => setPickSide((s) => (s === "to" ? null : "to"))}
            >
              <IconCalendar size={13} />
              <span>迄 {normCustom.to}</span>
            </button>
          </div>
        </div>
      )}

      <Segmented
        compact
        aria-label={T.sortGroup}
        options={SORT_OPTIONS}
        value={sortBy}
        onChange={setSortBy}
        className="ns-tt-stats-sortseg"
      />
      {desktop && mode !== "custom" && <span className="ns-tt-stats-keys">{T.keysHint()}</span>}

      {jumpAnchor !== null && mode === "day" && (
        <PeriodJump
          unit="day"
          anchor={jumpAnchor}
          value={shownKey}
          today={today}
          maxDate={today}
          onPickDay={(d) => jumpTo(d)}
          onClose={() => setJumpAnchor(null)}
          shell={shell}
          backId="timetable.stats.jump"
        />
      )}
      {jumpAnchor !== null && mode === "week" && (
        <PeriodJump
          unit="week"
          anchor={jumpAnchor}
          value={shownKey}
          today={today}
          weekStart={ws}
          maxDate={today}
          onPickWeek={(wk) => jumpTo(wk)}
          onToday={() => toCurrent()}
          onClose={() => setJumpAnchor(null)}
          shell={shell}
          backId="timetable.stats.jump"
        />
      )}
      {jumpAnchor !== null && mode === "month" && (
        <PeriodJump
          unit="month"
          anchor={jumpAnchor}
          value={shownKey.slice(0, 7)}
          currentMonth={today.slice(0, 7)}
          today={today}
          maxMonth={today.slice(0, 7)}
          onPickMonth={(ym) => jumpTo(`${ym}-01`)}
          onToday={() => toCurrent()}
          onClose={() => setJumpAnchor(null)}
          shell={shell}
          backId="timetable.stats.jump"
        />
      )}
      {jumpAnchor !== null && mode === "year" && (
        <PeriodJump
          unit="year"
          anchor={jumpAnchor}
          value={Number(shownKey.slice(0, 4))}
          currentYear={Number(today.slice(0, 4))}
          maxYear={Number(today.slice(0, 4))}
          onPickYear={(y) => jumpTo(`${String(y).padStart(4, "0")}-01-01`)}
          onToday={() => toCurrent()}
          onClose={() => setJumpAnchor(null)}
          shell={shell}
          backId="timetable.stats.jump"
        />
      )}

      {mode === "custom" &&
        pickSide === "from" &&
        (desktop ? (
          <DatePicker
            label="選擇起始日"
            value={normCustom.from}
            max={normCustom.to}
            today={today}
            quick={quickFrom}
            markValue
            anchor={fromBtnRef.current}
            onPick={(d) => {
              setCustomRange(d, normCustom.to);
              setPickSide(null);
            }}
            onClose={() => setPickSide(null)}
          />
        ) : (
          <MobileDatePicker
            title="選擇起始日"
            value={normCustom.from}
            max={normCustom.to}
            today={today}
            quick={quickFrom}
            backId="timetable.stats.customFrom"
            backKind="sheet"
            onPick={(d) => {
              setCustomRange(d, normCustom.to);
              setPickSide(null);
            }}
            onClose={() => setPickSide(null)}
          />
        ))}

      {mode === "custom" &&
        pickSide === "to" &&
        (desktop ? (
          <DatePicker
            label="選擇結束日"
            value={normCustom.to}
            min={normCustom.from}
            max={today}
            today={today}
            quick={quickTo}
            markValue
            anchor={toBtnRef.current}
            onPick={(d) => {
              setCustomRange(normCustom.from, d);
              setPickSide(null);
            }}
            onClose={() => setPickSide(null)}
          />
        ) : (
          <MobileDatePicker
            title="選擇結束日"
            value={normCustom.to}
            min={normCustom.from}
            max={today}
            today={today}
            quick={quickTo}
            backId="timetable.stats.customTo"
            backKind="sheet"
            onPick={(d) => {
              setCustomRange(normCustom.from, d);
              setPickSide(null);
            }}
            onClose={() => setPickSide(null)}
          />
        ))}
    </div>
  );
}
