/**
 * DayRow——當日清單浮層裡的**一列**（M3 ⑤ WP3）。班次列（`.prow`）與締切列（`.prow` ＋ `.sime-g`）
 * 兩種，DOM／class 逐字移植 prototypes/m3-ext-calendar.html :1064-1096（popHTML 的兩段）。
 *
 * 本檔只負責「畫一列＋把點擊往上丟」，什麼能按、按了做什麼一律由 DayPopover 決定——
 * 可操作邊界（D-⑤-2 ⚡修訂）是資料規則不是視覺規則，集中在一處才不會兩邊各判一次：
 *
 *   単發票      ｜済（setCompleted）＋推遲鈕（DeferPopover 一般版）
 *   定期券・目前｜済只在這一列能按（而且要等這一班到了；理由見 canStampRow）；推遲鈕換成 rep 圖示
 *              （點它＝小卡定期券版：本班運休／編輯規則）
 *   定期券・未來｜済**空欄不可點**（hover 講明要到哪一天）；運休可按——rep 圖示同樣是按鈕（小卡＝
 *              提前請假／取消），已運休的那一列運休章上點一下也能取消，鍵盤 U 同義（D-⑤-2 修訂三入口）
 *   定期券・歷史｜唯讀（章還在，點不動）——歷史不可改，D-⑤-3
 *
 * 三處與原型不同、但都是「原型沒畫過就不自創」的最小處置：
 *   - rep 圖示在目前／未來班次列是**按鈕**（原型是純圖示）：定期券沒有推遲鈕，小卡要有入口才叫得出來
 *     （拍板 D-⑤-2 修訂點名「浮層鈕、小卡定期券版」＝滑鼠也要走得到提前請假，不能只剩鍵盤 U）。
 *   - 運休章＝既有的 `SealSuspended` 角印壓在検印欄上（`--ns-zoom: .8`，刻意出格換可讀），
 *     不另畫一枚小號角印（印章家族單一原件）。
 *   - 列可聚焦（roving tabIndex）＝浮層鍵盤流的落點；選中沒有底色，只有 `:focus-visible` 的環
 *     （同 DayCell 的處置：原型沒有「選中列」這個視覺）。
 *
 * ── UI 丙-3 D5：每列常駐 ⋯（視覺規範 §2.6、§3.1-1）──
 *   班次列在推遲鈕／rep 圖示之後、検印欄之前多一顆 ⋯（`--dim` 淡態，列 hover／聚焦／選單開著變實）；
 *   點開＝PopMenu（眉標「這張車票 — Ticket」，同今日列），項目由呼叫端 `menu(anchor)` 開卡那一刻算
 *   （scheduleActions.scheduleRowMenu）。原本列 hover 才現的「詳情」小字收進 ⋯（浮層窄，省一格）；締切列沒有 ⋯、「詳情」照舊。
 */
import { useCallback, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useHotkeyRevision } from "../shell/useHotkeyRevision";
import type { NodeRow } from "../../domain";
import { parseRule } from "../../domain";
import {
  formatDateRangeBadge,
  formatMultiDayLabel,
  hasDateSpan,
  isFlexibleRangeTicket,
  isMultiDayTicket,
  multiDayProgress,
} from "../../domain/dateRange";
import type { DueEntry, ScheduleEntry } from "../../data";
import { nodeRepo } from "../../data";
import { timetableRepo } from "../../data/timetableRepository";
import { effectiveEstimateMin, isTimeOverridden } from "../../domain/scheduledTime";
import { clockMinutes, isClockPast, nextDayNote, todayKey } from "../../lib/date";
import { batchSetDate } from "../../store/batchActions";
import { useNodeStore } from "../../store/nodeStore";
import { useTimetablePlanStore } from "../../store/timetablePlanStore";
import { useUiStore } from "../../store/uiStore";
import { RouteRoundel } from "../common/RouteRoundel";
import { PopMenu, hotkeyCaps, rowsOf, type PopMenuItem } from "../common/PopMenu";
import {
  DesktopSeatPicker,
  canActAsSeatSlot,
  formatRunOriginText,
  formatSeatBadgeText,
  releaseSeatedFlow,
} from "../common/seating";
import { toggleStopoverFlow } from "../outline/nodeFlows";
import { IconDots } from "../common/icons";
import { NodeCrumb } from "../common/NodeCrumb";
import { EntityTagPills } from "../common/TagPills";
import { SealStopover, SealSuspended } from "../stamps";
// 時刻字（.tm）的樣式在 schedule.css（串流 .ns-sch 與當日清單浮層 .ns-daypop 兩個前綴都寫在那裡）
import "../schedule/schedule.css";
import { rowContextMenu } from "../common/contextMenu";
import { armOpenOnClick } from "../common/selection/openOnClick";
import { PriorityMark } from "../common/PriorityMark";
import { InlineTicketEditor } from "../common/quickadd";
import type { QuickChipKey } from "../common/quickadd/quickAddModel";
import { useReattach } from "../common/quickadd/reattach";
import { QuickExecChip, QuickPriorityChip } from "../common/quickadd/QuickPriorityChip";

const cx = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(" ");

