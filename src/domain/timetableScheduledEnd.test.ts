/**
 * 2B-1（v1.48 / D-1.47-5）純函式單元測試：
 * - 有排定時段之連結車票採「表定到站制」判唯讀誤點（`blockRunMarker`）
 * - 防忘記停車提醒（`reminderOf` / `reminderToKeep` / `buildNoticeState`）與 `pending` 待確認攔截（`isLongRun` / `pendingDeadlineMs` / `longRunDefaultEnd`）獨立取 `max(scheduledEndMs, start + estimateMin)`
 * - 單班手動覆寫 `estimate_min` 優先、定期券 `node_time_overrides`、多場次 `time_plans`、跨日界線微提早、跨日離群值保護
 *
 * 跑法：`node --test "src/domain/timetableScheduledEnd.test.ts"`
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import {
  MIN,
  blockRunMarker,
  isLongRun,
  isoOf,
  longRunDefaultEnd,
  pendingDeadlineMs,
  thresholdOf,
  toSpan,
  type Span,
  type TimeBlockRow,
  type TimeCategoryRow,
} from "./timetable.ts";
import type { LinkInfo } from "./timetableLink.ts";
import { blockScheduledEndMs, resolveBlockSchedule } from "./timetableScheduledEnd.ts";
import { buildNoticeState, reminderOf, reminderToKeep } from "./timetableNotice.ts";

const DSH = 6;
/** 2026-12-14（週一）為 dayOffset = 0 */
const T = (h: number, m = 0, dayOffset = 0): number => new Date(2026, 11, 14 + dayOffset, h, m).getTime();

const CAT: TimeCategoryRow = {
  id: "cat-work",
  parent_id: "g-duty",
  name: "學習",
  glyph: "讀",
  color_idx: 1,
  position: 0,
  default_min: 180,
  archived_at: null,
  account_id: null,
  device_id: null,
  created_at: "2026-12-01T00:00:00.000Z",
  updated_at: "2026-12-01T00:00:00.000Z",
  synced_at: null,
  deleted_at: null,
};

const mkBlock = (
  startMs: number,
  endMs: number | null,
  over: Partial<TimeBlockRow> = {},
): TimeBlockRow => ({
  id: "blk-1",
  category_id: CAT.id,
  started_at: isoOf(startMs),
  ended_at: endMs === null ? null : isoOf(endMs),
  estimate_min: null,
  node_id: "node-1",
  route_id: null,
  long_run_ack: 0,
  note: null,
  account_id: null,
  device_id: null,
  created_at: isoOf(startMs),
  updated_at: isoOf(startMs),
  synced_at: null,
  deleted_at: null,
  ...over,
});

const mkInfo = (over: Partial<LinkInfo> = {}): LinkInfo => ({
  id: "node-1",
  kind: "ticket",
  kindLabel: "車票",
  name: "演算法作業",
  routeId: "route-1",
  estimateMin: 120,
  code: null,
  deleted: false,
  missing: false,
  scheduledOn: "2026-12-14",
  scheduledEnd: null,
  isMultiDay: false,
  scheduledTime: "19:00",
  timeOverrides: null,
  repeatRule: null,
  ...over,
});

const GLOBAL_MAX = 840; // 14h

