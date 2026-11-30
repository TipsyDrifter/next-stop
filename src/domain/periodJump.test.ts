import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatDurationZh, parseDurationInput } from "./duration.ts";
import {
  buildWeekJumpRows,
  buildYearJumpGrid,
  startOfWeekKey,
  weekdayHeadersOf,
  yearPageStartOf,
} from "./periodJump.ts";

describe("formatDurationZh & parseDurationInput round-trip", () => {
  it("formats minutes into natural Traditional Chinese and parses back", () => {
    assert.equal(formatDurationZh(30), "30 分");
    assert.equal(formatDurationZh(60), "1 小時");
    assert.equal(formatDurationZh(90), "1 小時 30 分");
    assert.equal(parseDurationInput(formatDurationZh(30)), 30);
    assert.equal(parseDurationInput(formatDurationZh(60)), 60);
    assert.equal(parseDurationInput(formatDurationZh(90)), 90);
  });
});

describe("periodJump pure helpers", () => {
  it("builds week rows for 2026-11 (Monday start) and respects maxDate", () => {
    const rows = buildWeekJumpRows(2026, 11, 1, {
      selectedWeekStart: "2026-11-18",
      today: "2026-11-26",
      maxDate: "2026-11-26",
    });
    assert.equal(rows.length, 6); // 2026-11-01 is Sunday -> starts 2026-10-26, ends week of 2026-11-30
    assert.equal(rows[0].weekStartKey, "2026-10-26");
    assert.equal(rows[0].rangeLabel, "10/26–11/1");

    const selRow = rows.find((r) => r.isSelected);
    assert.ok(selRow);
    assert.equal(selRow.weekStartKey, "2026-11-16");

    const todayRow = rows.find((r) => r.hasToday);
    assert.ok(todayRow);
    assert.equal(todayRow.weekStartKey, "2026-11-23");
    assert.equal(todayRow.disabled, false);

    // Next week (2026-11-30) starts after maxDate 2026-11-26 -> disabled
    assert.equal(rows[5].weekStartKey, "2026-11-30");
    assert.equal(rows[5].disabled, true);
  });

  it("supports Sunday weekStart cleanly", () => {
    assert.deepEqual(weekdayHeadersOf(0), ["日", "一", "二", "三", "四", "五", "六"]);
    assert.equal(startOfWeekKey("2026-11-26", 0), "2026-11-22");
  });

  it("builds 12-year jump pages with maxYear bounds", () => {
    const start = yearPageStartOf(2026);
    assert.equal(start, 2020);
    const page = buildYearJumpGrid(start, { selectedYear: 2025, currentYear: 2026, maxYear: 2026 });
    assert.equal(page.cells.length, 12);
    assert.equal(page.cells.find((c) => c.year === 2025)?.isSelected, true);
    assert.equal(page.cells.find((c) => c.year === 2026)?.disabled, false);
    assert.equal(page.cells.find((c) => c.year === 2027)?.disabled, true);
  });
});
