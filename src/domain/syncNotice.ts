/**
 * syncNotice — 開機與切回前景「同步感知防重記」微提示的純領域規則（β-1）。
 *
 * 零 React／零 DOM／零 Tauri 依賴，符合《程式庫索引》§1 領域層純淨鐵律。
 *
 * 設計定案（2026-12-01 開工拍板）：
 *   1. 只在「開機首趟（boot）」與「切回前景（resume）」且同步進行超過 250ms 時浮現，
 *      一般日常編輯去抖（write）或每 60 秒背景輪詢（interval）絕不打擾。
 *   2. 超過 3000ms 仍未連上、或確定離線／連線失敗時，平滑切換為溫和的離線安心提示，
 *      讓使用者安心照常記錄而不必乾等猜測。
 *   3. 拉齊後若有新資料，短暫輕閃「已更新最新紀錄」後自動收起；無新變更則立即靜默收起。
 *   4. 僅於四大高頻記錄頁（今日頁、時刻表、售票口、旅客筆記）顯示，避免干擾設定與報表。
 */

export type SyncActivityTrigger = "boot" | "resume" | "manual" | "write" | "interval";

export type SyncActivityPhase = "idle" | "pending" | "syncing" | "slow_offline" | "updated";

export type SyncActivityShell = "desktop" | "mobile";

/** 超過此毫秒數仍未拉完，才浮現「正在同步最新紀錄…」微提示（避免快網閃一下造成視覺抖動） */
export const SYNC_STRIP_DELAY_MS = 250;

/** 超過此毫秒數仍未連上，轉為溫和的「暫時連不上雲端・離線安心記錄」提示 */
export const SYNC_STRIP_SLOW_MS = 3_000;

/** 拉到新紀錄後短暫顯示「已更新最新紀錄」的停留毫秒數 */
export const SYNC_STRIP_UPDATED_MS = 1_600;

/** 離線安心提示自動收起毫秒數（使用者亦可手動提前收起） */
export const SYNC_STRIP_OFFLINE_AUTO_HIDE_MS = 4_500;

/** 視窗切出去不滿 10 秒就切回，不重複浮出開機／切回同步感知提示 */
export const SYNC_RESUME_COOLDOWN_MS = 10_000;

/** 四大核心記錄頁（路線圖 β-1 指定：今日頁、時刻表、售票口、旅客筆記） */
const DESKTOP_STRIP_PAGES = new Set(["today", "timetable", "ticket", "notes"]);
const MOBILE_STRIP_TABS = new Set(["today", "timetable", "ticket", "notes"]);

/** 只有開機首趟與切回前景才啟動微提示條；日常 2s 去抖上傳與 60s 例行輪詢永遠靜默 */
export function shouldShowActivityForTrigger(trigger: SyncActivityTrigger): boolean {
  return trigger === "boot" || trigger === "resume";
}

/** 判斷從背景／別窗切回時，是否已離場夠久（或尚未完成過任何一趟）而值得顯示同步感知 */
export function isResumeEligible(lastCompletedAt: number, nowMs: number): boolean {
  if (lastCompletedAt <= 0) return true;
  return nowMs - lastCompletedAt >= SYNC_RESUME_COOLDOWN_MS;
}

/** 精準過濾只在四大核心記錄頁顯示，桌機與手機兩殼對等 */
export function shouldShowSyncStripOnPage(
  shell: SyncActivityShell,
  desktopPage: string,
  mobileTab: string,
): boolean {
  return shell === "mobile" ? MOBILE_STRIP_TABS.has(mobileTab) : DESKTOP_STRIP_PAGES.has(desktopPage);
}

/** 狀態對應文案（兩殼共用唯一來源，克制平實、無說教感） */
export function describeSyncActivity(
  phase: SyncActivityPhase,
  updatedObjects: number,
  isOffline: boolean,
): { text: string; tone: "syncing" | "offline" | "updated" } | null {
  switch (phase) {
    case "syncing":
      return {
        text: "正在同步最新紀錄…",
        tone: "syncing",
      };
    case "slow_offline":
      return {
        text: isOffline
          ? "目前離線——可先照常記錄，連上網後會自動同步"
          : "連線較慢——可先照常記錄，拉齊後會自動更新畫面",
        tone: "offline",
      };
    case "updated":
      return {
        text: updatedObjects > 0 ? "已更新最新紀錄" : "已是最新紀錄",
        tone: "updated",
      };
    default:
      return null;
  }
}
