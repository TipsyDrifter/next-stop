/**
 * LongRunPanel——「確認到站時刻」面板（原「其實到幾點」；v1.40 D-1.40-4／回饋 13 溫和車掌語氣＋1～2 下直覺操作重構）。
 *
 * 兩段式零多餘點擊流程（無黏底確認鈕）：
 *   1. 第一區（1 下完成）：頂部獨立醒目單鍵確認鈕
 *      - 運行中：「✓ 照實記錄 · 繼續計時」（沒有忘記按，繼續跑「{分類}」）
 *      - 已結束：「✓ 照實記錄 · 保留原長（{已跑時長}）」
 *      點擊立即呼叫 `resolveLongRun(block.id, end, "keep")` 並收面板。
 *   2. 第二區（1～2 下完成，常駐展開、絕不因上次選 keep 而隱藏）：
 *      - 分隔小標：「或於指定時刻到站」
 *      - 到站時刻列：常駐可見 `Stepper`（預設 `longRunDefaultEnd`）＋ 3 顆合法區間快選膠囊（`依預估 HH:MM`、`30 分前`、`1 小時前`）
 *      - 1 下留白鈕：「{HH:MM} 到站，後續留白」→ 點擊立即 `resolveLongRun(block.id, effEnd, "gap")`
 *      - 常駐攤開 `CategoryGrid`（「或從 {HH:MM} 起改記為：」）→ 點任一分類格立即 `resolveLongRun(block.id, effEnd, "cat", pickedCatId)`
 */
import { useRef, useState } from "react";
import type { ClockInputHandle } from "../../common/ClockInput";
import {
  MIN,
  blockThresholdOf,
  durOf,
  fmtClock,
  fmtDur,
  longRunDefaultEnd,
  msOf,
  toSpan,
} from "../../../domain/timetable";
import { shiftClockToCalendarDay } from "../../../domain/timetableClockInput";
import { linkLabelOf, taskEstimateOf } from "../../../domain/timetableLink";
import { resolveBlockSchedule } from "../../../domain/timetableScheduledEnd";
import { toDateKey } from "../../../lib/date";
import { TT_TEXT, useTimetableStore } from "../../../store/timetableStore";
import { useUiStore } from "../../../store/uiStore";
import { CategoryGrid } from "../parts/CategoryGrid";
import {
  BlockDateButton,
  Opt,
  Opts,
  Row,
  Stepper,
  Sub,
  clamp,
  clockDraftsOk,
  useBlock,
  useNowOnce,
  usePanelRefDay,
  type PanelProps,
} from "./controls";

