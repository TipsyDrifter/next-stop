/**
 * 手機詳情頁補齊桌機側板的那幾列（手機殼班反方評審 #3：D-主-69「全同等」的清單漏了現況、優先順序、検印、分量、完成於、轉種類）。
 * 跟桌機 `panel/TaskFields.tsx`／`RepeatRuleEditor.TeikiStampRow` 同一份（D-主-82）：判準在 panel/panelRules（純函式、有單測），
 *   寫入走 outline/nodeFlows 的面板流程（changeStatusFlow／panelStampFlow／panelSuspendFlow）與 nodeStore 同名動作。
 *   手機多一道連點守門（nodeStore.isSettling：上一下還在寫就不理，免得照舊畫面再蓋一次）——桌機側板沒有，所以守在這裡、不進共用流程；
 *   撤済時收完成卡也只有手機（流程的 retractCard 旗子，見下方 RETRACT）。
 * 版面沿詳情頁的列（.m-dt-row：標籤 64px｜值），検印章沿手機路線圖列上那顆（.m2-stamp／.m2-slot／SealDone／運休角印），不另起一套。
 *
 *   StatusRows  列車／車廂：現況（定期券不給「已完成」＋指路句）・優先順序
 *   PriorityRow 優先順序一列（StatusRows 裡那列；車票沒有現況，詳情頁把它單獨放在検印之前——D-主-133）
 *   StampRows   車票＝検印（済⇄未済）；定期券（任何種類）＝本班検印＋運休＋本班日期（開日期 sheet，⑥ D-主-295）＋本班時刻（開 run 模式的時刻 sheet）；退役的印指路句
 *   AmountRows  列車／車廂：花費（別線登記了分量段欄位就讓位，同桌機）・進度（有子項＝自動彙總、沒有＝手動 %）
 *   DoneAt      列車／車廂已完成＝名稱下「完成於 MM/DD HH:mm」（桌機票頭同一個值；車票的在検印章旁）
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { isTaskKind, parseRule, runOrigin, type NodeRow } from "../../../domain";
import type { UpcomingRunItem } from "../../../domain/repeat";
import { effectiveTime, isTimeOverridden } from "../../../domain/scheduledTime";
import { lineNodeFields } from "../../../lines/runtime";
import { autoProgress, descendantCount, isSettling, openDescendantCount, useNodeStore } from "../../../store/nodeStore";
import { shortDayKey } from "../../common/DatePicker";
import { CommitInput, NumberField } from "../../common/fields";
import { IconClock } from "../../common/icons";
import { Segmented } from "../../common/Segmented";
import { releaseSeatedFlow } from "../../common/seating";
import "../../common/seating/flexible-seating.css";
import { changeStatusFlow, moveRunFlow, openKidsOf, panelStampFlow, panelSuspendFlow } from "../../outline/nodeFlows";
import { fmtDateTime } from "../../panel/format";
import {
  toggleFutureRunSkipFlow,
  useSeatedTicketNames,
  useUpcomingRuns,
} from "../../panel/useRepeatDraft";
import { SealDone } from "../../stamps";
import { lenText } from "../MobileTimeSheet";
import {
  PRIORITY_OPTIONS,
  PROGRESS_OPTIONS,
  mdwText,
  unifiedStampViewOf,
  type EditMode,
  type ProgressStatus,
} from "../../panel/panelRules";
import "../routemap/routemap.css";

/**
 * 撤済（現況從已完成改走、定期券取消本班済）時把那張的完成卡一起收起——今日、行程表、路線圖撤済都收（D-主-73「章撤了卡就不成立」），
 * 詳情頁同一把尺（第三輪；不收的話回到列表卡還在，按「存入」會把心情／乘務記錄寫到已經不是完成的票上）。桌機側板不帶＝照舊。
 */
const RETRACT = { retractCard: true } as const;

