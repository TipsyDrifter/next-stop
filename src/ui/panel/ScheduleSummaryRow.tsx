/**
 * ScheduleSummaryRow——v1.40 D-1.40-2「乘車日時」與定期券「每班時刻」時刻觸發膠囊＋多場次排程（其他場次）靜默偵測。
 *
 * 拆回直覺兩組：
 *   1. 乘車日時：DateChip 旁緊鄰清晰的 `TimeTriggerPill`（未排時刻顯示 `<IconClock /> 排時刻`；已排顯示 `14:00–15:30`／`14:00 発`），
 *      點擊展開起訖時刻編輯器（`TimeSpanField`／手機 `SpanButtons`）。
 *   2. 預計時長：獨立欄位列，由 `LengthField`（單行可收合 `DurationField`）負責。
 * 另提供 `useExtraSlotsState(node, shell)` 靜默偵測時刻表「其他場次（timetable.slots）」，
 *   有額外場次時自動顯示，非定期券且非期間自由券常駐顯示輕巧「＋ 新增場次」入口（免先填主場次時刻，v1.41 回饋 4）。
 */
import { useEffect } from "react";
import type { NodeRow } from "../../domain";
import { lineNodeFields } from "../../lines/runtime";
import { useTimetablePlanStore } from "../../store/timetablePlanStore";
import { IconClock } from "../common/icons";
import { formatTimeTrigger } from "./panelRules";

/** 靜默檢查該節點是否支援並已有時刻表「其他時段（time_plans）」資料 */
export function useExtraSlotsState(
  node: NodeRow,
  shell: "desktop" | "mobile",
): { canHaveExtraSlots: boolean; hasExtraSlots: boolean } {
  const canHaveExtraSlots = lineNodeFields(shell).some(
    (f) => f.id === "timetable.slots" && f.kinds.includes(node.kind),
  );
  const rows = useTimetablePlanStore((s) => s.slotsByNode[node.id]);

  useEffect(() => {
    if (!canHaveExtraSlots || rows !== undefined) return;
    useTimetablePlanStore
      .getState()
      .loadNode(node.id)
      .catch(() => undefined);
  }, [canHaveExtraSlots, node.id, rows]);

  return {
    canHaveExtraSlots,
    hasExtraSlots: canHaveExtraSlots && (rows?.length ?? 0) > 0,
  };
}

/** 相容輔助：僅回傳是否已有第二段以上時段 */
export function useHasExtraSlots(node: NodeRow, shell: "desktop" | "mobile"): boolean {
  return useExtraSlotsState(node, shell).hasExtraSlots;
}

export interface TimeTriggerPillProps {
  start: string | null;
  estimateMin: number | null;
  prefix?: string;
  expanded: boolean;
  onToggle: () => void;
  variant: "desktop" | "mobile";
}

export function TimeTriggerPill({
  start,
  estimateMin,
  prefix,
  expanded,
  onToggle,
  variant,
}: TimeTriggerPillProps) {
  const info = formatTimeTrigger({ start, estimateMin, prefix });
  const isMobile = variant === "mobile";
  const baseCls = isMobile ? "m-dt-timechip" : "panel-timechip";

  return (
    <button
      type="button"
      aria-expanded={expanded}
      aria-label={
        info.hasTime
          ? `時刻：${info.text}（點一下${expanded ? "收起" : "編輯起訖時刻"}）`
          : `${info.text}（點一下設定起訖時刻）`
      }
      className={
        baseCls +
        (info.hasTime ? " has-val" : " is-empty") +
        (expanded ? " is-open" : "")
      }
      onClick={onToggle}
    >
      <IconClock size={isMobile ? 14 : 13} />
      <span className={baseCls + "-text"}>{info.text}</span>
      <span className={baseCls + "-caret"} aria-hidden="true">
        {expanded ? "▴" : info.hasTime ? "▾" : ""}
      </span>
    </button>
  );
}
