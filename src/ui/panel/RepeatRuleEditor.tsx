/**
 * 側板「重複」區段（M3 ④ WP3）——掛／改／清除重複規則的**唯一 UI 入口**，以及定期券的班次検印。
 *
 * 沒有原型可逐字移植（原型時代還沒有重複引擎）→ 只拼既有元件（模式／頻率＝共用 Segmented 經 ./Choice、起算日＝共用 DateChip〔UI 丙-3〕、NumberField／
 * FieldRow／SectionRule）與 techo 語彙（`.opts .status` 小方標當星期 chip），不自創視覺。
 * 區段小標右側的淡注記（SectionRule 的 aside）＝ describeRule 的一句話收據，與今日列／大綱列同一句。
 *
 * 規則與草稿只有一份（手機殼班 D-主-82）：純規則在 `./panelRules`、草稿的寫回在 `./useRepeatDraft`，手機詳情頁的重複段用同一份。
 * 資料流：草稿（Draft）→ buildRule → 去抖 400ms → `nodeStore.setRepeatRule`（ActionResult 失敗吐 toast 並還原草稿）。
 *   ⚠ 規則不完整（每週還沒選星期／每月沒填日／完成後沒填天數／結束條件沒填好）**不送**——送出去 parseRule 會 null，
 *     等於把票清成乘車券。這種狀態在 aside 印一句提示，等主人補齊。
 *   ⚠ 「是不是定期券」一律 `parseRule(repeat_rule) !== null`，不看欄位非空
 *     （種子的 legacy 文字票「量體重記錄」必須顯示為「不重複」的乘車券）。
 *
 * 班次的済／運休不走 nodes.status：済＝`setCompleted`（repository 自動落在目前班次上）、
 * 運休＝`skipOccurrence`（不動 status、不寫済事件）；目前班次結局讀 `nodeStore.currentOccurrences[id]`
 * （undefined＝這班還沒交代），與今日列的 `TodayRow.occurrence` 是同一把尺。
 * 只改這一班的日期（⑥ D-主-295）＝検印區的「本班日期」列，寫入走 nodeFlows.moveRunFlow（推遲小卡、手機 ⋯、行程表拖曳同一支）。
 *
 * 列車／車廂有子項也能掛重複（⑥ D-主-298：子項＝每一班要做的步驟）；定期券底下不能再掛定期券由 repository 擋，useRepeatDraft 把原句 toast 出來。
 */
import { useEffect, useRef, useState } from "react";
import { WEEKDAY_LABEL, WEEKDAY_ORDER, parseRule, runOrigin, type NodeRow } from "../../domain";
import type { UpcomingRunItem } from "../../domain/repeat";
import { effectiveTime, isTimeOverridden } from "../../domain/scheduledTime";
import { REPEATABLE_KINDS } from "../../data";
import { todayKey } from "../../lib/date";
import { useNodeStore } from "../../store/nodeStore";
import { useUiStore } from "../../store/uiStore";
import { Choice } from "./Choice";
import { DateChip } from "../common/DateChip";
import { shortDayKey } from "../common/DatePicker";
import { IconClock } from "../common/icons";
import { DesktopSeatPicker, releaseSeatedFlow } from "../common/seating";
import "../common/seating/flexible-seating.css";
import { CommitInput, FieldRow, NumberField, SectionRule } from "./fields";
import { ClockField, LengthField, RunTimeRow, TimeSpanField } from "./TimeField";
import { TimeTriggerPill } from "./ScheduleSummaryRow";
import { moveRunFlow, resetRunTimeFlow } from "../outline/nodeFlows";
import {
  ACTIVE_MODE_OPTIONS,
  COUNT_MAX,
  END_OPTIONS,
  FREQ_OPTIONS,
  INTERVAL_UNIT,
  LAST_WEEKDAY_WHY,
  intervalMax,
  mdwText,
  pickEnd,
  pickFreq,
  repeatAside,
  runDateBounds,
  switchMode,
  toggleWeekday,
  type RepeatDraft,
} from "./panelRules";
import {
  applyFareFlow,
  toggleFutureRunSkipFlow,
  useDoneRuns,
  useRepeatDraft,
  useSeatedTicketNames,
  useUpcomingRuns,
  type RepeatDraftController,
} from "./useRepeatDraft";

