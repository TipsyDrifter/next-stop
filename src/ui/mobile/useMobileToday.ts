/**
 * useMobileToday——今日視圖手機版的狀態機（v1.1.0；WP1）。MobileToday.tsx 只負責畫。
 *
 * 為什麼不直接用桌機的 useTodayController：那支扛的是鍵盤流（選取、Alt+↑↓ 排序、九張動作表）、
 *   三個桌機覆蓋層（草稿列／行內日誌／推遲小卡），手機一個都不要（契約 §2.7 的「不呼叫」清單）。
 *   共用它會把桌機的拖曳與側板路徑一起帶進來，反而更難讀。
 *   手機殼班：完成卡（D-主-73）與長按拖曳（D-主-74）手機也有了——但走的是同一個槽（uiStore.completeCardFor）與同一支
 *   moveToday，畫面各寫（MobileCompleteCard；拖曳回饋乙起換成共用元件 useDragReorder），所以仍不共用桌機 controller。
 *   **判準函式不重寫**：isDoneRow／isSettledRow／showRescheduleToast／INBOX_TOAST 一律 import 桌機那一份，
 *   兩殼吃同一把尺（M3 ④ 定期券口徑：活著的定期券看班次結局、其餘看 nodes.status）。
 *
 * 資料唯一入口仍是 nodeStore（元件不碰 repository），
 * 動作逐條對應契約 §2.7 的表：
 *   蓋済／取消済／取消運休 → setCompleted／skipOccurrence（含「連同 N 個未完成子項」確認窗）；
 *                            列車／車廂蓋下去開完成卡（setCompleteCardFor，同桌機 completeRow 的第五分支；手機殼班），取消済時收起
 *   改期（主線車次① P11）  → `defer(id, target)`：reschedule(target) ＋ showRescheduleToast（帶「復原」）；
 *                            UI 丙-3 F5（E20 手機補記）：分流抽成 `pickDay.ts` 的 planPickDay——挑到今天以前＝
 *                            updateNode(…, { backfill: true })（「已補記到 M/D」＋復原由 nodeStore 出），今天以後照舊；
 *                            target=null＝清除乘車日：INBOX_TOAST＋「復原」放回原乘車日（DeferPopover.tsx 同款）
 *   本班運休／取消運休     → `skip(id, skip)`：skipOccurrence(id, skip)（不帶 dueOn＝今日頁口徑）
 *   建票                   → 不在這支 hook：手機殼走共用建票列（common/quickadd 的 MobileQuickAdd／useQuickAdd）
 *   v1.1.0 的 `deferTomorrow` 已併進 `defer`（⋯ sheet 從一項補成四項＋運休，P11）。
 *   時刻（主線② §3.10）    → `setTime(id, time, est?)`＝updateNode({ scheduled_time, estimate_min? })；
 *                            `setRunTime(id, time)`／`clearRunTime(id)`＝nodeStore 同名入口，班次日＝`occurrence?.due_on ?? scheduled_on`
 *                            （timeOfRow 的 railDate 同一把尺）；成功出收據（timeReceipt），失敗由 store 吐 reason
 *   上移／下移（磨光①）    → `reorderOf(id)`／`move(id, ±1)`＝moveToday（手排座標 manualOrderIds；守門同桌機 reorderSelected）
 *   長按拖曳（手機殼班；回饋乙起多張一起拖）→ `moveTo(ids, at)`＝同一支 moveToday（at＝落點鄰居錨，寫入前對最新座標換 index）；
 *                            放下後「已調整順序」＋「復原」（每張放回原本的上鄰居後面）
 *   改名／記乘務記錄            → 模組函式 `renameTicket`／`logTicket`（行程表串流也用，所以不在 hook 裡）；刪除＝common/deleteNodeFlow（全 App 同一支）
 *
 * 三條重載時機（手機比桌機多一條）：
 *   ① 進頁與日界線設定變動  → loadToday(todayKey(dayStartHour))
 *   ② 熬夜跨日界線          → 每 60s 比對 todayKey，變了才重載（照抄桌機 useTodayController）
 *   ③ **前景回來**          → visibilitychange→visible 重載。手機 App 會被系統凍在背景數小時甚至過夜，
 *      回來時 ② 的 timer 可能根本沒跑（WebView 背景節流），畫面會停在昨天的清單。
 *      loadToday 內部會先 syncRepeats 再聚合，重載一次就把定期券的班次也推到位。
 */
