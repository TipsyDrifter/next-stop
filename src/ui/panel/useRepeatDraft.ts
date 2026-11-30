/**
 * 重複規則草稿的 React 那半——桌機側板 RepeatSection 與手機詳情頁 MobileRepeatSection 共用（手機殼班 D-主-82；純規則在 ./panelRules）。
 *
 * 資料流（M3 ④ WP3）：草稿 → buildRule → 去抖 400ms → `nodeStore.setRepeatRule`；被 repository 擋下（定期券底下又掛定期券／kind 不對）＝
 *   原句 toast、草稿還原成庫裡的樣子；清成不重複＝toast「已改回乘車券——過去的班次會保留」。規則不完整不送（panelRules 檔頭）。
 * `sent`＝最後一次我方送出的欄位值：props 進來的值跟它一樣＝自己寫回來的，不覆蓋草稿；別處改的（清了規則／引擎推了班次）才重置。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { doneRuns, parseRule, serializeRule, type NodeRow, type RepeatRule } from "../../domain";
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
  }, [node.id, node.repeat_rule, node.updated_at, node.scheduled_on, occ?.status]);
  return n;
}
