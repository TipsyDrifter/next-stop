/**
 * 全域快捷鍵（App 層）：Ctrl+1/2/3 全域導航、Ctrl+P 快速跳轉、Ctrl+Shift+F 完整搜尋、Ctrl+. 詳情側板、Ctrl+, 設定、
 * `?`／Ctrl+/ 快捷鍵指引（M3 ⑦）。
 * 除了 `?` 之外只處理 Ctrl／Cmd 組合鍵——單鍵導航快捷鍵歸各視圖容器（導航／編輯雙模式在那裡處理）。
 * IME 護欄：組字中一律不攔。
 *
 * Ctrl+數字由頁面登記表決定（並行地基・契約 §8.4）：`pages.ts` 裡已通車的頁各有一顆 `global.nav.<頁>`
 *   （今日 1／路線圖 2／日曆 3；三條功能線預配 4／5／6，該線通車才生效），這裡用 `pageOfNavHotkey()` 一次查完
 *   再 `uiStore.setPage`，不再逐頁寫 case。未通車的頁不在 registry 裡 ⇒ Ctrl+4／5／6 現在沒有人攔。
 * 三條功能線的全域快捷鍵（不限頁面）：各線在 `src/lines/<line>.mount.tsx` 的 `globalHotkeyHandlers` 登記，
 *   這裡在既有 switch 之前用 `lineGlobalHotkeyHandler()` 查（增補 2026-10-05 增補二；未通車的線不生效）。
 *
 * M3 ⑦（決策記錄 :136／:190）：鍵位改查 registry（`./hotkeys`，單一真相來源），並接上指引頁兩條路——
 *   `?`      導航模式限定：輸入框裡不攔（那是在打字）、已經有別的疊層開著也不攔（Esc 會打架，草案 §0-6）。
 *   `Ctrl+/` IME 備援：**連輸入框裡都吃**（本來就是給正在組字的人用的）；設定開著時改切到
 *            「快捷鍵」籤，不再疊一層（兩層 dialog 同開會互搶 Esc）。
 */
import { useEffect } from "react";
import { useUiStore } from "../../store/uiStore";
import { useNavHistoryStore } from "../../store/navHistoryStore";
import { useEditUndoStore } from "../../store/editUndoStore";
import { IS_MAC, isEditableTarget, matchChord, resolveHotkey } from "./hotkeys";
import { loadHotkeyOverrides } from "./hotkeyOverrides";
import { pageOfNavHotkey } from "./pages";
// 查 `lines/runtime`、不 import `lines/mounts`：本 hook 在 App 的 import 清單裡排在核心元件之前，
// 直接 import mounts 會把各線的元件樹提早求值（修正席，評審發現 2；理由見 runtime.ts 檔頭）
import { lineGlobalHotkeyHandler } from "../../lines/runtime";
import { openFullSearch } from "../search/openFullSearch";

/**
 * @param enabled 掛不掛這組鍵。預設 true＝桌機呼叫端一字不改、行為零差異（鐵則 1）；
 *   v1.1.0 手機殼傳 false——手機沒有 QuickJump／SettingsPanel／HotkeyGuide 三顆元件，
 *   外接鍵盤按下去只會把 uiStore 的旗標設成 true 而畫面毫無反應（評審 S4），源頭不掛最乾淨。
 */