export { applyFareFlow };

/* ───────────── 兩殼共用的小規則 ───────────── */

/* ───────────── 票種＋重複（草稿共用） ───────────── */

/**
 * 側板的重複規則草稿（收官磨光 Q1）：「票種」列與「重複」段吃同一份草稿——兩份各自去抖寫回會互相蓋掉。
 * 手機詳情頁同一個形狀（TaskFields 呼叫 useRepeatDraft、往下傳給票種列與 MobileRepeatSection）。
 */
export function usePanelRepeat(node: NodeRow): PanelRepeat {
  return useRepeatDraft(node);
}

export type PanelRepeat = RepeatDraftController;

/* ───────────── 重複區段 ───────────── */

/**
 * 「重複」區段（⑥ D-主-297 多間隔與結束；v1.40 D-1.40-1 / D-1.40-2 整合每班時刻與單行可收合預計時長）。
 * 不可重複的 kind（支線／路線…）直接不畫。草稿由呼叫端的 usePanelRepeat 給（與「票種」列共用一份）。
 */
export function RepeatSection({ node, repeat }: { node: NodeRow; repeat: PanelRepeat }) {
  const updateNode = useNodeStore((s) => s.updateNode);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const { draft, push } = repeat;
  const done = useDoneRuns(node);
  const [ruleTimeOpen, setRuleTimeOpen] = useState(false);

  useEffect(() => {
    setRuleTimeOpen(false);
  }, [node.id]);

  if (!REPEATABLE_KINDS.includes(node.kind) || draft.mode === "none") return null;

  /**
   * 規則不完整時**不送**（送出去會把票清成乘車券），票就仍照庫裡那一條發車——aside 把這個真相說出口，
   * 別讓主人關掉側板後以為已經改好（M3 ④ 評審 should-8；預帶值已讓這種狀態很難撞上，這是最後一道保險）。
   */
  const aside = repeatAside(draft, node.repeat_rule, done);
  const refDay = node.scheduled_on ?? draft.start ?? todayKey(dayStartHour);

  return (
    <>
      <SectionRule title="重複" aside={aside} />
      <div className="fields">
        <FieldRow label="模式">
          <Choice
            value={draft.mode}
            options={ACTIVE_MODE_OPTIONS}
            onChange={(v) => {
              if (v !== draft.mode) push(switchMode(draft, v));
            }}
            ariaLabel="重複方式"
          />
        </FieldRow>

        {draft.mode === "fixed" && (
          <FieldRow label="頻率">
            <Choice
              value={draft.freq}
              options={FREQ_OPTIONS}
              onChange={(v) => {
                if (v !== draft.freq) push(pickFreq(draft, v));
              }}
              ariaLabel="重複頻率"
            />
          </FieldRow>
        )}

        {draft.mode === "fixed" && (
          <FieldRow label="間隔">
            <IntervalField draft={draft} push={push} />
          </FieldRow>
        )}

        {draft.mode === "fixed" && draft.freq === "weekly" && (
          <FieldRow label="星期">
            <WeekdayChips value={draft.byweekday} onChange={(v) => push({ ...draft, byweekday: v })} />
          </FieldRow>
        )}

        {draft.mode === "fixed" && draft.freq === "monthly" && (
          <FieldRow label="每月">
            <NumberField
              value={draft.monthday}
              onCommit={(v) => push({ ...draft, monthday: v })}
              ariaLabel="每月幾日"
              unit="日"
              min={1}
              max={31}
              placeholder="1"
            />
          </FieldRow>
        )}

        {draft.mode === "after" && (
          <FieldRow label="完成後">
            <NumberField
              value={draft.days}
              onCommit={(v) => push({ ...draft, days: v })}
              ariaLabel="完成後幾天"
              unit="天"
              min={1}
              placeholder="3"
            />
          </FieldRow>
        )}

        <FieldRow label="每班時刻" top={ruleTimeOpen}>
          <div className="panel-dt-wrap">
            <div className="panel-dt-bar">
              <TimeTriggerPill
                start={node.scheduled_time}
                estimateMin={node.estimate_min}
                prefix="每班"
                expanded={ruleTimeOpen}
                onToggle={() => setRuleTimeOpen((o) => !o)}
                variant="desktop"
              />
            </div>
            {ruleTimeOpen && (
              <div className="panel-dt-span">
                <TimeSpanField
                  start={node.scheduled_time}
                  estimateMin={node.estimate_min}
                  onStart={(v) => {
                    void updateNode(node.id, { scheduled_time: v });
                    if (v === null) setRuleTimeOpen(false);
                  }}
                  onLen={(min) => void updateNode(node.id, { estimate_min: min })}
                  dayStartHour={dayStartHour}
                  refDay={refDay}
                  prefix="每班"
                  startEditing={!node.scheduled_time}
                />
              </div>
            )}
          </div>
        </FieldRow>

        <FieldRow label="預計時長" top>
          <LengthField
            value={node.estimate_min}
            onCommit={(v) => void updateNode(node.id, { estimate_min: v })}
          />
        </FieldRow>

        <FieldRow label="起算日">
          {/* 起算日一定有值（清掉＝今天），所以不給清除；過去日照舊可挑（舊 DateField 也沒有 min） */}
          <DateChip
            date={draft.start}
            onPick={(v) => push({ ...draft, start: v ?? todayKey(dayStartHour) })}
            allowPast
            label="起算日"
          />
        </FieldRow>

        <FieldRow label="結束">
          <Choice
            value={draft.endMode}
            options={END_OPTIONS}
            onChange={(v) => {
              if (v !== draft.endMode) push(pickEnd(draft, v, todayKey(dayStartHour), done));
            }}
            ariaLabel="結束條件"
          />
        </FieldRow>

        {draft.endMode === "until" && (
          <FieldRow label="結束日">
            <DateChip
              date={draft.until}
              onPick={(v) => {
                if (v) push({ ...draft, until: v });
              }}
              min={draft.start}
              label="結束日"
            />
          </FieldRow>
        )}

        {draft.endMode === "count" && (
          <FieldRow label="次數">
            <div className="num-row">
              <NumberField
                value={draft.count}
                onCommit={(v) => push({ ...draft, count: v })}
                ariaLabel="做滿幾次"
                unit="次"
                min={done + 1}
                max={COUNT_MAX}
              />
              <span className="meta">已做 {done} 次</span>
            </div>
          </FieldRow>
        )}
      </div>
    </>
  );
}

