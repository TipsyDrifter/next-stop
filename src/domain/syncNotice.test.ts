import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SYNC_RESUME_COOLDOWN_MS,
  SYNC_STRIP_DELAY_MS,
  SYNC_STRIP_EXIT_MS,
  SYNC_STRIP_MIN_VISIBLE_MS,
  SYNC_STRIP_NO_CHANGE_SETTLE_MS,
  SYNC_STRIP_UPDATED_MS,
  computeFinishHoldMs,
  computeRemainingVisibleMs,
  describeSyncActivity,
  isResumeEligible,
  shouldShowActivityForTrigger,
  shouldShowSyncStripOnPage,
} from "./syncNotice.ts";

describe("syncNotice (β-1 ＋ v1.47 D-1.47-1 同步感知與防閃退規則)", () => {
  it("只對 boot 與 resume 觸發防重記微提示，日常 write 與 interval 靜默不打擾", () => {
    assert.equal(shouldShowActivityForTrigger("boot"), true);
    assert.equal(shouldShowActivityForTrigger("resume"), true);
    assert.equal(shouldShowActivityForTrigger("write"), false);
    assert.equal(shouldShowActivityForTrigger("interval"), false);
    assert.equal(shouldShowActivityForTrigger("manual"), false);
  });

  it("快速背景檢查門檻調升至 >= 500ms 且最短可視停留時間為 1500ms", () => {
    assert.ok(SYNC_STRIP_DELAY_MS >= 500);
    assert.equal(SYNC_STRIP_MIN_VISIBLE_MS, 1_500);
    assert.ok(SYNC_STRIP_EXIT_MS > 0);
  });

  it("已浮現微提示時強制補足至少 1500ms 總可視停留時間，杜絕閃退", () => {
    // 尚未浮現過（null）→ 0
    assert.equal(computeRemainingVisibleMs(null, 10_000), 0);
    // 剛亮出 150ms 就同步完（無新變更）→ 須再停 1350ms，合計 1500ms
    assert.equal(computeRemainingVisibleMs(1_000, 1_150), 1_350);
    assert.equal(computeFinishHoldMs(1_000, 1_150, 0), 1_350);
    // 已亮出 2200ms 才同步完（無新變更）→ 仍保留可讀的「已是最新紀錄」收尾拍
    assert.equal(computeRemainingVisibleMs(1_000, 3_200), 0);
    assert.equal(computeFinishHoldMs(1_000, 3_200, 0), SYNC_STRIP_NO_CHANGE_SETTLE_MS);
    // 有拉到遠端新紀錄 → 至少停留 SYNC_STRIP_UPDATED_MS（1600ms >= 1500ms）
    assert.equal(computeFinishHoldMs(1_000, 1_100, 3), SYNC_STRIP_UPDATED_MS);
    assert.equal(computeFinishHoldMs(1_000, 3_200, 3), SYNC_STRIP_UPDATED_MS);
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

    const upToDate = describeSyncActivity("updated", 0, false);
    assert.equal(upToDate?.tone, "updated");
    assert.equal(upToDate?.text, "已是最新紀錄");
  });
});
