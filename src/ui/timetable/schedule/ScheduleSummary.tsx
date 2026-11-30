/**
 * ScheduleSummary——日程頂上的日期列與一行總結（④ 契約 §5.1、D-時-72、83；乙席）。
 * 長相＝原型 v-h.js navHtml／sumHtml（.vh-nav／.vh-sum）→ 正式版 `.ns-tt-sched-nav`／`.ns-tt-sched-sum`（timetable.css §L）。
 *
 * - 日期列：DateNav ‹「10/20（一）」＋今天／昨天／明天 › ＋「今天」chip（UI 丙-4 D9）。跟軸共用 `timetableStore.dayKey`。
 *   日程可以往未來翻（D-時-79：今天以後能排），所以 › 不像軸那樣停在今天。
 * - 總結：今天與過去＝`schedPlanned`（「排了 6 件・済 3・只記時間 1・準點 2」，D-時-83 改題）、未來＝`schedFuture`；排了 0 件 ⇒ 不出總結、改一句空狀態（`schedEmpty`）。
 *   數字照 TT_TEXT 的字、只把數字抬成粗體（＝原型 .vh-sumline b）。過去的日子多一行淡字「過去的日子只能看…」。
 */
import { Fragment, useEffect, useState } from "react";
import { TT_TEXT, useTimetableStore } from "../../../store/timetableStore";
import { MIN, fmtDur } from "../../../domain/timetable";
import { DateNav } from "../../common/DateNav";
import { PeriodJump } from "../../common/periodJump/PeriodJump";
import { Segmented } from "../../common/Segmented";
import { DnTitle } from "../parts/DateNavTitle";
import { SCHED_UI, mdw, splitNums } from "./scheduleModel";
import { RT_UI } from "./routineModel"; // ⑦ C 席
import { RoutinePicker } from "./RoutinePicker"; // ⑦ C 席
import { threeDaysOf, weekDaysOf } from "./ScheduleWeekGrid";
import type { ScheduleMode } from "../../../store/timetableScheduleStore";
import type { SchedulePage } from "./useSchedulePage";

const shortMd = (key: string): string => {
  const [, m, d] = key.split("-").map(Number);
  return `${m}/${d}`;
};

/**
 * UI 丙-4 D9：自畫的 ‹ › 與「回到今天」膠囊換共用 DateNav（兩殼同一顆）。動作＝`page.stepDay`／`page.toToday`
 * （＝鍵盤 ←／→／T 走的同一支 setDayKey）；日程能翻到未來 ⇒ › 不停用；「今天」chip 已在今天就原地不動。
 * 第三梯（討論 6 方案 A）：右側加上「單日 ｜ 週時段（手機：三日時段）」切換。
 */