export function LongRunPanel(_props: PanelProps) {
  const now = useNowOnce();
  const sheet = useTimetableStore((s) => s.sheet);
  const blockId = sheet?.kind === "longRun" ? sheet.blockId : "";
  const block = useBlock(blockId);
  const catById = useTimetableStore((s) => s.catById);
  const longRunMaxMin = useTimetableStore((s) => s.longRunMaxMin);
  const resolveLongRun = useTimetableStore((s) => s.resolveLongRun);
  const linkInfo = useTimetableStore((s) => s.linkInfo);
  const dayStartHour = useUiStore((s) => s.dayStartHour);

  const rootRef = useRef<HTMLDivElement>(null);
  const clockRef = useRef<ClockInputHandle | null>(null);

  const cat = block ? (catById[block.category_id] ?? null) : null;
  const span = block ? toSpan(block) : null;
  const ended = block !== null && block.ended_at !== null;
  const sched = block && !ended ? resolveBlockSchedule(block, linkInfo, dayStartHour) : null;
  const effTaskEst = block ? (sched ? sched.durationMin : taskEstimateOf(block, linkInfo)) : null;
  const th = block
    ? blockThresholdOf(
        ended,
        block.estimate_min,
        cat,
        longRunMaxMin,
        effTaskEst,
      )
    : null;
  const threshold = th?.min ?? null;
  const effSchedEnd = !ended && th?.source === "task" ? (sched?.scheduledEndMs ?? null) : null;
  const cap = block ? (block.ended_at !== null ? msOf(block.ended_at) : now) : now;
  const lo = span ? span.start + MIN : 0;
  const hi = Math.max(lo, cap - MIN);

  const [end, setEnd] = useState<number>(() =>
    span
      ? clamp(
          threshold !== null
            ? longRunDefaultEnd(span, threshold, now, effSchedEnd)
            : Math.round((span.start + cap) / 2 / MIN) * MIN,
          lo,
          hi,
        )
      : 0,
  );
  const [pinnedEndDay, setPinnedEndDay] = useState<string | null>(null);
  const refDay = usePanelRefDay(span ? span.start : now);
  const todayCalKey = toDateKey(new Date(now));
  const setEndSynced = (next: number): void => {
    const clamped = clamp(next, lo, hi);
    setEnd(clamped);
    if (pinnedEndDay && toDateKey(new Date(clamped)) !== pinnedEndDay) {
      setPinnedEndDay(null);
    }
  };
  const pickEndDay = (dk: string): void => {
    const next = shiftClockToCalendarDay(end, dk, lo, hi);
    setEnd(next);
    setPinnedEndDay(toDateKey(new Date(next)));
  };

  if (!block || !span) {
    return (
      <div className="ns-tt-panel">
        <Sub>找不到這一班</Sub>
      </div>
    );
  }

  const name = cat?.name ?? "？";
  const elapsedText = fmtDur(durOf(span, now));
  const thText = th ? fmtDur(th.min * MIN) : "";

  const summaryText =
    th === null
      ? `這班已連續記錄 ${elapsedText}`
      : th.source === "task"
        ? TT_TEXT.LONG_RUN_TASK(linkLabelOf(block, linkInfo) ?? "任務", thText, elapsedText)
        : th.source === "estimate"
          ? `本班預計 ${thText}，目前累計 ${elapsedText}`
          : th.source === "category"
            ? `「${name}」平時約 ${thText}，這班已累計 ${elapsedText}`
            : `這班已連續記錄 ${elapsedText}`;

  const estEnd =
    threshold !== null
      ? effSchedEnd !== null
        ? Math.max(effSchedEnd, span.start + threshold * MIN)
        : span.start + threshold * MIN
      : null;
  const showEstQuick = estEnd !== null && estEnd >= lo && estEnd <= hi;
  const t30 = cap - 30 * MIN;
  const show30m = t30 >= lo && t30 <= hi;
  const t60 = cap - 60 * MIN;
  const show60m = t60 >= lo && t60 <= hi;

  const applyCut = (choice: "gap" | "cat", pickedCatId?: string): void => {
    if (!clockDraftsOk(rootRef.current)) return;
    const flushed = clockRef.current?.flush();
    if (flushed === null) return;
    const effEnd = clamp(flushed ?? end, lo, hi);
    void resolveLongRun(block.id, effEnd, choice, pickedCatId);
  };

  return (
    <div ref={rootRef} className="ns-tt-panel ns-tt-panel-longrun">
      <Sub>{summaryText}</Sub>

      {/* 第一區（1 下完成）：照實記錄，繼續計時或保留原長 */}
      <button
        type="button"
        className="ns-tt-lr-keep"
        data-tt-drop-draft=""
        onClick={() => void resolveLongRun(block.id, end, "keep")}
      >
        <span className="ns-tt-lr-keep-main">
          <span className="ns-tt-lr-keep-check" aria-hidden="true">
            ✓
          </span>
          <span>
            {ended ? `照實記錄 · 保留原長（${elapsedText}）` : "照實記錄 · 繼續計時"}
          </span>
        </span>
        <small className="ns-tt-lr-keep-sub">
          {ended ? `這段時間都在「${name}」，直接歸入紀錄` : `沒有忘記按，繼續跑「${name}」`}
        </small>
      </button>

      {/* 第二區（1～2 下完成）：常駐展開到站時刻與後續處理 */}
      <div className="ns-tt-lr-div" role="separator">
        <span>或於指定時刻到站</span>
      </div>

      <Row k="到站" time>
        <Stepper
          value={end}
          lo={lo}
          hi={hi}
          onChange={setEndSynced}
          label="到站時刻"
          refDay={refDay}
          calendarDay={pinnedEndDay ?? undefined}
          dateLabel="none"
          handleRef={clockRef}
        />
        <BlockDateButton
          valueMs={end}
          refDay={refDay}
          min={toDateKey(new Date(lo))}
          max={toDateKey(new Date(hi))}
          today={todayCalKey}
          label="到站日期"
          onPickDay={pickEndDay}
        />
        {(showEstQuick || show30m || show60m) && (
          <Opts>
            {showEstQuick && estEnd !== null && (
              <Opt solid dropDraft on={end === estEnd} onClick={() => setEndSynced(estEnd)}>
                依預估 {fmtClock(estEnd)}
              </Opt>
            )}
            {show30m && (
              <Opt solid dropDraft on={end === t30} onClick={() => setEndSynced(t30)}>
                30 分前
              </Opt>
            )}
            {show60m && (
              <Opt solid dropDraft on={end === t60} onClick={() => setEndSynced(t60)}>
                1 小時前
              </Opt>
            )}
          </Opts>
        )}
      </Row>

      <button
        type="button"
        className="ns-btn btn-ghost ns-tt-lr-gap"
        onClick={() => applyCut("gap")}
      >
        <span className="ns-tt-lr-gap-main">
          <b className="ns-tt-num">{fmtClock(end)}</b> 到站，後續留白
        </span>
        <small className="ns-tt-lr-gap-sub">之後可隨時補記</small>
      </button>

      <div className="ns-tt-lr-catsec">
        <div className="ns-tt-lr-catlbl">
          或從 <b className="ns-tt-num">{fmtClock(end)}</b> 起改記為：
        </div>
        <CategoryGrid
          selected={null}
          onPick={(pickedCatId) => applyCut("cat", pickedCatId)}
          compact
        />
      </div>
    </div>
  );
}