/**
 * 間隔：每 [N] 週（N＝1 也顯示）。間隔一定有值，清空＝不算數、還原——
 * NumberField 清空後外面的值沒變就不會跟回來，所以換一個 key 重掛（同一個值）。
 */
function IntervalField({ draft, push }: { draft: RepeatDraft; push(next: RepeatDraft): void }) {
  const [rev, setRev] = useState(0);
  const unit = INTERVAL_UNIT[draft.freq];
  return (
    <div className="num-row">
      <span className="meta">每</span>
      <NumberField
        key={rev}
        value={draft.interval}
        onCommit={(v) => {
          if (v === null) setRev((r) => r + 1);
          else push({ ...draft, interval: v });
        }}
        ariaLabel={`每幾${unit}`}
        unit={unit}
        min={1}
        max={intervalMax(draft.freq)}
      />
    </div>
  );
}

/** 七顆星期 chip（多選）＝原型 `.status` 小方標；排列一…六・日，存的是 getDay() 索引 */
function WeekdayChips({ value, onChange }: { value: number[]; onChange: (v: number[]) => void }) {
  return (
    <div role="group" aria-label="星期" className="opts week">
      {WEEKDAY_ORDER.map((d) => {
        const on = value.includes(d);
        return (
          <button
            key={d}
            type="button"
            aria-label={`每週${WEEKDAY_LABEL[d]}`}
            aria-pressed={on}
            // 最後一顆不給熄（toggleWeekday 原樣回傳＝沒變）：每週至少要有一個星期，熄了規則就不完整、寫不回去——
            // 點了 toast 說為什麼（同手機；第三輪，原本點了什麼都不發生）
            onClick={() => {
              const next = toggleWeekday(value, d);
              if (next !== value) onChange(next);
              else useUiStore.getState().showToast({ message: LAST_WEEKDAY_WHY }, 3600);
            }}
            className={`status ${on ? "on" : "idle"}`}
          >
            {WEEKDAY_LABEL[d]}
          </button>
        );
      })}
    </div>
  );
}

