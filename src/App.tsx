/**
 * App 殼——丙式主視圖的組裝層：天空氛圍層 ＋ 書封側欄 ＋ 路線大綱（主欄）＋ 詳情側板 ＋ 覆蓋層。
 * 對應 UI Flow 2.0 家族；今日視圖（1.0）／收件匣／日曆為 M3。
 *
 * M3 ③ 頁面殼（WP0）：`uiStore.page` 決定主欄渲染哪一頁——today＝<TodayView/>、routemap＝<Outline/>、
 *   calendar＝<CalendarView/>（⑤ 通車；WP1 先掛占位殼）。啟動落點＝today（決策 #12 首頁＝今日視圖）。
 *   切頁入口三處：gnav（Sidebar）、Ctrl+1／2／3（useGlobalHotkeys）、側欄「我的路線」點路線
 *   （＝切 routemap 並開該路線）。星空檔位沿 `density={today ? "full" : "reduced"}`——日曆頁走 reduced，零改動。
 *   全域三件（gnav／搜尋／設定）與側板、覆蓋層每頁常駐（Q7），故都留在 page 判斷之外。
 *
 * M3 ② 主題換裝收口：
 *   - <SkyLayer density="reduced" />＝路線圖頁的星空檔位（減量慢頻、無流星無列車；規格 §2 密度階梯）。
 *     今日頁換 density="full"＝全量星點；會經過的東西在今日頁自己掛的 MoodStage（⑪）。
 *     天空是 position:fixed; z-index:0 的底層，掛在根 div 的第一個子節點；根 div 的 bg-paper 只是
 *     天空沒鋪上去時的保險底。書封／主欄／側板的 z-index ≥ 1 由 techo.css 負責（.cover 3／.page 1／.panel 2）。
 *   - ensureStampDefs()＝朱肉 filter（#inkbleed／#inkbleed-fine）的 SVG defs 掛進 document。
 *     函式冪等；DetailPanel 靜態 import 時已會掛一次，這裡顯式再呼叫一次，讓「大綱済章吃得到朱肉」
 *     不依賴側板是否曾經掛載過（大綱與側板的生命週期互不相干）。
 *   - 樣式檔的 import 集中在 src/index.css（注入順序見該檔檔頭）。
 *
 * M3 ⑥ 備份三件套（WP2）：
 *   - 啟動鉤子＝`loadSettings()` 之後才 `backupStore.boot()`（boot 要讀 settings 表，順序不能反；
 *     boot 自己有 inflight 去重，StrictMode 雙掛載只跑一趟）。
 *   - 連敗 ≥3 的啟動橫幅＝`<BackupBanner/>`，沿用下面 `⚠ {error}` 那一列的位置與語彙，
 *     多的只有「開啟設定」（直接落在備份籤）與可關閉的 ×（關掉只影響這次開啟，不寫 settings）。
 *     同一顆元件還扛 `needsRestart`（還原在「連線已關」之後失敗）的常駐橫幅——那一條不給關。
 *
 * M3 ⑦ 快捷鍵指引頁（WP2）：
 *   - `<HotkeyGuide/>`＝「?」情境卡（D-⑦-1 甲），掛在覆蓋層區 SettingsPanel 旁；讀 uiStore.hotkeyGuideOpen，
 *     開關由 useGlobalHotkeys（`?` 導航模式／`Ctrl+/` IME 備援）走 store 的 toggle。
 *     與設定、快速跳轉互斥（都是 DialogShell，兩層同開會互搶 window 層的 Esc）——互斥寫在 uiStore 的 setter，
 *     不靠這裡的掛載順序。當日清單／推遲小卡／月年跳轉三個本地 state 的浮層各自把 `?` 擋在自己的 onKeyDown。
 *
 * v1.1.5 同步告警＋復原碼（WP-C；契約 §6.1／§6.3）：
 *   - `<SyncBanner shell="desktop"/>` 掛在 `<BackupBanner/>` 正下方——同一個位置、同一套語彙（主欄頂一行＋兩顆鈕）；
 *     手機那一份掛在 MobileShell 頂帶之後。沒加入同步 ⇒ `uiStore.syncBanner` 恆 null ⇒ 零節點（桌機零改變）。
 *   - `<RecoveryCodeDialog/>` 兩殼共用一份、掛在覆蓋層區：它只讀 `syncStore.recoveryDisplay`，位置無關；
 *     排在 ConfirmDialog 之前，萬一兩者同開，確認窗仍在最上層。
 *
 * v1.1.1 ⑧ 同步地基（整合席接線）：
 *   - `loadSettings()` 之後 `useSyncStore.getState().boot(shell)`，effect cleanup `stop()`（契約 §9.4）。
 *     排在 loadSettings 之後的理由與備份同源——同步的節奏與 pull 後的 `loadSettings()` 回讀都預設
 *     settings 已經在 store 裡；同一條 promise 鏈接著走，不靠時序碰運氣。
 *   - 備份 boot 改成不接進這條鏈（`void`）：備份是桌機限定、同步兩殼都要，串在一起的話手機端
 *     會被 `if (mobile) return` 提早斷鏈、同步永遠 boot 不起來。
 *   - 同步總開關預設關（`sync_meta.enabled` 無列＝'0'）⇒ boot 只問一次 `sync_status()`（順手寫
 *     device_id／schema_gate 兩列，值沒變就不寫）就停手，桌機既有行為零改變（鐵則 1）。
 *
 * 並行地基（契約 2026-09-29 §6.2 C-7；增補 2026-10-05 增補二）：
 *   - 主欄的頁改查 `PAGE_VIEWS[page]`（ui/shell/pageViews.tsx；核心三頁靜態 import、三線取各線 mount 檔）。
 *     `?? Outline` 保留地基之前三元式的落底（對任何非 today／calendar 的值都畫路線圖）。
 *   - 三條功能線的桌機全域浮層：`lineOverlays("desktop")` 依三線固定順序掛在桌機覆蓋層區的最後；
 *     只有通車且有填的線才掛——三線都沒登記時是空陣列，零 DOM 節點。
 */
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useNodeStore } from "./store/nodeStore";
import { useUiStore } from "./store/uiStore";
import { useBackupStore, BACKUP_FAIL_BANNER_STREAK } from "./store/backupStore";
import { useSyncStore } from "./store/syncStore";
import { useCloudAccountStore } from "./store/cloudAccountStore";
import { useDepotStore } from "./store/depotStore";
import { startStarterSeed } from "./store/starterSeed";
import { StampNotifier } from "./ui/depot/StampNotifier";
import { DEV_FLAGS, MOCK_MODE } from "./data";
import { dbUsable } from "./lib/db";
import { isIosUi, onDesktopOS, uiPlatform } from "./lib/platform";
import type { PageId } from "./ui/shell/pages";
import type { MobileTabKey } from "./ui/mobile/tabs";
import { desktopPageFromMobileTab, mobileTabFromDesktopPage } from "./ui/mobile/shellClassifier";
import { useGlobalHotkeys } from "./ui/shell/useGlobalHotkeys";
import { SkyLayer, MoodStage } from "./ui/ambience";
import { ensureStampDefs } from "./ui/stamps";
import { Sidebar } from "./ui/sidebar/Sidebar";
import { TitleBar } from "./ui/shell/TitleBar";
import { RouteDialog } from "./ui/sidebar/RouteDialog";
import { Outline } from "./ui/outline/Outline";
import { PAGE_VIEWS } from "./ui/shell/pageViews";
import { lineOverlays } from "./lines/mounts";
// MCP 班：外部助理的 WebView 端接線（只掛桌機殼；畫面上什麼都不畫）
import { McpBridge } from "./mcp/McpBridge";
import { DetailPanel } from "./ui/panel/DetailPanel";
import { CompleteCard } from "./ui/complete/CompleteCard";
import { ConfirmDialog } from "./ui/common/ConfirmDialog";
import { QuickJump } from "./ui/common/QuickJump";
import { SettingsPanel } from "./ui/settings/SettingsPanel";
import { HotkeyGuide } from "./ui/shell/HotkeyGuide";
import { Toast } from "./ui/common/Toast";
import { ContextMenuHost } from "./ui/common/contextMenu";
import { SyncBanner } from "./ui/common/SyncBanner";
import { SyncActivityStrip } from "./ui/common/SyncActivityStrip";
import { RecoveryCodeDialog } from "./ui/common/RecoveryCodeDialog";
import { useShell } from "./ui/mobile/useShell";
import { startReminders, stopReminders } from "./ui/reminders/reminderRuntime";
import { useVisualViewportHeight } from "./ui/mobile/useViewportHeight";
import MobileShell from "./ui/mobile/MobileShell";
// ⑬ 外部入口：收連結、餵桌面小窗與手機小工具（兩殼；畫面上什麼都不畫）
import { ExternalAgent } from "./ui/external/ExternalAgent";
// 備份橫幅用到 .ns-btn／.ns-close（覆蓋層共用小件）——自己 import，不倚賴 Toast 先掛載
import "./ui/common/overlay.css";
// UI 丙-2：`?mock=1&gallery=1` 主欄改畫共用元件樣本頁（DEV_FLAGS.gallery；lazy＝沒帶參數不載入）
const Gallery = lazy(() => import("./ui/dev/Gallery"));