/** 一列在浮層裡的身分（由 DayPopover 算好；欄位語義見檔頭的四種列） */
export interface DayRowModel {
  /** React key／選取用的穩定鍵：一天一張票只會有一列 */
  key: string;
  entry: ScheduleEntry;
  node: NodeRow | undefined;
  route: NodeRow | undefined;
  /** 定期券（規則 parse 得出來；legacy 自由文字算單發票，與 listSchedule 同一把尺） */
  isRepeat: boolean;
  /** 目前班次（單發票恆 true）＝ `entry.date` 落在 `scheduled_on` 或 `currentOccurrences[id].due_on` */
  isCurrent: boolean;
  /** 未來班次（定期券，`entry.date > today`）：提前請假可以，蓋済不行 */
  isFuture: boolean;
  /** 歷史班次（定期券，今天以前且不是目前班次）：唯讀 */
  isHistory: boolean;
  /** 這一班還沒到（`entry.date > today`）——済要等到那一天才蓋得下去，見 `canStampRow` */
  ahead: boolean;
  done: boolean;
  skipped: boolean;
  late: boolean;
  /** 臨時車票（無父節點的車票）＝粉彩版手寫體（承 C2「補充券」由來） */
  rin: boolean;
}

/** 班次列的穩定選取／拖曳鍵：額外場次列附加 `-slot:<planId>` 以區分母車票第 1 天與同日多場次 */
export function scheduleEntryKey(e: { date: string; node_id: string; slot_plan_id?: string | null }): string {
  return e.slot_plan_id ? `${e.date}-${e.node_id}-slot:${e.slot_plan_id}` : `${e.date}-${e.node_id}`;
}

export interface ParsedScheduleDragKey {
  date: string;
  nodeId: string;
  slotPlanId: string | null;
}

/** 解析行程表拖曳／選取鍵（支援 `YYYY-MM-DD-<nodeId>` 與 `YYYY-MM-DD-<nodeId>-slot:<planId>`） */
export function parseScheduleDragKey(key: string): ParsedScheduleDragKey | null {
  if (!/^\d{4}-\d{2}-\d{2}-/.test(key)) return null;
  const date = key.slice(0, 10);
  const rest = key.slice(11);
  const marker = "-slot:";
  const idx = rest.indexOf(marker);
  if (idx >= 0) {
    const nodeId = rest.slice(0, idx);
    const slotPlanId = rest.slice(idx + marker.length);
    return nodeId ? { date, nodeId, slotPlanId: slotPlanId || null } : null;
  }
  return rest ? { date, nodeId: rest, slotPlanId: null } : null;
}

/**
 * 行程表跨格／跨面板拖放落點統一改期處理（v1.41 回饋 4／15／16）：
 *   - 若拖曳項帶 `-slot:<planId>`（額外場次列），僅更新該 `time_plans` 場次的 `day`（保留原 `start_hm`/`end_hm`，不誤改母車票第 1 天 `scheduled_on`），並提供復原 Toast。
 *   - 一般單發車票走 `batchSetDate`（含多日區間復原）；若同時混選一般車票與額外場次亦一併寫入與復原。
 */
export async function dropScheduleDragItems(
  rawKeys: readonly string[],
  targetDay: string,
  opts?: { extraSelectedIds?: readonly string[]; singleLabel?: string },
): Promise<void> {
  const slotIds: string[] = [];
  const seenSlots = new Set<string>();
  const slotOwnerNodeIds = new Set<string>();
  const regularNodeIds: string[] = [];
  const seenNodes = new Set<string>();

  for (const raw of rawKeys) {
    const parsed = parseScheduleDragKey(raw);
    if (parsed?.slotPlanId) {
      slotOwnerNodeIds.add(parsed.nodeId);
      if (!seenSlots.has(parsed.slotPlanId)) {
        seenSlots.add(parsed.slotPlanId);
        slotIds.push(parsed.slotPlanId);
      }
    } else {
      const nid = parsed ? parsed.nodeId : raw;
      if (nid && !seenNodes.has(nid)) {
        seenNodes.add(nid);
        regularNodeIds.push(nid);
      }
    }
  }

  if (opts?.extraSelectedIds?.length) {
    for (const nid of opts.extraSelectedIds) {
      if (nid && !slotOwnerNodeIds.has(nid) && !seenNodes.has(nid)) {
        seenNodes.add(nid);
        regularNodeIds.push(nid);
      }
    }
  }

  if (slotIds.length === 0) {
    if (regularNodeIds.length > 0) {
      await batchSetDate(regularNodeIds, targetDay, opts?.singleLabel);
    }
    return;
  }

  // 先快照將搬移的額外場次與一般車票
  const slotSnaps: Array<{ planId: string; nodeId: string | null; prevDay: string }> = [];
  for (const pid of slotIds) {
    const cur = await timetableRepo.getPlan(pid).catch(() => null);
    if (cur && cur.deleted_at === null) {
      slotSnaps.push({ planId: pid, nodeId: cur.node_id, prevDay: cur.day });
    }
  }

  const dk = todayKey(useUiStore.getState().dayStartHour);
  const updateOpts = { dateKey: dk, dayStartHour: useUiStore.getState().dayStartHour };
  const beforeNodes = new Map<string, NodeRow>();
  for (const nid of regularNodeIds) {
    const n = await nodeRepo.getNode(nid).catch(() => null);
    if (n) beforeNodes.set(nid, n);
  }

  const movedNodes: string[] = [];
  const skippedReasons: string[] = [];
  for (const nid of regularNodeIds) {
    try {
      const b = beforeNodes.get(nid);
      await nodeRepo.reschedule(nid, targetDay, dk);
      if (b?.scheduled_on && b.due_on === b.scheduled_on) {
        await nodeRepo.update(nid, { due_on: targetDay }, updateOpts);
      }
      movedNodes.push(nid);
    } catch (e) {
      skippedReasons.push(e instanceof Error ? e.message : String(e));
    }
  }

  const movedSlots: typeof slotSnaps = [];
  const ps = useTimetablePlanStore.getState();
  for (const snap of slotSnaps) {
    if (snap.prevDay === targetDay) continue;
    const ok = await ps.editSlot(snap.planId, { day: targetDay });
    if (ok) movedSlots.push(snap);
  }

  await useNodeStore.getState().refresh();

  const totalMoved = movedNodes.length + movedSlots.length;
  if (totalMoved === 0) {
    if (skippedReasons[0]) {
      useUiStore.getState().showToast({ message: skippedReasons[0] }, 3600);
    }
    return;
  }

  const msg =
    totalMoved === 1
      ? opts?.singleLabel ?? `已改到 ${mmdd(targetDay)}`
      : movedNodes.length === 0
        ? `已改期 ${movedSlots.length} 個場次`
        : `已改期 ${totalMoved} 項`;

  useUiStore.getState().showToast({
    message: msg,
    sub: skippedReasons.length ? `${skippedReasons.length} 項沒改：${skippedReasons[0]}` : undefined,
    actionLabel: "復原",
    onAction: () => {
      void (async () => {
        for (const nid of movedNodes) {
          const b = beforeNodes.get(nid);
          if (!b) continue;
          await nodeRepo
            .reschedule(nid, b.scheduled_on, dk, {
              scheduledEnd: b.scheduled_end,
              isMultiDay: b.is_multi_day === 1,
            })
            .catch(() => undefined);
          await nodeRepo
            .update(
              nid,
              {
                carried_from: b.carried_from,
                today_position: b.today_position,
                ...(b.scheduled_on && b.due_on === b.scheduled_on ? { due_on: b.due_on } : {}),
              },
              updateOpts,
            )
            .catch(() => undefined);
        }
        const planStore = useTimetablePlanStore.getState();
        for (const s of movedSlots) {
          await timetableRepo.updatePlan(s.planId, { day: s.prevDay }).catch(() => undefined);
          if (s.nodeId) await planStore.loadNode(s.nodeId).catch(() => undefined);
        }
        if (targetDay in planStore.rowsByDay) {
          await planStore.loadDays(targetDay, targetDay).catch(() => undefined);
        }
        for (const s of movedSlots) {
          if (s.prevDay in planStore.rowsByDay) {
            await planStore.loadDays(s.prevDay, s.prevDay).catch(() => undefined);
          }
        }
        await useNodeStore.getState().refresh();
      })();
    },
  });
}

