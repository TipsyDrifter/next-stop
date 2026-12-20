/**
 * 時刻表線・2B-1（D-1.47-5）表定到站制預定結束時刻解析純函式。
 *
 * 零 React／零 Zustand／零 Tauri，可直接由 `node --test` 載入。
 * 規則：
 *   - 若時間塊自身手動覆寫了單班 `estimate_min > 0` ⇒ 回 null（維持優先看單班預估）。
 *   - 僅當連結節點（`linkInfo[nodeId]`）存活且在時間塊所屬營業日（或合理跨日界線交界窗口）排有明確起訖時段
 *     （主排程 `effectiveTime` ＋ `estimateMin > 0`，或 `time_plans` 額外場次明確 `startHm ~ endHm`），才回傳表定場次。
 *   - 防跨日離群值保護：
 *     - 同營業日場次須滿足 `|startMs - scheduledStartMs| <= 18h`；
 *     - 相鄰營業日場次僅在跨日界線交界合理窗口（`startMs ∈ [scheduledStartMs - 6h, scheduledEndMs + 6h]`）且同營業日無場次時才配對；
 *     - 逾期的舊車票（如三天前排定）絕不套用舊日表定時刻，安全退回純看 `taskEstimateMin` 時長。
 */
import { MIN, msOf } from "./timetable.ts";
import { parseRule, projectFixed } from "./repeat.ts";
import { effectiveTime, hasRepeatRule, parseTimeOverrides } from "./scheduledTime.ts";
import { addDays, clockInstant, dayKeyOf, type ClockText } from "../lib/date.ts";
import type { LinkInfo } from "./timetableLink.ts";

/** 同營業日合理同班窗口（±18 小時） */
export const SAME_SESSION_WINDOW_MS = 18 * 60 * MIN;
/** 相鄰營業日跨日界線微提早／微延後容忍窗口（±6 小時） */
export const ADJACENT_DAY_GRACE_MS = 6 * 60 * MIN;

export interface BlockScheduleMatch {
  /** 預定牆鐘開始時刻（ms） */
  scheduledStartMs: number;
  /** 預定牆鐘結束時刻（ms） */
  scheduledEndMs: number;
  /** 該場次預計時長（分鐘，> 0） */
  durationMin: number;
  /** 該場次歸屬營業日（YYYY-MM-DD） */
  dayKey: string;
}

export interface SchedulableBlockLike {
  started_at: string;
  estimate_min: number | null;
  node_id: string | null;
  route_id?: string | null;
}

function isPrimaryDayAllowed(info: LinkInfo, dayKey: string, blockDay: string): boolean {
  if (hasRepeatRule(info.repeatRule)) {
    const overrides = parseTimeOverrides(info.timeOverrides);
    if (Object.prototype.hasOwnProperty.call(overrides, dayKey)) {
      return overrides[dayKey] !== null;
    }
    const rule = parseRule(info.repeatRule);
    if (rule) {
      if (rule.mode === "fixed") {
        // 固定排程：依規則本身（含 start / until / byweekday / bymonthday / interval / moves）投影該日是否有班，
        // 絕不拿隨蓋済推進的 info.scheduledOn 擋掉當日或過往班次，也不會在非排定星期（如每週二五的週六）誤套表定時刻
        return projectFixed(rule, dayKey, dayKey).includes(dayKey);
      }
      // 完成後間隔（mode === "after"）：須在起迄有效範圍內，且為目前待跑班次日或區塊所屬當日
      if (dayKey < rule.start) return false;
      if (rule.until && dayKey > rule.until) return false;
      return dayKey === info.scheduledOn || dayKey === blockDay;
    }
    if (info.scheduledOn && dayKey < info.scheduledOn) return false;
    return true;
  }
  if (info.scheduledOn) {
    if (info.scheduledEnd && info.scheduledEnd > info.scheduledOn) {
      return dayKey >= info.scheduledOn && dayKey <= info.scheduledEnd;
    }
    return dayKey === info.scheduledOn;
  }
  // 罕見保護：有設 scheduledTime 但沒設 scheduledOn 時只限同營業日
  return dayKey === blockDay;
}