/** 桌機窄視窗（768px–1180px，半螢幕分屏工作區）媒體查詢 */
const NARROW_DESKTOP_MQ = "(min-width: 768px) and (max-width: 1180px)";

function readNarrowDesktop(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  try {
    return window.matchMedia(NARROW_DESKTOP_MQ).matches;
  } catch {
    return false;
  }
}

/**
 * 偵測桌機窄視窗（768px–1180px）：同步掛上 `<html data-narrow="1">` 供 Portal 浮層與全域 CSS 精準控制，
 * 離開區間（寬視窗 >1180px 或手機殼 <768px）自動卸除。
 */
function useNarrowDesktop(mobile: boolean): boolean {
  const [matched, setMatched] = useState<boolean>(readNarrowDesktop);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(NARROW_DESKTOP_MQ);
    const sync = () => setMatched(mql.matches);
    sync();
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", sync);
      return () => mql.removeEventListener("change", sync);
    }
    mql.addListener(sync);
    return () => mql.removeListener(sync);
  }, []);

  const narrow = !mobile && matched;

  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    if (narrow) root.setAttribute("data-narrow", "1");
    else root.removeAttribute("data-narrow");
    return () => {
      root.removeAttribute("data-narrow");
    };
  }, [narrow]);

  return narrow;
}