/**
 * 把一筆 ScheduleEntry 攤成一列的身分（唯一一處判斷，DayPopover 的鍵盤動作也吃這份）。
 *
 * @param occDue `currentOccurrences[node_id]?.due_on`＝store 認定「這一列現在正在講的那一班」
 *               （`listCurrentOccurrences`→`pickTodayOccurrence`）；沒有結局時為 null
 * @param today  日界線今天——「歷史／未來」以它為界（不是以 `scheduled_on` 為界，理由見下）
 */
export function dayRowModel(
  entry: ScheduleEntry,
  node: NodeRow | undefined,
  route: NodeRow | undefined,
  occDue: string | null,
  today: string,
): DayRowModel {
  const isRepeat = entry.kind === "repeat" || (node ? parseRule(node.repeat_rule) !== null : false);
  // 定期券的「目前班次」有**兩個**日子，正好對上 store 的兩條路徑——兩個都算「這一班」，
  // UI 能按的與 store 收得下的才會一致（不會出現讓按卻被擋下、或該反悔卻鎖住）：
  //   ① 蓋済 `setCompleted(id,true)` 蓋在 `node.scheduled_on`（引擎推到的下一班）
  //   ② 撤章／撤運休 `setCompleted(id,false)`／`skipOccurrence(id,false)` 撤在
  //      `pickTodayOccurrence` 認的那一班＝`currentOccurrences[id].due_on`（nodeRepository.ts:348-384）
  // 交代完的那一班會被引擎推走（今天蓋済後 scheduled_on 已指向下一班），只看 ① 的話今天這一列
  // 會當場變「歷史」鎖住、反悔無路——② 就是補這個洞的（與大綱 OutlineRow.tsx:249 同一把尺）。
  const sched = node?.scheduled_on ?? null;
  const isCurrent =
    !isRepeat || (sched !== null && entry.date === sched) || (occDue !== null && entry.date === occDue);
  // 歷史／未來以**今天**為界，不以 `scheduled_on` 為界：本班運休之後引擎把 scheduled_on 推到下一班，
  // 被運休的那一天就會落在 `scheduled_on` 之前——真機那筆「9/13 運休、scheduled_on 9/14」照舊寫法
  // 會被判成「歷史班次唯讀」而鎖住，明天的班次卻叫歷史、請假還撤不掉（真機 DB 複本抓到）。
  const isFuture = isRepeat && !isCurrent && entry.date > today;
  return {
    key: scheduleEntryKey(entry),
    entry,
    node,
    route,
    isRepeat,
    isCurrent,
    isFuture,
    isHistory: isRepeat && !isCurrent && !isFuture, // 含退役定期券（沒有目前班次）＝整條唯讀
    ahead: entry.date > today,
    done: entry.is_done,
    skipped: entry.occurrence_status === "skipped",
    late: entry.is_late,
    rin: node?.kind === "ticket" && !node.parent_id,
  };
}