/** 詳情頁的一列；`tall`＝值會折成兩行（長度：分段鈕＋下一行「自訂…」）⇒ 標籤靠上（原型 q3-A 手機 .nsq-tall） */
export function Row({ label, children, tall }: { label: string; children: ReactNode; tall?: boolean }) {
  return (
    <div className={"m-dt-row" + (tall ? " is-tall" : "")}>
      <span className="m-dt-label">{label}</span>
      <div className="m-dt-val">{children}</div>
    </div>
  );
}

/* ───────────── 推進狀態・優先順序・統一検印（D-1.40-1） ───────────── */

/** 優先順序一列（列車／車廂／車票共用 PRIORITY_OPTIONS） */
export function PriorityRow({ node }: { node: NodeRow }) {
  const updateNode = useNodeStore((s) => s.updateNode);
  return (
    <Row label="優先順序">
      <Segmented
        compact
        options={PRIORITY_OPTIONS}
        value={node.priority}
        onChange={(v) => void updateNode(node.id, { priority: v })}
        aria-label="優先順序"
      />
    </Row>
  );
}

export function StatusRows({ node, draftMode }: { node: NodeRow; draftMode?: EditMode }) {
  const occ = useNodeStore((s) => s.currentOccurrences[node.id]);
  const usv = unifiedStampViewOf(node, occ, draftMode);

  const progressValue: ProgressStatus | null =
    node.status === "todo" || node.status === "doing" ? node.status : null;

  const lastProgressRef = useRef<{ id: string; status: ProgressStatus }>({
    id: node.id,
    status: node.status === "doing" ? "doing" : "todo",
  });
  if (lastProgressRef.current.id !== node.id) {
    lastProgressRef.current = { id: node.id, status: node.status === "doing" ? "doing" : "todo" };
  } else if (progressValue) {
    lastProgressRef.current.status = progressValue;
  }

  const [justStamped, setJustStamped] = useState(false);
  const restoreTarget = lastProgressRef.current.status;
  const restoreLabel = restoreTarget === "doing" ? "退回進行中" : "退回未開始";

  useEffect(() => {
    setJustStamped(false);
  }, [node.id]);

  const applyNodeStatus = (next: NodeRow["status"]) => {
    if (isSettling(node.id)) return;
    if (next !== "done") setJustStamped(false);
    changeStatusFlow(node, next, openKidsOf(node), RETRACT);
  };

  const handleStampClick = () => {
    if (isSettling(node.id) || usv.stampDisabled) return;
    if (usv.teikiLive) {
      const r = panelStampFlow(node, occ, RETRACT);
      setJustStamped(r === true);
      return;
    }
    const next = usv.stamped || usv.retired ? restoreTarget : "done";
    setJustStamped(next === "done");
    changeStatusFlow(node, next, openKidsOf(node), RETRACT);
  };

  const handleStopoverClick = () => {
    if (isSettling(node.id)) return;
    setJustStamped(false);
    changeStatusFlow(node, usv.paused ? restoreTarget : "paused", openKidsOf(node), RETRACT);
  };

  return (
    <>
      <Row label="推進狀態">
        <Segmented
          compact
          options={PROGRESS_OPTIONS}
          value={progressValue}
          onChange={(v) => applyNodeStatus(v)}
          aria-label="推進狀態"
        />
      </Row>

      <PriorityRow node={node} />

      <Row label="検印" tall={Boolean(usv.statusNote || usv.retiredNote)}>
        <div className="m-dt-seals-wrap">
          <div role="group" aria-label="検印" className="m-dt-unin-row">
            <button
              type="button"
              className={
                "m-dt-unin-stamp" +
                (usv.stamped ? " is-stamped" : "") +
                (justStamped && usv.stamped ? " just-stamped" : "")
              }
              aria-label={usv.stampAria}
              aria-pressed={usv.stamped}
              disabled={usv.stampDisabled}
              title={usv.stampTitle}
              onClick={handleStampClick}
            >
              {usv.stamped ? (
                <SealDone small fresh={justStamped} className="m2-seal-done" />
              ) : (
                <span className="m-dt-stamp-slot" aria-hidden>
                  検印
                </span>
              )}
            </button>

            <div className="m-dt-unin-acts">
              {usv.showRunSuspend && (
                <button
                  type="button"
                  className={"m-dt-unin-act" + (usv.runSuspended ? " is-on" : "")}
                  aria-pressed={usv.runSuspended}
                  disabled={usv.runSuspendDisabled}
                  title={
                    usv.paused
                      ? "整張定期券已途中下車停開"
                      : usv.runSuspended
                        ? "本班已運休——點一下恢復本班照常發車"
                        : "這一班停開（不影響下一班）"
                  }
                  onClick={() => {
                    if (!isSettling(node.id)) panelSuspendFlow(node.id, !usv.runSuspended);
                  }}
                >
                  {usv.runSuspended ? "本班運休 ✓" : "本班運休"}
                </button>
              )}

              <button
                type="button"
                className={"m-dt-unin-act is-geshya" + (usv.paused ? " is-on" : "")}
                aria-pressed={usv.paused}
                title={
                  usv.isTeiki
                    ? usv.paused
                      ? `解除途中下車（${restoreLabel}，恢復定期排班）`
                      : "停開整張定期券（結案並退出待辦與誤點）"
                    : usv.paused
                      ? `解除途中下車（${restoreLabel}）`
                      : "蓋途中下車印記（暫時封存，退出誤點與待辦）"
                }
                onClick={handleStopoverClick}
              >
                {usv.paused ? "途中下車 ✓" : "途中下車"}
              </button>
            </div>
          </div>

          {(usv.statusNote || usv.retiredNote) && (
            <div className="m-dt-seals-foot">
              {usv.statusNote && (
                <span className="m-dt-sub">
                  {usv.statusNote}
                  {!usv.isTeiki && usv.stamped && node.completed_at && (
                    <span className="m-dt-latin"> · {fmtDateTime(node.completed_at)}</span>
                  )}
                </span>
              )}
              {usv.retiredNote && <span className="m-dt-sub">{usv.retiredNote}</span>}
            </div>
          )}
        </div>
      </Row>
    </>
  );
}