const HIGHER_OVERLAY_SEL =
  '[role="dialog"], [role="alertdialog"], [role="menu"], .ns-dialog, .ns-popmenu, .ns-datepick, .ns-timepick, .ns-select-pop';

export default function App() {
  const loadSidebar = useNodeStore((s) => s.loadSidebar);
  const openRoute = useNodeStore((s) => s.openRoute);
  // 車庫與回顧 D-主-206：啟動自動開的是第一條還在跑的路線（收進車庫的不算）
  const routes = useNodeStore((s) => s.liveRoutes);
  const routeId = useNodeStore((s) => s.routeId);
  const error = useNodeStore((s) => s.error);
  const loadSettings = useUiStore((s) => s.loadSettings);
  const page = useUiStore((s) => s.page);
  const routeOverview = useUiStore((s) => s.routeOverview);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const today = page === "today";
  const View = PAGE_VIEWS[page] ?? Outline;
  // v1.1.0 手機殼：判準是「視窗寬度 <768」不是平台（useShell.ts 檔頭有理由）。
  const shell = useShell();
  const mobile = shell === "mobile";
  // v1.37 2B：桌機窄視窗（768px–1180px）書封與右側詳情側板轉覆蓋式浮層抽屜
  const narrow = useNarrowDesktop(mobile);

  // α-2/α-4：將目前作業系統平台掛上 <html data-platform>，供 macOS 紅黃綠燈號、iOS 安全區與 iPad 巧控鍵盤樣式統一讀取
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.setAttribute("data-platform", uiPlatform());
  }, []);

  // α-4（折疊機開闔與 iPad Split View 不斷線）：當視窗跨過 768px 切殼時，
  // 自動把 mobileTab ↔ desktop page 同步到同一頁，不讓展開手帳時突然被甩回「今日」
  const prevShellRef = useRef(shell);
  useEffect(() => {
    if (prevShellRef.current === shell) return;
    prevShellRef.current = shell;
    const st = useUiStore.getState();
    if (shell === "desktop") {
      const nextPage = desktopPageFromMobileTab(st.mobileTab);
      if (nextPage && nextPage !== st.page) st.setPage(nextPage as PageId);
    } else {
      const nextTab = mobileTabFromDesktopPage(st.page);
      if (nextTab && nextTab !== st.mobileTab) st.setMobileTab(nextTab as MobileTabKey);
    }
  }, [shell]);

  // 記住使用者在寬視窗（>1180px）的書封收合偏好；進出窄視窗自動收合／還原，且窄視窗抽屜開闔不覆蓋寬視窗持久化偏好
  const wideSidebarPrefRef = useRef<boolean>(useUiStore.getState().sidebarCollapsed);
  const prevNarrowRef = useRef<boolean | null>(null);

  useEffect(() => {
    if (mobile) return;
    const prev = prevNarrowRef.current;
    if (narrow) {
      if (prev !== true) {
        if (prev === false) {
          wideSidebarPrefRef.current = sidebarCollapsed;
        }
        prevNarrowRef.current = true;
        if (!useUiStore.getState().sidebarCollapsed) {
          useUiStore.setState({ sidebarCollapsed: true });
        }
      }
      useUiStore.getState().writeLastNav?.({ sidebarCollapsed: wideSidebarPrefRef.current });
    } else if (prev === true) {
      prevNarrowRef.current = false;
      useUiStore.getState().setSidebarCollapsed(wideSidebarPrefRef.current);
    } else {
      prevNarrowRef.current = false;
      wideSidebarPrefRef.current = sidebarCollapsed;
    }
  }, [mobile, narrow, sidebarCollapsed]);

  const closeSidebarDrawer = useCallback(() => {
    useUiStore.setState({ sidebarCollapsed: true });
  }, []);

  const sidebarDrawerOpen = narrow && !sidebarCollapsed;

  // 窄視窗抽屜模式：按 Esc 收起開啟中的左側書封抽屜（讓開更高層對話框與選單）
  useEffect(() => {
    if (!sidebarDrawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      if (document.querySelector(HIGHER_OVERLAY_SEL)) return;
      e.preventDefault();
      e.stopPropagation();
      closeSidebarDrawer();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sidebarDrawerOpen, closeSidebarDrawer]);

  // 窄視窗抽屜模式：透過快捷鍵或歷史前後切換頁面／路線時自動收起書封抽屜
  const prevNavSigRef = useRef(`${page}|${routeId ?? ""}|${routeOverview ? "1" : "0"}`);
  useEffect(() => {
    const sig = `${page}|${routeId ?? ""}|${routeOverview ? "1" : "0"}`;
    const changed = sig !== prevNavSigRef.current;
    prevNavSigRef.current = sig;
    if (changed && sidebarDrawerOpen) {
      closeSidebarDrawer();
    }
  }, [page, routeId, routeOverview, sidebarDrawerOpen, closeSidebarDrawer]);

  // 窄視窗抽屜模式：偵測 <main> 內各功能線掛載的 SidePanelFrame（如售票口大票），提供統一柔和暗幕與 Esc 收起（不耦合線內 store）
  const mainRef = useRef<HTMLElement>(null);
  const [innerPanelEl, setInnerPanelEl] = useState<HTMLElement | null>(null);

  useEffect(() => {
    if (!narrow) {
      setInnerPanelEl(null);
      return;
    }
    const el = mainRef.current;
    if (!el) return;
    const scan = () => {
      const found = el.querySelector<HTMLElement>("aside.panel:not([hidden])");
      setInnerPanelEl((cur) => (cur === found ? cur : found));
    };
    scan();
    const mo = new MutationObserver(scan);
    mo.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "class"] });
    return () => mo.disconnect();
  }, [narrow, page]);

  const closeInnerPanel = useCallback(() => {
    innerPanelEl?.querySelector<HTMLButtonElement>(".panel-close")?.click();
  }, [innerPanelEl]);

  useEffect(() => {
    if (!narrow || !innerPanelEl) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      if (sidebarDrawerOpen) return;
      if (document.querySelector(HIGHER_OVERLAY_SEL)) return;
      e.preventDefault();
      closeInnerPanel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [narrow, innerPanelEl, sidebarDrawerOpen, closeInnerPanel]);

  // 桌機才掛全域快捷鍵（評審 S4）：手機殼沒有 QuickJump／SettingsPanel／HotkeyGuide 這三顆元件，
  // 但外接／藍牙鍵盤按 Ctrl+P 或 `?` 仍會把 uiStore 的 quickJumpOpen／hotkeyGuideOpen 設成 true
  // ——元件沒掛載＝主人看不到任何東西，狀態卻殘留著；Ctrl+1/2/3 還會去改桌機的 `page`。
  // 傳 shell 判斷而不是在手機分支裡「補關」，是因為源頭不發生最乾淨。
  useGlobalHotkeys(!mobile);

  // 軟鍵盤退路（評審 B2 ＋ α-4）：手機殼以及 iPadOS／折疊展開平板殼（未接外接鍵盤時仍會彈出螢幕鍵盤）皆啟用
  useVisualViewportHeight(mobile || isIosUi());

  // 記住初始殼層供一次性背景服務（同步、備份、提醒）啟動，避免折疊開闔或拖動 iPad Split View 跨過 768px 時整套重開
  const bootShellRef = useRef(shell);

  useEffect(() => {
    ensureStampDefs();
    const initialShell = bootShellRef.current;
    let disposed = false;
    let stopSeed: (() => void) | undefined;
    void loadSettings()
      .then(() => (MOCK_MODE ? true : dbUsable()))
      .then((usable) => {
        if (!usable || disposed) return;
        stopSeed = startStarterSeed(); // 癸：表全空才種預設幹線與售票口分類
        void useBackupStore.getState().boot().then(() => {
          if (!disposed) useBackupStore.getState().startDailySchedule();
        });
        // 車庫與回顧 D-主-210：駅スタンプ偵測（兩殼；要讀日界線，排在 loadSettings 之後）
        useDepotStore.getState().boot();
        // ⑨ 提醒的排程（兩殼；要讀日界線，排在 loadSettings 之後）
        startReminders(initialShell);
        useCloudAccountStore.getState().startRealtime();
        return useSyncStore.getState().boot(initialShell);
      });
    void loadSidebar();
    return () => {
      disposed = true;
      stopSeed?.();
      useBackupStore.getState().stopDailySchedule();
      useCloudAccountStore.getState().stopRealtime();
      useSyncStore.getState().stop();
      useDepotStore.getState().stop();
      stopReminders();
    };
  }, [loadSettings, loadSidebar]);

  // 啟動時自動開第一條路線（有路線但尚未選取）；不是使用者要看它，桌機路線一覽照舊（丁 D-主-239 keepView）
  useEffect(() => {
    if (!routeId && routes.length > 0) void openRoute(routes[0].id, { keepView: true });
  }, [routeId, routes, openRoute]);

  return (
    // data-shell 是手機樣式層的唯一鉤子（mobile.css 每條規則都掛它或 max-width:767px）；
    // 桌機得到 data-shell="desktop"，沒有任何 CSS 選它 → 桌機視覺零改變。
    <div
      data-shell={shell}
      data-narrow={narrow ? "1" : undefined}
      data-sidebar-collapsed={!mobile && (sidebarCollapsed || narrow) ? "1" : undefined}
      data-sidebar-drawer={sidebarDrawerOpen ? "open" : undefined}
      className="ns-app flex h-screen bg-paper text-ink overflow-hidden"
    >
      {/* 手機一律 reduced：省電，且銀河帶寬 1180px 的橫溢由根 div 的 overflow hidden 擋掉 */}
      <SkyLayer density={!mobile && today ? "full" : "reduced"} twinkle={!mobile} />
      {mobile ? (
        <MobileShell />
      ) : (
        <>
          {sidebarDrawerOpen && (
            <div
              className="ns-narrow-backdrop is-sidebar"
              aria-hidden="true"
              onPointerDown={closeSidebarDrawer}
            />
          )}
          <Sidebar onNavigate={narrow ? closeSidebarDrawer : undefined} />
          <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
            <TitleBar />
            <div className="relative flex min-h-0 flex-1 overflow-hidden">
              <main ref={mainRef} className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
                {error && <div className="px-8 pt-3 text-sm text-late">⚠ {error}</div>}
                <BackupBanner />
                <SyncBanner shell="desktop" />
                {/* v1.47 D-1.47-1：零版面推擠（Zero-CLS）同步感知浮層紙條，不佔 <main> flex 高度 */}
                <SyncActivityStrip shell="desktop" />
                {DEV_FLAGS.gallery ? <Suspense fallback={null}><Gallery /></Suspense> : <View />}
                <MoodStage background={!today} />
                {/* 完成卡留在桌機樹：它是 `absolute bottom-6`、定位脈絡就是這顆 <main>，
                    搬到根層會改到桌機位置（鐵則 1 不允許）。手機 v1.1.0 不開完成卡（契約 §2.7）。 */}
                <CompleteCard />
              </main>
              {narrow && innerPanelEl && (
                <div
                  className="ns-narrow-backdrop is-panel"
                  aria-hidden="true"
                  onPointerDown={closeInnerPanel}
                />
              )}
              <DetailPanel narrow={narrow} />
            </div>
          </div>
          <QuickJump />
          <ContextMenuHost />
          <SettingsPanel />
          <HotkeyGuide />
          <RouteDialog />
          {onDesktopOS() && <McpBridge />}
          {lineOverlays("desktop").map(({ id, Overlay }) => (
            <Overlay key={id} />
          ))}
        </>
      )}
      {/* 兩殼共用的覆蓋層：MobileShell 不再各掛一份（契約 §2.3、§3） */}
      <RecoveryCodeDialog />
      <ConfirmDialog />
      <Toast />
      {/* 車庫與回顧 D-主-212：蓋章那一刻的 toast 畫法（零 DOM） */}
      <StampNotifier />
      <ExternalAgent />
    </div>
  );
}

