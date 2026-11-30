/**
 * 手機詳情頁（v1.36 D-1.36-6「三段式大硬券」＋ v1.40 D-1.40-1 / D-1.40-2 歸位重塑，與桌機側板 100% 雙端同等）：
 *   1. 第一段「票頭與歸屬帶」：票根列右側 `.m-dt-fare` 回歸唯讀硬券票種角標、名稱下無框單行空概要（點擊展開多行）、
 *      緊湊歸屬帶（掛在／車站／荷札）。
 *   2. 第二段「行車排程」：首列明確「票種」模型選擇器選單（開 MSheet 三選一）→ 推進狀態 → 優先順序 → 統一圓形「( 検印 )」印鑑格
 *      （一般票＝◯ 検印＋途中下車；定期券＝◯ 本班検印＋本班運休＋途中下車，緊接本班日期／時刻／內容／入座，廢除底部分裂検印區）
 *      → 排程拆回「乘車日時（日期膠囊＋時刻鈕）」與單行可直敲可收合「預計時長（DurationField）」→ 締切日；定期券接重複規則。
 *   3. 第三段「旅途足跡與關聯」：直屬子車票清單（列車／車廂，支援原地蓋済與新增）→ 時刻表累計時數與進度 → 關聯旅客筆記
 *      → 心情三燈（順暢／平穩／吃力）→ 乘務記錄 → 競合 → 轉種類 → 刪除。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { KIND_LABEL, WORK_LOG_EVENT_LABEL, describeConflict, isTaskKind, parseRule, type NodeKind, type NodeRow } from "../../../domain";
import { REPEATABLE_KINDS, nodeRepo } from "../../../data";
import { isFlexibleRangeTicket, isMultiDayTicket } from "../../../domain/dateRange";
import { effectiveTime, isTimeOverridden } from "../../../domain/scheduledTime";
import { currentDest, moveTargetRule } from "../../../domain/moveTo";
import type { AttachTarget } from "../../../domain/notes";
import { todayKey } from "../../../lib/date";
import { lineNodeFields } from "../../../lines/runtime";
import type { NodeFieldSpec } from "../../../lines/types";
import { conflictNameOf, isSettling, serialOf, useNodeStore } from "../../../store/nodeStore";
import { useSelectionStore } from "../../../store/selectionStore";
import { useUiStore } from "../../../store/uiStore";
import { CommitInput } from "../../common/fields";
import { MFullPage } from "../../common/MFullPage";
import { MSheet, MSheetItem } from "../../common/MSheet";
import { MobileAttachPicker } from "../../common/MobileAttachPicker";
import { RouteRoundel } from "../../common/RouteRoundel";
import type { AttachKind } from "../../notes/useAttachOptions";
import { MobileDatePicker, type DateQuick } from "../../common/MobileDatePicker";
import { dateChipRangeText } from "../../common/DateChip";
import { dueQuickSet, scheduledQuickSet } from "../../common/datePickRules";
import { MobileSeatSheet, canActAsSeatSlot, releaseSeatedFlow } from "../../common/seating";
import "../../common/seating/flexible-seating.css";
import { IconCalendar, IconClose } from "../../common/icons";
import { reattachTo } from "../../common/quickadd/reattach";
import { useNodeLocationInfo, type NodeLocationInfo } from "../../panel/MoveTo";
import "../../common/moveTo.css";
import { MOODS } from "../../complete/moods";
import { fareClass } from "../../outline/OutlineRow";
import { convertKindFlow, moveRunFlow, resetRunTimeFlow } from "../../outline/nodeFlows";
import { useMinuteTick } from "../../schedule/useMinuteTick";
import { MobileTimeSheet, timeReceipt } from "../MobileTimeSheet";
import { confirmAndDeleteNode } from "../../common/deleteNodeFlow";
import {
  fareModeOf,
  fareOptionsOf,
  mdwText,
  runDateBounds,
  unifiedStampViewOf,
  type FareMode,
} from "../../panel/panelRules";
import { spanEnd } from "../../panel/clockValue";
import { LengthField } from "../../panel/TimeField";
import { TimeTriggerPill, useExtraSlotsState } from "../../panel/ScheduleSummaryRow";
import { ChildTicketsSection } from "../../panel/ChildTicketsSection";
import { applyFareFlow, useRepeatDraft } from "../../panel/useRepeatDraft";
import type { PanelRepeat } from "../../panel/RepeatRuleEditor";
import { fmtLogStamp, splitLogs, timeCardOf } from "./detailModel";
import { MobileRepeatSection } from "./MobileRepeatSection";
import { MobileRouteBody } from "./MobileRouteBody";
import { useMobileDetailStore } from "./mobileDetailStore";
import { AmountRows, DoneAt, Row, StatusRows, TeikiRunMobileRows, TeikiUpcomingMobileRows } from "./MobileStateRows";
import { MobileStationRow } from "./MobileStationRow";
import "./detail.css";

/** 全螢幕頁那一層的返回層 id */
const PAGE_LAYER = "core.detail";
/** 疊在頁上的子 sheet 那一層（同一時間只開一張；種類由 MSheet 自己認成 "dialog"） */
const SUB_LAYER = "core.detail.sub";

export function MobileDetailHost() {
  const nodeId = useMobileDetailStore((s) => s.nodeId);
  if (!nodeId) return null;
  return <DetailPage key={nodeId} nodeId={nodeId} />;
}

/* ───────────── 找節點＋外框 ───────────── */