/* ───────────── 定期券本班專屬列（緊接於上方検印列下方，D-1.40-1） ───────────── */

export function TeikiRunMobileRows({
  node,
  railDate,
  locked,
  isTarget,
  onRunTime,
  onRunDate,
  onRunSeat,
}: {
  node: NodeRow;
  railDate: string;
  locked: boolean;
  isTarget?: boolean;
  onRunTime: () => void;
  onRunDate: (railDate: string) => void;
  onRunSeat?: (railDate: string, slotName: string) => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isTarget) boxRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [isTarget]);

  return (
    <div ref={boxRef} className={isTarget ? "m-teiki-cur-box is-target-run" : "m-teiki-cur-box"}>
      <RunDateRow node={node} railDate={railDate} locked={locked} onOpen={onRunDate} />
      <RunTimeRow node={node} railDate={railDate} onOpen={onRunTime} />
      <RunContentAndSeatMobileRows
        node={node}
        railDate={railDate}
        locked={locked}
        onRunSeat={onRunSeat}
      />
    </div>
  );
}

function RunContentAndSeatMobileRows({
  node,
  railDate,
  locked,
  onRunSeat,
}: {
  node: NodeRow;
  railDate: string;
  locked: boolean;
  onRunSeat?: (railDate: string, slotName: string) => void;
}) {
  const runOverrides = useNodeStore((s) => s.runOverrides);
  const setRunCustomTitle = useNodeStore((s) => s.setRunCustomTitle);
  const ovr = runOverrides.find((o) => !o.deleted_at && o.node_id === node.id && o.due_on === railDate);
  const customTitle = ovr?.custom_title ?? "";
  const seatedId = ovr?.seated_node_id ?? null;
  const seatedNames = useSeatedTicketNames(seatedId ? [seatedId] : []);
  const seatedLabel = seatedId ? (seatedNames[seatedId] ?? "已有待辦車票入座") : "";

  return (
    <>
      <Row label="本班內容">
        <div style={{ display: "flex", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
          <CommitInput
            key={`${node.id}-${railDate}-${customTitle}`}
            value={customTitle}
            onCommit={(val) => void setRunCustomTitle(node.id, railDate, val.trim() || null)}
            ariaLabel="本班填空內容"
            placeholder={`只填 ${shortDayKey(railDate)} 本班內容…`}
          />
          {customTitle && !locked && (
            <button
              type="button"
              className="ns-seat-release"
              onClick={() => void setRunCustomTitle(node.id, railDate, null)}
            >
              還原
            </button>
          )}
        </div>
      </Row>
      <Row label="本班入座">
        {seatedId ? (
          <div className="ns-range-row-acts">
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
          </div>
        ) : locked ? (
          <span className="m-dt-sub">本班已結案</span>
        ) : (
          <button
            type="button"
            className="ns-seat-dropbtn"
            onClick={() => onRunSeat?.(railDate, customTitle || node.name)}
          >
            ⇄ 配對待辦入座…
          </button>
        )}
      </Row>
    </>
  );
}

/* ───────────── 定期券「後續班次預排座位表」（v1.41 D-1.41-1，手機詳情頁） ───────────── */

export function TeikiUpcomingMobileRows({
  node,
  railDate,
  targetRunDate,
  onRunTime,
  onRunSeat,
}: {
  node: NodeRow;
  railDate: string | null;
  targetRunDate?: string | null;
  onRunTime: (railDate: string) => void;
  onRunSeat: (railDate: string, slotName: string) => void;
}) {
  const runOverrides = useNodeStore((s) => s.runOverrides);
  const [limit, setLimit] = useState(5);

  useEffect(() => {
    setLimit(5);
  }, [node.id]);

  const { mode, runs, hasMore } = useUpcomingRuns(node, railDate, limit, targetRunDate);

  const seatedIds = runs
    .map((r) => runOverrides.find((o) => !o.deleted_at && o.node_id === node.id && o.due_on === r.dueOn)?.seated_node_id ?? "")
    .filter(Boolean);
  const seatedNames = useSeatedTicketNames(seatedIds);

  if (mode === "none") return null;

  if (mode === "after") {
    return (
      <div className="m-teiki-upcoming-after" role="note">
        完成後間隔型定期券，會在當班完成後自動推算下一班日期
      </div>
    );
  }

  if (!runs.length) {
    return (
      <div className="m-teiki-upcoming-after" role="note">
        已無後續預定班次
      </div>
    );
  }

  const rule = parseRule(node.repeat_rule);

  return (
    <div className="m-teiki-upcoming">
      <div className="m-teiki-upcoming-head">
        <span className="m-teiki-upcoming-title">後續班次預排</span>
        <span className="m-teiki-upcoming-sub">接下來 {runs.length} 班</span>
      </div>

      <ul className="m-teiki-upcoming-list">
        {runs.map((run) => {
          const ovr = runOverrides.find((o) => !o.deleted_at && o.node_id === node.id && o.due_on === run.dueOn);
          return (
            <UpcomingRunMobileItem
              key={run.dueOn}
              node={node}
              run={run}
              origin={rule ? runOrigin(rule, run.dueOn) : null}
              customTitle={ovr?.custom_title ?? ""}
              seatedId={ovr?.seated_node_id ?? null}
              seatedName={ovr?.seated_node_id ? (seatedNames[ovr.seated_node_id] ?? "已入座車票") : null}
              isTarget={targetRunDate === run.dueOn}
              onRunTime={() => onRunTime(run.dueOn)}
              onRunSeat={() => onRunSeat(run.dueOn, (ovr?.custom_title ?? "") || node.name)}
            />
          );
        })}
      </ul>

      {hasMore && (
        <button
          type="button"
          className="m-teiki-upcoming-more"
          onClick={() => setLimit((n) => n + 5)}
        >
          更多班次 ▾
        </button>
      )}
    </div>
  );
}

function UpcomingRunMobileItem({
  node,
  run,
  origin,
  customTitle,
  seatedId,
  seatedName,
  isTarget,
  onRunTime,
  onRunSeat,
}: {
  node: NodeRow;
  run: UpcomingRunItem;
  origin: string | null;
  customTitle: string;
  seatedId: string | null;
  seatedName: string | null;
  isTarget: boolean;
  onRunTime: () => void;
  onRunSeat: () => void;
}) {
  const setRunCustomTitle = useNodeStore((s) => s.setRunCustomTitle);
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
        "m-teiki-up-item" +
        (isSkipped ? " is-skipped" : "") +
        (isDone ? " is-done" : "") +
        (isTarget ? " is-target-run" : "")
      }
    >
      <div className="m-teiki-up-head">
        <div className="m-teiki-up-date-wrap">
          <span className="m-teiki-up-date">{dateLabel}</span>
          {run.isCurrent && <span className="m-teiki-up-tag is-cur">下一班</span>}
          {origin && <span className="m-teiki-up-origin">原定 {shortDayKey(origin)}</span>}
          {isSkipped && <span className="m-teiki-up-tag is-skip">運休</span>}
          {isDone && <span className="m-teiki-up-tag">済</span>}
        </div>

        <div className="m-teiki-up-acts">
          <button
            type="button"
            className={"m-teiki-up-btn" + (overridden ? " is-on" : "")}
            onClick={onRunTime}
          >
            <IconClock size={13} />
            <span>{shownTime ?? "排時刻"}</span>
          </button>

          {!isDone && (
            <button
              type="button"
              className={"m-teiki-up-btn" + (isSkipped ? " is-on" : "")}
              aria-pressed={isSkipped}
              onClick={() => void toggleFutureRunSkipFlow(node.id, run.dueOn, !isSkipped)}
            >
              {isSkipped ? "復駛" : "運休"}
            </button>
          )}
        </div>
      </div>

      <div className="m-teiki-up-body">
        <div className="m-teiki-up-title-row">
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

        <div className="m-teiki-up-seat-row">
          {seatedId ? (
            <div className="ns-range-row-acts">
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
            </div>
          ) : (
            <button
              type="button"
              className="ns-seat-dropbtn m-teiki-up-seatbtn"
              disabled={isSkipped || isDone}
              onClick={onRunSeat}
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
 * 本班日期（⑥ D-主-295；桌機 RepeatRuleEditor.RunDateRow 同一套）：整列開日期 sheet＝只改這一班；改過的標「原定 M/D」並給「改回原日」。
 * 已済、運休的班不給改（locked；repository 也會擋）：要改先取消。
 */
function RunDateRow({
  node,
  railDate,
  locked,
  onOpen,
}: {
  node: NodeRow;
  railDate: string;
  locked: boolean;
  onOpen: (railDate: string) => void;
}) {
  const rule = parseRule(node.repeat_rule);
  const origin = rule ? runOrigin(rule, railDate) : null;
  const originNote = origin && <span className="m-dt-sub">原定 {shortDayKey(origin)}</span>;
  return (
    <Row label="本班日期">
      {locked ? (
        <span className="m-dt-locked">
          {mdwText(railDate)} {originNote}
        </span>
      ) : (
        <>
          <button type="button" className="m-dt-pick" aria-label={`本班日期：${mdwText(railDate)}`} onClick={() => onOpen(railDate)}>
            {/* 兩行：改過日期時這一列還有「改回原日」，排一行在手機寬度會折斷日期 */}
            <span className="m-dt-2l">
              <span>{mdwText(railDate)}</span>
              {originNote}
            </span>
            <span className="m-dt-chev" aria-hidden="true">
              ›
            </span>
          </button>
          {origin && (
            <button
              type="button"
              className="m-dt-susp"
              onClick={() => {
                if (!isSettling(node.id)) void moveRunFlow(node.id, railDate, origin);
              }}
            >
              改回原日
            </button>
          )}
        </>
      )}
    </Row>
  );
}

function RunTimeRow({ node, railDate, onOpen }: { node: NodeRow; railDate: string; onOpen: () => void }) {
  const time = effectiveTime(node, railDate);
  const overridden = isTimeOverridden(node, railDate);
  return (
    <Row label="本班時刻">
      <button type="button" className="m-dt-pick" onClick={onOpen}>
        {time ? <b className="m-dt-hm">{time}</b> : <span className="is-empty">不排時刻</span>}
        <span className="m-dt-sub">{overridden ? "只改這一班" : "同每班"}</span>
        <span className="m-dt-chev" aria-hidden="true">
          ›
        </span>
      </button>
    </Row>
  );
}

/* ───────────── 分量 ───────────── */

export function AmountRows({ node }: { node: NodeRow }) {
  const tree = useNodeStore((s) => s.tree);
  const today = useNodeStore((s) => s.today.byId[node.id]);
  const updateNode = useNodeStore((s) => s.updateNode);
  if (!isTaskKind(node.kind)) return null;
  // 別線登記了「分量」段欄位（時刻表的「時間」）＝它取代花費列，同桌機；那一列由 LineFieldRows 畫
  const lineAmount = lineNodeFields("mobile").some(
    (f) => f.Mobile && f.kinds.includes(node.kind) && (f.section ?? "status") === "amount",
  );
  // 進度：路線樹有這張＝桌機同一支 autoProgress（子孫完成比）；只在今日切片＝直屬子項的完成比；都沒有子項＝手動
  const inTree = tree.byId[node.id] !== undefined;
  const total = inTree ? descendantCount(tree, node.id) : (today?.child_total ?? 0);
  const doneCount = inTree ? total - openDescendantCount(tree, node.id) : (today?.child_done ?? 0);
  const auto = inTree ? autoProgress(tree, node.id) : total > 0 ? Math.round((doneCount / total) * 100) : null;
  // 子項全是車票＝「車票 2/3」，夾雜車廂＝「子項」（同桌機 carsWord）；只在今日切片時不知道種類，一律「子項」
  const carsWord = inTree && (tree.childrenOf[node.id] ?? []).every((id) => tree.byId[id]?.kind === "ticket") ? "車票" : "子項";
  return (
    <>
      {!lineAmount && (
        <Row label="花費">
          <NumberField
            value={node.time_spent_min}
            onCommit={(v) => void updateNode(node.id, { time_spent_min: v })}
            ariaLabel="花費時間（分）"
            unit="分"
            placeholder="—"
          />
          {node.time_spent_min !== null && node.time_spent_min >= 60 && (
            <span className="m-dt-sub">{lenText(node.time_spent_min)}</span>
          )}
        </Row>
      )}
      <Row label="進度">
        {auto !== null ? (
          <span className="m-dt-locked">
            {carsWord} {doneCount}/{total}
            <span className="m-dt-sub">・{auto}%</span>
          </span>
        ) : (
          <NumberField
            value={node.progress}
            onCommit={(v) => void updateNode(node.id, { progress: v ?? 0 })}
            ariaLabel="進度（%）"
            unit="%"
            min={0}
            max={100}
            step={5}
            placeholder="0"
          />
        )}
      </Row>
    </>
  );
}

/* ───────────── 完成於 ───────────── */

export function DoneAt({ node }: { node: NodeRow }) {
  // 同桌機票頭 NameBlock sub：列車／車廂／車票結案時都在標題下方印「完成於 …」
  if ((!isTaskKind(node.kind) && node.kind !== "ticket") || node.status !== "done" || !node.completed_at) return null;
  return (
    <p className="m-dt-doneat">
      完成於 <b className="m-dt-latin">{fmtDateTime(node.completed_at)}</b>
    </p>
  );
}
