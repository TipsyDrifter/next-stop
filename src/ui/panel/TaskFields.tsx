/**
 * 節點詳情側板（v1.36 D-1.36-6「三段式大硬券」＋ v1.40 D-1.40-1 / D-1.40-2 歸位重塑）：
 *   1. 第一段「票頭與歸屬帶」：右上角唯讀硬券票種角標（乘車券／自由席／臨時券／定期券／預留席）、
 *      票名下無框單行空概要（點擊才展開多行）、緊湊歸屬帶（掛在／車站／荷札）。
 *   2. 第二段「行車排程」：首列明確「票種」模型選擇器選單 → 推進狀態 → 優先順序 → 統一圓形「( 検印 )」印鑑格
 *      （一般票＝◯ 検印＋途中下車；定期券＝◯ 本班検印＋本班運休＋途中下車，緊接本班日期／時刻／內容／入座，廢除底部分裂検印區）
 *      → 排程拆回「乘車日時（日期膠囊＋時刻鈕）」與單行可直敲可收合「預計時長（DurationField）」→ 締切日；定期券接重複規則。
 *   3. 第三段「旅途足跡與關聯」：直屬子車票清單（列車／車廂，支援原地蓋済與新增）→ 時刻表累計時數與進度 → 關聯旅客筆記
 *      → 心情三燈（順暢／平穩／吃力，complete/moods.ts）→ 乘務記錄（工作日誌）→ 底部操作列。
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { KIND_LABEL, isTaskKind, parseRule, type Mood, type NodeKind, type NodeRow } from "../../domain";
import { isFlexibleRangeTicket, isMultiDayTicket } from "../../domain/dateRange";
import { REPEATABLE_KINDS } from "../../data";
import { autoProgress, descendantCount, isSettling, openDescendantCount, serialOf, useNodeStore } from "../../store/nodeStore";
import { useUiStore } from "../../store/uiStore";
import { KIND_GLYPH, badgeClass, fareClass } from "../outline/OutlineRow";
import {
  ActionButton,
  ActionsRow,
  CommitInput,
  FieldRow,
  NumberField,
  SectionRule,
} from "./fields";
import { RepeatSection, TeikiRunRows, TeikiUpcomingRuns, applyFareFlow, usePanelRepeat, type PanelRepeat } from "./RepeatRuleEditor";
import { LengthField, TimeSpanField } from "./TimeField";
import { TimeTriggerPill, useExtraSlotsState } from "./ScheduleSummaryRow";
import { ChildTicketsSection } from "./ChildTicketsSection";
import { StationFieldRow } from "../board/StationField";
import { Choice } from "./Choice";
import { DateChip } from "../common/DateChip";
import { PopMenu, type PopMenuItem } from "../common/PopMenu";
import { RouteRoundel } from "../common/RouteRoundel";
import {
  DesktopSeatPicker,
  canActAsSeatSlot,
  releaseSeatedFlow,
} from "../common/seating";
import "../common/seating/flexible-seating.css";
import { MOODS } from "../complete/moods";
import { todayKey } from "../../lib/date";
import { fmtDateTime } from "./format";
import { WorkLogList } from "./WorkLogList";
import { LocationFieldRow, useMoveTo, useNodeLocationInfo, type NodeLocationInfo } from "./MoveTo";
import { lineNodeFields } from "../../lines/runtime";
import type { NodeFieldSpec } from "../../lines/types";
import { confirmAndDeleteNode } from "../common/deleteNodeFlow";
import {
  changeStatusFlow,
  convertKindFlow,
  openKidsOf,
  panelStampFlow,
  panelSuspendFlow,
} from "../outline/nodeFlows";
import {
  PRIORITY_OPTIONS,
  PROGRESS_OPTIONS,
  fareModeOf,
  fareOptionsOf,
  parentProgressViewOf,
  unifiedStampViewOf,
  type FareMode,
  type ProgressStatus,
} from "./panelRules";
import "./taskStatusSeals.css";

/* 心情三燈的字與色：與完成卡同一份（complete/moods.ts；正名＝順暢／平穩／吃力，存值 green／yellow／red 不變） */

/* ───────────── 入口：依 kind 分派 ───────────── */

export function NodePanel({ node }: { node: NodeRow }) {
  if (isTaskKind(node.kind)) return <TaskPanel node={node} />;
  if (node.kind === "ticket") return <TicketPanel node={node} />;
  if (node.kind === "branch") return <BranchPanel node={node} />;
  return <FallbackPanel node={node} />;
}

/* ───────────── 第一段：票頭（唯讀硬券票種角標、單行空概要）與歸屬帶 ───────────── */