/**
 * 備份連敗 ≥3 的啟動橫幅（三層通知的第三層；決策 9）。
 * 位置與字級沿主欄既有的 `⚠ {error}` 一列——不發明新形狀，只多兩顆既有樣式的鈕。
 * 關閉是本次開啟有效（不落 settings）：連敗還在，下次啟動照樣提醒。
 */
function BackupBanner() {
  const failStreak = useBackupStore((s) => s.failStreak);
  const lastError = useBackupStore((s) => s.lastError);
  const needsRestart = useBackupStore((s) => s.needsRestart);
  const openSettings = useUiStore((s) => s.openSettings);
  const [dismissed, setDismissed] = useState(false);

  // 還原在「pool 已關」之後失敗：這個進程再也寫不進資料庫了，橫幅不給關（關掉只會讓主人
  // 在一個寫不進去的 App 裡繼續打字）。DB 檔本身沒被動過，重開就好。
  if (needsRestart) {
    return (
      <div role="alert" className="flex items-center gap-3 px-8 pt-3 text-sm text-late">
        <span className="min-w-0 truncate">
          ⚠ 還原沒有完成——請將私鐵手帳關閉後重開（原本的資料沒有受影響）</span>
      </div>
    );
  }

  if (dismissed || failStreak < BACKUP_FAIL_BANNER_STREAK) return null;

  return (
    <div role="status" className="flex items-center gap-3 px-8 pt-3 text-sm text-late">
      <span className="min-w-0 truncate">
        ⚠ 自動備份已經連續 {failStreak} 次沒成功{lastError ? `：${lastError}` : ""}
      </span>
      <button
        type="button"
        onClick={() => openSettings("backup")}
        className="ns-btn ns-btn--sm btn-ghost shrink-0"
      >
        開啟設定
      </button>
      <button
        type="button"
        onClick={() => setDismissed(true)}
        aria-label="關閉提醒"
        className="ns-close ns-close--sm shrink-0"
      >
        ×
      </button>
    </div>
  );
}