function DetailPage({ nodeId }: { nodeId: string }) {
  const close = useMobileDetailStore((s) => s.close);
  useEffect(() => {
    if (useSelectionStore.getState().ids.length) useSelectionStore.getState().clear();
  }, []);
  const sliced = useNodeStore((s) => s.tree.byId[nodeId] ?? s.today.byId[nodeId] ?? s.routes.find((r) => r.id === nodeId));
  const tree = useNodeStore((s) => s.tree);
  const today = useNodeStore((s) => s.today);
  const occ = useNodeStore((s) => s.currentOccurrences);
  const calendar = useNodeStore((s) => s.calendar);
  const [fetched, setFetched] = useState<{ row: NodeRow | null } | null>(null);
  useEffect(() => {
    let alive = true;
    void nodeRepo
      .getNode(nodeId)
      .then((n) => {
        if (alive) setFetched({ row: n && !n.deleted_at ? n : null });
      })
      .catch(() => {
        if (alive) setFetched({ row: null });
      });
    return () => {
      alive = false;
    };
  }, [nodeId, tree, today, occ, calendar]);

  const gone = !sliced && fetched !== null && fetched.row === null;
  useEffect(() => {
    if (gone) close();
  }, [gone, close]);

  const node = sliced ?? fetched?.row ?? undefined;

  useEffect(
    () =>
      useUiStore.subscribe((s, prev) => {
        if (s.mobileTab !== prev.mobileTab) close();
      }),
    [close],
  );

  return (
    <MFullPage title={node ? `${KIND_LABEL[node.kind]}詳情` : "詳情"} left={{ label: "返回", back: true, onClick: close }} backId={PAGE_LAYER}>
      {node && (node.kind === "route" ? <MobileRouteBody route={node} onClose={close} /> : <DetailBody node={node} onClose={close} />)}
    </MFullPage>
  );
}

type Sub =
  | {
      kind: "date";
      title: string;
      value: string | null;
      endValue?: string | null;
      isMultiDay?: boolean;
      allowRange?: boolean;
      quick: readonly DateQuick[];
      min?: string;
      max?: string;
      onPick(day: string): void;
      onPickRange?(start: string, end: string | null, isMultiDay?: boolean): void;
    }
  | { kind: "time" }
  | { kind: "end" }
  | { kind: "run"; railDate: string }
  | { kind: "seat"; slotId: string; slotName: string; dueOn: string }
  | { kind: "fare" }
  | { kind: "move"; from: AttachTarget };

/* ───────────── 內容 ───────────── */