/**
 * 検印欄能不能動（唯一一處；`DayRow` 的鈕與 `DayPopover` 的 Space 都吃這支，鍵盤不會繞過視覺上的鎖）。
 * 三條，**撤章比蓋章寬**——蓋下去的每一章都要有路撤回來：
 *   運休中｜目前或未來班次都能撤（提前請假反悔）；歷史唯讀（D-⑤-3）
 *   已済　｜只有目前班次能撤（store 的 `setCompleted(false)` 撤的就是那一班）
 *   空欄　｜目前班次；**定期券**還要等這一班到了才蓋得下去（`!ahead`）
 *
 * 最後那條 `!ahead` 是實證修的：引擎的「目前班次」在今天交代完之後會指向**明天**，不擋的話可以
 * 提前把明天的章蓋下去——而 `pickTodayOccurrence` 之後認的仍是今天那一班，蓋完就撤不回來
 * （會撤到今天的章）。等到那一天再蓋，済 才是可逆的；漏班的補済不受影響（班次日在過去）。
 * **只擋定期券**：單發票提早做完就蓋，章落在票本身（status）、撤得回來，沒有這個問題。
 */
export function canStampRow(row: DayRowModel): boolean {
  if (row.skipped) return row.isCurrent || row.isFuture;
  if (row.done) return row.isCurrent;
  return row.isCurrent && !(row.isRepeat && row.ahead);
}

/** 路線圓牌上的字：代碼→路線名首字→「臨」（無路線；同 DueTip.tsx 的慣例） */
export function badgeOf(route: NodeRow | undefined): string {
  return route?.code ?? (route ? route.name.slice(0, 1) : "臨");
}

/** M/D（「執行 9/14」與 hover 提示共用） */
export function mmdd(key: string): string {
  return `${Number(key.slice(5, 7))}/${Number(key.slice(8, 10))}`;
}

export interface DayRowProps {
  row: DayRowModel;
  /** 鍵盤落點（roving tabIndex） */
  selected: boolean;
  /** 剛蓋下去：播 stampIn */
  fresh: boolean;
  onFreshEnd(): void;
  /** 按下這一列（mousedown；事件交出去給多選看修飾鍵——回饋乙，串流才用得到） */
  onSelect(e?: MouseEvent<HTMLDivElement>): void;
  /** 多選裡（回饋乙；只有行程表串流會給） */
  picked?: boolean;
  /** 拖曳用的列 id（`data-drag-id`；回饋乙：串流拖到別天＝改期）；沒給＝不能拖（當日清單浮層） */
  dragId?: string;
  /** 検印欄：済／取消済／取消運休（哪一種由 DayPopover 依列的身分決定） */
  onStamp(): void;
  /** 推遲鈕（單發票）／rep 圖示（定期券目前班次）——都是開 DeferPopover，錨＝被點的那顆 */
  onDefer(anchor: HTMLElement): void;
  /**
   * 現在（useMinuteTick；主線②）：時刻已過、沒入鋏也沒蓋済 ⇒ 時刻字轉赭。
   * 選填——當日清單浮層（DayPopover，不准碰）不傳，就只印時刻、不判已過。
   */
  now?: number;
  /** 列的 ⋯ 選單項目（UI 丙-3 D5）：開卡那一刻才算；anchor＝⋯ 鈕（「選日期…」的推遲小卡錨在它上面）。沒給＝不畫 ⋯ */
  menu?: (anchor: HTMLElement | null) => PopMenuItem[];
}

/**
 * 票面上的時刻（主線② D-主-12；原型 `:930-940` timeHTML 的 A 寫法）：
 *   span.tm[.past] ＝ span.hm「14:00」＋ span.hz「発」／「発・90 分」＋（跨日）span.nx「隔天 01:00」＋（覆寫）span.once「本班」
 * 今日頁（TodayRow）、串流列與當日清單列（DayRow）共用這一份 DOM；字級由各自的 CSS 前綴給（schedule.css）。
 */
export function TicketTime({
  time,
  estimateMin,
  overridden,
  past,
  outOfAxis = false,
}: {
  time: string;
  estimateMin: number | null | undefined;
  overridden: boolean;
  past: boolean;
  /** 改日界線之後落到時段軸之外的時刻（03:30 遇上日界線 06）；時段視圖標「軸外」，列表也補一個同字的小註 */
  outOfAxis?: boolean;
}) {
  const nx = nextDayNote(time);
  return (
    <span className={past ? "tm past" : "tm"} title={past ? "已過發車時刻、還沒入鋏也沒蓋済" : "預定時刻"}>
      <span className="hm">{time}</span>
      <span className="hz">{estimateMin && estimateMin > 0 ? `発・${estimateMin} 分` : "発"}</span>
      {nx && <span className="nx">{nx}</span>}
      {outOfAxis && (
        <span className="oob" title="這個時刻落在日界線之外，時段視圖放不進軸，改放「未定時」帶">
          軸外
        </span>
      )}
      {overridden && (
        <span className="once" title="只改了這一班的時刻">
          本班
        </span>
      )}
    </span>
  );
}