function NameBlock({
  node,
  onRename,
  sub,
  stub,
  repeat,
  summaryPlaceholder,
  summaryAriaLabel,
}: {
  node: NodeRow;
  onRename: (name: string) => void;
  sub?: ReactNode;
  stub?: { glyph: string; dashed: boolean; label: string; color: string | null; route?: NodeRow | null };
  /** 傳入時右上角唯讀角標即時反映重複規則草稿狀態（乘車券／定期券／預留席） */
  repeat?: PanelRepeat;
  summaryPlaceholder?: string;
  summaryAriaLabel?: string;
}) {
  const done = node.status === "done";
  const routeColor = useNodeStore((s) => s.routes.find((r) => r.id === s.routeId)?.color ?? null);
  const todaySerial = useNodeStore((s) => s.today.byId[node.id]?.serial);
  const serials = useNodeStore((s) => s.serials);
  const serial = todaySerial ?? serialOf(serials, node.id);
  const tree = useNodeStore((s) => s.tree);
  const routeId = useNodeStore((s) => s.routeId);
  const parentKind =
    node.parent_id && node.parent_id !== routeId
      ? tree.byId[node.parent_id]?.kind
      : node.parent_id === routeId || (node.parent_id === null && node.route_id != null)
        ? "route"
        : undefined;

  const canSwitchFare = Boolean(repeat && REPEATABLE_KINDS.includes(node.kind));
  const mode: FareMode = fareModeOf(node, repeat?.draft.mode);
  const plainLabel = fareClass({ ...node, repeat_rule: null, is_placeholder: null }, parentKind).label;
  const displayFare = canSwitchFare
    ? {
        label: mode === "teiki" ? "定期券" : mode === "seat" ? "預留席" : plainLabel,
        teiki: mode === "teiki",
        seat: mode === "seat",
      }
    : (() => {
        const f = parseRule(node.repeat_rule)
          ? { label: "定期券", teiki: true }
          : fareClass({ ...node, repeat_rule: null }, parentKind);
        return { ...f, seat: Boolean(node.is_placeholder && !f.teiki) };
      })();

  const accent = (stub ? stub.color : routeColor) ?? "var(--color-ink-soft)";

  return (
    <header className="panel-head">
      <span className={`fare-class${displayFare.teiki ? " teiki" : ""}${displayFare.seat ? " is-seat" : ""}`}>
        {displayFare.label}
      </span>

      <div className="panel-kind" style={{ color: accent }}>
        {stub?.route ? (
          <RouteRoundel route={stub.route} size={27} variant="outline" />
        ) : (
          <span aria-hidden className={stub ? (stub.dashed ? "badge dashed" : "badge") : badgeClass(node.kind)}>
            {stub ? stub.glyph : KIND_GLYPH[node.kind]}
          </span>
        )}
        <span className="line-name">{stub ? stub.label : KIND_LABEL[node.kind]}</span>
        {serial && <span className="serial">No.{serial}</span>}
      </div>

      <div className="date-line">
        <CommitInput
          value={node.name}
          onCommit={onRename}
          required
          wrap
          ariaLabel="名稱"
          className={`d ${done ? "done" : ""}`}
        />
      </div>

      {sub && <p className="day-stats">{sub}</p>}

      {summaryPlaceholder && (
        <InlineSummary
          node={node}
          ariaLabel={summaryAriaLabel ?? "概要"}
          placeholder={summaryPlaceholder}
        />
      )}
    </header>
  );
}

/**
 * 緊貼票名下的無框概要（D-1.36-6）：
 *   - 空白時為單行無框淡字鈕「＋ 補一句概要…」，不佔 SectionRule 與多行框高度
 *   - 點擊或已有內容時自動展開多行編輯框；文字清空失焦即優雅收合回單行淡字
 */
function InlineSummary({
  node,
  ariaLabel,
  placeholder,
}: {
  node: NodeRow;
  ariaLabel: string;
  placeholder: string;
}) {
  const updateNode = useNodeStore((s) => s.updateNode);
  const val = node.description ?? "";
  const hasDesc = val.trim().length > 0;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(val);
  const focused = useRef(false);
  const committed = useRef(val);
  const taRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    committed.current = val;
    if (!focused.current) setDraft(val);
  }, [val, node.id]);

  useEffect(() => {
    if (editing) taRef.current?.focus();
  }, [editing]);

  const commit = () => {
    const next = draft.trim();
    if (next !== committed.current) {
      committed.current = next;
      setDraft(next);
      void updateNode(node.id, { description: next || null });
    } else {
      setDraft(committed.current);
    }
    if (!next) setEditing(false);
  };

  if (!hasDesc && !editing) {
    return (
      <button
        type="button"
        className="panel-summary-add"
        aria-label={`新增${ariaLabel}`}
        onClick={() => setEditing(true)}
      >
        ＋ 補一句概要…
      </button>
    );
  }

  return (
    <div className="panel-summary-edit">
      <textarea
        ref={taRef}
        rows={hasDesc ? 2 : 2}
        aria-label={ariaLabel}
        placeholder={placeholder}
        className="panel-summary-ta"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={() => {
          focused.current = true;
        }}
        onBlur={() => {
          focused.current = false;
          commit();
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            commit();
            taRef.current?.blur();
          } else if (e.key === "Escape") {
            if (draft !== committed.current) {
              e.preventDefault();
              e.stopPropagation();
              setDraft(committed.current);
            } else if (!committed.current) {
              e.preventDefault();
              e.stopPropagation();
              setEditing(false);
            }
          }
        }}
      />
    </div>
  );
}