/* ───────────── 定期券「本班」專屬列（緊接於上方統一検印列下方，D-1.40-1） ───────────── */

/**
 * 定期券當前班次專屬列：本班日期 → 本班時刻 → 本班內容 → 本班入座。
 * 統一嵌入「行車排程」區段的検印列正下方，徹底廢除舊版底部分裂的 `<SectionRule title="検印" />`。
 */
export function TeikiRunRows({
  node,
  railDate,
  locked,
}: {
  node: NodeRow;
  railDate: string;
  locked: boolean;
}) {
  const selectedRunDate = useUiStore((s) => s.selectedRunDate);
  const isTarget = selectedRunDate === railDate;
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isTarget) boxRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [isTarget]);

  return (
    <div ref={boxRef} className={isTarget ? "teiki-cur-box is-target-run" : "teiki-cur-box"}>
      <RunDateRow node={node} railDate={railDate} locked={locked} />
      <RunTimeRow node={node} date={railDate} />
      <RunContentAndSeatRows node={node} railDate={railDate} locked={locked} />
    </div>
  );
}

function RunContentAndSeatRows({
  node,
  railDate,
  locked,
}: {
  node: NodeRow;
  railDate: string;
  locked: boolean;
}) {
  const runOverrides = useNodeStore((s) => s.runOverrides);
  const setRunCustomTitle = useNodeStore((s) => s.setRunCustomTitle);
  const [seatAnchor, setSeatAnchor] = useState<HTMLElement | null>(null);
  const ovr = runOverrides.find((o) => !o.deleted_at && o.node_id === node.id && o.due_on === railDate);
  const customTitle = ovr?.custom_title ?? "";
  const seatedId = ovr?.seated_node_id ?? null;
  const seatedNames = useSeatedTicketNames(seatedId ? [seatedId] : []);
  const seatedLabel = seatedId ? (seatedNames[seatedId] ?? "已有待辦車票入座本班") : "";

  return (
    <>
      <FieldRow label="本班內容">
        <div style={{ display: "flex", alignItems: "center", gap: 6, width: "100%" }}>
          <CommitInput
            key={`${node.id}-${railDate}-${customTitle}`}
            value={customTitle}
            onCommit={(v) => void setRunCustomTitle(node.id, railDate, v.trim() || null)}
            ariaLabel="本班填空內容"
            placeholder={`只填 ${shortDayKey(railDate)} 本班內容…`}
          />
          {customTitle && !locked && (
            <button
              type="button"
              className="ns-seat-release"
              onClick={() => void setRunCustomTitle(node.id, railDate, null)}
            >
              還原原名
            </button>
          )}
        </div>
      </FieldRow>
      <FieldRow label="本班入座">
        {seatedId ? (
          <span className="ns-range-row-acts">
            <span className="ns-seat-badge" title={seatedLabel}>
              ⇄ {seatedLabel}
            </span>
            {!locked && (
              <button
                type="button"
                className="ns-seat-release"
                onClick={() => void releaseSeatedFlow(node.id, railDate, seatedId)}
              >
                釋出預留席
              </button>
            )}
          </span>
        ) : locked ? (
          <span className="meta" style={{ marginTop: 0 }}>
            本班已結案
          </span>
        ) : (
          <button
            type="button"
            className="ns-seat-dropbtn"
            aria-expanded={seatAnchor !== null}
            onClick={(e) => setSeatAnchor(seatAnchor ? null : e.currentTarget)}
          >
            ⇄ 配對待辦入座…
          </button>
        )}
      </FieldRow>
      {seatAnchor && (
        <DesktopSeatPicker
          slotId={node.id}
          slotName={customTitle || node.name}
          dueOn={railDate}
          anchor={seatAnchor}
          onClose={() => setSeatAnchor(null)}
        />
      )}
    </>
  );
}