/**
 * 解析時間塊對應的車票預定時段（表定開始／結束牆鐘時刻與時長）。
 * 不符條件（有單班手動預估、未連節點、無明確預定時刻與時長、跨日離群）一律回 `null`。
 */
export function resolveBlockSchedule(
  block: SchedulableBlockLike,
  links: Readonly<Record<string, LinkInfo>>,
  dayStartHour: number,
): BlockScheduleMatch | null {
  if (block.estimate_min !== null && block.estimate_min > 0) return null;
  if (block.node_id === null) return null;
  const info = links[block.node_id];
  if (!info || info.deleted || info.missing) return null;

  const startMs = msOf(block.started_at);
  if (!Number.isFinite(startMs)) return null;

  const blockDay = dayKeyOf(block.started_at, dayStartHour);
  const candidateDays = [blockDay, addDays(blockDay, -1), addDays(blockDay, 1)];
  const sameDayMatches: BlockScheduleMatch[] = [];
  const adjDayMatches: BlockScheduleMatch[] = [];

  const pushCandidate = (m: BlockScheduleMatch): void => {
    if (m.dayKey === blockDay) {
      if (Math.abs(startMs - m.scheduledStartMs) <= SAME_SESSION_WINDOW_MS) {
        sameDayMatches.push(m);
      }
    } else {
      if (
        startMs >= m.scheduledStartMs - ADJACENT_DAY_GRACE_MS &&
        startMs <= m.scheduledEndMs + ADJACENT_DAY_GRACE_MS
      ) {
        adjDayMatches.push(m);
      }
    }
  };

  // 1. 主排程（scheduled_time / node_time_overrides ＋ estimate_min > 0）
  const est = info.estimateMin;
  if (est !== null && est > 0) {
    const nodeLike = {
      scheduled_time: (info.scheduledTime ?? null) as ClockText | null,
      time_overrides: info.timeOverrides ?? null,
      repeat_rule: info.repeatRule ?? null,
    };
    for (const dk of candidateDays) {
      if (!isPrimaryDayAllowed(info, dk, blockDay)) continue;
      const hm = effectiveTime(nodeLike, dk);
      if (hm === null) continue;
      const sMs = clockInstant(dk, hm);
      if (sMs === null) continue;
      pushCandidate({
        scheduledStartMs: sMs,
        scheduledEndMs: sMs + est * MIN,
        durationMin: est,
        dayKey: dk,
      });
    }
  }

  // 2. 額外場次（time_plans，具明確 startHm 與 endHm）
  if (info.planSlots && info.planSlots.length > 0) {
    for (const slot of info.planSlots) {
      if (!slot.startHm || !slot.endHm) continue;
      if (!candidateDays.includes(slot.day)) continue;
      const sMs = clockInstant(slot.day, slot.startHm as ClockText);
      const eMs = clockInstant(slot.day, slot.endHm as ClockText);
      if (sMs === null || eMs === null || !(eMs > sMs)) continue;
      const durMin = Math.max(1, Math.round((eMs - sMs) / MIN));
      pushCandidate({
        scheduledStartMs: sMs,
        scheduledEndMs: eMs,
        durationMin: durMin,
        dayKey: slot.day,
      });
    }
  }

  const pool = sameDayMatches.length > 0 ? sameDayMatches : adjDayMatches;
  if (pool.length === 0) return null;

  let best = pool[0];
  let bestDist = Math.abs(startMs - best.scheduledStartMs);
  for (let i = 1; i < pool.length; i++) {
    const d = Math.abs(startMs - pool[i].scheduledStartMs);
    if (d < bestDist) {
      best = pool[i];
      bestDist = d;
    }
  }
  return best;
}

/** 快捷取表定牆鐘結束時刻（ms）；不適用時回 null */
export function blockScheduledEndMs(
  block: SchedulableBlockLike,
  links: Readonly<Record<string, LinkInfo>>,
  dayStartHour: number,
): number | null {
  return resolveBlockSchedule(block, links, dayStartHour)?.scheduledEndMs ?? null;
}