import { useCallback, useEffect, useState } from "react";
import { isTaskKind, parseRule, type NodeRow } from "../../domain";
import { formatDateRangeBadge } from "../../domain/dateRange";
import { REPEAT_RESCHEDULE_MSG, type TodayRow } from "../../data";
import { bindNodeToastUndo, isSettling, scheduleSnapshot, useNodeStore } from "../../store/nodeStore";
import { useUiStore } from "../../store/uiStore";
import { todayKey } from "../../lib/date";
import { isDoneRow, isSettledRow, dayCountItemOn, showRescheduleToast, INBOX_TOAST, manualStepTarget } from "../today/useTodayController";
import { dayCount, lateCount, type LateCount } from "../../domain/dayCount";
import { RETIRED_RUN_MSG, isRetiredRunRow } from "../../domain/retiredRun";
import { TIME_REPEAT_ONLY_MSG, manualOrderIds, timeOfRow } from "../../domain/scheduledTime";
import { timeReceipt } from "./MobileTimeSheet";
import { resetRunTimeFlow } from "../outline/nodeFlows";
import { planPickDay } from "./pickDay";
import { indexOfAnchor, type Anchor } from "../common/dragReorder";
import { anchorAround } from "../../domain/nodeOrder";
import { moveRunFlow } from "../outline/nodeFlows";

/** 已蓋済／運休的票按到推遲時的提示（正常情況 UI 不會出這個入口，只是最後一道守門） */
export const SETTLED_DEFER_MSG = "已蓋済或運休中——先取消才能改日期";

export interface MobileTodayApi {
  /** 這份資料算的是哪一天（依日界線） */
  dateKey: string;
  /** 第一次 loadToday 回來了沒（磨光⑤ S10）：沒回來之前不畫空狀態與慶祝（rows 空不代表今天沒班次） */
  loaded: boolean;
  /** 今天的列車（bucket==='today'） */
  todayRows: TodayRow[];
  /** 誤點區（late＝有乘車日已過／due＝締切已到但沒排乘車日） */
  lateRows: TodayRow[];
  /** 4B：涵蓋今日的期間自由券（依到期日迫近排序） */
  rangeTickets: TodayRow[];
  /** 完全沒有任何一列（空狀態判斷） */
  empty: boolean;
  routeOf(row: TodayRow): NodeRow | undefined;
  /** 頁首統計（口徑同桌機 c.stats：運休也算「已交代」） */
  stats: { total: number; done: number; left: number };
  /** 誤點區標題的「N 件」＝還沒交代的誤點（domain/dayCount 的 lateCount，與行程表誤點列同一支；接縫 #104） */
  late: LateCount;

  /** 済／取消済／取消運休——票右側印章區単擊 */
  complete(id: string): void;
  /** 改期；null＝清除乘車日（已交代 ⇒ SETTLED_DEFER_MSG；定期券 ⇒ 只改這一班，清除或講不出哪一班 ⇒ REPEAT_RESCHEDULE_MSG） */
  defer(id: string, target: string | null): void;
  /** 4B／2A-2：跨日區間改期（isMultiDay=true 表多日乘車日，false 表期間自由券） */
  deferRange(id: string, start: string | null, end: string | null, isMultiDay?: boolean): void;
  /** 4B：期間自由券一鍵排今天 */
  pullToToday(row: TodayRow): void;
  /** 定期券：本班運休（true）／取消運休（false）——今日頁口徑：不帶 dueOn */
  skip(id: string, skip: boolean): void;
  /** 每班／單發票時刻（＋預計；estimateMin 為 undefined＝不送）。null＝不排時刻（主線②） */
  setTime(id: string, time: string | null, estimateMin?: number | null): void;
  /** 定期券這一班（今日列的班次日）的時刻；null＝本班不排時刻 */
  setRunTime(id: string, time: string | null): void;
  /** 定期券這一班改回每班時刻 */
  clearRunTime(id: string): void;

