/**
 * 重複規則草稿的 React 那半——桌機側板 RepeatSection 與手機詳情頁 MobileRepeatSection 共用（手機殼班 D-主-82；純規則在 ./panelRules）。
 *
 * 資料流（M3 ④ WP3）：草稿 → buildRule → 去抖 400ms → `nodeStore.setRepeatRule`；被 repository 擋下（定期券底下又掛定期券／kind 不對）＝
 *   原句 toast、草稿還原成庫裡的樣子；清成不重複＝toast「已改回乘車券——過去的班次會保留」。規則不完整不送（panelRules 檔頭）。
 * `sent`＝最後一次我方送出的欄位值：props 進來的值跟它一樣＝自己寫回來的，不覆蓋草稿；別處改的（清了規則／引擎推了班次）才重置。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { doneRuns, parseRule, serializeRule, type NodeRow, type Occurrence, type RepeatRule } from "../../domain";
import { projectUpcomingFixedRuns, type UpcomingRunItem } from "../../domain/repeat";
import { nodeRepo } from "../../data";
import { todayKey } from "../../lib/date";
import { useNodeStore } from "../../store/nodeStore";
import { useUiStore } from "../../store/uiStore";
import { useDebouncedCommit } from "../common/fields";
import { buildRule, draftOf, switchFare, type FareMode, type RepeatDraft } from "./panelRules";

export interface RepeatDraftController {
  draft: RepeatDraft;
  push(next: RepeatDraft): void;
  /** 立即送出規則並等待結果（票種切換時避免去抖延遲或遭攔截卻已改動其他旗標） */
  applyImmediate(next: RepeatDraft): Promise<boolean>;
}

