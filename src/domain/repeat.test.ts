/**
 * v1.41 第二梯 2A・定期券「後續班次預排座位表（D-1.41-1）」＆ 跨日／跳日「多場次（time_plans）」整合單元測試
 * 跑法：`node --test src/domain/repeat.test.ts`
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";

import {
  afterRule,
  fixedRule,
  projectUpcomingFixedRuns,
  withRunMoved,
  type OccurrenceSeed,
} from "./repeat.ts";

// 支援在 node --test 中直接載入無副檔名匯入的 MemoryNodeRepository（同時相容 tsc 嚴格型別檢查）
const modAny = nodeModule as unknown as {
  registerHooks?: (hooks: {
    resolve: (
      specifier: string,
      context: { parentURL?: string },
      nextResolve: (s: string, c: { parentURL?: string }) => unknown,
    ) => unknown;
  }) => void;
};

let fakeClockMs = Date.UTC(2026, 11, 1, 2, 0, 0);
const FAKE_DB = `
export function getDb() { throw new Error("Memory test does not touch SQLite"); }
export function uuid() { return crypto.randomUUID(); }
export function nowUtcIso() { globalThis.__fakeClockMs = (globalThis.__fakeClockMs ?? Date.now()) + 1000; return new Date(globalThis.__fakeClockMs).toISOString(); }
`;
const dataUrl = (src: string) => "data:text/javascript," + encodeURIComponent(src);
(globalThis as Record<string, unknown>).__fakeClockMs = fakeClockMs;

modAny.registerHooks?.({
  resolve(specifier, context, nextResolve) {
    const fromSrc = context.parentURL !== undefined && context.parentURL.includes("/src/");
    if (fromSrc) {
      if (specifier === "../lib/db") return { url: dataUrl(FAKE_DB), shortCircuit: true };
      if (specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) {
        try {
          return nextResolve(specifier + ".ts", context);
        } catch {
          return nextResolve(specifier + "/index.ts", context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

describe("D-1.41-1 · projectUpcomingFixedRuns 後續班次投影", () => {
  test("固定排程（每週一・四）：預設投影 5 班並標註 isCurrent、done、skipped", () => {
    const rule = fixedRule("weekly", "2026-12-01", { byweekday: [1, 4] }); // 12/03(四), 12/07(一), 12/10(四), 12/14(一), 12/17(四)
    const occs: OccurrenceSeed[] = [
      { due_on: "2026-12-10", status: "skipped", completed_at: null, updated_at: "2026-12-01T08:00:00.000Z" },
    ];
    const runs = projectUpcomingFixedRuns(rule, occs, "2026-12-01", 5);
    assert.deepEqual(runs, [
      { dueOn: "2026-12-03", status: "todo", isCurrent: true },
      { dueOn: "2026-12-07", status: "todo", isCurrent: false },
      { dueOn: "2026-12-10", status: "skipped", isCurrent: false },
      { dueOn: "2026-12-14", status: "todo", isCurrent: false },
      { dueOn: "2026-12-17", status: "todo", isCurrent: false },
    ]);
  });

  test("尊重 count 與 until 上限，並正確反映單班改期（moves）", () => {
    const base = { ...fixedRule("weekly", "2026-12-01", { byweekday: [1] }), count: 3 }; // 12/07, 12/14, 12/21
    const moved = withRunMoved(base, "2026-12-14", "2026-12-16");
    const occs: OccurrenceSeed[] = [
      { due_on: "2026-12-07", status: "done", completed_at: "2026-12-07T09:00:00.000Z", updated_at: "2026-12-07T09:00:00.000Z" },
      // 提前運休不消耗 count 名額，因此後面會順延補上 12/28
      { due_on: "2026-12-21", status: "skipped", completed_at: null, updated_at: "2026-12-08T09:00:00.000Z" },
    ];
    const runs = projectUpcomingFixedRuns(moved, occs, "2026-12-08", 5);
    assert.deepEqual(runs, [
      { dueOn: "2026-12-16", status: "todo", isCurrent: true },
      { dueOn: "2026-12-21", status: "skipped", isCurrent: false },
      { dueOn: "2026-12-28", status: "todo", isCurrent: false },
    ]);

    const boundedUntil = { ...fixedRule("daily", "2026-12-01"), until: "2026-12-03" };
    assert.deepEqual(
      projectUpcomingFixedRuns(boundedUntil, [], "2026-12-01", 5).map((r) => r.dueOn),
      ["2026-12-01", "2026-12-02", "2026-12-03"],
    );
  });

  test("完成後再算（mode === 'after'）：不硬算假日期，回傳空陣列", () => {
    const rule = afterRule(3, "2026-12-01");
    assert.deepEqual(projectUpcomingFixedRuns(rule, [], "2026-12-01", 5), []);
  });
});

describe("MemoryNodeRepository · 未來班次入座釋出、單班改期攜帶覆寫 ＆ 跳日多場次整合驗證", () => {
  test("邊界 1（提前運休釋出入座票）＆ 邊界 3（單班改期攜帶覆寫）", async () => {
    const { MemoryNodeRepository } = await import("../data/memoryRepository.ts");
    const repo = new MemoryNodeRepository();
    const today = "2026-12-01";

    const teiki = await repo.create({
      kind: "ticket",
      name: "每週日文課",
      parentId: null,
      scheduledOn: today,
      scheduledTime: "10:00",
      dayStartHour: 3,
    });
    await repo.setRepeatRule(teiki.id, fixedRule("weekly", today, { byweekday: [2, 5] }), today, 3); // 12/01(二), 12/04(五), 12/08(二)

    const guestA = await repo.create({
      kind: "ticket",
      name: "準備第 5 課單字",
      parentId: null,
    });
    const guestB = await repo.create({
      kind: "ticket",
      name: "複習助詞練習",
      parentId: null,
    });

    // 為未來班次 12/04 預排入座 guestA，隨後提前運休 12/04 → 自動釋出 seated_node_id
    await repo.seatTicketIntoSlot(teiki.id, "2026-12-04", guestA.id);
    assert.equal((await repo.getNode(guestA.id))?.scheduled_on, "2026-12-04");
    assert.equal(
      (await repo.listRunOverrides()).find((o) => o.node_id === teiki.id && o.due_on === "2026-12-04")?.seated_node_id,
      guestA.id,
    );

    await repo.skipOccurrence(teiki.id, true, today, 3, "2026-12-04");
    const afterSkipOvr = (await repo.listRunOverrides()).find((o) => o.node_id === teiki.id && o.due_on === "2026-12-04");
    assert.equal(afterSkipOvr?.seated_node_id ?? null, null);
    // 原車票保留在 12/04 恢復獨立車票身分
    assert.equal((await repo.getNode(guestA.id))?.scheduled_on, "2026-12-04");

    // 邊界 3：為未來班次 12/08 設定單班時刻、填空標題與 guestB 入座，改期至 12/09 時完整攜帶
    await repo.setRunTime(teiki.id, "2026-12-08", "14:30", 3);
    await repo.setRunCustomTitle(teiki.id, "2026-12-08", "會話發表");
    await repo.seatTicketIntoSlot(teiki.id, "2026-12-08", guestB.id);

    await repo.moveOccurrence(teiki.id, "2026-12-08", "2026-12-09", today, 3);
    const movedOvr = (await repo.listRunOverrides()).find((o) => o.node_id === teiki.id && o.due_on === "2026-12-09");
    assert.ok(movedOvr);
    assert.equal(movedOvr.hhmm, "14:30");
    assert.equal(movedOvr.custom_title, "會話發表");
    assert.equal(movedOvr.seated_node_id, guestB.id);
    assert.equal((await repo.getNode(guestB.id))?.scheduled_on, "2026-12-09");
  });

  test("回饋 4：跳日多場次打通 listToday、listCalendar、scheduleBounds 與中間空檔日不誤點（Last Session Rule）", async () => {
    const { MemoryNodeRepository } = await import("../data/memoryRepository.ts");
    const repo = new MemoryNodeRepository();

    const line = await repo.create({ kind: "line", name: "學業幹線", parentId: null });
    const route = await repo.create({ kind: "route", name: "畢業專題", parentId: line.id });
    const workshop = await repo.create({
      kind: "ticket",
      name: "期末專題三場次工作坊",
      parentId: route.id,
      scheduledOn: "2026-12-01",
      scheduledTime: "09:00",
      dayStartHour: 3,
    });

    repo.setTaskSlotsProvider(() => [
      { id: "slot-2", node_id: workshop.id, day: "2026-12-03", start_hm: "14:00", end_hm: "16:00" },
      { id: "slot-3", node_id: workshop.id, day: "2026-12-05", start_hm: "", end_hm: "" },
    ]);

    // 第 1 場（12/01）：主場次時刻 09:00
    const d1 = await repo.listToday("2026-12-01", 3);
    assert.equal(d1.find((r) => r.id === workshop.id)?.bucket, "today");
    assert.equal(d1.find((r) => r.id === workshop.id)?.scheduled_time, "09:00");

    // 中間空檔日（12/02）：後續尚有 12/03 與 12/05 場次，絕不掉進誤點區！
    const d2 = await repo.listToday("2026-12-02", 3);
    assert.equal(d2.find((r) => r.id === workshop.id), undefined);

    // 第 2 場（12/03）：準時出現在今日主清單，時刻採用第 2 場的 14:00
    const d3 = await repo.listToday("2026-12-03", 3);
    assert.equal(d3.find((r) => r.id === workshop.id)?.bucket, "today");
    assert.equal(d3.find((r) => r.id === workshop.id)?.scheduled_time, "14:00");

    // 第二個中間空檔日（12/04）：尚有 12/05 無時刻純日期場次，仍不誤點！
    const d4 = await repo.listToday("2026-12-04", 3);
    assert.equal(d4.find((r) => r.id === workshop.id), undefined);

    // 第 3 場（12/05 純日期無時刻場次）：出現在今日主清單，scheduled_time 為 null
    const d5 = await repo.listToday("2026-12-05", 3);
    assert.equal(d5.find((r) => r.id === workshop.id)?.bucket, "today");
    assert.equal(d5.find((r) => r.id === workshop.id)?.scheduled_time, null);

    // 最後一場結束隔天（12/06）仍未完成：進入誤點區，原定日對齊最後場次 12/05
    const d6 = await repo.listToday("2026-12-06", 3);
    assert.equal(d6.find((r) => r.id === workshop.id)?.bucket, "late");
    assert.equal(d6.find((r) => r.id === workshop.id)?.scheduled_on, "2026-12-05");

    // 行程表 listCalendar 與 scheduleBounds 投影全部 3 場
    const cal = await repo.listCalendar("2026-12-01", "2026-12-07", { todayDateKey: "2026-12-02", dayStartHour: 3 });
    const entries = cal.entries.filter((e) => e.node_id === workshop.id);
    assert.deepEqual(
      entries.map((e) => ({ date: e.date, time: e.time, slot: e.slot_plan_id ?? null, late: e.is_late })),
      [
        { date: "2026-12-01", time: "09:00", slot: null, late: false },
        { date: "2026-12-03", time: "14:00", slot: "slot-2", late: false },
        { date: "2026-12-05", time: null, slot: "slot-3", late: false },
      ],
    );
    const bounds = await repo.scheduleBounds();
    assert.equal(bounds.earliest, "2026-12-01");
    assert.equal(bounds.latest, "2026-12-05");
  });

  test("邊界 3 補強（P2 #9）：moveOccurrence 目標日已有存活覆寫時，空席承接入座、已佔席釋出原客票不殘留", async () => {
    const { MemoryNodeRepository } = await import("../data/memoryRepository.ts");
    const repo = new MemoryNodeRepository();
    const today = "2026-12-01";

    const teiki = await repo.create({
      kind: "ticket",
      name: "每週讀書會",
      parentId: null,
      scheduledOn: today,
      scheduledTime: "19:00",
      dayStartHour: 3,
    });
    await repo.setRepeatRule(teiki.id, fixedRule("weekly", today, { byweekday: [2, 5] }), today, 3); // 12/01, 12/04, 12/08, 12/11

    const guestC = await repo.create({ kind: "ticket", name: "導讀第 3 章", parentId: null });
    const guestD = await repo.create({ kind: "ticket", name: "導讀第 4 章", parentId: null });
    const guestE = await repo.create({ kind: "ticket", name: "補充講義", parentId: null });

    // 情境 A：目標日 12/05 已有存活時刻覆寫（無入座），原日 12/04 綁了 guestC → 搬移後 12/05 保留時刻並承接 guestC
    await repo.setRunTime(teiki.id, "2026-12-05", "20:30", 3);
    await repo.seatTicketIntoSlot(teiki.id, "2026-12-04", guestC.id);
    await repo.moveOccurrence(teiki.id, "2026-12-04", "2026-12-05", today, 3);

    const ovrsAfterA = await repo.listRunOverrides();
    const toOvrA = ovrsAfterA.find((o) => o.node_id === teiki.id && o.due_on === "2026-12-05");
    assert.equal(toOvrA?.hhmm, "20:30");
    assert.equal(toOvrA?.seated_node_id, guestC.id);
    assert.equal((await repo.getNode(guestC.id))?.scheduled_on, "2026-12-05");
    assert.equal(
      ovrsAfterA.find((o) => o.node_id === teiki.id && o.due_on === "2026-12-04"),
      undefined,
    );

    // 情境 B：目標日 12/09 已綁了另一張 guestD，原日 12/08 綁了 guestE → 搬移後 12/09 保留 guestD，guestE 乾淨釋出不殘留於 12/08
    await repo.seatTicketIntoSlot(teiki.id, "2026-12-09", guestD.id);
    await repo.seatTicketIntoSlot(teiki.id, "2026-12-08", guestE.id);
    await repo.moveOccurrence(teiki.id, "2026-12-08", "2026-12-09", today, 3);

    const ovrsAfterB = await repo.listRunOverrides();
    const toOvrB = ovrsAfterB.find((o) => o.node_id === teiki.id && o.due_on === "2026-12-09");
    assert.equal(toOvrB?.seated_node_id, guestD.id);
    assert.equal(
      ovrsAfterB.some((o) => o.seated_node_id === guestE.id),
      false,
    );
  });
});
