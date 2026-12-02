/**
 * 真實作業系統平台判定（四平台唯一來源：Windows／macOS／Android／iOS・iPadOS）。
 *
 * 與 `isMobileShell()`（排版殼層寬度）嚴格正交：
 * - `isMobileShell()` 決定 UI 版面寬窄（桌機拉窄可進手機排版、iPad 橫放可展開桌機跨頁）；
 * - 本模組決定「底層 Tauri Rust 編進了哪一組原生指令與系統橋接」（`#[cfg(desktop)]` vs `#[cfg(mobile)]`）。
 *
 * iPadOS 13+ 的 WKWebView／Safari 預設會回報類似 macOS 的 `Macintosh` User-Agent，
 * 因此以 `maxTouchPoints > 1` 區分 iPadOS 與真 macOS，避免 iPad 誤叫桌機專屬 Rust command。
 */

export type OsPlatform = "windows" | "macos" | "android" | "ios" | "other";

export interface PlatformEnv {
  userAgent: string;
  maxTouchPoints?: number;
}

/** 純函式（可單測）：依 UA 與觸控點數判別真實作業系統 */
export function detectPlatform(env: PlatformEnv): OsPlatform {
  const ua = env.userAgent || "";
  if (/Android/i.test(ua)) return "android";
  if (/iPhone|iPad|iPod/i.test(ua)) return "ios";
  // iPadOS 桌面模式 UA 含 Macintosh，但具備多點觸控（真 Mac 為 0）
  if (/Macintosh|Mac OS X/i.test(ua)) {
    if (typeof env.maxTouchPoints === "number" && env.maxTouchPoints > 1) return "ios";
    return "macos";
  }
  if (/Windows/i.test(ua)) return "windows";
  return "other";
}

function currentEnv(): PlatformEnv {
  if (typeof navigator === "undefined") return { userAgent: "", maxTouchPoints: 0 };
  return {
    userAgent: navigator.userAgent ?? "",
    maxTouchPoints: typeof navigator.maxTouchPoints === "number" ? navigator.maxTouchPoints : 0,
  };
}

export function currentPlatform(): OsPlatform {
  return detectPlatform(currentEnv());
}

/**
 * 視覺預覽覆寫平台：僅供瀏覽器 `?mock=1&platform=macos` 模擬器對照驗收使用，
 * 正式 Tauri 環境絕不覆寫真實 OS 判定（保護 Rust IPC 分流零失準）。
 */
export function uiPlatform(): OsPlatform {
  if (typeof window !== "undefined" && !("__TAURI_INTERNALS__" in window)) {
    try {
      const q = new URLSearchParams(window.location.search).get("platform");
      if (q === "macos" || q === "windows" || q === "ios" || q === "android") return q;
    } catch {
      /* ignore */
    }
  }
  return currentPlatform();
}

/** 視覺與鍵帽是否呈現 macOS 風格（真實 macOS 或瀏覽器 `?platform=macos` 預覽） */
export function isMacUi(): boolean {
  return uiPlatform() === "macos";
}

/** 視覺與互動是否呈現 iOS／iPadOS 風格（真實 iOS／iPadOS 或瀏覽器 `?platform=ios` 預覽） */
export function isIosUi(): boolean {
  return uiPlatform() === "ios";
}

/** 真實作業系統為 Android（對應 Kotlin `tt-notice`／SAF MIME 濾鏡） */
export function onAndroid(): boolean {
  return currentPlatform() === "android";
}

/** 真實作業系統為 iPhone 或 iPad（含 iPadOS 桌面 UA） */
export function onIOS(): boolean {
  return currentPlatform() === "ios";
}

/** 真實作業系統為行動端（Android 或 iOS／iPadOS，對應 Rust `#[cfg(mobile)]`） */
export function onMobileOS(): boolean {
  const p = currentPlatform();
  return p === "android" || p === "ios";
}

/** 真實作業系統為 macOS 桌機（排除 iPadOS 桌面 UA） */
export function onMacOS(): boolean {
  return currentPlatform() === "macos";
}

/** 真實作業系統為 Windows 桌機 */
export function onWindows(): boolean {
  return currentPlatform() === "windows";
}

/** 真實作業系統為桌機（Windows／macOS／Linux，對應 Rust `#[cfg(desktop)]`） */
export function onDesktopOS(): boolean {
  return !onMobileOS();
}