export function useRepeatDraft(node: NodeRow): RepeatDraftController {
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const showToast = useUiStore((s) => s.showToast);
  const setRepeatRule = useNodeStore((s) => s.setRepeatRule);
  const [draft, setDraft] = useState<RepeatDraft>(() => draftOf(node, todayKey(dayStartHour)));
  const sent = useRef<string | null>(node.repeat_rule ?? null);
  const nodeRef = useRef(node);
  nodeRef.current = node;

  const sendRule = useCallback(
    async (rule: RepeatRule | null): Promise<boolean> => {
      const payload = rule ? serializeRule(rule) : null;
      if (payload === sent.current) return true;
      sent.current = payload;
      const r = await setRepeatRule(nodeRef.current.id, rule);
      if (!r.ok) {
        const cur = nodeRef.current;
        sent.current = cur.repeat_rule ?? null;
        setDraft(draftOf(cur, todayKey(dayStartHour)));
        showToast({ message: r.reason ?? "無法設定重複" }, 4000);
        return false;
      }
      if (rule === null) showToast({ message: "已改回乘車券——過去的班次會保留" });
      return true;
    },
    [setRepeatRule, showToast, dayStartHour],
  );

  const commit = useCallback(
    (rule: RepeatRule | null) => {
      void sendRule(rule);
    },
    [sendRule],
  );
  const { schedule, cancel } = useDebouncedCommit<RepeatRule | null>(commit, 400);

  useEffect(() => {
    const incoming = node.repeat_rule ?? null;
    if (incoming === sent.current) return;
    sent.current = incoming;
    setDraft(draftOf(node, todayKey(dayStartHour)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.repeat_rule, node.id]);

  /** 改草稿＋（規則完整時才）排程寫回 */
  const push = (next: RepeatDraft) => {
    setDraft(next);
    if (next.mode === "none") {
      schedule(null);
      return;
    }
    const rule = buildRule(next);
    if (rule) schedule(rule);
  };

  const applyImmediate = useCallback(
    async (next: RepeatDraft): Promise<boolean> => {
      cancel();
      setDraft(next);
      if (next.mode === "none") {
        return sendRule(null);
      }
      const rule = buildRule(next);
      if (!rule) return true;
      return sendRule(rule);
    },
    [cancel, sendRule],
  );

  return { draft, push, applyImmediate };
}

/** 釋出與指定節點關聯的預留席入座覆寫（作為空位 slot 或入座客票 guest） */
async function releaseNodeSeatingOverrides(nodeId: string, opts: { asSlot?: boolean; asGuest?: boolean }): Promise<void> {
  const st = useNodeStore.getState();
  const hits = st.runOverrides.filter(
    (ov) =>
      ov.deleted_at === null &&
      ov.seated_node_id !== null &&
      ((opts.asSlot && ov.node_id === nodeId) || (opts.asGuest && ov.seated_node_id === nodeId)),
  );
  for (const ov of hits) {
    await st.releaseSeatedSlot(ov.node_id, ov.due_on);
  }
}

/**
 * 雙端共用的「票種（乘車券／定期券／預留席）」原子切換流程：
 *   - 預留席 → 定期券：先等 `setRepeatRule` 成功後才清除 `is_placeholder`，避免在定期券子項下遭攔截時誤失預留席身分。
 *   - 預留席 → 乘車券／定期券，或已入座車票 → 預留席／定期券：自動釋出對應的 `seated_node_id` 覆寫，不留孤兒入座狀態。
 */
export async function applyFareFlow(
  node: NodeRow,
  repeat: RepeatDraftController,
  next: FareMode,
): Promise<boolean> {
  const updateNode = useNodeStore.getState().updateNode;
  if (next === "plain") {
    if (repeat.draft.mode !== "none") {
      const ok = await repeat.applyImmediate(switchFare(repeat.draft, false));
      if (!ok) return false;
    }
    if (node.is_placeholder) {
      await releaseNodeSeatingOverrides(node.id, { asSlot: true });
      await updateNode(node.id, { is_placeholder: null });
    }
    return true;
  }
  if (next === "teiki") {
    const ok = await repeat.applyImmediate(switchFare(repeat.draft, true));
    if (!ok) return false;
    await releaseNodeSeatingOverrides(node.id, { asSlot: true, asGuest: true });
    if (node.is_placeholder) {
      await updateNode(node.id, { is_placeholder: null });
    }
    return true;
  }
  // next === "seat"
  if (repeat.draft.mode !== "none") {
    const ok = await repeat.applyImmediate(switchFare(repeat.draft, false));
    if (!ok) return false;
  }
  await releaseNodeSeatingOverrides(node.id, { asGuest: true });
  if (!node.is_placeholder) {
    await updateNode(node.id, { is_placeholder: 1 });
  }
  return true;
}

/**
 * 這張定期券已經做了幾次（「做滿 N 次」旁的字與下限、段頭的「還剩 N 班」；D-主-297）。
 * 跟著 updated_at 與目前班次重讀：蓋章、撤章、同步進來都會動到其中之一。沒有規則＝0。
 */
export function useDoneRuns(node: NodeRow): number {
  const [n, setN] = useState(0);
  const occ = useNodeStore((s) => s.currentOccurrences[node.id]);
  const refreshSeq = useNodeStore((s) => s.refreshSeq);
  useEffect(() => {
    const rule = parseRule(node.repeat_rule);
    if (!rule) {
      setN(0);
      return;
    }
    let alive = true;
    void nodeRepo.listOccurrences(node.id).then((list) => {
      if (alive) setN(doneRuns(rule, list));
    });
    return () => {
      alive = false;
    };
  }, [node.id, node.repeat_rule, node.updated_at, node.scheduled_on, occ?.status, refreshSeq]);
  return n;
}

export interface UpcomingRunsState {
  mode: "none" | "after" | "fixed";
  runs: UpcomingRunItem[];
  hasMore: boolean;
}

/**
 * 定期券「後續班次預排座位表」共用資料 hook（v1.41 D-1.41-1，桌機與手機雙端共用）：
 *   - 訂閱 refreshSeq，確保跳過／復駛未來班次（不改 nodes.scheduled_on）時也能即時重刷；
 *   - 自動排除上方已獨立呈現的「本班（railDate）」列，只列出後續班次；
 *   - 若行程表點進來的 targetRunDate 落在第 6 班之後，自動擴展顯示上限涵蓋該班次。
 */
export function useUpcomingRuns(
  node: NodeRow,
  railDate: string | null,
  requestedLimit: number,
  targetRunDate?: string | null,
): UpcomingRunsState {
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const occ = useNodeStore((s) => s.currentOccurrences[node.id]);
  const refreshSeq = useNodeStore((s) => s.refreshSeq);
  const [occList, setOccList] = useState<Occurrence[]>([]);

  useEffect(() => {
    const rule = parseRule(node.repeat_rule);
    if (!rule || rule.mode !== "fixed" || node.status === "done" || node.status === "paused") {
      setOccList([]);
      return;
    }
    let alive = true;
    void nodeRepo.listOccurrences(node.id).then((list) => {
      if (alive) setOccList(list);
    });
    return () => {
      alive = false;
    };
  }, [node.id, node.repeat_rule, node.updated_at, node.scheduled_on, node.status, occ?.status, occ?.due_on, refreshSeq]);

  return useMemo((): UpcomingRunsState => {
    const rule = parseRule(node.repeat_rule);
    if (!rule || node.status === "done" || node.status === "paused") {
      return { mode: "none", runs: [], hasMore: false };
    }
    if (rule.mode === "after") {
      return { mode: "after", runs: [], hasMore: false };
    }
    const today = todayKey(dayStartHour);
    const probeLimit = Math.max(requestedLimit + 6, 60);
    let projected = projectUpcomingFixedRuns(rule, occList, today, probeLimit, dayStartHour);
    let subsequent = railDate ? projected.filter((r) => r.dueOn > railDate) : projected;

    let effectiveLimit = requestedLimit;
    if (targetRunDate && (!railDate || targetRunDate > railDate)) {
      const idx = subsequent.findIndex((r) => r.dueOn === targetRunDate);
      if (idx >= effectiveLimit) {
        effectiveLimit = Math.ceil((idx + 1) / 5) * 5;
      } else if (idx < 0 && projected.length === probeLimit) {
        projected = projectUpcomingFixedRuns(rule, occList, today, 200, dayStartHour);
        subsequent = railDate ? projected.filter((r) => r.dueOn > railDate) : projected;
        const deepIdx = subsequent.findIndex((r) => r.dueOn === targetRunDate);
        if (deepIdx >= effectiveLimit) {
          effectiveLimit = Math.ceil((deepIdx + 1) / 5) * 5;
        }
      }
    }

    if (subsequent.length <= effectiveLimit && projected.length === probeLimit) {
      projected = projectUpcomingFixedRuns(rule, occList, today, effectiveLimit + 5, dayStartHour);
      subsequent = railDate ? projected.filter((r) => r.dueOn > railDate) : projected;
    }

    return {
      mode: "fixed",
      runs: subsequent.slice(0, effectiveLimit),
      hasMore: subsequent.length > effectiveLimit,
    };
  }, [node.repeat_rule, node.status, dayStartHour, occList, railDate, requestedLimit, targetRunDate]);
}

/** 解析已入座待辦車票的名稱（優先讀 store 記憶體切片，不在切片內時按需補查 nodeRepo） */
export function useSeatedTicketNames(ticketIds: readonly string[]): Readonly<Record<string, string>> {
  const treeById = useNodeStore((s) => s.tree.byId);
  const todayById = useNodeStore((s) => s.today.byId);
  const calNodes = useNodeStore((s) => s.calendar.nodes);
  const refreshSeq = useNodeStore((s) => s.refreshSeq);
  const [extraNames, setExtraNames] = useState<Record<string, string>>({});

  const keySig = ticketIds.filter(Boolean).join(",");

  useEffect(() => {
    const missing = ticketIds.filter(
      (id) => id && !treeById[id] && !todayById[id] && !calNodes[id] && !extraNames[id],
    );
    if (!missing.length) return;
    let alive = true;
    void Promise.all(missing.map((id) => nodeRepo.getNode(id).catch(() => null))).then((rows) => {
      if (!alive) return;
      const patch: Record<string, string> = {};
      for (const r of rows) {
        if (r && r.deleted_at === null) patch[r.id] = r.name;
      }
      if (Object.keys(patch).length) {
        setExtraNames((prev) => ({ ...prev, ...patch }));
      }
    });
    return () => {
      alive = false;
    };
  }, [keySig, treeById, todayById, calNodes, refreshSeq]); // eslint-disable-line react-hooks/exhaustive-deps

  return useMemo(() => {
    const out: Record<string, string> = {};
    for (const id of ticketIds) {
      if (!id) continue;
      const name = treeById[id]?.name ?? todayById[id]?.name ?? calNodes[id]?.name ?? extraNames[id];
      if (name) out[id] = name;
    }
    return out;
  }, [keySig, treeById, todayById, calNodes, extraNames]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** 未來班次提前請假（運休 ⇄ 復駛）流程（附復原收據；若提前運休釋出了入座車票，復原時同步恢復入座） */
export async function toggleFutureRunSkipFlow(nodeId: string, dueOn: string, skip: boolean): Promise<void> {
  const ns = useNodeStore.getState();
  const ui = useUiStore.getState();
  const prevSeatedNodeId = skip
    ? (ns.runOverrides.find((o) => !o.deleted_at && o.node_id === nodeId && o.due_on === dueOn)?.seated_node_id ?? null)
    : null;
  const r = await ns.skipOccurrence(nodeId, skip, dueOn);
  if (!r.ok) {
    ui.showToast({ message: r.reason ?? "無法變更運休狀態" }, 4000);
    return;
  }
  const [, m, d] = dueOn.split("-").map(Number);
  ui.showToast({
    message: skip ? `已預先運休 ${m}/${d} 班次` : `已恢復 ${m}/${d} 班次發車`,
    actionLabel: "復原",
    onAction: () => {
      void (async () => {
        const st = useNodeStore.getState();
        const back = await st.skipOccurrence(nodeId, !skip, dueOn);
        if (back.ok && skip && prevSeatedNodeId) {
          const curSt = useNodeStore.getState();
          const ticket =
            curSt.tree.byId[prevSeatedNodeId] ??
            curSt.today.byId[prevSeatedNodeId] ??
            curSt.calendar.nodes[prevSeatedNodeId] ??
            (await nodeRepo.getNode(prevSeatedNodeId).catch(() => null));
          if (ticket && ticket.deleted_at === null && ticket.status !== "done" && ticket.status !== "paused") {
            await useNodeStore.getState().seatTicketIntoSlot(nodeId, dueOn, prevSeatedNodeId);
          }
        }
      })();
    },
  });
}
