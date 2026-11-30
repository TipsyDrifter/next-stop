/**
 * v1.33 第三梯 3B・作息範本生效區間（G2：起日 start_day ～ 結束日 end_day）單元測試
 * 涵蓋：
 *   1. 日期格式與起訖順序驗證（checkRoutineDates / normalizeRoutineDate）
 *   2. 邊界日落地判定（day < start_day、day === start_day、區間內、day === end_day、day > end_day）
 *   3. 已到期範本狀態與小籤文案（已到期（YYYY-MM-DD 止）），不必封存即自動停止排入新日程
 *   4. 歷史已落地的日程（time_plans）在範本到期後依然完整保留不變
 *   5. 學期交替（weekdayOwners）：已到期範本或區間不重疊範本不會佔用新範本的週幾
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import {
  WEEKDAYS_WORK,
  autoRoutineFor,
  checkPlanTimes,
  checkRoutineDates,
  dayRoutineOf,
  isRoutineActiveOn,
  isRoutineExpired,
  materializeRows,
  planApplyRoutine,
  planEnsureMaterialized,
  routineRangeStatus,
  routinesOverlapDates,
  serializeRoutineItems,
  slotsOfNode,
  weekdayOwners,
  type TimePlanRow,
  type TimeRoutineRow,
} from "./timetableRoutine.ts";
import {
  DEFAULT_TASK_FILTER,
  isTaskLate,
  isTaskOverdue,
  matchTask,
  type TaskFilterCtx,
  type TaskNode,
} from "./taskFilter.ts";
import { lateItemsOf, planItemOf, planTimeWrite } from "./timetableSchedule.ts";
import { planSyncLabel, type SyncLabelLookup, type SyncLabelText } from "../lines/timetableSyncLabel.ts";

function mkRoutine(id: string, overrides: Partial<TimeRoutineRow> = {}): TimeRoutineRow {
  return {
    id,
    name: `範本 ${id}`,
    items: serializeRoutineItems([
      { cat: "c-study", s: "09:00", e: "12:00", n: "上午課程" },
      { cat: "c-code", s: "14:00", e: "17:00", n: "專題實作" },
    ]),
    weekdays: WEEKDAYS_WORK, // 週一～週五
    start_day: null,
    end_day: null,
    position: 0,
    archived_at: null,
    account_id: null,
    device_id: null,
    created_at: "2026-09-01T00:00:00.000Z",
    updated_at: "2026-09-01T00:00:00.000Z",
    synced_at: null,
    deleted_at: null,
    ...overrides,
  };
}

describe("G2 · 作息範本生效起日／結束日（start_day ～ end_day）", () => {
  test("checkRoutineDates：支援單填起日、單填結束日、雙填或全空（長期有效）；無效日期與結束早於起日拋出 RangeError", () => {
    assert.deepEqual(checkRoutineDates(null, null), { start_day: null, end_day: null });
    assert.deepEqual(checkRoutineDates("", "  "), { start_day: null, end_day: null });
    assert.deepEqual(checkRoutineDates("2026-09-07", null), { start_day: "2026-09-07", end_day: null });
    assert.deepEqual(checkRoutineDates(null, "2027-01-15"), { start_day: null, end_day: "2027-01-15" });
    assert.deepEqual(checkRoutineDates("2026-09-07", "2026-09-07"), {
      start_day: "2026-09-07",
      end_day: "2026-09-07",
    });

    assert.throws(() => checkRoutineDates("2026-09-10", "2026-09-09"), /不能早於/);
    assert.throws(() => checkRoutineDates("2026-02-30", null), /日期格式/);
    assert.throws(() => checkRoutineDates(null, "2026/12/31"), /日期格式/);
  });

  test("autoRoutineFor & planEnsureMaterialized：精準遵守 start_day 與 end_day 邊界（含當天有效，範圍外不排入）", async () => {
    // 2026-09-07（週一）～ 2026-09-11（週五）生效的短期課表
    const sem = mkRoutine("fall", {
      name: "大三上課表",
      start_day: "2026-09-07",
      end_day: "2026-09-11",
      position: 0,
    });

    // 起日之前（2026-09-04 週五）：不生效
    assert.equal(isRoutineActiveOn(sem, "2026-09-04"), false);
    assert.equal(autoRoutineFor("2026-09-04", [sem]), null);
    assert.deepEqual(await planEnsureMaterialized("2026-09-04", [], [sem]), []);

    // 起日當天（2026-09-07 週一）：生效！
    assert.equal(isRoutineActiveOn(sem, "2026-09-07"), true);
    assert.equal(autoRoutineFor("2026-09-07", [sem])?.id, "fall");
    assert.equal((await planEnsureMaterialized("2026-09-07", [], [sem])).length, 2);

    // 結束日當天（2026-09-11 週五）：生效！
    assert.equal(isRoutineActiveOn(sem, "2026-09-11"), true);
    assert.equal(autoRoutineFor("2026-09-11", [sem])?.id, "fall");
    assert.equal((await planEnsureMaterialized("2026-09-11", [], [sem])).length, 2);

    // 結束日之後（2026-09-14 下週一）：自動停止排入新日程！
    assert.equal(isRoutineActiveOn(sem, "2026-09-14"), false);
    assert.equal(autoRoutineFor("2026-09-14", [sem]), null);
    assert.deepEqual(await planEnsureMaterialized("2026-09-14", [], [sem]), []);
    // 「這天不套」也不需要為已到期範本多寫墓碑列
    assert.deepEqual(await planApplyRoutine("2026-09-14", [], null, [sem]), { upserts: [], deletes: [] });
  });

  test("過去已落地的歷史日程保持完整不變，且管理清單顯示溫和的「已到期（YYYY-MM-DD 止）」小籤", async () => {
    const sem = mkRoutine("fall", {
      name: "大三上課表",
      start_day: "2026-09-07",
      end_day: "2027-01-15",
    });

    // 在 2027-01-15（週五）落地成 time_plans 列
    const landedUpserts = await materializeRows("2027-01-15", sem);
    const landedRows: TimePlanRow[] = landedUpserts.map((u) => ({
      id: u.id,
      day: u.day,
      start_hm: u.start_hm,
      end_hm: u.end_hm,
      category_id: u.category_id,
      node_id: u.node_id,
      routine_id: u.routine_id,
      label: u.label,
      account_id: null,
      device_id: null,
      created_at: "2027-01-15T06:00:00.000Z",
      updated_at: "2027-01-15T06:00:00.000Z",
      synced_at: null,
      deleted_at: null,
    }));

    // 時間來到 2027-02-22（下學期開學，舊課表早已到期且未手動封存）
    const today = "2027-02-22";
    assert.equal(isRoutineExpired(sem, today), true);
    const status = routineRangeStatus(sem, today);
    assert.equal(status.expired, true);
    assert.equal(status.badge, "已到期（2027-01-15 止）");

    // 回頭翻看 2027-01-15：已落地的歷史日程完整保留！
    const pastDay = await dayRoutineOf("2027-01-15", landedRows, [sem], today);
    assert.equal(pastDay.materialized, true);
    assert.equal(pastDay.routineId, "fall");
    assert.equal(pastDay.segs.length, 2);

    // 看今天 2027-02-22（週一）：舊課表不再自動顯示或落地
    const curDay = await dayRoutineOf("2027-02-22", [], [sem], today);
    assert.equal(curDay.materialized, false);
    assert.equal(curDay.routineId, null);
    assert.equal(curDay.segs.length, 0);
  });

  test("學期無縫交接：已到期或區間不重疊的前序範本不會卡住新範本的自動落地與週幾歸屬", () => {
    const fall = mkRoutine("fall", {
      name: "上學期課表",
      start_day: "2026-09-07",
      end_day: "2027-01-15",
      position: 0,
    });
    const spring = mkRoutine("spring", {
      name: "下學期課表",
      start_day: "2027-02-22",
      end_day: "2027-06-25",
      position: 1,
    });

    assert.equal(routinesOverlapDates(fall, spring), false);
    // 上學期週一選 fall，下學期週一自動交棒給 spring（不必手動封存 fall）
    assert.equal(autoRoutineFor("2026-10-12", [fall, spring])?.id, "fall");
    assert.equal(autoRoutineFor("2027-03-01", [fall, spring])?.id, "spring");
    // 寒假期間（2027-02-01 週一）兩者皆不套用
    assert.equal(autoRoutineFor("2027-02-01", [fall, spring]), null);

    // 編輯 spring 時，fall 的區間不重疊，週一～週五不會被標成「已給上學期課表」
    const ownersForSpring = weekdayOwners([fall, spring], { today: "2026-12-01", forRoutine: spring });
    assert.equal(ownersForSpring[0], "spring");
    // 在 2027-03-01，fall 已到期，傳入 today 時週一歸屬 spring
    const ownersInSpring = weekdayOwners([fall, spring], "2027-03-01");
    assert.equal(ownersInSpring[0], "spring");
  });
});

describe("v1.41 回饋 4 · 無時刻純日期場次與跨日多場次誤點判定（Last Session Rule）", () => {
  test("checkPlanTimes：支援無時刻純日期場次（start_hm === '' && end_hm === ''），並攔截單邊空值與非法日期", () => {
    assert.doesNotThrow(() => checkPlanTimes("2026-12-05", "", ""));
    assert.doesNotThrow(() => checkPlanTimes("2026-12-05", "09:00", "10:30"));
    assert.throws(() => checkPlanTimes("2026/12/05", "", ""), /日期不對/);
    assert.throws(() => checkPlanTimes("2026-12-05", "09:00", ""), /時刻/);
    assert.throws(() => checkPlanTimes("2026-12-05", "", "10:00"), /時刻/);
    assert.throws(() => checkPlanTimes("2026-12-05", "11:00", "10:00"), /結束時間/);
  });

  test("slotsOfNode：同日內有時刻場次排在無時刻純日期場次之前", () => {
    const mkSlot = (id: string, day: string, s: string, e: string): TimePlanRow => ({
      id,
      day,
      start_hm: s,
      end_hm: e,
      category_id: null,
      node_id: "node-1",
      routine_id: null,
      label: null,
      kind: null,
      route_id: null,
      account_id: null,
      device_id: null,
      created_at: "2026-12-01T00:00:00.000Z",
      updated_at: "2026-12-01T00:00:00.000Z",
      synced_at: null,
      deleted_at: null,
    });
    const rows = [
      mkSlot("s-untimed", "2026-12-05", "", ""),
      mkSlot("s-morning", "2026-12-05", "09:00", "10:30"),
      mkSlot("s-earlier-day", "2026-12-03", "", ""),
    ];
    assert.deepEqual(
      slotsOfNode(rows, "node-1").map((r) => r.id),
      ["s-earlier-day", "s-morning", "s-untimed"],
    );
  });

  test("planSyncLabel：對 start_hm === '' 格式化為 M/D（未定時刻）", () => {
    const look: SyncLabelLookup = {
      now: Date.now(),
      dayStartHour: 6,
      categoryName: () => null,
      nodeName: (id) => (id === "n-1" ? "專題彩排" : null),
      routeName: () => null,
    };
    const text = {
      syncNodeGone: "一張車票",
      syncCatGone: "已刪除的分類",
      syncSlotOrdinal: (n: number) => `第 ${n} 場`,
      syncCols: { time_blocks: {}, time_categories: {}, time_goals: {}, time_plans: { day: "日期" } },
      goalPeriodWord: {},
      goalDirectionWord: {},
    } as unknown as SyncLabelText;

    const untimedRow: TimePlanRow = {
      id: "p-u",
      day: "2026-12-05",
      start_hm: "",
      end_hm: "",
      category_id: null,
      node_id: "n-1",
      routine_id: null,
      label: null,
      kind: null,
      route_id: null,
      account_id: null,
      device_id: null,
      created_at: "2026-12-01T00:00:00.000Z",
      updated_at: "2026-12-01T00:00:00.000Z",
      synced_at: null,
      deleted_at: null,
    };
    const res = planSyncLabel(untimedRow, look, text, 2);
    assert.equal(res.label, "12/5（未定時刻） 專題彩排 第 2 場");
    assert.equal(res.fmt?.("start_hm", ""), "未定時刻");
  });

  test("isTaskLate & isTaskOverdue：跳日多場次在最後場次結束前絕不誤判誤點", () => {
    const baseTask: TaskNode = {
      id: "t-1",
      kind: "ticket",
      parent_id: null,
      route_id: null,
      status: "todo",
      scheduled_on: "2026-12-01",
      scheduled_end: null,
      due_on: null,
      priority: "mid",
      updated_at: "2026-12-01T00:00:00.000Z",
    };
    // 中間空檔日 12/02，後續還有 12/03 場次：不算誤點
    assert.equal(isTaskLate(baseTask, undefined, "2026-12-02", "2026-12-03"), false);
    assert.equal(isTaskOverdue(baseTask, undefined, "2026-12-02", "2026-12-03"), false);
    // 最後場次日當天 12/03：不算誤點
    assert.equal(isTaskLate(baseTask, undefined, "2026-12-03", "2026-12-03"), false);
    // 最後場次日過後 12/04：算誤點
    assert.equal(isTaskLate(baseTask, undefined, "2026-12-04", "2026-12-03"), true);
    assert.equal(isTaskOverdue(baseTask, undefined, "2026-12-04", "2026-12-03"), true);

    // matchTask 看板／篩選視圖透過 TaskFilterCtx.lastSlotDayOf 對齊同一把尺
    const lateFilter = { ...DEFAULT_TASK_FILTER, late: true };
    const gapCtx: TaskFilterCtx = {
      today: "2026-12-02",
      occurrences: {},
      depot: new Set(),
      tagsOf: () => [],
      lastSlotDayOf: (id) => (id === "t-1" ? "2026-12-03" : null),
    };
    assert.equal(matchTask(baseTask, lateFilter, gapCtx), false);
    assert.equal(matchTask(baseTask, lateFilter, { ...gapCtx, today: "2026-12-04" }), true);
  });

  test("planItemOf & planTimeWrite：保留無時刻額外場次 slotPlanId，且多日乘車券（is_multi_day === 1）排時刻絕不抹除 scheduled_end", () => {
    // 1. 無時刻純日期額外場次保留 slotPlanId，且不設 rangeOrigin
    const untimedSlotItem = planItemOf(
      {
        date: "2026-12-05",
        node_id: "n-slot",
        kind: "single",
        occurrence_status: null,
        is_late: false,
        is_done: false,
        is_assumed: false,
        time: null,
        slot_plan_id: "slot-3",
      },
      {
        estimate_min: 90,
        time_overrides: null,
        repeat_rule: null,
        scheduled_on: "2026-12-01",
        scheduled_end: "2026-12-06",
        is_multi_day: null,
      },
    );
    assert.equal(untimedSlotItem.slotPlanId, "slot-3");
    assert.equal(untimedSlotItem.rangeOrigin, undefined);

    // 2. 多日乘車券（is_multi_day === 1）：不當作期間自由券，排時刻時不帶 scheduledEnd: null
    const multiDayItem = planItemOf(
      {
        date: "2026-12-02",
        node_id: "n-multi",
        kind: "single",
        occurrence_status: null,
        is_late: false,
        is_done: false,
        is_assumed: false,
        time: null,
      },
      {
        estimate_min: 60,
        time_overrides: null,
        repeat_rule: null,
        scheduled_on: "2026-12-01",
        scheduled_end: "2026-12-05",
        is_multi_day: 1,
      },
    );
    assert.equal(multiDayItem.rangeOrigin, undefined);
    assert.deepEqual(planTimeWrite(multiDayItem, "10:00"), {
      op: "setTime",
      id: "n-multi",
      time: "10:00",
    });

    // lateItemsOf 對誤點的多日乘車券同樣不設 rangeOrigin
    const lateMulti = lateItemsOf(
      [
        {
          id: "n-multi",
          bucket: "late",
          status: "todo",
          repeat_rule: null,
          occurrence: null,
          scheduled_on: "2026-12-01",
          scheduled_end: "2026-12-05",
          is_multi_day: 1,
          scheduled_time: null,
          estimate_min: 60,
          carried_from: null,
        },
      ],
      "2026-12-06",
    );
    assert.equal(lateMulti.items[0]?.rangeOrigin, undefined);

    // 3. 期間自由券（is_multi_day === null）：維持收斂為單日（scheduledEnd: null）
    const flexItem = planItemOf(
      {
        date: "2026-12-02",
        node_id: "n-flex",
        kind: "single",
        occurrence_status: null,
        is_late: false,
        is_done: false,
        is_assumed: false,
        time: null,
      },
      {
        estimate_min: 45,
        time_overrides: null,
        repeat_rule: null,
        scheduled_on: "2026-12-01",
        scheduled_end: "2026-12-05",
        is_multi_day: null,
      },
    );
    assert.deepEqual(flexItem.rangeOrigin, { start: "2026-12-01", end: "2026-12-05" });
    assert.deepEqual(planTimeWrite(flexItem, "10:00"), {
      op: "setTime",
      id: "n-flex",
      time: "10:00",
      scheduledOn: "2026-12-02",
      scheduledEnd: null,
    });
  });
});