export function DayRow({ row, selected, fresh, onFreshEnd, onSelect, onStamp, onDefer, now, menu, picked = false, dragId }: DayRowProps) {
  useHotkeyRevision();
  const [inlineEdit, setInlineEdit] = useState<{ picker: Exclude<QuickChipKey, "dest"> | null } | null>(null);
  const [runFillOpen, setRunFillOpen] = useState(false);
  const [runFillText, setRunFillText] = useState("");
  const runComposing = useRef(false);
  const [seatAnchor, setSeatAnchor] = useState<HTMLElement | null>(null);
  const [seatOpen, setSeatOpen] = useState(false);
  /** 圓牌改掛（v1.31 D-1.31-5）：收起後焦點回這一列（浮層／串流鍵盤流的落點） */
  const rowRef = useRef<HTMLDivElement>(null);
  const reattach = useReattach(row.node, () => rowRef.current?.focus({ preventScroll: true }));
  const name = row.node?.name ?? "";
  const customTitle = row.entry.custom_title ?? null;
  const seatedInto = row.entry.seated_into ?? null;
  const displayTitle = customTitle || name;
  const isPh = Boolean(row.node?.is_placeholder);
  const effEst = effectiveEstimateMin({ estimate_min: row.node?.estimate_min ?? null, seated_into: seatedInto });
  const isMultiDay = Boolean(row.node && isMultiDayTicket(row.node));
  const isFlexRange = Boolean(row.node && isFlexibleRangeTicket(row.node));
  const multiDayBadge =
    isMultiDay && row.node?.scheduled_on
      ? (() => {
          const base = formatDateRangeBadge(row.node.scheduled_on, row.node.scheduled_end);
          const prog = multiDayProgress(row.node.scheduled_on, row.node.scheduled_end, row.entry.date);
          return {
            text: prog ? `${base} · ${prog.dayIndex}/${prog.totalDays}日` : base,
            title: `多日乘車日 · ${formatMultiDayLabel(row.node.scheduled_on, row.node.scheduled_end, row.entry.date)}`,
          };
        })()
      : null;
  const rangeBadge =
    isFlexRange && row.node?.scheduled_on
      ? formatDateRangeBadge(row.node.scheduled_on, row.node.scheduled_end)
      : null;
  const rowRunDate = row.isRepeat ? row.entry.date : null;
  // 時刻（主線②）：赭＝已過、沒入鋏、沒結局。入鋏是節點層的狀態，定期券只算目前那一班（同 TimeGrid 的口徑）
  const time = row.entry.time;
  const paused = row.node?.status === "paused" && !row.done && !row.skipped;
  const settled = row.done || row.skipped || paused;
  const doing = row.node?.status === "doing" && (!row.isRepeat || row.node.scheduled_on === row.entry.date);
  const past = time !== null && now !== undefined && !settled && !doing && isClockPast(row.entry.date, time, now);
  const canSlot = row.node ? canActAsSeatSlot(row.node, settled || row.isHistory) : false;

  const commitRunFill = () => {
    if (!row.node) return;
    setRunFillOpen(false);
    const trimmed = runFillText.trim() || null;
    if (trimmed !== customTitle) void useNodeStore.getState().setRunCustomTitle(row.node.id, row.entry.date, trimmed);
  };

  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const tMin = time !== null ? clockMinutes(time) : null;
  const outOfAxis = tMin !== null && (tMin < dayStartHour * 60 || tMin >= dayStartHour * 60 + 1440);

  const canStamp = canStampRow(row);
  const stampTitle = row.skipped
    ? canStamp
      ? `本班運休中——再點一次取消（或按 ${hotkeyCaps("daylist.suspend")}）`
      : "過去的班次不能改——只有目前或未來的班次能運休"
    : paused
      ? "途中下車中——點擊解除恢復"
      : row.done
        ? row.isCurrent
          ? "取消「済」章"
          : "過去的班次不能改"
        : canStamp
          ? `蓋章：完成（${hotkeyCaps("daylist.complete")}）`
          : row.isRepeat && (row.ahead || row.isFuture)
            ? `這班要到 ${mmdd(row.entry.date)} 才能蓋——済只蓋目前班次`
            : "過去的班次不能改——只能處理目前的班次";

  const effectiveMenu = menu
    ? (anchor: HTMLElement | null): PopMenuItem[] => {
        const node = row.node;
        const base = menu(anchor).map((it) =>
          it.key === "panel" && node
            ? {
                ...it,
                onSelect: () => {
                  const ui = useUiStore.getState();
                  ui.select(node.id, rowRunDate);
                  ui.setPanelOpen(true);
                },
              }
            : it,
        );
        if (!node || node.kind === "branch" || row.isHistory || row.done || row.skipped) {
          return base;
        }
        const extras: PopMenuItem[] = [];
        if (isPh) {
          extras.push({
            key: "fill-ph",
            label: "填入具體內容…",
            onSelect: () => setInlineEdit({ picker: null }),
          });
        }
        if (row.isRepeat && (row.isCurrent || row.isFuture)) {
          extras.push({
            key: "run-title",
            label: customTitle ? "修改本班內容…" : "填入本班內容…",
            onSelect: () => {
              setRunFillText(customTitle ?? "");
              setRunFillOpen(true);
            },
          });
          if (customTitle) {
            extras.push({
              key: "reset-run-title",
              label: "還原本班原名",
              onSelect: () => void useNodeStore.getState().setRunCustomTitle(node.id, row.entry.date, null),
            });
          }
        }
        if (canSlot && !seatedInto) {
          extras.push({
            key: "seat-pick",
            label: "配對待辦入座…",
            onSelect: () => {
              setSeatAnchor(anchor ?? rowRef.current);
              setSeatOpen(true);
            },
          });
        }
        if (seatedInto) {
          extras.push({
            key: "seat-release",
            label: "釋出預留席",
            onSelect: () => void releaseSeatedFlow(seatedInto.slotNodeId, seatedInto.dueOn, node.id),
          });
        }
        if (
          (!row.isRepeat || row.isCurrent) &&
          !base.some((it) => it.key === "stopover" || it.key === "status:paused")
        ) {
          extras.push({
            key: "stopover",
            label: node.status === "paused" ? "解除途中下車" : "途中下車",
            onSelect: () => void toggleStopoverFlow(node.id),
          });
        }
        if (!extras.length) return base;
        const delIdx = base.findIndex((it) => it.danger);
        const next = delIdx >= 0 ? [...base.slice(0, delIdx), ...extras, ...base.slice(delIdx)] : [...base, ...extras];
        if (rowsOf(next).length > 7) {
          const deferGroup = next.find((it) => it.group === "改期" || it.group === "排程")?.group ?? "編排";
          for (const ex of extras) ex.group = deferGroup;
        }
        return next;
      }
    : undefined;

  const stampInner = (
    <>
      <span className="seal-s" aria-hidden onAnimationEnd={fresh ? onFreshEnd : undefined}>
        済
      </span>
      {row.skipped && (
        <span className="susp-slot" aria-hidden>
          <SealSuspended title="運休（本班暫停）" />
        </span>
      )}
      {paused && !row.skipped && !row.done && (
        <span className="susp-slot stopover-slot" aria-hidden>
          <SealStopover title="途中下車（點擊解除）" />
        </span>
      )}
    </>
  );

  return (
    <div
      ref={rowRef}
      className={cx(
        "prow",
        row.done && "done",
        row.skipped && "skipped",
        paused && "is-paused",
        row.late && !paused && "late",
        row.rin && "rin",
        isPh && "is-placeholder",
        fresh && "fresh",
        picked && "is-picked",
      )}
      data-row-key={row.key}
      data-drag-id={dragId}
      data-marquee-id={row.node?.id}
      tabIndex={selected ? 0 : -1}
      role="group"
      aria-label={displayTitle}
      onMouseDown={(e) => {
        if (inlineEdit || runFillOpen) return;
        onSelect(e);
        armOpenDetail(e, row.node?.id, rowRunDate);
      }}
      onDoubleClick={(e) => {
        if (inlineEdit || runFillOpen || row.isHistory || !row.node) return;
        e.stopPropagation();
        setInlineEdit({ picker: null });
      }}
      onContextMenu={
        effectiveMenu
          ? rowContextMenu(() => ({ overline: { zh: "這張車票", latin: "Ticket" }, label: `${name} 的動作`, items: effectiveMenu(null) }))
          : undefined
      }
    >
      {/* v1.31 D-1.31-5 ＋ v1.41 RouteRoundel：圓牌＝改掛入口（同今日列票根；歷史班次唯讀不給） */}
      {reattach.can && !row.isHistory ? (
        <button
          type="button"
          tabIndex={-1}
          data-pop-toggle
          className="roundel-s ns-reattach-btn"
          style={{ background: "transparent" }}
          aria-haspopup="dialog"
          aria-expanded={reattach.isOpen}
          aria-label={`改掛路線或列車（目前：${row.route?.name ?? "無路線"}）`}
          title={`改掛到別的路線／列車（目前：${row.route?.name ?? "無路線"}）`}
          onClick={(e: MouseEvent<HTMLButtonElement>) => {
            e.stopPropagation();
            reattach.open(e.currentTarget);
          }}
        >
          <RouteRoundel route={row.route ?? null} size={19} emptyMode="temp" />
        </button>
      ) : (
        <RouteRoundel route={row.route ?? null} size={19} emptyMode="temp" />
      )}
      {reattach.picker}
      {seatOpen && row.node && (
        <DesktopSeatPicker
          slotId={row.node.id}
          slotName={displayTitle}
          dueOn={row.entry.date}
          anchor={seatAnchor}
          onClose={() => setSeatOpen(false)}
        />
      )}
      {runFillOpen && row.node ? (
        <div className="ns-run-fillbox" style={{ flex: 1, minWidth: 0, marginTop: 0 }}>
          <input
            type="text"
            value={runFillText}
            placeholder={`本班具體內容（留空顯示「${name}」）`}
            aria-label="本班具體內容"
            autoFocus
            onChange={(e) => setRunFillText(e.target.value)}
            onCompositionStart={() => {
              runComposing.current = true;
            }}
            onCompositionEnd={() => {
              runComposing.current = false;
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229 || runComposing.current) return;
              e.stopPropagation();
              if (e.key === "Enter") {
                e.preventDefault();
                commitRunFill();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setRunFillOpen(false);
              }
            }}
            onBlur={commitRunFill}
            onClick={(e) => e.stopPropagation()}
          />
          <span className="ns-run-hint">Enter 儲存 · Esc</span>
        </div>
      ) : inlineEdit && row.node ? (
        <div style={{ flex: 1, minWidth: 0 }}>
          <InlineTicketEditor
            node={row.node}
            initialPicker={inlineEdit.picker}
            compact
            onClose={() => setInlineEdit(null)}
          />
        </div>
      ) : (
        <>
          {time !== null && (
            <span
              role={!row.isHistory && row.node ? "button" : undefined}
              tabIndex={-1}
              style={!row.isHistory && row.node ? { cursor: "pointer" } : undefined}
              title={!row.isHistory && row.node ? "點擊修改時刻／預計分鐘" : undefined}
              onClick={(e) => {
                if (row.isHistory || !row.node) return;
                e.stopPropagation();
                setInlineEdit({ picker: "time" });
              }}
            >
              <TicketTime
                time={time}
                estimateMin={effEst}
                overridden={row.node ? isTimeOverridden(row.node, row.entry.date) : false}
                past={past}
                outOfAxis={outOfAxis}
              />
            </span>
          )}
          <div className="prow-main">
            <NodeCrumb parentId={row.node?.parent_id} compact />
            <span
              className="t"
              title={!row.isHistory && row.node ? `${displayTitle}（雙擊行內編輯）` : displayTitle}
              onDoubleClick={(e) => {
                if (row.isHistory || !row.node) return;
                e.stopPropagation();
                setInlineEdit({ picker: null });
              }}
            >
              {/* 回饋甲 D-主-133：優先「高」＝票名前赭色小點；v1.31：點擊直接開優先級小選單 */}
              {row.node?.priority === "high" && !row.isHistory ? (
                <QuickPriorityChip nodeId={row.node.id} priority={row.node.priority} className="ns-prio-btn">
                  <PriorityMark priority={row.node.priority} />
                </QuickPriorityChip>
              ) : (
                <PriorityMark priority={row.node?.priority} />
              )}
              {displayTitle}
              {customTitle && <span className="ns-run-origin">（{formatRunOriginText(name, effEst)}）</span>}
            </span>
            {row.node && <EntityTagPills entityType="node" entityId={row.node.id} max={3} compact />}
          </div>
          {seatedInto ? (
            <span className="ns-seat-badge" title="已入座預留席">
              {formatSeatBadgeText(seatedInto)}
            </span>
          ) : isPh && !settled ? (
            <span className="ns-ph-tag" title="預留席">
              預留席
            </span>
          ) : multiDayBadge ? (
            <span className="ns-ph-tag is-multiday" title={multiDayBadge.title}>
              {multiDayBadge.text}
            </span>
          ) : rangeBadge ? (
            <span className="ns-ph-tag" title="期間自由券">
              {rangeBadge}
            </span>
          ) : null}
        </>
      )}
      {!menu && <DetailButton nodeId={row.node?.id} runDate={rowRunDate} />}

      {row.isRepeat ? (
        // 定期券：原型的 rep 圖示（:1075）。目前**與未來**班次那一列點得動＝叫出小卡定期券版
        // （本班運休／取消運休＋編輯規則）——未來那顆就是拍板點名的「滑鼠提前請假」入口。
        row.isCurrent || row.isFuture ? (
          <button
            type="button"
            tabIndex={-1}
            className="rep rep-btn"
            title={
              row.isFuture
                ? `定期券：${mmdd(row.entry.date)} 這班運休／改日期／修改重複時間`
                : "定期券：本班運休／改日期／修改重複時間"
            }
            aria-label="定期券選項"
            onClick={(e: MouseEvent<HTMLButtonElement>) => {
              e.stopPropagation();
              onDefer(e.currentTarget);
            }}
          >
            <RepIcon />
          </button>
        ) : (
          <span className="rep" aria-label="重複班次" role="img" title="定期券自動排的班次">
            <RepIcon />
          </span>
        )
      ) : (
        <button
          type="button"
          tabIndex={-1}
          className="defer"
          title={`推遲：乘車日延後一天，過期票改到明天（${hotkeyCaps("daylist.schedule.today")} 排今天／${hotkeyCaps("daylist.schedule.tomorrow")} 排明天）`}
          onClick={(e: MouseEvent<HTMLButtonElement>) => {
            e.stopPropagation();
            onDefer(e.currentTarget);
          }}
        >
          推遲
        </button>
      )}

      {effectiveMenu && <RowMore name={name} menu={effectiveMenu} />}

      {canStamp ? (
        <button
          type="button"
          tabIndex={-1}
          className="stamp-s"
          aria-pressed={row.done}
          aria-label={row.skipped ? "取消本班運休" : paused ? "解除途中下車" : row.done ? "取消完成" : "蓋章完成"}
          title={stampTitle}
          onClick={(e: MouseEvent<HTMLButtonElement>) => {
            e.stopPropagation();
            onStamp();
          }}
          onKeyDown={(e: KeyboardEvent<HTMLButtonElement>) => {
            // 焦點在鈕上時 Space／Enter 由鈕自己啟動，別再冒泡給浮層鍵盤表蓋第二次
            if (e.key === " " || e.key === "Enter") e.stopPropagation();
          }}
        >
          {stampInner}
        </button>
      ) : (
        // 不可點的空欄（未來／歷史班次）：保留検印圈的形，hover 講明為什麼按不得
        <span className="stamp-s locked" role="img" aria-disabled aria-label={stampTitle} title={stampTitle}>
          {stampInner}
        </span>
      )}
    </div>
  );
}