describe("2B-1 · 表定到站制誤點基準 × 防忘記停車提醒／待確認獨立順延（D-1.47-5）", () => {
  test("提早發車（表定 19:00~21:00 / 2h，18:00 發車）：20:30 不誤點不提醒；22:00 算誤點 +1h（非 +2h）", () => {
    const links = { "node-1": mkInfo() };
    const blkRun = mkBlock(T(18, 0), null);
    const sched = resolveBlockSchedule(blkRun, links, DSH);
    assert.ok(sched);
    assert.equal(sched.scheduledStartMs, T(19, 0));
    assert.equal(sched.scheduledEndMs, T(21, 0));
    assert.equal(sched.durationMin, 120);

    const spanRun: Span = toSpan(blkRun);
    const th = thresholdOf(null, CAT, GLOBAL_MAX, sched.durationMin);
    assert.equal(th?.source, "task");

    // 20:30（已跑 2.5h > 2h，但未過表定 21:00）：不標誤點、不進 pending
    assert.deepEqual(
      blockRunMarker(spanRun, false, null, CAT, GLOBAL_MAX, sched.durationMin, T(20, 30), sched.scheduledEndMs),
      { kind: "none" },
    );
    assert.equal(isLongRun(spanRun, sched.durationMin, T(20, 30), sched.scheduledEndMs), false);
    assert.equal(pendingDeadlineMs(spanRun.start, th, sched.scheduledEndMs), T(21, 0));

    // 18:10 時排系統提醒：fireAt 應為 max(21:00, 20:00) = 21:00，標題為實際累計 3h
    const rem = reminderOf(blkRun, th, "學習・演算法作業", true, T(18, 10), sched.scheduledEndMs);
    assert.ok(rem);
    assert.equal(rem.fireAt, T(21, 0));
    assert.ok(rem.title.includes("3h"), `預期標題含 3h，實得：${rem.title}`);

    // 22:00（超過表定 21:00 一小時）：誤點 +1h 且 pending: true；LongRunPanel 建議切點為 21:00
    assert.deepEqual(
      blockRunMarker(spanRun, false, null, CAT, GLOBAL_MAX, sched.durationMin, T(22, 0), sched.scheduledEndMs),
      { kind: "late", overMs: 60 * MIN, pending: true },
    );
    assert.equal(isLongRun(spanRun, sched.durationMin, T(22, 0), sched.scheduledEndMs), true);
    assert.equal(longRunDefaultEnd(spanRun, sched.durationMin, T(22, 0), sched.scheduledEndMs), T(21, 0));

    // 已結束：18:00~20:30 不誤點；18:00~22:00 唯讀誤點 +1h（pending: false，不踢出統計）
    const spanEarlyDone = toSpan(mkBlock(T(18, 0), T(20, 30)));
    assert.deepEqual(
      blockRunMarker(spanEarlyDone, true, null, CAT, GLOBAL_MAX, sched.durationMin, T(22, 0), sched.scheduledEndMs),
      { kind: "none" },
    );
    const spanLateDone = toSpan(mkBlock(T(18, 0), T(22, 0)));
    assert.deepEqual(
      blockRunMarker(spanLateDone, true, null, CAT, GLOBAL_MAX, sched.durationMin, T(22, 30), sched.scheduledEndMs),
      { kind: "late", overMs: 60 * MIN, pending: false },
    );
  });

  test("延遲發車（表定 19:00~21:00 / 2h，20:00 發車）：21:00 前收工準點；21:30 唯讀誤點 +30m 但 pending:false、提醒順延至 22:00", () => {
    const links = { "node-1": mkInfo() };
    const blkRun = mkBlock(T(20, 0), null);
    const sched = resolveBlockSchedule(blkRun, links, DSH)!;
    const spanRun = toSpan(blkRun);
    const th = thresholdOf(null, CAT, GLOBAL_MAX, sched.durationMin);

    // 20:45：未過 21:00 ⇒ none
    assert.deepEqual(
      blockRunMarker(spanRun, false, null, CAT, GLOBAL_MAX, sched.durationMin, T(20, 45), sched.scheduledEndMs),
      { kind: "none" },
    );

    // 21:30：過了表定 21:00（唯讀誤點 +30m），但未做滿 2h（22:00）⇒ pending 必為 false，不彈窗不提醒
    assert.deepEqual(
      blockRunMarker(spanRun, false, null, CAT, GLOBAL_MAX, sched.durationMin, T(21, 30), sched.scheduledEndMs),
      { kind: "late", overMs: 30 * MIN, pending: false },
    );
    assert.equal(isLongRun(spanRun, sched.durationMin, T(21, 30), sched.scheduledEndMs), false);
    assert.equal(pendingDeadlineMs(spanRun.start, th, sched.scheduledEndMs), T(22, 0));

    // 提醒排在 max(21:00, 20:00 + 2h) = 22:00
    const rem = reminderOf(blkRun, th, "學習・演算法作業", true, T(21, 30), sched.scheduledEndMs);
    assert.ok(rem);
    assert.equal(rem.fireAt, T(22, 0));
    assert.ok(rem.title.includes("2h"), `預期標題含 2h，實得：${rem.title}`);

    // 22:05（做滿 2h 並超過 5m）：overMs 仍按表定 21:00 算（+1h05m），且 pending 轉 true；預設切點取 max(21:00, 22:00) = 22:00
    assert.deepEqual(
      blockRunMarker(spanRun, false, null, CAT, GLOBAL_MAX, sched.durationMin, T(22, 5), sched.scheduledEndMs),
      { kind: "late", overMs: 65 * MIN, pending: true },
    );
    assert.equal(isLongRun(spanRun, sched.durationMin, T(22, 5), sched.scheduledEndMs), true);
    assert.equal(longRunDefaultEnd(spanRun, sched.durationMin, T(22, 5), sched.scheduledEndMs), T(22, 0));

    // 已結束：20:00~21:00 追回進度準點；20:00~21:30 誤點 +30m；20:00~22:00 誤點 +1h（皆 pending: false）
    assert.deepEqual(
      blockRunMarker(toSpan(mkBlock(T(20, 0), T(21, 0))), true, null, CAT, GLOBAL_MAX, sched.durationMin, T(22, 0), sched.scheduledEndMs),
      { kind: "none" },
    );
    assert.deepEqual(
      blockRunMarker(toSpan(mkBlock(T(20, 0), T(21, 30))), true, null, CAT, GLOBAL_MAX, sched.durationMin, T(22, 0), sched.scheduledEndMs),
      { kind: "late", overMs: 30 * MIN, pending: false },
    );
    assert.deepEqual(
      blockRunMarker(toSpan(mkBlock(T(20, 0), T(22, 0))), true, null, CAT, GLOBAL_MAX, sched.durationMin, T(22, 30), sched.scheduledEndMs),
      { kind: "late", overMs: 60 * MIN, pending: false },
    );
  });

  test("過表定結束才發車（表定 19:00~21:00 / 2h，21:30 發車）：21:40 安靜唯讀誤點 +40m（pending: false），23:30 後才觸發 pending 與提醒", () => {
    const links = { "node-1": mkInfo() };
    const blkRun = mkBlock(T(21, 30), null);
    const sched = resolveBlockSchedule(blkRun, links, DSH)!;
    const spanRun = toSpan(blkRun);
    const th = thresholdOf(null, CAT, GLOBAL_MAX, sched.durationMin);

    assert.deepEqual(
      blockRunMarker(spanRun, false, null, CAT, GLOBAL_MAX, sched.durationMin, T(21, 40), sched.scheduledEndMs),
      { kind: "late", overMs: 40 * MIN, pending: false },
    );
    assert.equal(isLongRun(spanRun, sched.durationMin, T(21, 40), sched.scheduledEndMs), false);

    const rem = reminderToKeep(blkRun, th, "學習・演算法作業", true, T(21, 40), null, sched.scheduledEndMs);
    assert.ok(rem);
    assert.equal(rem.fireAt, T(23, 30));

    assert.deepEqual(
      blockRunMarker(spanRun, false, null, CAT, GLOBAL_MAX, sched.durationMin, T(23, 35), sched.scheduledEndMs),
      { kind: "late", overMs: 155 * MIN, pending: true },
    );
    assert.equal(longRunDefaultEnd(spanRun, sched.durationMin, T(23, 35), sched.scheduledEndMs), T(23, 30));
  });

  test("單班手動覆寫 estimate_min 優先於表定時段", () => {
    const links = { "node-1": mkInfo() };
    const blkOwnEst = mkBlock(T(18, 0), null, { estimate_min: 60 });
    assert.equal(resolveBlockSchedule(blkOwnEst, links, DSH), null);
    // 18:00 開始、手動預估 60m ⇒ 19:15 即為誤點 +15m 且 pending: true（不受表定 21:00 影響）
    assert.deepEqual(
      blockRunMarker(toSpan(blkOwnEst), false, 60, CAT, GLOBAL_MAX, 120, T(19, 15), T(21, 0)),
      { kind: "late", overMs: 15 * MIN, pending: true },
    );
  });

  test("防跨日離群值保護：三天前舊車票或隔天早上跑前晚舊票退回純看 taskEstimateMin（絕不算 +73h）", () => {
    const links = { "node-1": mkInfo({ scheduledOn: "2026-12-14", scheduledTime: "19:00", estimateMin: 120 }) };

    // 三天後（12/17 10:00）才連同一張舊車票跑計時 ⇒ 退回 null
    const threeDaysLater = mkBlock(T(10, 0, 3), null);
    assert.equal(resolveBlockSchedule(threeDaysLater, links, DSH), null);

    // 隔天早上（12/15 09:00）才跑前晚 19:00~21:00 舊票 ⇒ 已超相鄰日 6h 寬限，退回 null
    const nextMorning = mkBlock(T(9, 0, 1), null);
    assert.equal(resolveBlockSchedule(nextMorning, links, DSH), null);

    // 跨日界線微提早（日界線 06:00，12/15 排定 06:15~08:15，12/15 05:45 提早發車屬 12/14 營業日尾）⇒ 應精準配中
    const earlyMorningLinks = { "node-1": mkInfo({ scheduledOn: "2026-12-15", scheduledTime: "06:15", estimateMin: 120 }) };
    const crossBoundary = mkBlock(T(5, 45, 1), null);
    const matched = resolveBlockSchedule(crossBoundary, earlyMorningLinks, DSH);
    assert.ok(matched);
    assert.equal(matched.scheduledStartMs, T(6, 15, 1));
    assert.equal(matched.scheduledEndMs, T(8, 15, 1));
  });

  test("定期券當日覆寫時刻（node_time_overrides）與同日多場次（time_plans）自動精準配對", () => {
    // 定期券平時 19:00，12/14 單班改 20:00，12/15 單班取消時刻 null
    const repeatLinks = {
      "node-1": mkInfo({
        scheduledOn: "2026-12-01",
        scheduledTime: "19:00",
        repeatRule: "daily",
        timeOverrides: JSON.stringify({ "2026-12-14": "20:00", "2026-12-15": null }),
      }),
    };
    const m14 = resolveBlockSchedule(mkBlock(T(19, 30, 0), null), repeatLinks, DSH);
    assert.ok(m14);
    assert.equal(m14.scheduledStartMs, T(20, 0, 0));
    assert.equal(m14.scheduledEndMs, T(22, 0, 0));

    // 12/15 該班被覆寫為 null ⇒ 12/15 中午不套用時刻表（也不誤抓前一天 20:00~22:00）
    assert.equal(blockScheduledEndMs(mkBlock(T(12, 0, 1), null), repeatLinks, DSH), null);

    // 多場次 time_plans：同日有 09:00~10:30 與 19:00~21:00，依開始時刻自動選最近場次
    const multiLinks = {
      "node-1": mkInfo({
        scheduledOn: "2026-12-14",
        scheduledTime: "09:00",
        estimateMin: 90,
        planSlots: [{ day: "2026-12-14", startHm: "19:00", endHm: "21:00" }],
      }),
    };
    const morning = resolveBlockSchedule(mkBlock(T(8, 50), null), multiLinks, DSH)!;
    assert.equal(morning.scheduledEndMs, T(10, 30));
    assert.equal(morning.durationMin, 90);

    const evening = resolveBlockSchedule(mkBlock(T(18, 40), null), multiLinks, DSH)!;
    assert.equal(evening.scheduledEndMs, T(21, 0));
    assert.equal(evening.durationMin, 120);
  });

  test("Android 通知狀態 buildNoticeState：提早發車時 thresholdMin 自動對齊表定結束時刻", () => {
    const blkEarly = mkBlock(T(18, 0), null);
    const stEarly = buildNoticeState({
      enabled: true,
      tilesEnabled: true,
      longRunEnabled: true,
      running: blkEarly,
      catById: { [CAT.id]: CAT },
      categories: [CAT],
      recentIds: [],
      pins: [],
      globalMaxMin: GLOBAL_MAX,
      linkLabel: "演算法作業",
      taskEstimateMin: 120,
      scheduledEndMs: T(21, 0),
    });
    assert.equal(stEarly.running?.thresholdMin, 180);

    const blkLate = mkBlock(T(20, 0), null);
    const stLate = buildNoticeState({
      enabled: true,
      tilesEnabled: true,
      longRunEnabled: true,
      running: blkLate,
      catById: { [CAT.id]: CAT },
      categories: [CAT],
      recentIds: [],
      pins: [],
      globalMaxMin: GLOBAL_MAX,
      linkLabel: "演算法作業",
      taskEstimateMin: 120,
      scheduledEndMs: T(21, 0),
    });
    assert.equal(stLate.running?.thresholdMin, 120);
  });

  test("定期券蓋済推進 scheduledOn 後仍保留當日與過往表定結束時刻，且非排定星期不誤套表定時刻", () => {
    // 1) 每天 19:00~21:00（起算 12/01），12/14 當日蓋済後 scheduledOn 已推進到 12/15：
    //    12/14 18:00~20:30（2.5h）仍應配對 12/14 21:00 表定結束（準點不誤跳 +30m）
    const dailyRule = JSON.stringify({ v: 1, mode: "fixed", freq: "daily", start: "2026-12-01" });
    const stampedDailyLinks = {
      "node-1": mkInfo({
        scheduledOn: "2026-12-15", // 已推進至明天
        scheduledTime: "19:00",
        estimateMin: 120,
        repeatRule: dailyRule,
      }),
    };
    const dailyMatch = resolveBlockSchedule(mkBlock(T(18, 0), T(20, 30)), stampedDailyLinks, DSH);
    assert.ok(dailyMatch, "蓋済推進 scheduledOn 後當日塊仍應配對表定場次");
    assert.equal(dailyMatch.dayKey, "2026-12-14");
    assert.equal(dailyMatch.scheduledEndMs, T(21, 0));
    const dailyMarker = blockRunMarker(
      { id: "b-daily", categoryId: CAT.id, start: T(18, 0), end: T(20, 30), ack: false },
      true,
      null,
      CAT,
      GLOBAL_MAX,
      120,
      T(20, 30),
      dailyMatch.scheduledEndMs,
    );
    assert.deepEqual(dailyMarker, { kind: "none" });

    // 2) 每週二・五（byweekday: [2, 5]）19:00~21:00：2026-12-14 是週一（非排定日），21:00~21:30 跑 30m 不應被套上週一 21:00 表定結束！
    const tueFriRule = JSON.stringify({ v: 1, mode: "fixed", freq: "weekly", byweekday: [2, 5], start: "2026-12-01" });
    const tueFriLinks = {
      "node-1": mkInfo({
        scheduledOn: "2026-12-15", // 下一班週二
        scheduledTime: "19:00",
        estimateMin: 120,
        repeatRule: tueFriRule,
      }),
    };
    const offDayMatch = resolveBlockSchedule(mkBlock(T(21, 0), T(21, 30)), tueFriLinks, DSH);
    assert.equal(offDayMatch, null);
  });
});
