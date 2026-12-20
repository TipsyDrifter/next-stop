/**
 * 1A-3 / 1A-4（v1.47）純函式單元測試：
 * - `nextActionAfterLongRun`：超時確認頁選接續分類單步閉環（絕不再觸發 depart／arrive）
 * - `resolveClockInput` / `timePick`：凌晨跨日界線 02:00 → 03:00 最短合理距離與錶盤解除鎖死
 * - `clockCalendarDaysInRange` / `shiftClockToCalendarDay` / `clockDayChipLabel` / `calendarDay` 鎖定：跨日日期切換小膠囊
 *
 * 跑法：`node --test "src/domain/timetableClockInput.test.ts"`
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { MIN, nextActionAfterLongRun } from "./timetable.ts";
import {
  LIVE_START_MAX_PAST_DAYS,
  adjacentOtherDay,
  clockCalendarDaysInRange,
  clockDayChipLabel,
  liveStartLowerBound,
  longBlockAsk,
  pickSpanEndDay,
  pickSpanStartDay,
  resolveClockInput,
  shiftClockToCalendarDay,
  type ClockInputResult,
} from "./timetableClockInput.ts";
import { hourEnabled, minuteNearest, timeCellMs } from "./timePick.ts";

const at = (d: number, h: number, mi = 0): number => new Date(2026, 9, d, h, mi).getTime();
const expectMs = (r: ClockInputResult): number => {
  assert.ok("ms" in r, `預期解析成功，實際回傳：${JSON.stringify(r)}`);
  return r.ms;
};

describe("1A-3 · nextActionAfterLongRun：確認到站時刻選分類單步閉環", () => {
  test('choice === "cat" 時無論原入口為 depart / arrive / tile / null 一律回 null（不再重複彈窗或誤停新車）', () => {
    assert.equal(nextActionAfterLongRun("cat", "depart"), null);
    assert.equal(nextActionAfterLongRun("cat", "arrive"), null);
    assert.equal(nextActionAfterLongRun("cat", { tile: "cat-b" }), null);
    assert.equal(nextActionAfterLongRun("cat", null), null);
  });

  test('choice === "gap" 時 arrive 回 null（原班已到站），depart / tile 照常接續發新車', () => {
    assert.equal(nextActionAfterLongRun("gap", "arrive"), null);
    assert.equal(nextActionAfterLongRun("gap", "depart"), "depart");
    assert.deepEqual(nextActionAfterLongRun("gap", { tile: "cat-b" }), { tile: "cat-b" });
    assert.equal(nextActionAfterLongRun("gap", null), null);
  });

  test('choice === "keep" 時完整保留原接續動作', () => {
    assert.equal(nextActionAfterLongRun("keep", "depart"), "depart");
    assert.equal(nextActionAfterLongRun("keep", "arrive"), "arrive");
    assert.deepEqual(nextActionAfterLongRun("keep", { tile: "cat-b" }), { tile: "cat-b" });
    assert.equal(nextActionAfterLongRun("keep", null), null);
  });
});

describe("1A-4 · 凌晨跨日界線 02:00 → 03:00 最短距離解析與錶盤解除鎖死", () => {
  const DSH = 6;

  test("Day D 02:00 開始、跨過 06:00 後輸入 03:00，不論 baseDay 為 D-1 或誤落於 D，皆優先命中僅差 1 小時的 Day D 03:00（絕不暴增 25 小時）", () => {
    const lo = at(22, 2, 1); // 10/22 02:01（屬營業日 10/21）
    const hi = at(23, 5, 0); // 10/23 05:00（跨過 06:00 且涵蓋隔天 03:00）

    // 正常傳入起點營業日 refDay = 2026-10-21
    assert.equal(
      expectMs(resolveClockInput("03:00", { value: at(22, 8, 0), lo, hi, dayStartHour: DSH, baseDay: "2026-10-21" })),
      at(22, 3, 0),
    );
    // 即使 baseDay 省略或誤算為 2026-10-22（結束值所在營業日），禁止 k=0 早退，仍命中 10/22 03:00
    assert.equal(
      expectMs(resolveClockInput("03:00", { value: at(22, 8, 0), lo, hi, dayStartHour: DSH, baseDay: "2026-10-22" })),
      at(22, 3, 0),
    );
    assert.equal(
      expectMs(resolveClockInput("0300", { value: at(22, 8, 0), lo, hi, dayStartHour: DSH })),
      at(22, 3, 0),
    );
    // 即使一路忘記到傍晚 18:00 才點開，輸入 03:00 仍優先命中差 1 小時的 10/22 03:00
    assert.equal(
      expectMs(resolveClockInput("03:00", { value: at(22, 18, 0), lo, hi, dayStartHour: DSH, baseDay: "2026-10-21" })),
      at(22, 3, 0),
    );
  });

  test("TimeDial 在跨度 >12h（甚至已誤成 25h）時，不把 Day D 凌晨與白天鐘點反灰鎖死", () => {
    const lo = at(22, 2, 1);
    const hi = at(23, 3, 30);
    // 即使目前值已處於 25h 後的 10/23 03:00，傳入起點 refDay = 2026-10-21 後，錶盤所有合法小時皆可點擊回復
    const b25 = { value: at(23, 3, 0), lo, hi, dayStartHour: DSH, baseDay: "2026-10-21" };
    for (const h of [2, 3, 4, 5, 6, 10, 14, 18, 23, 0, 1]) {
      assert.equal(hourEnabled(h, b25), true, `${h} 點應該可選而不反灰鎖死`);
    }
    assert.equal(timeCellMs(4, 0, b25), at(22, 4, 0));
    assert.equal(timeCellMs(3, 0, b25), at(22, 3, 0));
    assert.equal(timeCellMs(10, 0, b25), at(22, 10, 0));

    // 同日曆日跨 06:00：02:00 開始、目前值 04:00、上限 22:00，點 20:00（同日 10/22）不受 12h 鎖死
    const sameCal = { value: at(22, 4, 0), lo, hi: at(22, 22, 0), dayStartHour: DSH, baseDay: "2026-10-21" };
    assert.equal(hourEnabled(20, sameCal), true);
    assert.equal(timeCellMs(20, 0, sameCal), at(22, 20, 0));
  });

  test("跨日日期切換小膠囊：列舉日曆日、切換保留牆鐘並夾界、calendarDay 鎖定解析與錶盤", () => {
    const lo = at(22, 2, 1);
    const hi = at(23, 5, 0);

    // 跨日才顯示 ≥2 顆膠囊；同日僅回 1 筆不顯示
    assert.deepEqual(clockCalendarDaysInRange(lo, hi), ["2026-10-22", "2026-10-23"]);
    assert.deepEqual(clockCalendarDaysInRange(at(22, 8, 0), at(22, 18, 0)), ["2026-10-22"]);
    assert.deepEqual(clockCalendarDaysInRange(0, hi), []);
    assert.equal(clockDayChipLabel("2026-10-22"), "10/22");

    // 切換歸屬日曆日：25h 的 10/23 03:00 一鍵切回 10/22 03:00；越界時自動夾在 [lo, hi]
    assert.equal(shiftClockToCalendarDay(at(23, 3, 0), "2026-10-22", lo, hi), at(22, 3, 0));
    assert.equal(shiftClockToCalendarDay(at(22, 3, 0), "2026-10-23", lo, hi), at(23, 3, 0));
    assert.equal(shiftClockToCalendarDay(at(23, 1, 0), "2026-10-22", lo, hi), lo); // 10/22 01:00 < lo ⇒ 夾到 02:01
    assert.equal(shiftClockToCalendarDay(at(22, 18, 0), "2026-10-23", lo, hi), hi); // 10/23 18:00 > hi ⇒ 夾到 05:00

    // 鎖定 calendarDay 後，打字與錶盤嚴格落於該日曆日
    const pinnedNext = { value: at(23, 3, 0), lo, hi, dayStartHour: DSH, baseDay: "2026-10-21", calendarDay: "2026-10-23" };
    assert.equal(expectMs(resolveClockInput("03:00", pinnedNext)), at(23, 3, 0));
    assert.equal(hourEnabled(4, pinnedNext), true);
    assert.equal(hourEnabled(8, pinnedNext), false); // 10/23 08:00 > hi
    assert.equal(minuteNearest(5, 30, pinnedNext), at(23, 5, 0));

    const pinnedFirst = { value: at(22, 3, 0), lo, hi, dayStartHour: DSH, baseDay: "2026-10-21", calendarDay: "2026-10-22" };
    assert.equal(expectMs(resolveClockInput("03:00", pinnedFirst)), at(22, 3, 0));
    assert.equal(hourEnabled(1, pinnedFirst), false); // 10/22 01:xx < lo
    assert.equal(hourEnabled(2, pinnedFirst), true);
    assert.equal(minuteNearest(2, 0, pinnedFirst), at(22, 2, 1));
    assert.equal(at(22, 3, 0) - at(22, 2, 0), 60 * MIN);
  });
});

describe("2B-2 · 補記／編輯時間塊開放起訖日期自由選擇（D-1.47-5）", () => {
  test("pickSpanStartDay：往前跨三日（週日 → 週五）保留牆鐘時分、end 不動，並觸發 12h+ 長塊二次確認", () => {
    const start = at(25, 9, 0); // 10/25（日）09:00
    const end = at(25, 21, 0); // 10/25（日）21:00
    const now = at(25, 21, 30);

    const res = pickSpanStartDay(start, end, "2026-10-23", 0, now); // 往前選 10/23（五）
    assert.equal(res.start, at(23, 9, 0));
    assert.equal(res.end, end);
    const ask = longBlockAsk(res.start, res.end);
    assert.ok(ask && ask.includes("60 小時") && ask.includes("10/25（日）"), `預期 60h 確認句，實得：${ask}`);
  });

  test("pickSpanStartDay：選到晚於 end 的合法日曆日時自動依原時長順推 end（且不超過 now）；同日則夾到 end − 1m", () => {
    const start = at(23, 14, 0); // 10/23 14:00
    const end = at(23, 16, 0); // 10/23 16:00（2h）
    const now = at(25, 15, 0); // 今天 10/25 15:00

    // 改発車到 10/24 ⇒ 順推 end 為 10/24 16:00
    const moved = pickSpanStartDay(start, end, "2026-10-24", 0, now);
    assert.equal(moved.start, at(24, 14, 0));
    assert.equal(moved.end, at(24, 16, 0));

    // 改発車到今天 10/25（14:00 + 2h = 16:00 > now 15:00）⇒ end 自動夾至 now 15:00，維持 start < end ≤ now
    const toToday = pickSpanStartDay(start, end, "2026-10-25", 0, now);
    assert.equal(toToday.start, at(25, 14, 0));
    assert.equal(toToday.end, now);

    // 原本跨日 10/23 18:00 ~ 10/24 10:00，把発車移到 10/24（同 end 日，但 18:00 > 10:00）⇒ start 夾至 10/24 09:59，end 不動
    const sameEndDay = pickSpanStartDay(at(23, 18, 0), at(24, 10, 0), "2026-10-24", 0, now);
    assert.equal(sameEndDay.start, at(24, 9, 59));
    assert.equal(sameEndDay.end, at(24, 10, 0));
  });

  test("pickSpanEndDay：往後跨三日（週五 → 週日）保留牆鐘時分，並夾在 [start + 1m, endHi]", () => {
    const start = at(23, 9, 0); // 10/23 09:00
    const end = at(23, 21, 0); // 10/23 21:00
    const now = at(25, 22, 0); // 10/25 22:00

    assert.equal(pickSpanEndDay(start, end, "2026-10-25", now), at(25, 21, 0));
    // 若 now 只有 18:00，選 10/25 保留 21:00 會超過 now ⇒ 夾到 18:00
    assert.equal(pickSpanEndDay(start, end, "2026-10-25", at(25, 18, 0)), at(25, 18, 0));
    // 若選回 start 同日且原 end 時分早於 start ⇒ 夾到 start + 1m
    assert.equal(pickSpanEndDay(at(23, 15, 0), at(24, 8, 0), "2026-10-23", now), at(23, 15, 1));
  });

  test("liveStartLowerBound：運行中開放往前 14 天，且若原塊更早不夾壞原出發時間", () => {
    const now = at(25, 12, 0);
    const startHi = now - MIN;
    const recentInit = at(25, 10, 0);
    const lo = liveStartLowerBound(recentInit, startHi);
    assert.equal(startHi - lo, LIVE_START_MAX_PAST_DAYS * 24 * 60 * MIN);

    // 忘關 20 天的舊塊仍涵蓋 initStart
    const oldInit = at(5, 8, 0);
    assert.equal(liveStartLowerBound(oldInit, startHi), oldInit);
  });

  test("adjacentOtherDay：相鄰跨午夜恰好 2 天時回傳另一天，避免與日期鈕重複顯示當前日", () => {
    assert.equal(adjacentOtherDay(["2026-10-22", "2026-10-23"], "2026-10-22"), "2026-10-23");
    assert.equal(adjacentOtherDay(["2026-10-22", "2026-10-23"], "2026-10-23"), "2026-10-22");
    assert.equal(adjacentOtherDay(["2026-10-22"], "2026-10-22"), null);
    assert.equal(adjacentOtherDay(["2026-10-21", "2026-10-22", "2026-10-23"], "2026-10-22"), null);
  });
});