/** 插槽 `nodeFields` 的段（lines/types NodeFieldSpec.section；不填＝status） */
type FieldSection = NonNullable<NodeFieldSpec["section"]>;

/**
 * 別線登記的節點欄位列（插槽 `nodeFields`）：
 *   - 給單一段名或段名陣列：只渲染對應 section
 *   - 給 `"all"`：渲染所有非 `"schedule"` 的段（給 RoutePanel 等不分三段的面板，確保不遺漏 meta／status／footprint）
 */
function lineFieldsFor(
  node: NodeRow,
  section: FieldSection | readonly FieldSection[] | "all" = "status",
): NodeFieldSpec[] {
  const all = lineNodeFields("desktop").filter((f) => f.kinds.includes(node.kind));
  if (section === "all") return all.filter((f) => f.section !== "schedule");
  const set = typeof section === "string" ? new Set<FieldSection>([section]) : new Set<FieldSection>(section);
  return all.filter((f) => set.has((f.section ?? "status") as FieldSection));
}

/** 也給 RoutePanel 用（路線面板使用 `section="all"` 完整渲染荷札／時間／筆記不遺漏） */
export function LineRows({
  node,
  section,
  filter,
}: {
  node: NodeRow;
  section?: FieldSection | readonly FieldSection[] | "all";
  filter?: (f: NodeFieldSpec) => boolean;
}) {
  const fields = lineFieldsFor(node, section ?? "status");
  const list = filter ? fields.filter(filter) : fields;
  return (
    <>
      {list.map((f) => (
        <FieldRow key={f.id} label={f.label} top={f.top}>
          <f.Desktop node={node} />
        </FieldRow>
      ))}
    </>
  );
}

/** 第一段尾端：緊湊歸屬帶（掛在 ＋ 車站〔有站才出〕 ＋ #荷札） */
function AffiliationBand({ node, locInfo }: { node: NodeRow; locInfo?: NodeLocationInfo }) {
  return (
    <div className="fields panel-affil">
      <LocationFieldRow node={node} info={locInfo} bare />
      <StationFieldRow node={node} />
      <LineRows node={node} section="meta" />
    </div>
  );
}

/* ───────────── 第二段：上半主段 —— 行車排程與検印 ───────────── */

function ScheduledChip({ node, onCleared }: { node: NodeRow; onCleared?: () => void }) {
  const updateNode = useNodeStore((s) => s.updateNode);
  return (
    <DateChip
      date={node.scheduled_on}
      endDate={node.scheduled_end}
      isMultiDay={isMultiDayTicket(node)}
      allowRange
      preset="scheduled"
      onPick={(v) => {
        if (!v) {
          onCleared?.();
          void updateNode(
            node.id,
            { scheduled_on: null, scheduled_end: null, is_multi_day: null, scheduled_time: null },
            { backfill: true },
          );
          return;
        }
        const syncDue = Boolean(node.scheduled_on && node.due_on === (node.scheduled_end ?? node.scheduled_on));
        void updateNode(
          node.id,
          syncDue
            ? { scheduled_on: v, scheduled_end: null, is_multi_day: null, due_on: v }
            : { scheduled_on: v, scheduled_end: null, is_multi_day: null },
          { backfill: true },
        );
      }}
      onPickRange={(s, e, multi) => {
        if (!s) {
          onCleared?.();
          void updateNode(
            node.id,
            { scheduled_on: null, scheduled_end: null, is_multi_day: null, scheduled_time: null },
            { backfill: true },
          );
          return;
        }
        const syncDue = Boolean(node.scheduled_on && node.due_on === (node.scheduled_end ?? node.scheduled_on));
        const nextMulti = e && multi ? 1 : null;
        const clearTimeForFlexRange = Boolean(e && e > s && !nextMulti);
        if (clearTimeForFlexRange) onCleared?.();
        void updateNode(
          node.id,
          {
            scheduled_on: s,
            scheduled_end: e,
            is_multi_day: nextMulti,
            ...(clearTimeForFlexRange ? { scheduled_time: null } : {}),
            ...(syncDue ? { due_on: e ?? s } : {}),
          },
          { backfill: !e },
        );
      }}
      allowPast
      flag="backfill"
      clearable
      label="乘車日"
    />
  );
}

/**
 * D-1.40-1「行車排程」首列明確『票種』欄位：
 * 將附副標說明的模型選擇器式選單移出右上角 9.5px 微型角標，讓使用者一眼看見並輕鬆切換。
 */