export function ScheduleNav({ page }: { page: SchedulePage }) {
  const { dayKey, todayKey, scheduleMode, setScheduleMode, shell } = page;
  const setDayKey = useTimetableStore((s) => s.setDayKey);
  const desk = shell === "desktop";
  const isWeek = scheduleMode === "week";
  // 桌機週時段（ScheduleWeekGrid.weekDaysOf）固定週一～週日顯示；手機三日時段與單日模式皆以單日為基準跳轉（不設 maxDate，支援排未來日期）
  const useWeekJump = isWeek && desk;
  const [jumpAnchor, setJumpAnchor] = useState<HTMLElement | null>(null);
  const jumpOpen = jumpAnchor !== null;
  useEffect(() => {
    setJumpAnchor(null);
  }, [dayKey, scheduleMode]);

  const spanDays = isWeek ? (desk ? weekDaysOf(dayKey) : threeDaysOf(dayKey)) : [dayKey];
  const isToday = isWeek ? spanDays.includes(todayKey) : dayKey === todayKey;
  const step = isWeek ? (desk ? 7 : 3) : 1;
  const titleText = isWeek ? `${shortMd(spanDays[0])} – ${shortMd(spanDays[spanDays.length - 1])}` : mdw(dayKey);
  const tag = isWeek
    ? isToday
      ? "本週"
      : null
    : dayKey === page.date
      ? page.dayTag
      : isToday
        ? TT_TEXT.schedToday
        : null;
  return (
    <div className="ns-tt-sched-nav">
      <DateNav
        className="ns-tt-dnav"
        unit={useWeekJump ? "week" : "day"}
        title={<DnTitle text={titleText} tag={tag} />}
        onPrev={() => page.stepDay(-step)}
        onNext={() => page.stepDay(step)}
        onToday={() => {
          if (!isToday || dayKey !== todayKey) page.toToday();
        }}
        isToday={isToday && dayKey === todayKey}
        onTitle={(el) => setJumpAnchor((cur) => (cur ? null : el))}
        titleExpanded={jumpOpen}
      />
      {jumpOpen &&
        (useWeekJump ? (
          <PeriodJump
            unit="week"
            anchor={jumpAnchor}
            value={dayKey}
            today={todayKey}
            weekStart={1}
            onPickWeek={(wk) => void setDayKey(wk)}
            onToday={page.toToday}
            onClose={() => setJumpAnchor(null)}
            backId="timetable.sched.jumpWeek"
          />
        ) : (
          <PeriodJump
            unit="day"
            anchor={jumpAnchor}
            value={dayKey}
            today={todayKey}
            onPickDay={(d) => void setDayKey(d)}
            onClose={() => setJumpAnchor(null)}
            backId="timetable.sched.jumpDay"
          />
        ))}
      <Segmented
        className="ns-tt-sched-modeseg"
        aria-label="日程時段檢視模式"
        value={scheduleMode}
        onChange={(v) => setScheduleMode(v as ScheduleMode)}
        options={[
          { value: "day", label: "單日" },
          { value: "week", label: desk ? "週時段" : "三日時段" },
        ]}
      />
    </div>
  );
}

/** 一行總結：數字抬成粗體、「・」淡掉（＝原型 .vh-sumline b） */
function SumLine({ text }: { text: string }) {
  return (
    <p className="ns-tt-sched-sumline">
      {splitNums(text).map((p, i) =>
        p.num ? (
          <b key={i} className="ns-tt-num">
            {p.t}
          </b>
        ) : (
          <Fragment key={i}>{p.t.split("・").map((x, j) => (j === 0 ? x : [<i key={"s" + j}>・</i>, x]))}</Fragment>
        ),
      )}
    </p>
  );
}

export function ScheduleSummary({ page }: { page: SchedulePage }) {
  const { summary, isFuture } = page.cmp;
  const loaded = page.grid !== null && page.grid.date === page.date;
  const estSuffix = !isFuture && summary.plannedMin > 0 ? `・預計 ${fmtDur(summary.plannedMin * MIN)}` : "";
  const text = !loaded
    ? " "
    : summary.planned === 0
      ? null
      : isFuture
        ? TT_TEXT.schedFuture(summary.planned, summary.plannedMin * MIN, summary.noEstimate)
        : `${TT_TEXT.schedPlanned(summary.planned, summary.stamped, summary.timedOnly, summary.onTime)}${estSuffix}`;
  // ⑦（C 席）：作息那一句（「作息 8 段・照表 5」；0 段不印；未來日只寫段數）。桌機接在車票那句後面；
  // 手機另起第二行：〔作息：工作日 ▾〕8 段・照表 5（原型回報 2：鈕已經寫「作息」）
  const rs = loaded ? page.routineSummary : null;
  const desk = page.shell === "desktop";
  return (
    <div className={"ns-tt-sched-sum" + (page.isPast ? " is-past" : "")}>
      {text === null ? (
        <p className="ns-tt-sched-sumline is-empty">{TT_TEXT.schedEmpty}</p>
      ) : (
        <SumLine text={desk && rs && text !== " " ? `${text}・${rs.text}` : text} />
      )}
      {desk && text === null && rs && <SumLine text={rs.text} />}
      {!desk && (
        <div className="ns-tt-sumrt">
          <RoutinePicker page={page} />
          {rs && <SumLine text={RT_UI.sumMobile(rs.total, rs.ok)} />}
        </div>
      )}
      {page.isPast && <p className="ns-tt-sched-ro">{SCHED_UI.pastNote}</p>}
    </div>
  );
}