/* ───────────── 定期券「後續班次預排座位表」（v1.41 D-1.41-1，桌機側板） ───────────── */

export function TeikiUpcomingRuns({
  node,
  railDate,
}: {
  node: NodeRow;
  railDate: string | null;
}) {
  const selectedRunDate = useUiStore((s) => s.selectedRunDate);
  const runOverrides = useNodeStore((s) => s.runOverrides);
  const [limit, setLimit] = useState(5);
  const [seatPick, setSeatPick] = useState<{ dueOn: string; slotName: string; anchor: HTMLElement } | null>(null);
  const [editingTimeDue, setEditingTimeDue] = useState<string | null>(null);

  useEffect(() => {
    setLimit(5);
    setSeatPick(null);
    setEditingTimeDue(null);
  }, [node.id]);

  const { mode, runs, hasMore } = useUpcomingRuns(node, railDate, limit, selectedRunDate);

  const seatedIds = runs
    .map((r) => runOverrides.find((o) => !o.deleted_at && o.node_id === node.id && o.due_on === r.dueOn)?.seated_node_id ?? "")
    .filter(Boolean);
  const seatedNames = useSeatedTicketNames(seatedIds);

  if (mode === "none") return null;

  if (mode === "after") {
    return (
      <div className="teiki-upcoming-after" role="note">
        完成後間隔型定期券，會在當班完成後自動推算下一班日期
      </div>
    );
  }

  if (!runs.length) {
    return (
      <div className="teiki-upcoming-after" role="note">
        已無後續預定班次
      </div>
    );
  }

  const rule = parseRule(node.repeat_rule);

  return (
    <div className="teiki-upcoming">
      <div className="teiki-upcoming-head">
        <span className="teiki-upcoming-title">後續班次預排</span>
        <span className="teiki-upcoming-sub">接下來 {runs.length} 班</span>
      </div>

      <ul className="teiki-upcoming-list">
        {runs.map((run) => {
          const ovr = runOverrides.find((o) => !o.deleted_at && o.node_id === node.id && o.due_on === run.dueOn);
          return (
            <UpcomingRunDesktopItem
              key={run.dueOn}
              node={node}
              run={run}
              origin={rule ? runOrigin(rule, run.dueOn) : null}
              customTitle={ovr?.custom_title ?? ""}
              seatedId={ovr?.seated_node_id ?? null}
              seatedName={ovr?.seated_node_id ? (seatedNames[ovr.seated_node_id] ?? "已入座車票") : null}
              isTarget={selectedRunDate === run.dueOn}
              editingTime={editingTimeDue === run.dueOn}
              onToggleTime={() => setEditingTimeDue((cur) => (cur === run.dueOn ? null : run.dueOn))}
              onOpenSeat={(anchor, slotName) =>
                setSeatPick((cur) =>
                  cur?.dueOn === run.dueOn ? null : { dueOn: run.dueOn, slotName, anchor },
                )
              }
            />
          );
        })}
      </ul>

      {hasMore && (
        <button
          type="button"
          className="teiki-upcoming-more"
          onClick={() => setLimit((n) => n + 5)}
        >
          更多班次 ▾
        </button>
      )}

      {seatPick && (
        <DesktopSeatPicker
          slotId={node.id}
          slotName={seatPick.slotName}
          dueOn={seatPick.dueOn}
          anchor={seatPick.anchor}
          onClose={() => setSeatPick(null)}
        />
      )}
    </div>
  );
}