export function useGlobalHotkeys(enabled = true) {
  // ⑧ 自訂快捷鍵：桌機開 App 讀一次覆寫；手機沒有鍵盤，不讀
  useEffect(() => {
    if (enabled) void loadHotkeyOverrides();
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    const onHistoryKeyCapture = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      const hit = resolveHotkey("global", e);
      if (hit?.id === "global.history.prev") {
        e.preventDefault();
        e.stopPropagation();
        useNavHistoryStore.getState().goBack();
        return;
      }
      if (hit?.id === "global.history.next") {
        e.preventDefault();
        e.stopPropagation();
        useNavHistoryStore.getState().goForward();
        return;
      }
      if (!hit) {
        const macHistBack = IS_MAC && e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key === "[" && !isEditableTarget(e.target);
        const macHistFwd = IS_MAC && e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key === "]" && !isEditableTarget(e.target);
        if (
          e.key === "BrowserBack" ||
          macHistBack ||
          (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key === "ArrowLeft" && !isEditableTarget(e.target))
        ) {
          if (useNavHistoryStore.getState().goBack()) {
            e.preventDefault();
            e.stopPropagation();
          }
        } else if (
          e.key === "BrowserForward" ||
          macHistFwd ||
          (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key === "ArrowRight" && !isEditableTarget(e.target))
        ) {
          if (useNavHistoryStore.getState().goForward()) {
            e.preventDefault();
            e.stopPropagation();
          }
        }
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      const hit = resolveHotkey("global", e);
      if (!hit) return;
      const ui = useUiStore.getState();
      // Ctrl+數字換頁：頁面登記表裡已通車的頁（契約 §8.4）
      const navPage = pageOfNavHotkey(hit.id);
      if (navPage) {
        e.preventDefault();
        // 丁 D-主-239：Ctrl+2 ＝路線圖最上層（路線一覽），同 gnav「路線圖」
        if (navPage === "routemap") ui.openRouteMap();
        else ui.setPage(navPage);
        return;
      }
      // 三條功能線登記的全域快捷鍵（增補二）：三線都沒登記時恆 null ⇒ 不攔任何鍵
      const lineHandler = lineGlobalHotkeyHandler(hit.id);
      if (lineHandler) {
        e.preventDefault();
        lineHandler();
        return;
      }
      switch (hit.id) {
        case "global.ideal":
          e.preventDefault();
          ui.setPage("ideal");
          break;
        case "global.quickjump":
          e.preventDefault();
          ui.setQuickJumpOpen(!ui.quickJumpOpen);
          break;
        case "global.fullsearch":
          // 完整搜尋班 D-主-111：到完整搜尋頁、游標進搜尋框（已在這頁＝只把游標拉回去）
          e.preventDefault();
          openFullSearch();
          break;
        case "global.panel.toggle":
          if (ui.page !== "today" && ui.page !== "routemap" && ui.page !== "calendar") break;
          e.preventDefault();
          ui.setPanelOpen(!ui.panelOpen);
          break;
        case "global.sidebar.toggle":
          e.preventDefault();
          ui.toggleSidebarCollapsed();
          break;
        case "global.settings":
          e.preventDefault();
          ui.setSettingsOpen(!ui.settingsOpen);
          break;
        case "global.history.prev":
          e.preventDefault();
          useNavHistoryStore.getState().goBack();
          break;
        case "global.history.next":
          e.preventDefault();
          useNavHistoryStore.getState().goForward();
          break;
        case "global.undo": {
          // v1.47 D-1.47-2 嚴格守門：焦點位於輸入框／可編輯區時 100% 放行給瀏覽器原生文字輸入復原，絕不攔截
          if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;
          // 任何模態對話框／完成卡／指引疊層／下拉浮層開啟時不誤撤背景資料（右側常駐側板為 aside 不受影響）
          if (
            ui.confirm ||
            ui.settingsOpen ||
            ui.quickJumpOpen ||
            ui.routeDialog ||
            ui.completeCardFor ||
            ui.hotkeyGuideOpen
          )
            return;
          if (
            typeof document !== "undefined" &&
            document.querySelector(
              '[role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"], .ns-dialog, .ns-popmenu, .ns-datepick, .ns-timepick, .ns-select-pop',
            ) !== null
          )
            return;
          if (useEditUndoStore.getState().stack.length === 0) return;
          e.preventDefault();
          void useEditUndoStore.getState().undoLastEdit();
          break;
        }
        case "global.guide": {
          // 第二條是 IME 備援（預設 Ctrl+/，鍵可自訂）；第一條是導航模式那一條（預設 ?）
          if (matchChord(e, hit.chords[1], hit.ignoreMods)) {
            // Ctrl+/：輸入框裡也吃——「輸入框」指的是視圖裡的行內輸入框（草稿列、改名、乘務記錄）。
            // 確認框／路線卡／完成卡是另一張有輸入或有決定的 dialog，開著時不切走（疊第二張 DialogShell
            // 會讓 Esc 一次關兩張、打到一半的字蒸發；§0-6 互斥）；設定開著就切籤而不是疊一層。
            if (ui.confirm || ui.routeDialog || ui.completeCardFor) return;
            e.preventDefault();
            if (ui.settingsOpen) ui.setSettingsTab("hotkeys");
            else ui.toggleHotkeyGuide();
          } else {
            // `?`：導航模式限定
            if (isEditableTarget(e.target)) return;
            if (
              ui.settingsOpen ||
              ui.quickJumpOpen ||
              ui.confirm ||
              ui.routeDialog ||
              ui.completeCardFor
            )
              return;
            e.preventDefault();
            ui.toggleHotkeyGuide();
          }
          break;
        }
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 3) {
        // 必須在 window capture 階段攔截並 stopPropagation，否則 PopMenu／DayPopover 的 document capture mousedown
        // 會先把選單關掉，導致按一次側鍵同時觸發「點外頭關選單」與「返回上一頁」兩件事
        e.preventDefault();
        e.stopPropagation();
        useNavHistoryStore.getState().goBack();
      } else if (e.button === 4) {
        e.preventDefault();
        e.stopPropagation();
        useNavHistoryStore.getState().goForward();
      }
    };
    const suppressSideButtonDefault = (e: MouseEvent) => {
      if (e.button === 3 || e.button === 4) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("keydown", onHistoryKeyCapture, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("mouseup", suppressSideButtonDefault, true);
    window.addEventListener("auxclick", suppressSideButtonDefault, true);
    return () => {
      window.removeEventListener("keydown", onHistoryKeyCapture, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("mouseup", suppressSideButtonDefault, true);
      window.removeEventListener("auxclick", suppressSideButtonDefault, true);
    };
  }, [enabled]);
}