function FareFieldRow({
  node,
  repeat,
  parentKind,
}: {
  node: NodeRow;
  repeat: PanelRepeat;
  parentKind?: NodeKind;
}) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);

  if (!REPEATABLE_KINDS.includes(node.kind)) return null;

  const mode: FareMode = fareModeOf(node, repeat.draft.mode);
  const plainLabel = fareClass({ ...node, repeat_rule: null, is_placeholder: null }, parentKind).label;
  const options = fareOptionsOf(plainLabel);
  const curOpt = options.find((o) => o.mode === mode) ?? options[0];

  const applyFare = (next: FareMode) => {
    void applyFareFlow(node, repeat, next);
  };

  const menuItems: PopMenuItem[] = options.map((o) => ({
    key: o.mode,
    label: o.mode === mode ? `${o.label} ✓` : o.label,
    hint: o.menuHint,
    onSelect: () => applyFare(o.mode),
  }));

  return (
    <FieldRow label="票種">
      <button
        ref={btnRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`票種：${curOpt.label}（${curOpt.shortSub}，點擊切換票種）`}
        className={
          "panel-fare-picker" +
          (mode === "teiki" ? " is-teiki" : "") +
          (mode === "seat" ? " is-seat" : "") +
          (open ? " is-open" : "")
        }
        onClick={() => setOpen((o) => !o)}
      >
        <span className="panel-fare-name">{curOpt.label}</span>
        <span className="panel-fare-sub">{curOpt.shortSub}</span>
        <span className="panel-fare-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <PopMenu
          anchor={btnRef.current}
          overline={{ zh: "切換票種", latin: "Fare" }}
          label="切換票種"
          items={menuItems}
          onClose={() => setOpen(false)}
        />
      )}
    </FieldRow>
  );
}

/**
 * D-1.40-1 推進狀態（未開始｜進行中）＋優先順序（低｜中｜高）＋統一單一圓形『( 検印 )』印鑑格：
 *   - 一般任務（!isTeiki）：◯ 検印（済）＋［途中下車］（嚴禁出現運休）
 *   - 定期券（isTeiki）：◯ 本班検印（済）＋［本班運休］＋［途中下車（停開整張定期券）］
 */
function StatusAndStampFields({ node, repeat }: { node: NodeRow; repeat: PanelRepeat }) {
  const updateNode = useNodeStore((s) => s.updateNode);
  const occ = useNodeStore((s) => s.currentOccurrences[node.id]);
  const usv = unifiedStampViewOf(node, occ, repeat.draft.mode);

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
    changeStatusFlow(node, next, openKidsOf(node));
  };

  const handleStampClick = () => {
    if (isSettling(node.id) || usv.stampDisabled) return;
    if (usv.teikiLive) {
      const r = panelStampFlow(node, occ);
      setJustStamped(r === true);
      return;
    }
    const next = usv.stamped || usv.retired ? restoreTarget : "done";
    setJustStamped(next === "done");
    changeStatusFlow(node, next, openKidsOf(node));
  };

  const handleStopoverClick = () => {
    if (isSettling(node.id)) return;
    setJustStamped(false);
    changeStatusFlow(node, usv.paused ? restoreTarget : "paused", openKidsOf(node));
  };

  return (
    <>
      <FieldRow label="推進狀態">
        <Choice
          value={progressValue}
          options={PROGRESS_OPTIONS}
          onChange={(next) => applyNodeStatus(next)}
          ariaLabel="推進狀態"
        />
      </FieldRow>

      <FieldRow label="優先順序">
        <Choice
          value={node.priority}
          options={PRIORITY_OPTIONS}
          onChange={(v) => void updateNode(node.id, { priority: v })}
          ariaLabel="優先順序"
        />
      </FieldRow>

      <FieldRow label="検印" top>
        <div className="ns-seals-wrap">
          <div role="group" aria-label="検印" className="ns-unin-row">
            <button
              type="button"
              aria-label={usv.stampAria}
              aria-pressed={usv.stamped}
              disabled={usv.stampDisabled}
              title={usv.stampTitle}
              onClick={handleStampClick}
              onAnimationEnd={() => setJustStamped(false)}
              className={
                "stamp ns-unin-stamp" +
                (usv.stamped ? " is-stamped" : "") +
                (justStamped && usv.stamped ? " just-stamped" : "")
              }
            >
              <span className="hint">検印</span>
              <span className="seal">済</span>
            </button>

            <div className="ns-unin-acts">
              {usv.showRunSuspend && (
                <button
                  type="button"
                  className={"ns-unin-act" + (usv.runSuspended ? " is-on" : "")}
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
                className={"ns-unin-act is-geshya" + (usv.paused ? " is-on" : "")}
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
            <div className="ns-seals-foot">
              {usv.statusNote && (
                <span>
                  {usv.statusNote}
                  {!usv.isTeiki && usv.stamped && node.completed_at && (
                    <span className="ns-seals-note-time"> · {fmtDateTime(node.completed_at)}</span>
                  )}
                </span>
              )}
              {usv.retiredNote && <span>{usv.retiredNote}</span>}
            </div>
          )}
        </div>
      </FieldRow>
    </>
  );
}