function DetailBody({ node, onClose }: { node: NodeRow; onClose: () => void }) {
  const updateNode = useNodeStore((s) => s.updateNode);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const today = todayKey(dayStartHour);
  const [sub, setSub] = useState<Sub | null>(null);
  const closeSub = () => setSub(null);

  const task = isTaskKind(node.kind) || node.kind === "ticket";
  const repeatable = REPEATABLE_KINDS.includes(node.kind);
  const repeat = useRepeatDraft(node);
  const [repOpen, setRepOpen] = useState(false);

  const moveRule = moveTargetRule(node.kind);
  const locInfo = useNodeLocationInfo(node);

  const fareMode: FareMode = fareModeOf(node, repeatable ? repeat.draft.mode : undefined);
  const plainFare = fareClass({ ...node, repeat_rule: null, is_placeholder: null }, locInfo.parentKind ?? undefined).label;

  const applyFare = (next: FareMode) => {
    closeSub();
    if (!repeatable) return;
    void applyFareFlow(node, repeat, next).then((ok) => {
      if (ok && next === "teiki") setRepOpen(true);
    });
  };

  const startMove = async () => {
    let parentKind: NodeKind | null = null;
    if (node.parent_id) {
      const s = useNodeStore.getState();
      parentKind = s.routes.some((r) => r.id === node.parent_id)
        ? "route"
        : ((s.tree.byId[node.parent_id] ?? s.today.byId[node.parent_id])?.kind ??
          (await nodeRepo.getNode(node.parent_id))?.kind ??
          null);
    }
    setSub({ kind: "move", from: currentDest(node.parent_id, parentKind, node.route_id) });
  };

  const remove = () => {
    onClose();
    void confirmAndDeleteNode(node.id);
  };

  const canTicketToBranch =
    node.kind === "ticket" &&
    node.route_id !== null &&
    !locInfo.route?.arrived_on &&
    locInfo.parentKind !== "train" &&
    locInfo.parentKind !== "car";

  const fareOptions = fareOptionsOf(plainFare);

  return (
    <div className="m-dt">
      {/* 第一段：票頭（票根・唯讀票種角標・名稱・完成於・單行空概要） */}
      <header className="m-dt-head">
        <Stub
          node={node}
          parentKind={locInfo.parentKind ?? undefined}
          fareMode={repeatable ? fareMode : undefined}
          plainFare={plainFare}
        />
        <CommitInput
          value={node.name}
          onCommit={(name) =>
            void updateNode(node.id, { name, ...(node.is_placeholder ? { is_placeholder: null } : {}) })
          }
          required
          wrap
          ariaLabel="名稱"
          className="m-dt-name"
        />
        <DoneAt node={node} />
        {node.kind !== "station" && <MobileInlineSummary node={node} />}
      </header>

      {task ? (
        <TaskFields
          node={node}
          today={today}
          setSub={setSub}
          locInfo={locInfo}
          repeat={repeat}
          repOpen={repOpen}
          onToggleRep={() => setRepOpen((o) => !o)}
          onStartMove={() => void startMove()}
        />
      ) : (
        <>
          {/* 支線等非任務節點：歸屬帶 ＋ 足跡欄位（不遺漏 meta／footprint／status） */}
          <div className="m-dt-group is-affil">
            {moveRule && <LocationPickRow info={locInfo} onOpen={() => void startMove()} />}
            {node.kind === "branch" && <MobileStationRow node={node} />}
            <LineFieldRows node={node} sections={["meta"]} inGroup />
          </div>
          <BranchFootprintMobile node={node} />
        </>
      )}

      {/* 轉種類（雙端同等） */}
      {(node.kind === "train" || node.kind === "branch") && (
        <button type="button" className="m-dt-link" onClick={() => void convertKindFlow(node, node.kind === "train" ? "branch" : "train")}>
          <span>{node.kind === "train" ? "轉為支線" : "轉為列車"}</span>
          <span className="m-dt-link-aside">{node.kind === "train" ? "把這班列車改成支線" : "把這條支線改成一班列車"}</span>
          <span className="m-dt-chev" aria-hidden="true">
            ›
          </span>
        </button>
      )}
      {canTicketToBranch && (
        <button type="button" className="m-dt-link" onClick={() => void convertKindFlow(node, "branch")}>
          <span>轉為支線</span>
          <span className="m-dt-link-aside">把這張車票改成支線（主題）</span>
          <span className="m-dt-chev" aria-hidden="true">
            ›
          </span>
        </button>
      )}
      {node.kind === "branch" && !locInfo.hasKids && (
        <button type="button" className="m-dt-link" onClick={() => void convertKindFlow(node, "ticket")}>
          <span>轉為車票</span>
          <span className="m-dt-link-aside">把這條空支線改成一張車票</span>
          <span className="m-dt-chev" aria-hidden="true">
            ›
          </span>
        </button>
      )}

      <button type="button" className="ns-btn btn-ghost ns-btn-danger m-dt-delete" onClick={remove}>
        刪除{KIND_LABEL[node.kind]}
      </button>

      {/* ── 疊在頁上的子 sheet（同一時間一張；返回鍵＝關這一張） ── */}
      {sub?.kind === "fare" && repeatable && (
        <MSheet list title="切換票種" overline={node.name} backId={SUB_LAYER} backKind="dialog" onClose={closeSub}>
          {fareOptions.map((o) => {
            const on = fareMode === o.mode;
            return (
              <MSheetItem
                key={o.mode}
                className={"m-dt-fare-opt" + (on ? " is-on" : "")}
                ariaLabel={on ? `${o.label}（目前）` : o.label}
                onClick={() => applyFare(o.mode)}
              >
                <span className="m-dt-fare-opt-title">{o.label}</span>
                {on && (
                  <span className="m-dt-fare-opt-check" aria-hidden="true">
                    ✓
                  </span>
                )}
                <small>{o.menuHint}</small>
              </MSheetItem>
            );
          })}
        </MSheet>
      )}
      {sub?.kind === "date" && (
        <MobileDatePicker
          title={sub.title}
          value={sub.value}
          endValue={sub.endValue}
          isMultiDay={sub.isMultiDay}
          allowRange={sub.allowRange}
          min={sub.min}
          max={sub.max}
          today={today}
          quick={sub.quick}
          onPick={(d) => {
            closeSub();
            if (d !== sub.value || sub.endValue || sub.isMultiDay) sub.onPick(d);
          }}
          onPickRange={
            sub.onPickRange
              ? (s, e, multi) => {
                  closeSub();
                  if (s !== sub.value || (e ?? null) !== (sub.endValue ?? null) || Boolean(multi) !== Boolean(sub.isMultiDay)) {
                    sub.onPickRange?.(s, e, multi);
                  }
                }
              : undefined
          }
          onClose={closeSub}
          backId={SUB_LAYER}
          backKind="dialog"
        />
      )}
      {sub?.kind === "seat" && (
        <MobileSeatSheet
          slotId={sub.slotId}
          slotName={sub.slotName}
          dueOn={sub.dueOn}
          backId={SUB_LAYER}
          backKind="dialog"
          onClose={closeSub}
        />
      )}
      {sub?.kind === "time" && <TimeSub node={node} today={today} onClose={closeSub} />}
      {sub?.kind === "end" && <EndSub node={node} today={today} onClose={closeSub} />}
      {sub?.kind === "run" && <RunTimeSub node={node} railDate={sub.railDate} today={today} onClose={closeSub} />}
      {sub?.kind === "move" && moveRule && (
        <MobileAttachPicker
          title={moveRule.label}
          depth={moveRule.depth}
          kinds={moveRule.depth === "node" ? (moveRule.kinds as readonly AttachKind[]) : undefined}
          routeSelectable={moveRule.routeSelectable}
          value={sub.from}
          excludeId={node.id}
          currentNote="目前位置"
          backKind="dialog"
          onPick={(t) => {
            closeSub();
            void reattachTo(node, { routeId: t.routeId, nodeId: t.nodeId });
          }}
          onClear={
            node.kind === "ticket" && (node.parent_id !== null || node.route_id !== null)
              ? () => {
                  closeSub();
                  void reattachTo(node, null);
                }
              : undefined
          }
          clearLabel="無路線（臨時車票）"
          onClose={closeSub}
        />
      )}
    </div>
  );
}

