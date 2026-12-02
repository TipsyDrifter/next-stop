/**
 * shellClassifier——四平台雙態版面殼層判準與跨殼頁籤同步純邏輯（專卷 α 第四梯）。
 *
 * 解決的真實邊界問題：
 *   - 舊判準 `(pointer: coarse) and (max-height: 767px)` 原本是為了讓橫向手機（短邊 390–440pt）留在手機殼，
 *     但卻誤傷了 **iPhone Duo 展開橫放（951×669pt）** 與 **iPad mini 橫放（1133×744pt）**，
 *     害兩者在攤開大螢幕時仍被鎖在單欄手機殼。
 *   - 將橫向觸控手機的短邊門檻精準收斂至 `559px`（一切直板手機橫向皆 ≤ 450pt；折疊展開 669pt 與 iPad mini 744pt 均 ≥ 600pt），
 *     即可在不影響任何橫向手機的前提下，讓 iPad 全系列與 iPhone Duo 展開自然進入手帳跨頁殼層。
 *   - 同步提供 `syncPageForShell()`，確保折疊開闔或拖動 iPad Split View 跨過 768px 切點時停留在同一頁。
 */

export type ShellKind = "desktop" | "mobile";
export type LayoutTier = "mobile" | "narrow" | "wide";

export const MOBILE_WIDTH_MAX = 767;
export const COARSE_PHONE_HEIGHT_MAX = 559;
export const NARROW_SPREAD_WIDTH_MAX = 1180;

/**
 * 與 `src/styles/mobile.css` 斷點逐字一致（改這裡必同步 mobile.css）。
 * - `(max-width: 767px)`：直向手機、iPad Slide Over（~320pt）、iPad 50/50 窄分割、iPhone Duo 展開直拿（669pt）。
 * - `(pointer: coarse) and (max-height: 559px)`：直板觸控手機橫向（短邊 375–440pt）；
 *   iPhone Duo 展開橫放（669pt）與 iPad mini 橫放（744pt）皆 > 559pt，自然展開跨頁殼層。
 */
export const MOBILE_MEDIA_QUERY = `(max-width: ${MOBILE_WIDTH_MAX}px), ((pointer: coarse) and (max-height: ${COARSE_PHONE_HEIGHT_MAX}px))`;

export interface ViewportProbe {
  width: number;
  height: number;
  coarsePointer: boolean;
}

/** 純函式：依當下視窗尺寸與觸控型態回傳版面層級（mobile / narrow 跨頁 / wide 雙欄書封） */
export function classifyLayout(v: ViewportProbe): LayoutTier {
  const isMobile =
    v.width <= MOBILE_WIDTH_MAX || (v.coarsePointer && v.height <= COARSE_PHONE_HEIGHT_MAX);
  if (isMobile) return "mobile";
  return v.width <= NARROW_SPREAD_WIDTH_MAX ? "narrow" : "wide";
}

export function classifyShell(v: ViewportProbe): ShellKind {
  return classifyLayout(v) === "mobile" ? "mobile" : "desktop";
}

/** 兩殼共有頁面鍵，供折疊開闔或 iPad Split View 切殼時維持同一頁不斷線 */
const SHARED_PAGE_KEYS = new Set([
  "today",
  "routemap",
  "notes",
  "timetable",
  "ticket",
  "depot",
  "waitroom",
  "ideal",
  "report",
]);

/** 切到桌機跨頁殼時，把手持端的當前分頁平滑映射成對應的桌機頁面鍵（不支援者回 null 保持原頁） */
export function desktopPageFromMobileTab(mobileTab: string): string | null {
  if (SHARED_PAGE_KEYS.has(mobileTab)) return mobileTab;
  return null;
}

/** 切回手機殼時，把桌機當前頁面平滑映射成對應的手持分頁鍵 */
export function mobileTabFromDesktopPage(page: string): string | null {
  if (SHARED_PAGE_KEYS.has(page)) return page;
  // 桌機日曆／行程頁收斂回手機時落至今日（內含「今日 / 行程」分段）
  if (page === "calendar") return "today";
  return null;
}