  /**
   * ⋯ sheet 的「上移／下移」（磨光① 加工單）：只有 today 分區、沒有時刻的票才有（同桌機 reorderSelected 的守門）；
   * 其餘回 null＝不出這兩項。up／down＝那一個方向還能不能動（到頂／到底不可點）。
   */
  reorderOf(id: string): { up: boolean; down: boolean } | null;
  /** 在手排座標裡往上（-1）／往下（+1）一格；失敗 toast reason */
  move(id: string, delta: -1 | 1): void;
  /**
   * 長按拖曳放下（手機殼班 D-主-74；回饋乙起可多張）：照畫面順序插在 `at` 那兩張之間——每一張都對**最新**手排座標換 index 再交
   * moveToday（同一支、同一組守門；拖曳中清單被重載也不落錯格）。第一張用落點錨、後面每張接在前一張後面。
   * 成功出「已調整順序」＋「復原」。換算後跟原位一樣＝不動、不出 toast。
   */
  moveTo(ids: readonly string[], at: Anchor): void;

  /** 剛蓋章的那一列（播 stampIn） */
  freshId: string | null;
}

/* ═══════════════════════════════════════════════════════
 * ⋯ sheet 的改名／記乘務記錄（磨光① 加工單 §2.4、§9.5；刪除改走 common/deleteNodeFlow）——今日子頁與行程表串流共用，所以是模組函式不是 hook 裡的閉包
 * ═══════════════════════════════════════════════════════ */

/** 改名（空白由子面板擋；預留席填入新名稱時一併解除 is_placeholder） */
export function renameTicket(id: string, name: string, prev: string): void {
  const next = name.trim();
  if (!next) return;
  const s = useNodeStore.getState();
  const existing =
    s.today.byId[id] ?? s.rangeTickets.find((r) => r.id === id) ?? s.tree.byId[id] ?? s.calendar.nodes[id];
  const wasPh = Boolean(existing?.is_placeholder);
  if (next === prev && !wasPh) return;
  void s.updateNode(id, { name: next, ...(wasPh ? { is_placeholder: null } : {}) });
}

/** 記乘務記錄；成功 toast「記了」（同桌機行內輸入的回饋字）。失敗由 store 寫 error 列（addWorkLog 回 false，手機殼班） */
export function logTicket(id: string, body: string): void {
  const text = body.trim();
  if (!text) return;
  void useNodeStore
    .getState()
    .addWorkLog(id, text)
    .then((ok) => {
      if (ok) useUiStore.getState().showToast({ message: "記了" }, 2400);
    });
}