/** 票名下的無框單行空概要（點擊才展開多行；清空失焦退回單行淡字） */
function MobileInlineSummary({ node }: { node: NodeRow }) {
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
      <button type="button" className="m-dt-note-add" aria-label="新增概要" onClick={() => setEditing(true)}>
        ＋ 補一句概要…
      </button>
    );
  }

  return (
    <div className="m-dt-note">
      <textarea
        ref={taRef}
        rows={2}
        aria-label="概要"
        placeholder="補一句要做到什麼程度…"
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

function LocationPickRow({ info, onOpen }: { info: NodeLocationInfo; onOpen: () => void }) {
  const pathText = info.route ? info.segments.join(" › ") : "無路線（臨時券）";
  return (
    <Row label="掛在">
      <button type="button" className="m-dt-pick" aria-label={`掛在：${pathText}`} onClick={onOpen}>
        {info.route ? (
          <>
            <RouteRoundel route={info.route} size={18} />
            <span className="m-dt-loc-path">{pathText}</span>
          </>
        ) : (
          <span className="is-empty">{pathText}</span>
        )}
        <span className="m-dt-chev" aria-hidden="true">
          ›
        </span>
      </button>
    </Row>
  );
}

/* ───────────── 票根列（右上唯讀硬券票種角標，D-1.40-1） ───────────── */

function Stub({
  node,
  parentKind,
  fareMode,
  plainFare,
}: {
  node: NodeRow;
  parentKind?: NodeKind;
  fareMode?: FareMode;
  plainFare?: string;
}) {
  const route = useNodeStore((s) => (node.route_id ? s.routes.find((r) => r.id === node.route_id) : undefined));
  const todaySerial = useNodeStore((s) => s.today.byId[node.id]?.serial);
  const serials = useNodeStore((s) => s.serials);
  const serial = todaySerial ?? serialOf(serials, node.id);

  const displayFare =
    fareMode !== undefined
      ? {
          label: fareMode === "teiki" ? "定期券" : fareMode === "seat" ? "預留席" : (plainFare ?? "乘車券"),
          teiki: fareMode === "teiki",
          seat: fareMode === "seat",
        }
      : (() => {
          const f = parseRule(node.repeat_rule)
            ? { label: "定期券", teiki: true }
            : fareClass({ ...node, repeat_rule: null }, parentKind);
          return { ...f, seat: Boolean(node.is_placeholder && !f.teiki) };
        })();

  return (
    <div className="m-dt-stub">
      <RouteRoundel route={route ?? null} size={22} />
      <span className="m-dt-route-name">{route ? route.name : "無路線"}</span>
      {serial && <span className="m-dt-serial">No.{serial}</span>}
      <span
        className={
          "m-dt-fare" +
          (displayFare.teiki ? " is-teiki" : "") +
          (displayFare.seat ? " is-seat" : "")
        }
      >
        {displayFare.label}
      </span>
    </div>
  );
}

/* ───────────── 列車／車廂／車票的三段式大硬券欄位 ───────────── */

function TaskFields({
  node,
  today,
  setSub,
  locInfo,
  repeat,
  repOpen,
  onToggleRep,
  onStartMove,
}: {
  node: NodeRow;
  today: string;
  setSub: (s: Sub) => void;
  locInfo: NodeLocationInfo;
  repeat: PanelRepeat;
  repOpen: boolean;
  onToggleRep: () => void;
  onStartMove: () => void;
}) {
  const updateNode = useNodeStore((s) => s.updateNode);
  const runOverrides = useNodeStore((s) => s.runOverrides);
  const occ = useNodeStore((s) => s.currentOccurrences[node.id]);
  const weekStart = useUiStore((s) => s.weekStart);
  const targetRunDate = useMobileDetailStore((s) => s.runDate);
  const repeatable = REPEATABLE_KINDS.includes(node.kind);
  const { draft, push } = repeat;

  const fareMode: FareMode = fareModeOf(node, repeatable ? draft.mode : undefined);
  const isTeikiMode = fareMode === "teiki";
  const plainFare = fareClass({ ...node, repeat_rule: null, is_placeholder: null }, locInfo.parentKind ?? undefined).label;
  const fareOptions = fareOptionsOf(plainFare);
  const curFareOpt = fareOptions.find((o) => o.mode === fareMode) ?? fareOptions[0];

  const usv = unifiedStampViewOf(node, occ, repeatable ? draft.mode : undefined);
  const isFlexRange = isFlexibleRangeTicket(node);

  const [timeOpen, setTimeOpen] = useState(false);
  const [ruleTimeOpen, setRuleTimeOpen] = useState(false);
  const [slotsOpen, setSlotsOpen] = useState(false);
  const { canHaveExtraSlots, hasExtraSlots } = useExtraSlotsState(node, "mobile");

  useEffect(() => {
    setTimeOpen(false);
    setRuleTimeOpen(false);
    setSlotsOpen(false);
  }, [node.id]);

  const syncDueTarget = node.scheduled_end ?? node.scheduled_on;
  const isDueSynced = Boolean(syncDueTarget && node.due_on === syncDueTarget);

  const seatedOvr =
    !isTeikiMode && node.scheduled_on
      ? runOverrides.find((o) => !o.deleted_at && o.seated_node_id === node.id && o.due_on === node.scheduled_on)
      : undefined;
  const hostOvr =
    !isTeikiMode && node.is_placeholder && node.scheduled_on
      ? runOverrides.find((o) => !o.deleted_at && o.node_id === node.id && o.due_on === node.scheduled_on && o.seated_node_id)
      : undefined;
  const canHostSeat = !isTeikiMode && canActAsSeatSlot(node, node.status === "done") && Boolean(node.scheduled_on);

  const pickDate = (
    title: string,
    value: string | null,
    quick: readonly DateQuick[],
    onPick: (d: string) => void,
    range?: {
      min?: string;
      max?: string;
      endValue?: string | null;
      isMultiDay?: boolean;
      allowRange?: boolean;
      onPickRange?(s: string, e: string | null, isMultiDay?: boolean): void;
    },
  ) => setSub({ kind: "date", title, value, quick, onPick, ...range });

  return (
    <>
      {/* ── 第一段尾端：緊湊歸屬帶（掛在 ＋ 車站 ＋ 荷札） ── */}
      <div className="m-dt-group is-affil">
        <LocationPickRow info={locInfo} onOpen={onStartMove} />
        <MobileStationRow node={node} />
        <LineFieldRows node={node} sections={["meta"]} inGroup />
      </div>

      {/* ── 第二段：上半主段 —— 行車排程與検印 ── */}
      <section className="m-dt-band">
        <h3 className="m-dt-band-title">行車排程</h3>
        <div className="m-dt-group">
          {repeatable && (
            <Row label="票種">
              <button
                type="button"
                aria-haspopup="dialog"
                aria-label={`票種：${curFareOpt.label}（${curFareOpt.shortSub}，點擊切換票種）`}
                className={
                  "m-dt-fare-picker" +
                  (fareMode === "teiki" ? " is-teiki" : "") +
                  (fareMode === "seat" ? " is-seat" : "")
                }
                onClick={() => setSub({ kind: "fare" })}
              >
                <span className="m-dt-fare-picker-name">{curFareOpt.label}</span>
                <span className="m-dt-fare-picker-sub">{curFareOpt.shortSub}</span>
                <span className="m-dt-fare-picker-caret" aria-hidden="true">
                  ▾
                </span>
              </button>
            </Row>
          )}

          <StatusRows node={node} draftMode={repeatable ? draft.mode : undefined} />

          {isTeikiMode ? (
            <>
              {usv.railDate && (
                <TeikiRunMobileRows
                  node={node}
                  railDate={usv.railDate}
                  locked={usv.stamped || usv.runSuspended || usv.paused}
                  isTarget={targetRunDate === usv.railDate}
                  onRunTime={() => {
                    if (usv.railDate) setSub({ kind: "run", railDate: usv.railDate });
                  }}
                  onRunDate={(railDate) => {
                    const { min, max } = runDateBounds(parseRule(node.repeat_rule), today);
                    const quick = scheduledQuickSet(today, weekStart).filter((q) => q.day >= min && (!max || q.day <= max));
                    pickDate(
                      "本班日期",
                      railDate,
                      quick,
                      (d) => {
                        if (!isSettling(node.id)) void moveRunFlow(node.id, railDate, d);
                      },
                      { min, max },
                    );
                  }}
                  onRunSeat={(railDate, slotName) => setSub({ kind: "seat", slotId: node.id, slotName, dueOn: railDate })}
                />
              )}
              <TeikiUpcomingMobileRows
                node={node}
                railDate={usv.railDate}
                targetRunDate={targetRunDate}
                onRunTime={(railDate) => setSub({ kind: "run", railDate })}
                onRunSeat={(railDate, slotName) => setSub({ kind: "seat", slotId: node.id, slotName, dueOn: railDate })}
              />
              {node.due_on && (
                <Row label="締切日">
                  <div className="m-dt-due-row">
                    <DatePick
                      value={node.due_on}
                      empty="未設定"
                      label="締切日"
                      onOpen={() =>
                        pickDate("締切日", node.due_on, dueQuickSet(today, { weekStart }), (d) =>
                          void updateNode(node.id, { due_on: d }),
                        )
                      }
                      onClear={() => void updateNode(node.id, { due_on: null })}
                    />
                  </div>
                </Row>
              )}
            </>
          ) : (
            <>
              {seatedOvr && (
                <Row label="入座席次">
                  <div className="ns-range-row-acts">
                    <span className="ns-seat-badge">已入座（{seatedOvr.due_on.slice(5).replace("-", "/")}）</span>
                    <button
                      type="button"
                      className="ns-seat-release"
                      onClick={() => void releaseSeatedFlow(seatedOvr.node_id, seatedOvr.due_on, node.id)}
                    >
                      釋出預留席
                    </button>
                  </div>
                </Row>
              )}

              {canHostSeat && node.scheduled_on && (
                <Row label="待辦入座">
                  {hostOvr?.seated_node_id ? (
                    <div className="ns-range-row-acts">
                      <span className="ns-seat-badge">已有車票入座</span>
                      <button
                        type="button"
                        className="ns-seat-release"
                        onClick={() => void releaseSeatedFlow(node.id, node.scheduled_on!, hostOvr.seated_node_id ?? undefined)}
                      >
                        釋出預留席
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="ns-seat-dropbtn"
                      onClick={() => setSub({ kind: "seat", slotId: node.id, slotName: node.name, dueOn: node.scheduled_on! })}
                    >
                      ⇄ 配對待辦入座…
                    </button>
                  )}
                </Row>
              )}

              {/* 第一組：乘車日時（日期膠囊 ＋ 時刻膠囊） */}
              <Row
                label="乘車日時"
                tall={timeOpen || (!isFlexRange && canHaveExtraSlots && !hasExtraSlots && !slotsOpen)}
              >
                <div className="m-dt-dt-wrap">
                  <div className="m-dt-dt-bar">
                    <ScheduledDateChipMobile
                      value={node.scheduled_on}
                      endValue={node.scheduled_end}
                      isMultiDay={isMultiDayTicket(node)}
                      onOpen={() =>
                        pickDate(
                          "乘車日",
                          node.scheduled_on,
                          scheduledQuickSet(today, weekStart),
                          (d) => {
                            const syncDue = Boolean(node.scheduled_on && node.due_on === (node.scheduled_end ?? node.scheduled_on));
                            void updateNode(
                              node.id,
                              syncDue
                                ? { scheduled_on: d, scheduled_end: null, is_multi_day: null, due_on: d }
                                : { scheduled_on: d, scheduled_end: null, is_multi_day: null },
                              { backfill: true },
                            );
                          },
                          {
                            endValue: node.scheduled_end,
                            isMultiDay: isMultiDayTicket(node),
                            allowRange: true,
                            onPickRange: (s, e, multi) => {
                              const syncDue = Boolean(node.scheduled_on && node.due_on === (node.scheduled_end ?? node.scheduled_on));
                              const nextMulti = e && multi ? 1 : null;
                              const clearTimeForFlex = Boolean(e && e > s && !nextMulti);
                              if (clearTimeForFlex) setTimeOpen(false);
                              void updateNode(
                                node.id,
                                {
                                  scheduled_on: s,
                                  scheduled_end: e,
                                  is_multi_day: nextMulti,
                                  ...(clearTimeForFlex ? { scheduled_time: null } : {}),
                                  ...(syncDue ? { due_on: e ?? s } : {}),
                                },
                                { backfill: !e },
                              );
                            },
                          },
                        )
                      }
                      onClear={() => {
                        setTimeOpen(false);
                        void updateNode(
                          node.id,
                          { scheduled_on: null, scheduled_end: null, is_multi_day: null, scheduled_time: null },
                          { backfill: true },
                        );
                      }}
                    />

                    {isFlexRange ? (
                      <span className="m-dt-flex-hint">跨日自由券不綁單日時刻</span>
                    ) : (
                      <TimeTriggerPill
                        start={node.scheduled_time}
                        estimateMin={node.estimate_min}
                        expanded={timeOpen}
                        onToggle={() => {
                          if (!node.scheduled_time && !timeOpen) {
                            setTimeOpen(true);
                            setSub({ kind: "time" });
                          } else {
                            setTimeOpen((o) => !o);
                          }
                        }}
                        variant="mobile"
                      />
                    )}
                  </div>

                  {timeOpen && !isFlexRange && (
                    <div className="m-dt-span-drawer">
                      <SpanButtons
                        node={node}
                        ruled={false}
                        onStart={() => setSub({ kind: "time" })}
                        onEnd={() => setSub({ kind: "end" })}
                        onClear={
                          node.scheduled_time
                            ? () => {
                                setTimeOpen(false);
                                void updateNode(node.id, { scheduled_time: null });
                              }
                            : undefined
                        }
                      />
                    </div>
                  )}

                  {!isFlexRange && canHaveExtraSlots && !hasExtraSlots && !slotsOpen && (
                    <div className="m-dt-add-slot-row">
                      <button type="button" className="m-dt-add-slot" onClick={() => setSlotsOpen(true)}>
                        ＋ 新增場次
                      </button>
                    </div>
                  )}
                </div>
              </Row>

              {!isFlexRange && (hasExtraSlots || slotsOpen) && <ScheduleLineRows node={node} />}

              {/* 第二組：單行可直敲可收合『預計時長』（DurationField） */}
              <Row label="預計時長" tall>
                <LengthField value={node.estimate_min} onCommit={(v) => void updateNode(node.id, { estimate_min: v })} compact={false} />
              </Row>

              <Row label="締切日">
                <div className="m-dt-due-row">
                  <DatePick
                    value={node.due_on}
                    empty="未設定"
                    label="締切日"
                    onOpen={() =>
                      pickDate(
                        "締切日",
                        node.due_on,
                        dueQuickSet(today, { scheduledOn: syncDueTarget, weekStart }),
                        (d) => void updateNode(node.id, { due_on: d }),
                      )
                    }
                    onClear={() => void updateNode(node.id, { due_on: null })}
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
              </Row>
            </>
          )}
        </div>

        {/* 定期券專屬：重複規則 ＋ 每班時刻與單行預計時長 */}
        {repeatable && draft.mode !== "none" && (
          <>
            <MobileRepeatSection
              node={node}
              draft={draft}
              push={push}
              open={repOpen}
              onToggle={onToggleRep}
              onPickDate={(title, cur, done, min) => pickDate(title, cur, [], done, { min })}
            />
            <div className="m-dt-group is-after-sec">
              <Row label="每班時刻" tall={ruleTimeOpen}>
                <div className="m-dt-dt-wrap">
                  <div className="m-dt-dt-bar">
                    <TimeTriggerPill
                      start={node.scheduled_time}
                      estimateMin={node.estimate_min}
                      prefix="每班"
                      expanded={ruleTimeOpen}
                      onToggle={() => {
                        if (!node.scheduled_time && !ruleTimeOpen) {
                          setRuleTimeOpen(true);
                          setSub({ kind: "time" });
                        } else {
                          setRuleTimeOpen((o) => !o);
                        }
                      }}
                      variant="mobile"
                    />
                  </div>
                  {ruleTimeOpen && (
                    <div className="m-dt-span-drawer">
                      <SpanButtons
                        node={node}
                        ruled
                        onStart={() => setSub({ kind: "time" })}
                        onEnd={() => setSub({ kind: "end" })}
                        onClear={
                          node.scheduled_time
                            ? () => {
                                setRuleTimeOpen(false);
                                void updateNode(node.id, { scheduled_time: null });
                              }
                            : undefined
                        }
                      />
                    </div>
                  )}
                </div>
              </Row>
              <Row label="預計時長" tall>
                <LengthField value={node.estimate_min} onCommit={(v) => void updateNode(node.id, { estimate_min: v })} compact={false} />
              </Row>
            </div>
          </>
        )}
      </section>

      {/* ── 第三段：下半主段 —— 旅途足跡與關聯 ── */}
      <section className="m-dt-band m-dt-footprint">
        <h3 className="m-dt-band-title">旅途足跡</h3>

        {/* 1. 直屬子車票清單（列車／車廂顯示） */}
        {isTaskKind(node.kind) && <ChildTicketsSection node={node} variant="mobile" />}

        {/* 2. 時刻表累計時數、列車進度、關聯旅客筆記、心情三燈 */}
        <div className="m-dt-group">
          <LineFieldRows
            node={node}
            sections={["amount", "footprint"]}
            filter={(f) => f.id.startsWith("timetable.")}
            inGroup
          />
          <AmountRows node={node} />
          <LineFieldRows
            node={node}
            sections={["footprint", "status"]}
            filter={(f) => !f.id.startsWith("timetable.")}
            inGroup
          />
          <Row label="心情">
            <MoodLights value={node.mood} onChange={(m) => void updateNode(node.id, { mood: m })} />
          </Row>
        </div>

        {/* 3. 乘務記錄與競合 */}
        <WorkLogs node={node} />
      </section>
    </>
  );
}

/** 支線等非任務節點的旅途足跡（不遺漏時間與關聯筆記） */
function BranchFootprintMobile({ node }: { node: NodeRow }) {
  const fields = lineNodeFields("mobile").filter(
    (f) => f.Mobile && f.kinds.includes(node.kind) && (f.section === "footprint" || f.section === "status" || !f.section),
  );
  if (!fields.length) return null;
  return (
    <section className="m-dt-band m-dt-footprint">
      <h3 className="m-dt-band-title">旅途足跡</h3>
      <div className="m-dt-group">
        <LineFieldRows node={node} sections={["footprint", "status"]} inGroup />
      </div>
    </section>
  );
}

/** 手機「乘車日時」列內的緊湊日期膠囊＋清除鈕（與右側時刻膠囊同列並排） */
function ScheduledDateChipMobile({
  value,
  endValue,
  isMultiDay = false,
  onOpen,
  onClear,
}: {
  value: string | null;
  endValue?: string | null;
  isMultiDay?: boolean;
  onOpen(): void;
  onClear(): void;
}) {
  const shown = value
    ? endValue && endValue > value
      ? dateChipRangeText(value, endValue, isMultiDay)
      : mdwText(value)
    : null;
  return (
    <span className="m-dt-datechip-wrap">
      <button
        type="button"
        className={"m-dt-datechip" + (shown ? " has-val" : " is-empty")}
        aria-label={`乘車日：${shown ?? "無日期"}`}
        onClick={onOpen}
      >
        <IconCalendar size={14} />
        <span>{shown ?? "無日期"}</span>
      </button>
      {value && (
        <button
          type="button"
          className="ns-iconbtn m-dt-datechip-x"
          aria-label="清除乘車日時"
          title="清除乘車日時"
          onClick={onClear}
        >
          <IconClose />
        </button>
      )}
    </span>
  );
}

/** 日期列：整列可點開日期 sheet；有值時右邊一顆 × */
function DatePick({
  value,
  endValue,
  isMultiDay = false,
  empty,
  label,
  onOpen,
  onClear,
}: {
  value: string | null;
  endValue?: string | null;
  isMultiDay?: boolean;
  empty: string;
  label: string;
  onOpen(): void;
  onClear(): void;
}) {
  const shown = value
    ? endValue && endValue > value
      ? dateChipRangeText(value, endValue, isMultiDay)
      : mdwText(value)
    : null;
  return (
    <div className={"m-dt-datepick" + (value ? " has-clear" : "")}>
      <button type="button" className="m-dt-pick" aria-label={`${label}：${shown ?? empty}`} onClick={onOpen}>
        {shown ? <span>{shown}</span> : <span className="is-empty">{empty}</span>}
        <span className="m-dt-chev" aria-hidden="true">
          ›
        </span>
      </button>
      {value && (
        <button type="button" className="ns-iconbtn m-dt-clear" aria-label={`清除${label}`} title="清除" onClick={onClear}>
          <IconClose />
        </button>
      )}
    </div>
  );
}

/** 時段兩格：開始 → 結束 〔×〕 */
function SpanButtons({
  node,
  ruled,
  onStart,
  onEnd,
  onClear,
}: {
  node: NodeRow;
  ruled: boolean;
  onStart(): void;
  onEnd(): void;
  onClear?(): void;
}) {
  const start = node.scheduled_time;
  const end = spanEnd(start, node.estimate_min);
  return (
    <div className="m-dt-span">
      {ruled && <span className="m-dt-sub">每班</span>}
      <button type="button" className="m-dt-hmbtn" aria-label={`開始時刻：${start ?? "不排時刻"}`} onClick={onStart}>
        {start ? <b className="m-dt-hm">{start}</b> : <span className="is-empty">不排</span>}
      </button>
      <span className="m-dt-span-arr" aria-hidden="true">
        →
      </span>
      <button
        type="button"
        className="m-dt-hmbtn"
        aria-label={start ? `結束時刻：${end ?? "沒有"}` : "結束時刻：先排開始"}
        disabled={!start}
        onClick={onEnd}
      >
        {end ? <b className="m-dt-hm">{end}</b> : <span className="is-empty">—</span>}
      </button>
      {onClear && (
        <button type="button" className="ns-iconbtn m-dt-span-x" aria-label="清除時刻" title="清除時刻" onClick={onClear}>
          <IconClose />
        </button>
      )}
    </div>
  );
}

function TimeSub({ node, today, onClose }: { node: NodeRow; today: string; onClose(): void }) {
  const occ = useNodeStore((s) => s.currentOccurrences[node.id]);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const now = useMinuteTick();
  const card = useMemo(() => timeCardOf(node, occ), [node, occ]);
  const setTime = (time: string | null, estimateMin?: number | null) => {
    const patch: { scheduled_time: string | null; estimate_min?: number | null } = { scheduled_time: time };
    if (estimateMin !== undefined) patch.estimate_min = estimateMin;
    void useNodeStore
      .getState()
      .updateNode(node.id, patch)
      .then((r) => {
        if (r.ok) useUiStore.getState().showToast({ message: timeReceipt("rule", time) }, 2400);
      });
  };
  return (
    <MobileTimeSheet
      card={card}
      mode="rule"
      withLen={false}
      today={today}
      dayStartHour={dayStartHour}
      now={now}
      backId={SUB_LAYER}
      onCommit={(time, est) => {
        setTime(time, est);
        onClose();
      }}
      onClear={() => {
        if (card.ruleTime !== null) setTime(null);
        onClose();
      }}
      onClose={onClose}
    />
  );
}

function EndSub({ node, today, onClose }: { node: NodeRow; today: string; onClose(): void }) {
  const occ = useNodeStore((s) => s.currentOccurrences[node.id]);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const now = useMinuteTick();
  const card = useMemo(() => timeCardOf(node, occ), [node, occ]);
  return (
    <MobileTimeSheet
      card={card}
      mode="end"
      today={today}
      dayStartHour={dayStartHour}
      now={now}
      backId={SUB_LAYER}
      onCommit={(_end, len) => {
        if (typeof len === "number" && len > 0) void useNodeStore.getState().updateNode(node.id, { estimate_min: len });
        onClose();
      }}
      onClear={onClose}
      onClose={onClose}
    />
  );
}

function RunTimeSub({ node, railDate, today, onClose }: { node: NodeRow; railDate: string; today: string; onClose(): void }) {
  const occ = useNodeStore((s) => s.currentOccurrences[node.id]);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const now = useMinuteTick();
  const card = useMemo(
    () => ({
      ...timeCardOf(node, occ),
      railDate,
      time: effectiveTime(node, railDate),
      timeOverridden: isTimeOverridden(node, railDate),
    }),
    [node, occ, railDate],
  );
  const setRun = (time: string | null) =>
    void useNodeStore
      .getState()
      .setRunTime(node.id, railDate, time)
      .then((r) => {
        if (r.ok) useUiStore.getState().showToast({ message: timeReceipt("run", time) }, 2400);
      });
  return (
    <MobileTimeSheet
      card={card}
      mode="run"
      today={today}
      dayStartHour={dayStartHour}
      now={now}
      backId={SUB_LAYER}
      onCommit={(time) => {
        setRun(time);
        onClose();
      }}
      onClear={() => {
        setRun(null);
        onClose();
      }}
      onReset={() => {
        void resetRunTimeFlow(node.id, railDate);
        onClose();
      }}
      onClose={onClose}
    />
  );
}

/** 心情三燈（順 · 平 · 難；complete/moods.ts）；再按同一盞＝熄掉 */
function MoodLights({ value, onChange }: { value: NodeRow["mood"]; onChange: (m: NodeRow["mood"]) => void }) {
  const cur = MOODS.find((m) => m.value === value);
  return (
    <div className="m-dt-moods" role="group" aria-label="心情">
      {MOODS.map((m) => {
        const on = value === m.value;
        return (
          <button
            key={m.value}
            type="button"
            className="m-dt-mood"
            style={{ color: m.color }}
            aria-label={`心情：${m.label}`}
            aria-pressed={on}
            title={on ? `${m.label}（再按一次清除）` : m.label}
            onClick={() => onChange(on ? null : m.value)}
          >
            <span>{m.glyph}</span>
          </button>
        );
      })}
      <span className="m-dt-mood-word">{cur ? cur.label : "還沒選"}</span>
    </div>
  );
}

type FieldSection = NonNullable<NodeFieldSpec["section"]>;

/**
 * 各線登記的節點欄位的手機列（插槽 nodeFields 的 Mobile）：
 * 支援依 `sections` 與 `filter` 精準分流到歸屬帶（meta）或旅途足跡（amount／footprint／status）。
 */
function LineFieldRows({
  node,
  sections,
  filter,
  inGroup = false,
}: {
  node: NodeRow;
  sections?: readonly FieldSection[];
  filter?: (f: NodeFieldSpec) => boolean;
  inGroup?: boolean;
}) {
  const set = sections ? new Set<FieldSection>(sections) : null;
  const fields = lineNodeFields("mobile").filter((f) => {
    if (!f.Mobile || !f.kinds.includes(node.kind)) return false;
    const sec = (f.section ?? "status") as FieldSection;
    if (set) {
      if (!set.has(sec)) return false;
    } else if (sec === "schedule") {
      return false;
    }
    return filter ? filter(f) : true;
  });
  if (!fields.length) return null;
  return (
    <div className={"m-dt-lines" + (inGroup ? " is-in-group" : "")}>
      {fields.map((f) => (f.Mobile ? <f.Mobile key={f.id} node={node} /> : null))}
    </div>
  );
}

/** 時段組裡的別線欄位（section "schedule"：其他時段） */
function ScheduleLineRows({ node }: { node: NodeRow }) {
  const fields = lineNodeFields("mobile").filter((f) => f.Mobile && f.kinds.includes(node.kind) && f.section === "schedule");
  if (!fields.length) return null;
  return (
    <div className="m-dt-lines is-in-group">{fields.map((f) => (f.Mobile ? <f.Mobile key={f.id} node={node} /> : null))}</div>
  );
}

/* ───────────── 乘務記錄＋競合 ───────────── */

function WorkLogs({ node }: { node: NodeRow }) {
  const logs = useNodeStore((s) => s.workLogs[node.id]);
  const loadWorkLogs = useNodeStore((s) => s.loadWorkLogs);
  const addWorkLog = useNodeStore((s) => s.addWorkLog);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void loadWorkLogs(node.id);
  }, [node.id, node.updated_at, loadWorkLogs]);
  const { entries, conflicts, manual } = useMemo(() => splitLogs(logs), [logs]);

  const submit = async () => {
    const body = draft.trim();
    if (!body || busy) return;
    setBusy(true);
    try {
      if (await addWorkLog(node.id, body)) setDraft("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <section className="m-dt-sec">
        <h3 className="m-dt-sec-title">
          乘務記錄{manual > 0 && <span className="m-dt-sec-aside">{manual} 則</span>}
        </h3>
        {logs === undefined ? (
          <p className="m-dt-empty">讀取中…</p>
        ) : (
          entries.length > 0 && (
            <ul className="m-dt-logs">
              {entries.map((l) => (
                <li key={l.id} className={l.event ? "is-evt" : undefined}>
                  <span className="m-dt-tm">{fmtLogStamp(l.logged_at)}</span>
                  <span className={l.event ? "m-dt-evt" : "m-dt-hw"}>{l.event ? WORK_LOG_EVENT_LABEL[l.event] : l.body}</span>
                </li>
              ))}
            </ul>
          )
        )}
        <div className="m-dt-logadd">
          <input
            type="text"
            className="m-dt-loginput"
            placeholder="記一句…"
            aria-label="記一句乘務記錄"
            enterKeyHint="done"
            autoComplete="off"
            value={draft}
            disabled={busy}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter") {
                e.preventDefault();
                void submit();
              }
            }}
          />
          <button type="button" className="ns-btn btn-seal" disabled={busy || !draft.trim()} onClick={() => void submit()}>
            記入
          </button>
        </div>
      </section>

      {conflicts.length > 0 && (
        <div className="m-dt-conflict">
          <span className="m-dt-label">競合</span>
          <ul>
            {conflicts.map((l) => (
              <li key={l.id}>
                <span className="m-dt-tm">{fmtLogStamp(l.logged_at)}</span>
                {describeConflict(l.body, conflictNameOf)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
