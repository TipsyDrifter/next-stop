/**
 * syncNotice — 開機與切回前景「同步感知防重記」微提示的純領域規則（β-1 ＋ v1.47 D-1.47-1）。
 *
 * 零 React／零 DOM／零 Tauri 依賴，符合《程式庫索引》§1 領域層純淨鐵律。
 *
 * 設計定案（2026-12-01 開工拍板；2026-12-14 D-1.47-1 零跳動＋防閃退升級）：
 *   1. 只在「開機首趟（boot）」與「切回前景（resume）」且同步進行超過 500ms 時才浮現進行中微提示；
 *      數百毫秒內拉完且無遠端變更（pulledObjects === 0）的快速背景檢查完全靜默不閃現。
 *   2. 一旦微提示已經浮現（syncing／slow_offline／updated），強制保證總可視停留時間不少於 1500ms，
 *      再以 compositor-only 淡出卸載，絕不閃現不到 1 秒看不清字就瞬間消失。
 *   3. 超過 3000ms 仍未連上、或確定離線／連線失敗時，平滑切換為溫和的離線安心提示，
 *      讓使用者安心照常記錄而不必乾等猜測。
 *   4. 僅於四大高頻記錄頁（今日頁、時刻表、售票口、旅客筆記）顯示，且採零版面推擠浮層。
 */

export type SyncActivityTrigger = "boot" | "resume" | "manual" | "write" | "interval";

export type SyncActivityPhase = "idle" | "pending" | "syncing" | "slow_offline" | "updated";

export type SyncActivityShell = "desktop" | "mobile";

/** 超過此毫秒數仍未拉完，才浮現「正在同步最新紀錄…」微提示（避免快網無變更檢查閃現造成視覺抖動） */
export const SYNC_STRIP_DELAY_MS = 500;

/** 一旦微提示已經浮現，強制保證的最短總停留毫秒數（防閃退，讓使用者從容看清文字） */
export const SYNC_STRIP_MIN_VISIBLE_MS = 1_500;

/** 浮現過 syncing 後若本趟無遠端新變更，切為「已是最新紀錄」的最短收尾閱讀毫秒數 */
export const SYNC_STRIP_NO_CHANGE_SETTLE_MS = 900;

/** 平滑淡出卸載動畫毫秒數（對齊 CSS ns-strip-out） */
export const SYNC_STRIP_EXIT_MS = 220;

/** 超過此毫秒數仍未連上，轉為溫和的「暫時連不上雲端・離線安心記錄」提示 */
export const SYNC_STRIP_SLOW_MS = 3_000;

/** 拉到新紀錄後短暫顯示「已更新最新紀錄」的停留毫秒數 */
export const SYNC_STRIP_UPDATED_MS = 1_600;

/** 離線安心提示自動收起毫秒數（使用者亦可手動提前收起） */
export const SYNC_STRIP_OFFLINE_AUTO_HIDE_MS = 4_500;

/** 視窗切出去不滿 10 秒就切回，不重複浮出開機／切回同步感知提示 */
export const SYNC_RESUME_COOLDOWN_MS = 10_000;

/** 計算距離「最短總可視停留時間（預設 1500ms）」還需補停幾毫秒 */
export function computeRemainingVisibleMs(
  shownAtMs: number | null,
  nowMs: number,
  minVisibleMs: number = SYNC_STRIP_MIN_VISIBLE_MS,
): number {
  if (shownAtMs === null) return 0;
  const elapsed = Math.max(0, nowMs - shownAtMs);
  return Math.max(0, minVisibleMs - elapsed);
}

/**
 * 當微提示已顯示（或快速拉到遠端新紀錄而需顯示）且同步成功完成時，
 * 計算「updated」收尾階段應停留的毫秒數：
 *   - 永遠滿足「從首次浮現起算 ≥ SYNC_STRIP_MIN_VISIBLE_MS (1500ms)」；
 *   - 有拉到新紀錄時至少停留 SYNC_STRIP_UPDATED_MS (1600ms)；
 *   - 原本已亮出 syncing 但無遠端新紀錄時，切為「已是最新紀錄」並至少再停 SYNC_STRIP_NO_CHANGE_SETTLE_MS (900ms)。
 */
export function computeFinishHoldMs(
  shownAtMs: number | null,
  nowMs: number,
  pulledObjects: number,
): number {
  const remaining = computeRemainingVisibleMs(shownAtMs, nowMs, SYNC_STRIP_MIN_VISIBLE_MS);
  const floor = pulledObjects > 0 ? SYNC_STRIP_UPDATED_MS : SYNC_STRIP_NO_CHANGE_SETTLE_MS;
  return Math.max(remaining, floor);
}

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