/**
 * 列的 ⋯ 鈕＋小選單（UI 丙-3 D5；形狀同今日列 RowMore：IconDots、tabIndex=-1、mousedown 不搶焦點）。
 * Esc 收卡後焦點回這一列（列是浮層／串流鍵盤流的落點），不回 ⋯ 鈕（它不在 Tab 序裡）。
 */
function RowMore({ name, menu }: { name: string; menu: (anchor: HTMLElement | null) => PopMenuItem[] }) {
  const btn = useRef<HTMLButtonElement>(null);
  const [items, setItems] = useState<PopMenuItem[] | null>(null);
  const close = useCallback(() => setItems(null), []);
  return (
    <>
      <button
        ref={btn}
        type="button"
        tabIndex={-1}
        className="row-more"
        aria-haspopup="menu"
        aria-expanded={items !== null}
        aria-label={`「${name}」的更多動作`}
        title="更多動作"
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e: MouseEvent<HTMLButtonElement>) => {
          e.stopPropagation();
          setItems((cur) => (cur ? null : menu(btn.current)));
        }}
      >
        <IconDots size={14} />
      </button>
      {items && (
        <PopMenu
          anchor={btn.current}
          overline={{ zh: "這張車票", latin: "Ticket" }}
          label={`「${name}」的更多動作`}
          items={items}
          onClose={close}
          returnFocus={() => btn.current?.closest<HTMLElement>(".prow") ?? null}
        />
      )}
    </>
  );
}