export function useMobileToday(): MobileTodayApi {
  const today = useNodeStore((s) => s.today);
  const rangeTickets = useNodeStore((s) => s.rangeTickets);
  const routes = useNodeStore((s) => s.routes);
  const loadToday = useNodeStore((s) => s.loadToday);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const todayHideDone = useUiStore((s) => s.todayHideDone);

  const [freshId, setFreshId] = useState<string | null>(null);
  // 建票重入鎖：Enter 連按／「発券」連點在 await 期間會進來兩次，第二次要被擋掉（契約 §2.7）

  const dateKey = today.dateKey ?? todayKey(dayStartHour);
  const rows = today.rows;
  const todayRows = rows.filter((r) => r.bucket === "today");
  const lateRows = rows.filter((r) => r.bucket !== "today");

  /* ───────── 載入（三條時機見檔頭）───────── */

  useEffect(() => {
    void loadToday(todayKey(dayStartHour));
  }, [loadToday, dayStartHour]);

  useEffect(() => {
    const timer = setInterval(() => {
      const ns = useNodeStore.getState();
      const key = todayKey(useUiStore.getState().dayStartHour);
      if (key !== ns.today.dateKey) void ns.loadToday(key);
    }, 60_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      // 無條件重載（不比 dateKey）：背景期間別台裝置／同步可能也動過資料，
      // 何況 loadToday 本身冪等、一次查詢的成本遠低於「畫面停在昨天」的代價。
      void useNodeStore.getState().loadToday(todayKey(useUiStore.getState().dayStartHour));
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  /* ───────── 小工具 ───────── */

  const ns = () => useNodeStore.getState();
  const ui = () => useUiStore.getState();
  const toast = (message?: string) => {
    if (message) ui().showToast({ message }, 3600);
  };

  const routeOf = useCallback(
    (row: TodayRow): NodeRow | undefined => (row.route_id ? routes.find((r) => r.id === row.route_id) : undefined),
    [routes],
  );

  /* ───────── 蓋済（契約 §2.7 的四個分支＋手機殼班補上的第五個：列車／車廂開完成卡）───────── */

  const findRow = (id: string): TodayRow | undefined =>
    ns().today.byId[id] ?? ns().rangeTickets.find((r) => r.id === id);

  const complete = useCallback((id: string) => {
    const run = async () => {
      const row = findRow(id);
      // 上一下還在寫＝畫面是舊的，照它判會再蓋一次（定期券＝蓋到下一班）；store 也會擋，這裡先擋免得播章、開卡
      if (!row || isSettling(id)) return;

      // ① 運休中的班次：点在運休章上＝取消運休（不能直接蓋済——引擎已把 scheduled_on 推到下一班）
      if (row.occurrence?.status === "skipped") {
        const r = await ns().skipOccurrence(id, false);
        if (!r.ok) toast(r.reason);
        return;
      }
      // 磨光⑦ 評審 #1：退役定期券今天那班的済，點了不准悄悄解除退役
      if (isRetiredRunRow(row)) {
        toast(RETIRED_RUN_MSG);
        return;
      }
      // ② 已済＝取消済；那張的完成卡一起收起（D-主-73：卡講的是「剛到站」，章撤了就不成立）
      if (isDoneRow(row)) {
        if (ui().completeCardFor === id) ui().setCompleteCardFor(null);
        await ns().setCompleted(id, false);
        return;
      }
      // ③④ 蓋済（有未完成直屬子項先問）
      const finish = async (cascade: boolean) => {
        setFreshId(id);
        await ns().setCompleted(id, true, cascade ? true : undefined);
        // 印章動畫 .4s；0.8s 後清旗標（reduced-motion 不發 animationend，故一律用計時器兜底）
        setTimeout(() => setFreshId((cur) => (cur === id ? null : cur)), 800);
        // Bug 4：車票與列車／車廂蓋済一致彈出完成卡
        if (isTaskKind(row.kind) || row.kind === "ticket") ui().setCompleteCardFor(id);
      };
      const open = row.child_total - row.child_done;
      if (open > 0) {
        ui().askConfirm({
          title: `連同 ${open} 個未完成子項一起完成？`,
          body: `「${row.name}」底下未完成的子項會一併蓋上済章。`,
          confirmLabel: "一起完成",
          onConfirm: () => void finish(true),
        });
        return;
      }
      await finish(false);
    };
    void run();
  }, []);

  /* ───────── 改期（⋯ sheet 四項的共同出口；誤點區的票也能推）───────── */

  const defer = useCallback((id: string, target: string | null) => {
    const row = findRow(id);
    if (!row) return;
    const key = ns().today.dateKey ?? todayKey(useUiStore.getState().dayStartHour);
    const repeat = parseRule(row.repeat_rule) !== null;
    const plan = planPickDay({
      target,
      today: key,
      current: repeat ? (row.occurrence?.due_on ?? row.scheduled_on) : (row.scheduled_end ? "__range__" : row.scheduled_on),
      settled: isSettledRow(row),
      repeat,
    });
    switch (plan.kind) {
      case "blocked":
        toast(plan.why === "settled" ? SETTLED_DEFER_MSG : REPEAT_RESCHEDULE_MSG);
        return;
      case "noop":
        return;
      case "moveRun":
        void moveRunFlow(id, plan.from, plan.day);
        return;
      case "clear": {
        const prev = {
          ...scheduleSnapshot(row),
          scheduled_end: row.scheduled_end ?? null,
          is_multi_day: row.is_multi_day ?? null,
        };
        void ns().reschedule(id, null);
        ui().showToast({
          message: INBOX_TOAST,
          actionLabel: "復原",
          onAction: bindNodeToastUndo(() => ns().updateNode(id, prev)),
        });
        return;
      }
      case "backfill":
        void ns().updateNode(id, { scheduled_on: plan.day, scheduled_end: null, is_multi_day: null }, { backfill: true });
        return;
      case "reschedule": {
        const prev = {
          ...scheduleSnapshot(row),
          scheduled_end: row.scheduled_end ?? null,
          is_multi_day: row.is_multi_day ?? null,
        };
        void ns().reschedule(id, plan.day, { scheduledEnd: null, isMultiDay: false });
        if (plan.receipt || row.scheduled_end) {
          if (row.scheduled_end && plan.day === key) {
            ui().showToast({
              message: "已排進今天",
              actionLabel: "復原",
              onAction: bindNodeToastUndo(() => ns().updateNode(id, prev)),
            });
          } else {
            showRescheduleToast(id, prev, plan.day);
          }
        }
        return;
      }
    }
  }, []);

  const deferRange = useCallback(
    (id: string, start: string | null, end: string | null, isMultiDay = false) => {
      if (!start || !end || end <= start) {
        defer(id, start);
        return;
      }
      const row = findRow(id);
      if (!row) return;
      if (isSettledRow(row)) {
        toast(SETTLED_DEFER_MSG);
        return;
      }
      if (parseRule(row.repeat_rule) !== null) {
        toast(REPEAT_RESCHEDULE_MSG);
        return;
      }
      const prev = {
        ...scheduleSnapshot(row),
        scheduled_end: row.scheduled_end ?? null,
        is_multi_day: row.is_multi_day ?? null,
      };
      void ns().reschedule(id, start, { scheduledEnd: end, isMultiDay: Boolean(isMultiDay) });
      ui().showToast({
        message: isMultiDay
          ? `已排入多日 ${formatDateRangeBadge(start, end)}`
          : `已排入期間 ${formatDateRangeBadge(start, end)}`,
        actionLabel: "復原",
        onAction: bindNodeToastUndo(() => ns().updateNode(id, prev)),
      });
    },
    [defer],
  );

  const pullToToday = useCallback((r: TodayRow) => {
    const key = ns().today.dateKey ?? todayKey(useUiStore.getState().dayStartHour);
    const prevOn = r.scheduled_on;
    const prevEnd = r.scheduled_end ?? null;
    const prevMulti = r.is_multi_day ?? null;
    void ns()
      .pullRangeTicketToToday(r.id, key)
      .then((res) => {
        if (res.ok) {
          ui().showToast({
            message: "已排進今天",
            actionLabel: "復原",
            onAction: bindNodeToastUndo(() =>
              ns().updateNode(r.id, { scheduled_on: prevOn, scheduled_end: prevEnd, is_multi_day: prevMulti }),
            ),
          });
        }
      });
  }, []);

  /* ───────── 本班運休／取消運休（定期券版 sheet；今日頁口徑不帶 dueOn）───────── */

  const skip = useCallback((id: string, skipIt: boolean) => {
    void ns()
      .skipOccurrence(id, skipIt)
      .then((r) => {
        if (!r.ok) toast(r.reason);
      });
  }, []);

  /* ───────── 時刻（主線②；⋯ sheet → 時刻 sheet 的出口）───────── */

  const setTime = useCallback((id: string, time: string | null, estimateMin?: number | null) => {
    const patch: { scheduled_time: string | null; estimate_min?: number | null } = { scheduled_time: time };
    if (estimateMin !== undefined) patch.estimate_min = estimateMin;
    void ns()
      .updateNode(id, patch)
      .then((r) => {
        if (r.ok) toast(timeReceipt("rule", time));
      });
  }, []);

  /** 今日列的班次日（timeOfRow 同一把尺）；不是定期券 ⇒ toast 並回 null */
  const runDateOf = (id: string): string | null => {
    const row = ns().today.byId[id];
    if (!row) return null;
    if (!parseRule(row.repeat_rule)) {
      toast(TIME_REPEAT_ONLY_MSG);
      return null;
    }
    return row.occurrence?.due_on ?? row.scheduled_on;
  };

  const setRunTime = useCallback((id: string, time: string | null) => {
    const day = runDateOf(id);
    if (!day) return;
    void ns()
      .setRunTime(id, day, time)
      .then((r) => {
        if (r.ok) toast(timeReceipt("run", time));
      });
  }, []);

  const clearRunTime = useCallback((id: string) => {
    const day = runDateOf(id);
    if (!day) return;
    void resetRunTimeFlow(id, day);
  }, []);

  /* ───────── 上移／下移（磨光① 加工單；同桌機 reorderSelected 的守門與 moveToday）───────── */

  const reorderOf = useCallback(
    (id: string): { up: boolean; down: boolean } | null => {
      const row = today.byId[id];
      // 誤點區／締切區、有時刻的票（照時刻排）不出這兩項——不是出了再擋
      if (!row || row.bucket !== "today" || timeOfRow(row) !== null) return null;
      if (!manualOrderIds(today.rows).includes(id)) return null;
      // 「済・隱藏」開著：跳過看不見的済票（同桌機 reorderWhy）
      return {
        up: manualStepTarget(today.rows, id, -1, todayHideDone) !== null,
        down: manualStepTarget(today.rows, id, 1, todayHideDone) !== null,
      };
    },
    [today, todayHideDone],
  );

  const move = useCallback((id: string, delta: -1 | 1) => {
    const j = manualStepTarget(ns().today.rows, id, delta, useUiStore.getState().todayHideDone);
    if (j === null) return;
    void ns()
      .moveToday(id, j)
      .then((r) => {
        if (!r.ok) toast(r.reason);
      });
  }, []);

  /**
   * 長按拖曳放下（手機殼班 D-主-74；回饋乙多張）：同 move 的 moveToday；拖完票還在眼前，但手指一滑容易放錯格——給一張可反悔的收據。
   * 落點與復原都用鄰居錨、寫入那一刻才對最新座標換 index：鄰居都不在了＝放棄（卡片退回原位）。
   * 多張＝一張一張寫（moveToday 一次只搬一張、每次重載）：第一張插到落點、後面每張接在前一張後面，結果＝保持相對順序的一整段。
   * 復原＝照原本的順序，每張放回它原本上鄰居的後面（上鄰居是頭＝放回最上面）。
   */
  const moveTo = useCallback((ids: readonly string[], at: Anchor) => {
    const order0 = manualOrderIds(ns().today.rows);
    const moving = ids.filter((id) => order0.includes(id));
    if (!moving.length) return;
    const homes = new Map(moving.map((id) => [id, anchorAround(order0, id)] as const));
    const place = async (seq: readonly string[], anchorOf: (id: string, k: number) => Anchor | null): Promise<{ moved: boolean; reason?: string }> => {
      let moved = false;
      for (let k = 0; k < seq.length; k++) {
        const id = seq[k];
        const a = anchorOf(id, k);
        if (!a) continue;
        const cur = manualOrderIds(ns().today.rows);
        const from = cur.indexOf(id);
        const to = indexOfAnchor(cur, id, a);
        if (from < 0 || to === null || from === to) continue;
        const r = await ns().moveToday(id, to);
        if (!r.ok) return { moved, reason: r.reason };
        moved = true;
      }
      return { moved };
    };
    void (async () => {
      const r = await place(moving, (_id, k) => (k === 0 ? at : { after: moving[k - 1], before: null }));
      if (r.reason) toast(r.reason);
      if (!r.moved) return;
      ui().showToast({
        message: moving.length > 1 ? `已調整 ${moving.length} 張的順序` : "已調整順序",
        actionLabel: "復原",
        onAction: () =>
          void (async () => {
            // 照原本的順序放回：上鄰居若也是搬過的，前一輪已經放回去了
            const back = order0.filter((id) => homes.has(id));
            const u = await place(back, (id) => {
              const h = homes.get(id)!;
              // 原本在最上面＝兩邊都 null（indexOfAnchor 換成 0）
              return { after: h.after, before: null };
            });
            if (u.reason) toast(u.reason);
          })(),
      });
    })();
  }, []);

  return {
    dateKey,
    loaded: today.dateKey !== null,
    todayRows,
    lateRows,
    rangeTickets,
    empty: rows.length === 0 && rangeTickets.length === 0,
    routeOf,
    // 磨光⑤ N11 ＋ v1.37 2A-2：與桌機今日同一把尺（domain/dayCount，非最後一日多日票不計入未完成催辦數）
    stats: dayCount(todayRows.map((r) => dayCountItemOn(r, dateKey))),
    late: lateCount(lateRows, dateKey),
    complete,
    defer,
    deferRange,
    pullToToday,
    skip,
    setTime,
    setRunTime,
    clearRunTime,
    reorderOf,
    move,
    moveTo,
    freshId,
  };
}
