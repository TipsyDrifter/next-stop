import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SYNC_RESUME_COOLDOWN_MS,
  describeSyncActivity,
  isResumeEligible,
  shouldShowActivityForTrigger,
  shouldShowSyncStripOnPage,
} from "./syncNotice.ts";

describe("syncNotice (β-1 開機與切回前景同步感知規則)", () => {
  it("只對 boot 與 resume 觸發防重記微提示，日常 write 與 interval 靜默不打擾", () => {
    assert.equal(shouldShowActivityForTrigger("boot"), true);
    assert.equal(shouldShowActivityForTrigger("resume"), true);
    assert.equal(shouldShowActivityForTrigger("write"), false);
    assert.equal(shouldShowActivityForTrigger("interval"), false);
    assert.equal(shouldShowActivityForTrigger("manual"), false);
  });

  it("短暫切出未滿 10 秒不重複打擾，首次或超過冷卻期才視為 resume", () => {
    assert.equal(isResumeEligible(0, 5_000), true);
    assert.equal(isResumeEligible(10_000, 10_000 + SYNC_RESUME_COOLDOWN_MS - 1), false);
    assert.equal(isResumeEligible(10_000, 10_000 + SYNC_RESUME_COOLDOWN_MS), true);
  });

  it("僅於今日頁、時刻表、售票口、旅客筆記四大核心頁顯示（雙端對等）", () => {
    for (const p of ["today", "timetable", "ticket", "notes"]) {
      assert.equal(shouldShowSyncStripOnPage("desktop", p, "more"), true);
      assert.equal(shouldShowSyncStripOnPage("mobile", "depot", p), true);
    }
    for (const p of ["calendar", "report", "depot", "waitroom", "ideal", "outline"]) {
      assert.equal(shouldShowSyncStripOnPage("desktop", p, "today"), false);
    }
    for (const t of ["more", "routes", "report", "depot", "waitroom", "ideal"]) {
      assert.equal(shouldShowSyncStripOnPage("mobile", "today", t), false);
    }
  });

  it("各階段文案與語意色分流正確，idle／pending 不渲染", () => {
    assert.equal(describeSyncActivity("idle", 0, false), null);
    assert.equal(describeSyncActivity("pending", 0, false), null);

    const syncing = describeSyncActivity("syncing", 0, false);
    assert.equal(syncing?.tone, "syncing");
    assert.match(syncing?.text ?? "", /正在同步最新紀錄/);

    const slow = describeSyncActivity("slow_offline", 0, false);
    assert.equal(slow?.tone, "offline");
    assert.match(slow?.text ?? "", /連線較慢/);

    const offline = describeSyncActivity("slow_offline", 0, true);
    assert.equal(offline?.tone, "offline");
    assert.match(offline?.text ?? "", /目前離線/);

    const updated = describeSyncActivity("updated", 2, false);
    assert.equal(updated?.tone, "updated");
    assert.equal(updated?.text, "已更新最新紀錄");
  });
});