/**
 * 「詳情」小字鈕（10-20 磨光②；daylist.panel 的滑鼠入口）：選中那張票＋開詳情側板——今日列「票種小字」同一條路
 * （select＋setPanelOpen，與 scheduleActions.openPanel 同義）。月曆浮層與串流共用，締切列也有。
 * 浮層自己會在「側板 關→開」那一刻收起（DayPopover 的 panelOpen 監看），這裡不必通知它。
 * 長相＝票種小字那一階的淡字（不加框，免得跟「推遲」兩顆框並排）；列 hover／鍵盤聚焦才現身（CSS），平時不添雜訊。
 */
function DetailButton({ nodeId, runDate = null }: { nodeId: string | undefined; runDate?: string | null }) {
  if (!nodeId) return null;
  return (
    <button
      type="button"
      tabIndex={-1}
      className="detail"
      aria-label="打開詳情側板"
      title={`詳情（${hotkeyCaps("daylist.panel")}）`}
      onClick={(e: MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        const ui = useUiStore.getState();
        ui.select(nodeId, runDate);
        ui.setPanelOpen(true);
      }}
    >
      詳情
    </button>
  );
}

/**
 * 單擊票面＝選中＋開詳情側板（回饋甲 D-主-132）：當日清單與串流的列、締切列共用——跟「詳情」小字鈕同一條路
 * （select＋setPanelOpen）。Ctrl／⌘／Shift＋點是多選，不開；
 * 點在推遲、rep、⋯、章、詳情這些鈕上不開；拖曳不開（openOnClick）。
 */