function UpcomingRunDesktopItem({
  node,
  run,
  origin,
  customTitle,
  seatedId,
  seatedName,
  isTarget,
  editingTime,
  onToggleTime,
  onOpenSeat,
}: {
  node: NodeRow;
  run: UpcomingRunItem;
  origin: string | null;
  customTitle: string;
  seatedId: string | null;
  seatedName: string | null;
  isTarget: boolean;
  editingTime: boolean;
  onToggleTime: () => void;
  onOpenSeat: (anchor: HTMLElement, slotName: string) => void;
}) {
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const setRunCustomTitle = useNodeStore((s) => s.setRunCustomTitle);
  const setRunTime = useNodeStore((s) => s.setRunTime);
  const clearRunTime = useNodeStore((s) => s.clearRunTime);
  const liRef = useRef<HTMLLIElement>(null);

  useEffect(() => {
    if (isTarget) {
      liRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [isTarget]);

  const isSkipped = run.status === "skipped";
  const isDone = run.status === "done";
  const overridden = isTimeOverridden(node, run.dueOn);
  const shownTime = overridden ? effectiveTime(node, run.dueOn) : node.scheduled_time;
  const dateLabel = mdwText(run.dueOn);

  return (
    <li
      ref={liRef}
      className={
        "teiki-up-item" +
        (isSkipped ? " is-skipped" : "") +
        (isDone ? " is-done" : "") +
        (isTarget ? " is-target-run" : "")
      }
    >
      <div className="teiki-up-head">
        <div className="teiki-up-date-wrap">
          <span className="teiki-up-date">{dateLabel}</span>
          {run.isCurrent && <span className="teiki-up-tag is-cur">下一班</span>}
          {origin && <span className="teiki-up-origin">原定 {shortDayKey(origin)}</span>}
          {isSkipped && <span className="teiki-up-tag is-skip">運休</span>}
          {isDone && <span className="teiki-up-tag">済</span>}
        </div>

        <div className="teiki-up-acts">
          <button
            type="button"
            className={"teiki-up-btn" + (overridden ? " is-on" : "")}
            aria-expanded={editingTime}
            title={overridden ? "已單班改點——點擊修改或還原每班時刻" : "只改這一班的發車時刻"}
            onClick={onToggleTime}
          >
            <IconClock size={12} />
            <span>{shownTime ?? "排時刻"}</span>
          </button>

          {!isDone && (
            <button
              type="button"
              className={"teiki-up-btn" + (isSkipped ? " is-on" : "")}
              aria-pressed={isSkipped}
              title={isSkipped ? "恢復此班照常發車" : "提前將此班設為運休"}
              onClick={() => void toggleFutureRunSkipFlow(node.id, run.dueOn, !isSkipped)}
            >
              {isSkipped ? "復駛" : "運休"}
            </button>
          )}
        </div>
      </div>

      {editingTime && (
        <div className="teiki-up-time-edit">
          <ClockField
            value={shownTime}
            onCommit={(v) => {
              if (v === node.scheduled_time) {
                if (overridden) void clearRunTime(node.id, run.dueOn);
                return;
              }
              void setRunTime(node.id, run.dueOn, v);
            }}
            dayStartHour={dayStartHour}
            refDay={run.dueOn}
            ariaLabel={`${dateLabel} 單班時刻`}
            prefix="單班"
            startEditing
            onClose={() => onToggleTime()}
            clearTitle="這班不排時刻（每班時刻不動）"
          />
          {overridden && (
            <button
              type="button"
              className="linkbtn"
              onClick={() => {
                void resetRunTimeFlow(node.id, run.dueOn).then((r) => {
                  if (r.ok) onToggleTime();
                });
              }}
            >
              改回每班{node.scheduled_time ? ` ${node.scheduled_time}` : ""}
            </button>
          )}
        </div>
      )}

      <div className="teiki-up-body">
        <div className="teiki-up-title-row">
          <CommitInput
            key={`${node.id}-${run.dueOn}-${customTitle}`}
            value={customTitle}
            onCommit={(val) => void setRunCustomTitle(node.id, run.dueOn, val.trim() || null)}
            ariaLabel={`${dateLabel} 當班內容填空`}
            placeholder="當班內容填空…"
          />
          {customTitle && (
            <button
              type="button"
              className="ns-seat-release"
              onClick={() => void setRunCustomTitle(node.id, run.dueOn, null)}
            >
              還原
            </button>
          )}
        </div>

        <div className="teiki-up-seat-row">
          {seatedId ? (
            <span className="teiki-up-seated">
              <span className="ns-seat-badge" title={seatedName ?? undefined}>
                ⇄ {seatedName}
              </span>
              <button
                type="button"
                className="ns-seat-release"
                onClick={() => void releaseSeatedFlow(node.id, run.dueOn, seatedId)}
              >
                釋出
              </button>
            </span>
          ) : (
            <button
              type="button"
              className="ns-seat-dropbtn teiki-up-seatbtn"
              disabled={isSkipped || isDone}
              title={
                isSkipped
                  ? "運休班次無法配對待辦入座"
                  : isDone
                    ? "已済班次無法配對待辦入座"
                    : "挑選一張待辦車票入座此班次"
              }
              onClick={(e) => onOpenSeat(e.currentTarget, customTitle || node.name)}
            >
              ⇄ 入座
            </button>
          )}
        </div>
      </div>
    </li>
  );
}

/**
 * 本班日期（⑥ D-主-295）：日期 chip 挑一天＝只改這一班；改過的標「原定 M/D」並給「改回原日」。
 * 已済、運休的班不給改（locked；repository 也會擋）：要改先取消。手機同一列在 MobileStateRows。
 */
function RunDateRow({ node, railDate, locked }: { node: NodeRow; railDate: string; locked: boolean }) {
  const today = todayKey(useUiStore((s) => s.dayStartHour));
  const rule = parseRule(node.repeat_rule);
  const origin = rule ? runOrigin(rule, railDate) : null;
  const { min, max } = runDateBounds(rule, today);
  const wrapRef = useRef<HTMLDivElement>(null);
  /** 「改回原日」按下去那顆鈕就消失：寫完把焦點交回日期 chip，鍵盤流才不掉到 body（同 RunTimeRow） */
  const pendingFocus = useRef(false);
  useEffect(() => {
    if (!pendingFocus.current || origin) return;
    pendingFocus.current = false;
    wrapRef.current?.querySelector("button")?.focus();
  });

  return (
    <div className="occ is-date">
      <span className="lbl">本班日期</span>
      <div className="ov" ref={wrapRef}>
        <DateChip
          date={railDate}
          onPick={(d) => {
            if (d) void moveRunFlow(node.id, railDate, d);
          }}
          min={min}
          max={max}
          disabled={locked}
          today={today}
          label="本班日期"
        />
        {origin && <span className="why on">原定 {shortDayKey(origin)}</span>}
        {origin && !locked && (
          <button
            type="button"
            className="linkbtn"
            onClick={() => {
              pendingFocus.current = true;
              void moveRunFlow(node.id, railDate, origin).then((ok) => {
                if (!ok) pendingFocus.current = false;
              });
            }}
          >
            改回原日
          </button>
        )}
      </div>
    </div>
  );
}
