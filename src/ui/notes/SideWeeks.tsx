/**
 * SideWeeks——書封頁務件裡的「近 12 週」方格（桌機；旅客筆記車次③契約 §5.1、D-筆-45 ＋ v1.49 3A-6 居中月份連動 D-1.47-9）。
 *
 *   h2.sub「翻日・近 12 週」（跳至舊月份時動態顯示如「翻日・4月–6月」＋右側輕巧書封鈕「回近期」）
 *   `div.ns-notes-weekgrid`：一欄一週（12 欄）、由上到下照 `uiStore.weekStart` 排七天；格 12×12、間距 3
 *   格＝`button.ns-notes-wk[.has][.today][.sel]`（未來 disabled）：寫過＝填墨、沒寫＝書封 hover 底、今天外框金、選中金菱形在格下
 *   aria-label「10 月 5 日，有日記」；只分「寫過／沒寫」兩階（不分深淺）
 *   點格＝ await notesFlush（存正在打的字、非空草稿）→ `setDiaryDay(day)`
 *   連動規則（`computeDiaryWeekGridWindow`）：
 *     - 已在當前 84 格內點選絕不重排晃動；
 *     - 跳出格外至舊月份時，以所選月份中段居中對齊（選 5 月＝顯示 4～6 月，遇今天夾頂不畫未來），並自動載入該 84 天的二元記號；
 *     - 點「回近期」或頁首「今天」回到 `recentRange`。
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useNotesStore } from "../../store/notesStore";
import { useUiStore } from "../../store/uiStore";
import { addDays, todayKey } from "../../lib/date";
import {
  computeDiaryWeekGridWindow,
  diaryWeekGridDays,
  diaryWeekGridRange,
  fmtDiaryWeekGridCaption,
  fmtMonthDay,
} from "../../domain/notes";
import { notesFlush } from "./notesFlush";

export function SideWeeks() {
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const weekStart = useUiStore((s) => s.weekStart);
  const recentMarks = useNotesStore((s) => s.weekMarks);
  const weekRangeMarks = useNotesStore((s) => s.weekRangeMarks);
  const diaryToc = useNotesStore((s) => s.diaryToc);
  const diaryDay = useNotesStore((s) => s.diaryDay);
  const diaryJumpTick = useNotesStore((s) => s.diaryJumpTick);
  const today = todayKey(dayStartHour);

  const recentRange = useMemo(() => diaryWeekGridRange(today, weekStart), [today, weekStart]);
  const [range, setRange] = useState<[string, string]>(
    () =>
      computeDiaryWeekGridWindow({
        today,
        weekStart,
        targetDay: diaryDay,
        currentRange: null,
      }).range,
  );

  const [focusDay, setFocusDay] = useState<string | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const moveDom = useRef(false);

  // 切日線跨日或週首設定變更時，重新對齊週格邊界並重載近期記號
  const prevTodayWeekRef = useRef(`${today}|${weekStart}`);
  useEffect(() => {
    void useNotesStore.getState().loadWeekMarks();
    const sig = `${today}|${weekStart}`;
    if (prevTodayWeekRef.current !== sig) {
      prevTodayWeekRef.current = sig;
      setRange(
        computeDiaryWeekGridWindow({
          today,
          weekStart,
          targetDay: diaryDay,
          currentRange: null,
        }).range,
      );
    }
  }, [today, weekStart, diaryDay]);

  // 當 diaryDay 或明確跳轉計數器變化時，依「格內不晃動 × 格外居中 × 遇今夾頂」規則同步視窗
  const prevDayJumpRef = useRef(`${diaryDay}|${diaryJumpTick}`);
  useEffect(() => {
    const sig = `${diaryDay}|${diaryJumpTick}`;
    if (prevDayJumpRef.current === sig) return;
    prevDayJumpRef.current = sig;
    setRange((prev) => {
      const next = computeDiaryWeekGridWindow({
        today,
        weekStart,
        targetDay: diaryDay,
        currentRange: prev,
      }).range;
      return next[0] === prev[0] && next[1] === prev[1] ? prev : next;
    });
  }, [diaryDay, diaryJumpTick, today, weekStart]);

  const isRecent = range[0] === recentRange[0] && range[1] === recentRange[1];
  const caption = useMemo(
    () => fmtDiaryWeekGridCaption(range, recentRange, today),
    [range, recentRange, today],
  );
  const days = useMemo(() => diaryWeekGridDays(range), [range]);

  const rangeKey = `${range[0]}..${range[1]}`;
  const cachedHistoricalMarks = !isRecent ? weekRangeMarks[rangeKey] : undefined;

  useEffect(() => {
    if (isRecent || cachedHistoricalMarks !== undefined) return;
    void useNotesStore.getState().loadWeekRangeMarks(range[0], range[1]);
  }, [isRecent, cachedHistoricalMarks, range]);

  // 非近期視窗在 listDiaryMarks 非同步回傳前的首幀，由已就緒的 diaryToc 即時推導保底記號，徹底消除空閃
  const fallbackHistoricalMarks = useMemo(() => {
    if (isRecent || cachedHistoricalMarks !== undefined) return {};
    const out: Record<string, number> = {};
    for (const it of diaryToc) {
      if (it.entry_date >= range[0] && it.entry_date <= range[1]) {
        out[it.entry_date] = (out[it.entry_date] ?? 0) + 1;
      }
    }
    return out;
  }, [isRecent, cachedHistoricalMarks, diaryToc, range]);

  const marks = isRecent ? recentMarks : (cachedHistoricalMarks ?? fallbackHistoricalMarks);

  const maxSelectable = days[days.length - 1] < today ? days[days.length - 1] : today;
  const inGrid = (d: string) => d >= days[0] && d <= maxSelectable;
  const cur = focusDay && inGrid(focusDay) ? focusDay : inGrid(diaryDay) ? diaryDay : maxSelectable;

  useEffect(() => {
    if (!moveDom.current) return;
    moveDom.current = false;
    gridRef.current?.querySelector<HTMLElement>(`[data-day="${cur}"]`)?.focus({ preventScroll: true });
  }, [cur]);

  const pick = async (day: string) => {
    setFocusDay(day);
    await notesFlush.fn?.();
    void useNotesStore.getState().setDiaryDay(day, { openBackfillIfEmpty: day < today });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const step = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    const next = addDays(cur, step);
    if (!inGrid(next)) return;
    moveDom.current = true;
    setFocusDay(next);
  };

  return (
    <div className="ns-notes-weeks" role="group" aria-label={isRecent ? "近 12 週的日記" : `${caption} 的日記`}>
      {/* 丁 D-主-237 ＋ v1.49 3A-6：非近期視窗動態顯示月份區間並浮現「回近期」書封按鈕 */}
      <div className="ns-notes-weekhead">
        <h2 className="sub ns-notes-auxcap">
          <b>翻日</b>・<span className="ns-notes-weekcap">{caption}</span>
        </h2>
        {!isRecent && (
          <button
            type="button"
            className="ns-notes-weekback"
            title="將 12 週方格切回近期"
            onClick={() => {
              setFocusDay(null);
              setRange(recentRange);
            }}
          >
            回近期
          </button>
        )}
      </div>
      <div ref={gridRef} className="ns-notes-weekgrid" onKeyDown={onKeyDown}>
        {days.map((d) => {
          const has = (marks[d] ?? 0) > 0;
          const future = d > today;
          const cls = ["ns-notes-wk", has && "has", d === today && "today", d === diaryDay && "sel"]
            .filter(Boolean)
            .join(" ");
          return (
            <button
              key={d}
              type="button"
              data-day={d}
              className={cls}
              disabled={future}
              tabIndex={d === cur ? 0 : -1}
              aria-label={`${fmtMonthDay(d)}，${has ? "有日記" : "沒寫"}${d === today ? "（今天）" : ""}`}
              aria-current={d === diaryDay ? "date" : undefined}
              title={`${fmtMonthDay(d)}${has ? `・${marks[d]} 篇` : ""}`}
              onClick={() => void pick(d)}
            />
          );
        })}
      </div>
      <p className="ns-notes-weekfoot">點格子跳到當天・點上方日期可選更早的日子</p>
    </div>
  );
}