function armOpenDetail(e: MouseEvent<HTMLDivElement>, nodeId: string | undefined, runDate: string | null = null): void {
  if (!nodeId || e.ctrlKey || e.metaKey || e.shiftKey) return;
  armOpenOnClick(e, () => {
    const ui = useUiStore.getState();
    ui.select(nodeId, runDate);
    ui.setPanelOpen(true);
  });
}

/** 重複班次圖示（原型 :1075 的 inline SVG 逐字） */
function RepIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      aria-hidden
    >
      <path d="M11.8 7A4.8 4.8 0 1 1 9.6 3" />
      <path d="M9.4 1.2 9.7 3.2 7.7 3.6" />
    </svg>
  );
}

export interface DueRowProps {
  due: DueEntry;
  node: NodeRow | undefined;
  route: NodeRow | undefined;
  selected: boolean;
  onSelect(): void;
}

/** 締切列（原型 :1088-1094）：〆＋圓牌（v1.31 點擊改掛路線／列車）＋標題＋「詳情」＋「執行 M/D」或「未排乘車日」（單發票點擊直排乘車日） */
export function DueRow({ due, node, route, selected, onSelect }: DueRowProps) {
  const name = node?.name ?? "";
  const exec = node?.scheduled_on ?? null;
  const lineName = route?.name ?? "無路線";
  const reattach = useReattach(node);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const today = todayKey(dayStartHour);
  const isRepeat = node ? parseRule(node.repeat_rule) !== null : false;
  return (
    <div
      className="prow"
      data-row-key={`due-${due.date}-${due.node_id}`}
      tabIndex={selected ? 0 : -1}
      role="group"
      aria-label={`締切：${name}`}
      onMouseDown={(e) => {
        if ((e.target as HTMLElement).closest("button")) e.preventDefault();
        onSelect();
        armOpenDetail(e, node?.id);
      }}
    >
      <span className="sime-g" aria-hidden>
        〆
      </span>
      {reattach.can ? (
        <button
          type="button"
          tabIndex={-1}
          data-pop-toggle
          className="roundel-s ns-reattach-btn"
          style={{ background: "transparent" }}
          aria-haspopup="dialog"
          aria-expanded={reattach.isOpen}
          aria-label={`改掛路線或列車（目前：${lineName}）`}
          title={`改掛到別的路線／列車（目前：${lineName}）`}
          onClick={(e: MouseEvent<HTMLButtonElement>) => {
            e.stopPropagation();
            reattach.open(e.currentTarget);
          }}
        >
          <RouteRoundel route={route ?? null} size={19} emptyMode="temp" />
        </button>
      ) : (
        <RouteRoundel route={route ?? null} size={19} emptyMode="temp" />
      )}
      {reattach.picker}
      <div className="prow-main">
        <NodeCrumb parentId={node?.parent_id} compact />
        <span className="t" title={name}>
          {name}
        </span>
        {node && <EntityTagPills entityType="node" entityId={node.id} max={3} compact />}
      </div>
      <DetailButton nodeId={node?.id} />
      {node && !isRepeat ? (
        <QuickExecChip
          nodeId={node.id}
          scheduledOn={exec}
          scheduledEnd={node.scheduled_end}
          today={today}
          className={cx(exec ? "due-tag" : "noexec", "ns-due-exec-btn")}
          title={exec ? "點擊修改乘車日／區間" : "點擊排定乘車日／區間"}
        >
          {exec
            ? `執行 ${hasDateSpan(node) ? formatDateRangeBadge(exec, node.scheduled_end) : mmdd(exec)}`
            : "＋排乘車日"}
        </QuickExecChip>
      ) : exec ? (
        <span className="due-tag">執行 {mmdd(exec)}</span>
      ) : (
        <span className="noexec">未排乘車日</span>
      )}
    </div>
  );
}