function DueFieldRow({ node, syncDueTarget }: { node: NodeRow; syncDueTarget: string | null }) {
  const updateNode = useNodeStore((s) => s.updateNode);
  const isDueSynced = Boolean(syncDueTarget && node.due_on === syncDueTarget);
  return (
    <FieldRow label="締切日">
      <div className="panel-due-row">
        <DateChip
          date={node.due_on}
          preset="due"
          syncScheduledOn={syncDueTarget}
          onPick={(v) => void updateNode(node.id, { due_on: v })}
          allowPast
          clearable
          label="締切日"
        />
        {syncDueTarget && (
          <button
            type="button"
            className={"ns-qa-chip" + (isDueSynced ? " is-on" : "")}
            aria-pressed={isDueSynced}
            title="將締切日設為與乘車日（或期間訖日）同一天"
            onClick={() =>
              void updateNode(node.id, {
                due_on: isDueSynced ? null : syncDueTarget,
              })
            }
          >
            <span className="k">＝同乘車日</span>
          </button>
        )}
      </div>
    </FieldRow>
  );
}

/**
 * 上半主段：行車排程與検印（票種 → 推進狀態 → 優先順序 → 統一検印 ＋ 排程組／定期券本班組）
 */
function ExecutionScheduleSection({
  node,
  repeat,
  parentKind,
}: {
  node: NodeRow;
  repeat: PanelRepeat;
  parentKind?: NodeKind;
}) {
  const updateNode = useNodeStore((s) => s.updateNode);
  const runOverrides = useNodeStore((s) => s.runOverrides);
  const occ = useNodeStore((s) => s.currentOccurrences[node.id]);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const [seatAnchor, setSeatAnchor] = useState<HTMLElement | null>(null);
  const [timeOpen, setTimeOpen] = useState(false);
  const [slotsOpen, setSlotsOpen] = useState(false);
  const { canHaveExtraSlots, hasExtraSlots } = useExtraSlotsState(node, "desktop");

  useEffect(() => {
    setTimeOpen(false);
    setSlotsOpen(false);
    setSeatAnchor(null);
  }, [node.id]);

  const mode = fareModeOf(node, repeat.draft.mode);
  const isTeikiMode = mode === "teiki";
  const usv = unifiedStampViewOf(node, occ, repeat.draft.mode);
  const isFlexRange = isFlexibleRangeTicket(node);

  const syncDueTarget = node.scheduled_end ?? node.scheduled_on;

  // Mode B：這張單發票是否正入座於某個預留席，或本身是單發預留席
  const seatedOvr =
    !isTeikiMode && node.scheduled_on
      ? runOverrides.find((o) => !o.deleted_at && o.seated_node_id === node.id && o.due_on === node.scheduled_on)
      : undefined;
  const hostOvr =
    !isTeikiMode && node.is_placeholder && node.scheduled_on
      ? runOverrides.find((o) => !o.deleted_at && o.node_id === node.id && o.due_on === node.scheduled_on && o.seated_node_id)
      : undefined;
  const canHostSeat = !isTeikiMode && canActAsSeatSlot(node, node.status === "done") && Boolean(node.scheduled_on);

  return (
    <>
      <SectionRule title="行車排程" />
      <div className="fields">
        <FareFieldRow node={node} repeat={repeat} parentKind={parentKind} />
        <StatusAndStampFields node={node} repeat={repeat} />

        {isTeikiMode ? (
          <div className="sched-group">
            {usv.railDate && (
              <TeikiRunRows
                node={node}
                railDate={usv.railDate}
                locked={usv.stamped || usv.runSuspended || usv.paused}
              />
            )}
            <TeikiUpcomingRuns node={node} railDate={usv.railDate} />
            {node.due_on && <DueFieldRow node={node} syncDueTarget={null} />}
          </div>
        ) : (
          <div className="sched-group">
            {seatedOvr && (
              <FieldRow label="入座席次">
                <span className="ns-range-row-acts">
                  <span className="ns-seat-badge">已入座（{seatedOvr.due_on.slice(5).replace("-", "/")}）</span>
                  <button
                    type="button"
                    className="ns-seat-release"
                    onClick={() => void releaseSeatedFlow(seatedOvr.node_id, seatedOvr.due_on, node.id)}
                  >
                    釋出預留席
                  </button>
                </span>
              </FieldRow>
            )}

            {canHostSeat && node.scheduled_on && (
              <FieldRow label="待辦入座">
                {hostOvr?.seated_node_id ? (
                  <span className="ns-range-row-acts">
                    <span className="ns-seat-badge">已有車票入座</span>
                    <button
                      type="button"
                      className="ns-seat-release"
                      onClick={() => void releaseSeatedFlow(node.id, node.scheduled_on!, hostOvr.seated_node_id ?? undefined)}
                    >
                      釋出預留席
                    </button>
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
            )}

            <FieldRow label="乘車日時" top={timeOpen || (!isFlexRange && canHaveExtraSlots && !hasExtraSlots && !slotsOpen)}>
              <div className="panel-dt-wrap">
                <div className="panel-dt-bar">
                  <ScheduledChip node={node} onCleared={() => setTimeOpen(false)} />
                  {isFlexRange ? (
                    <span className="panel-flex-hint">跨日自由券不綁單日時刻</span>
                  ) : (
                    <TimeTriggerPill
                      start={node.scheduled_time}
                      estimateMin={node.estimate_min}
                      expanded={timeOpen}
                      onToggle={() => setTimeOpen((o) => !o)}
                      variant="desktop"
                    />
                  )}
                </div>

                {timeOpen && !isFlexRange && (
                  <div className="panel-dt-span">
                    <TimeSpanField
                      start={node.scheduled_time}
                      estimateMin={node.estimate_min}
                      onStart={(v) => {
                        void updateNode(node.id, { scheduled_time: v });
                        if (v === null) setTimeOpen(false);
                      }}
                      onLen={(min) => void updateNode(node.id, { estimate_min: min })}
                      dayStartHour={dayStartHour}
                      refDay={node.scheduled_on ?? todayKey(dayStartHour)}
                      startEditing={!node.scheduled_time}
                    />
                  </div>
                )}

                {!isFlexRange && canHaveExtraSlots && !hasExtraSlots && !slotsOpen && (
                  <div className="panel-add-slot-row">
                    <button type="button" className="linkbtn" onClick={() => setSlotsOpen(true)}>
                      ＋ 新增場次
                    </button>
                  </div>
                )}
              </div>
            </FieldRow>

            {!isFlexRange && (hasExtraSlots || slotsOpen) && <LineRows node={node} section="schedule" />}

            <FieldRow label="預計時長" top>
              <LengthField
                value={node.estimate_min}
                onCommit={(v) => void updateNode(node.id, { estimate_min: v })}
              />
            </FieldRow>

            <DueFieldRow node={node} syncDueTarget={syncDueTarget} />
          </div>
        )}
      </div>

      {/* 定期券專屬：重複規則（含每班時刻與預計時長） */}
      <RepeatSection node={node} repeat={repeat} />

      {seatAnchor && node.scheduled_on && (
        <DesktopSeatPicker
          slotId={node.id}
          slotName={node.name}
          dueOn={node.scheduled_on}
          anchor={seatAnchor}
          onClose={() => setSeatAnchor(null)}
        />
      )}
    </>
  );
}

/* ───────────── 第三段：下半主段 —— 旅途足跡與關聯 ───────────── */

function FootprintSection({ node }: { node: NodeRow }) {
  const tree = useNodeStore((s) => s.tree);
  const today = useNodeStore((s) => s.today.byId[node.id]);
  const updateNode = useNodeStore((s) => s.updateNode);
  const logCount = useNodeStore(
    (s) => s.workLogs[node.id]?.filter((l) => l.event === null).length ?? 0,
  );
  const isParentTask = isTaskKind(node.kind);
  const inTree = tree.byId[node.id] !== undefined;
  const total = isParentTask ? (inTree ? descendantCount(tree, node.id) : (today?.child_total ?? 0)) : 0;
  const doneCount = isParentTask ? (inTree ? total - openDescendantCount(tree, node.id) : (today?.child_done ?? 0)) : 0;
  const auto = isParentTask ? (inTree ? autoProgress(tree, node.id) : total > 0 ? Math.round((doneCount / total) * 100) : null) : null;
  const allDirectTickets =
    inTree &&
    (tree.childrenOf[node.id] ?? []).length > 0 &&
    (tree.childrenOf[node.id] ?? []).every((id) => tree.byId[id]?.kind === "ticket");
  const progressView = auto !== null ? parentProgressViewOf(node.kind, total, doneCount, allDirectTickets) : null;
  const hasLineAmount = isParentTask && lineFieldsFor(node, "amount").length > 0;

  return (
    <>
      <SectionRule title="旅途足跡" />

      {/* 1. 直屬子車票清單（列車／車廂顯示） */}
      {isParentTask && <ChildTicketsSection node={node} variant="desktop" />}

      {/* 2. 時刻表累計時數、進度、關聯筆記與心情三燈 */}
      <div className="fields panel-footprint-fields">
        {isParentTask ? (
          hasLineAmount ? (
            <LineRows node={node} section="amount" />
          ) : (
            <FieldRow label="花費">
              <NumberField
                value={node.time_spent_min}
                onCommit={(v) => void updateNode(node.id, { time_spent_min: v })}
                ariaLabel="花費時間（分）"
                unit="分"
                placeholder="—"
              />
            </FieldRow>
          )
        ) : (
          <LineRows node={node} section="footprint" filter={(f) => f.id.startsWith("timetable.")} />
        )}

        {progressView && (
          <FieldRow label="進度">
            <div className="meta" style={{ marginTop: 0 }}>
              {progressView.total <= 6 && (
                <span className="cars" role="img" aria-label={`${progressView.carsWord} ${progressView.doneCount}/${progressView.total}`}>
                  {Array.from({ length: progressView.total }, (_, i) => (
                    <i key={i} className={i < progressView.doneCount ? "full" : undefined} />
                  ))}
                  <em>
                    {progressView.carsWord} {progressView.doneCount}/{progressView.total}
                  </em>
                </span>
              )}
              {progressView.total > 6 && (
                <span>
                  {progressView.carsWord} {progressView.doneCount}/{progressView.total}
                </span>
              )}
              <span className="sep">・</span>
              <span>{progressView.percent}%</span>
            </div>
          </FieldRow>
        )}

        {/* 關聯旅客筆記與其他足跡／預設段欄位 */}
        <LineRows
          node={node}
          section={["footprint", "status"]}
          filter={(f) => !f.id.startsWith("timetable.")}
        />

        {/* 心情三燈（順 · 平 · 難）：歸位至旅途足跡，緊接乘務記錄 */}
        <FieldRow label="心情">
          <MoodLights value={node.mood} onChange={(m) => void updateNode(node.id, { mood: m })} />
        </FieldRow>
      </div>

      {/* 3. 乘務記錄（工作日誌） */}
      <SectionRule title="乘務記錄" aside={logCount ? `${logCount} 則` : undefined} />
      <WorkLogList nodeId={node.id} />
    </>
  );
}

/** 心情三燈：三個 .badge 小圓（順／平／難），點亮一盞；再按同一盞＝熄掉（null） */
function MoodLights({ value, onChange }: { value: Mood | null; onChange: (m: Mood | null) => void }) {
  return (
    <div role="group" aria-label="心情" className="mood">
      {MOODS.map((m) => {
        const active = value === m.value;
        const style: CSSProperties = { color: m.color };
        return (
          <button
            key={m.value}
            type="button"
            aria-label={`心情：${m.label}`}
            aria-pressed={active}
            title={active ? `${m.label}（再按一次清除）` : m.label}
            onClick={() => onChange(active ? null : m.value)}
            className={`badge ${active ? "on" : ""}`}
            style={style}
          >
            <span>{m.glyph}</span>
          </button>
        );
      })}
    </div>
  );
}

/** 改名／刪除／轉型——三個面板共用 */
function useNodeActions() {
  const updateNode = useNodeStore((s) => s.updateNode);
  const select = useUiStore((s) => s.select);

  const remove = (node: NodeRow) => {
    void confirmAndDeleteNode(node.id, {
      around: async (del) => {
        if (await del()) select(null);
      },
      onRestored: () => select(node.id),
    });
  };

  return { updateNode, remove, convert: convertKindFlow };
}

/* ───────────── 列車／車廂 ───────────── */

function TaskPanel({ node }: { node: NodeRow }) {
  const { updateNode, remove, convert } = useNodeActions();
  const repeat = usePanelRepeat(node);
  const locInfo = useNodeLocationInfo(node);
  const done = node.status === "done";

  return (
    <div>
      <NameBlock
        node={node}
        repeat={repeat}
        onRename={(name) => void updateNode(node.id, { name, ...(node.is_placeholder ? { is_placeholder: null } : {}) })}
        sub={
          done && node.completed_at ? (
            <>
              完成於 <b>{fmtDateTime(node.completed_at)}</b>
            </>
          ) : undefined
        }
        summaryAriaLabel={`${KIND_LABEL[node.kind]}概要`}
        summaryPlaceholder="補一句要做到什麼程度……"
      />

      <AffiliationBand node={node} locInfo={locInfo} />

      <ExecutionScheduleSection node={node} repeat={repeat} parentKind={locInfo.parentKind ?? undefined} />

      <FootprintSection node={node} />

      <ActionsRow
        left={
          node.kind === "train" ? (
            <ActionButton ariaLabel="轉為支線" title="把這班列車改成支線" onClick={() => void convert(node, "branch")}>
              轉為支線
            </ActionButton>
          ) : undefined
        }
        right={
          <ActionButton ariaLabel={`刪除${KIND_LABEL[node.kind]}`} tone="danger" onClick={() => remove(node)}>
            刪除
          </ActionButton>
        }
      />
    </div>
  );
}

/* ───────────── 車票 ───────────── */

function TicketPanel({ node }: { node: NodeRow }) {
  const routes = useNodeStore((s) => s.routes);
  const { updateNode, remove, convert } = useNodeActions();
  const locInfo = useNodeLocationInfo(node);
  const repeat = usePanelRepeat(node);
  const done = node.status === "done";

  const isTemp = node.parent_id === null;
  const tagRoute = node.route_id ? routes.find((r) => r.id === node.route_id) : undefined;
  const canConvertToBranch =
    node.route_id !== null && !tagRoute?.arrived_on && locInfo.parentKind !== "train" && locInfo.parentKind !== "car";

  return (
    <div>
      <NameBlock
        node={node}
        repeat={repeat}
        onRename={(name) => void updateNode(node.id, { name, ...(node.is_placeholder ? { is_placeholder: null } : {}) })}
        sub={
          done && node.completed_at ? (
            <>
              完成於 <b>{fmtDateTime(node.completed_at)}</b>
            </>
          ) : undefined
        }
        stub={
          isTemp
            ? {
                glyph: tagRoute?.code ?? (tagRoute ? tagRoute.name.slice(0, 1) : "臨"),
                dashed: !tagRoute,
                label: tagRoute?.name ?? "無路線",
                color: tagRoute?.color ?? "var(--route-none)",
                route: tagRoute ?? null,
              }
            : undefined
        }
        summaryAriaLabel="車票概要"
        summaryPlaceholder="補一句要做到什麼程度……"
      />

      <AffiliationBand node={node} locInfo={locInfo} />

      <ExecutionScheduleSection node={node} repeat={repeat} parentKind={locInfo.parentKind ?? undefined} />

      <FootprintSection node={node} />

      <ActionsRow
        left={
          <>
            {canConvertToBranch && (
              <ActionButton
                ariaLabel="轉為支線"
                title="把這張車票改成支線（主題）"
                onClick={() => void convert(node, "branch")}
              >
                轉為支線
              </ActionButton>
            )}
            {node.route_id !== null && !tagRoute?.arrived_on && (
              <ActionButton
                ariaLabel="新增子車票"
                title="在此車票底下新增子車票，此車票將自動升格為列車或車廂"
                onClick={() => {
                  void (async () => {
                    useUiStore.getState().setCollapsed(node.id, false);
                    const child = await useNodeStore.getState().createNode({
                      kind: "ticket",
                      name: "新車票",
                      parentId: node.id,
                    });
                    if (child) useUiStore.getState().select(child.id);
                  })();
                }}
              >
                ＋子車票
              </ActionButton>
            )}
          </>
        }
        right={
          <ActionButton ariaLabel="刪除車票" tone="danger" onClick={() => remove(node)}>
            刪除
          </ActionButton>
        }
      />
    </div>
  );
}

/* ───────────── 支線 ───────────── */

function BranchPanel({ node }: { node: NodeRow }) {
  const tree = useNodeStore((s) => s.tree);
  const { updateNode, remove, convert } = useNodeActions();
  const locInfo = useNodeLocationInfo(node);
  const n = descendantCount(tree, node.id);

  return (
    <div>
      <NameBlock
        node={node}
        onRename={(name) => void updateNode(node.id, { name, ...(node.is_placeholder ? { is_placeholder: null } : {}) })}
        sub={
          n > 0 ? (
            <>
              含 <b>{n}</b> 個節點
            </>
          ) : undefined
        }
        summaryAriaLabel="支線概要"
        summaryPlaceholder="這條支線負責什麼……"
      />

      {/* 歸屬帶：掛在 ＋ 車站（可繼承）＋ 荷札 */}
      <AffiliationBand node={node} locInfo={locInfo} />

      {/* 支線足跡：時間與關聯筆記（確保不遺漏 footprint／status） */}
      <BranchFootprintFields node={node} />

      <ActionsRow
        left={
          <>
            <ActionButton ariaLabel="轉為列車" title="把這條支線改成一班列車（任務）" onClick={() => void convert(node, "train")}>
              轉為列車
            </ActionButton>
            {!locInfo.hasKids && (
              <ActionButton ariaLabel="轉為車票" title="把這條空支線改成一張車票" onClick={() => void convert(node, "ticket")}>
                轉為車票
              </ActionButton>
            )}
          </>
        }
        right={
          <ActionButton ariaLabel="刪除支線" tone="danger" onClick={() => remove(node)}>
            刪除
          </ActionButton>
        }
      />
    </div>
  );
}

function BranchFootprintFields({ node }: { node: NodeRow }) {
  const footprintFields = lineFieldsFor(node, ["footprint", "status"]);
  if (!footprintFields.length) return null;
  return (
    <>
      <SectionRule title="旅途足跡" />
      <div className="fields">
        <LineRows node={node} section={["footprint", "status"]} />
      </div>
    </>
  );
}

/* ───────────── 其他 kind（保底只給改名＋刪除） ───────────── */

function FallbackPanel({ node }: { node: NodeRow }) {
  const { updateNode, remove } = useNodeActions();
  const move = useMoveTo(node);
  return (
    <div>
      <NameBlock node={node} onRename={(name) => void updateNode(node.id, { name })} />
      <ActionsRow
        left={move.button}
        right={
          <ActionButton ariaLabel={`刪除${KIND_LABEL[node.kind]}`} tone="danger" onClick={() => remove(node)}>
            刪除
          </ActionButton>
        }
      />
      {move.picker}
    </div>
  );
}
