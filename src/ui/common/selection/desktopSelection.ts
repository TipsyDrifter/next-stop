/**
 * 桌機多選的滑鼠與鍵盤接線（回饋乙 D-主-152；契約 §4）——大綱、今日、行程表串流三頁共用，狀態在 store/selectionStore.ts。
 *
 *   - Ctrl／⌘＋點＝加選或取消；Shift＋點＝範圍選（`selectionClick`）。還沒進多選時，游標停著的那一列一起算進去
 *     （先點一張、再 Ctrl 點兩張＝三張；同 Finder／檔案總管）。
 *   - 純點一列（點在票面、不是列裡的按鈕）＝取消多選、游標移過去（同檔案總管）。
 *     按在已選的列上要等放手才清：那一下可能是整批拖曳的開頭，按下就清的話只拖得動手上那張（⑥ 沙盒 F-2）。
 *   - 鍵盤：Ctrl＋A 選這一頁的列、Shift＋↑↓ 擴選（從游標起算，往回按會縮）、Esc 清掉多選（各頁的 escape 先問 `clearIfAny`）。
 * 鍵位登記在 ui/shell/hotkeys.ts（today／outline 兩組 wired；串流借 daylist 那組，同它其他鍵的做法）。
 */
import type { MouseEvent as ReactMouseEvent } from "react";
import { selectionClick, useSelectionStore, type SelectionScope } from "../../../store/selectionStore";
import { useUiStore } from "../../../store/uiStore";

type Mods = { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; target: EventTarget | null; clientX?: number; clientY?: number };

/** 放手時移動超過這麼多 px＝是拖曳，不算「點一下」（跟拖曳起手的距離同一級） */
const CLICK_SLOP_PX = 5;

/** 放手後才判斷：沒移動＝純點，清掉多選；有移動＝整批拖曳，選取由拖曳那邊處理 */
function clearOnPlainRelease(e: Mods): void {
  const x0 = e.clientX ?? 0;
  const y0 = e.clientY ?? 0;
  window.addEventListener(
    "mouseup",
    (up) => {
      if (Math.abs(up.clientX - x0) <= CLICK_SLOP_PX && Math.abs(up.clientY - y0) <= CLICK_SLOP_PX) useSelectionStore.getState().clear();
    },
    { once: true, capture: true },
  );
}

/** 按下的地方是列裡的控件（章、chip、⋯、摺疊鈕、輸入框）＝不是「點這一列」 */
export function onControl(t: EventTarget | null): boolean {
  return !!(t as HTMLElement | null)?.closest?.("button, a, input, textarea, select, [contenteditable='true']");
}

/**
 * 列的 mousedown 先交給它：回 true＝這是多選的點（呼叫端不要再做單選）；false＝照列原本的單擊。
 * `cursor`＝游標停著的那一列（uiStore.selectedId 或頁面自己的選取鍵換成的節點 id）。
 */
export function pickClick(scope: SelectionScope, id: string, order: readonly string[], e: Mods, cursor: string | null): boolean {
  const ctrl = e.ctrlKey || e.metaKey;
  const shift = e.shiftKey;
  const s = useSelectionStore.getState();
  if (!ctrl && !shift) {
    // 純點票面＝取消多選；點列裡的控件（章、⋯…）不動選取
    if (!onControl(e.target) && s.scope === scope && s.ids.length) {
      if (s.ids.includes(id)) clearOnPlainRelease(e);
      else s.clear();
    }
    return false;
  }
  const active = s.scope === scope && s.ids.length > 0;
  if (!active && cursor && cursor !== id && order.includes(cursor)) s.start(scope, cursor);
  return selectionClick(scope, id, order, { ctrl, shift });
}

/** Ctrl＋A：選這一頁看得到的列 */
export function selectAll(scope: SelectionScope, order: readonly string[]): void {
  useSelectionStore.getState().set(scope, order);
}

/** Shift＋↑↓：游標往上／下一列，選取＝anchor 到新游標。回新游標（呼叫端移游標） */
export function extendBy(scope: SelectionScope, delta: 1 | -1, order: readonly string[], cursor: string | null): string | null {
  if (!order.length) return null;
  const i = cursor ? order.indexOf(cursor) : -1;
  const next = order[i < 0 ? (delta > 0 ? 0 : order.length - 1) : Math.min(Math.max(i + delta, 0), order.length - 1)];
  useSelectionStore.getState().extendTo(scope, next, order, i < 0 ? next : cursor);
  return next;
}

/** Esc：這一頁有多選就清掉並回 true（呼叫端就不做原本的 Esc） */
export function clearIfAny(scope: SelectionScope): boolean {
  const s = useSelectionStore.getState();
  if (s.scope !== scope || !s.ids.length) return false;
  s.clear();
  return true;
}

/** 拖曳：拖起的那張在選取裡＝整批（照畫面順序、只留 `allowed` 允許的）；不在＝只有它 */
export function dragBatch(scope: SelectionScope, id: string, order: readonly string[], allowed?: (id: string) => boolean): string[] {
  const s = useSelectionStore.getState();
  if (s.scope !== scope || !s.ids.includes(id)) return [id];
  const want = new Set(s.ids);
  return order.filter((x) => want.has(x) && (x === id || !allowed || allowed(x)));
}

/* ───────── 點擊空白處收起（操作 3） ───────── */

const NON_BLANK_SELECTOR = [
  "button",
  "a",
  "input",
  "textarea",
  "select",
  "label",
  "summary",
  "[role='button']",
  "[role='tab']",
  "[role='option']",
  "[role='menuitem']",
  "[role='checkbox']",
  "[role='radio']",
  "[role='dialog']",
  "[role='alertdialog']",
  "[role='menu']",
  "[role='listbox']",
  "[role='status']",
  "[contenteditable='true']",
  "[data-drag-id]",
  ".ticket",
  ".ticket-li",
  ".prow",
  ".ns-chapter",
  ".ns-ov-card",
  ".ns-bd-card",
  ".ns-bf-grp",
  ".m-ticket",
  ".m2-row",
  ".m-bd-card",
  ".m-bf-grp",
  ".ns-sch-due",
  ".m-sch-due",
  ".cal-cell",
  ".wk-cell",
  ".wtg-block",
  ".ns-selbar",
  ".ns-selbar-dock",
  ".m-selbar",
  ".m-selbar-dock",
  ".ns-qa-li",
  ".ns-qa-compact",
  ".ns-qa-inline",
  ".ns-qa-launch",
  ".m-newticket",
  ".ns-qa-pop",
  ".ns-popmenu",
  ".ns-bd-namepop",
  ".ns-select-pop",
  ".ns-datepick",
  ".ns-notes-pop",
  ".ns-msheet",
  ".complete-card",
  ".log-row",
  "aside.panel",
].join(", ");

export function isBlankSurfaceTarget(target: EventTarget | null, extraExclude?: string): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest(NON_BLANK_SELECTOR)) return false;
  if (extraExclude && target.closest(extraExclude)) return false;
  return true;
}

let lastPress: { x: number; y: number; target: EventTarget | null } | null = null;
let marqueeEndedUntil = 0;

/** 拉框多選剛放開滑鼠時設 250ms 防呆視窗，避免緊接而來的 click 誤觸空白處取消選取或月曆格點開日頁 */
export function markMarqueeJustEnded(ms = 250): void {
  marqueeEndedUntil = Date.now() + ms;
}

export function wasMarqueeJustEnded(): boolean {
  return Date.now() < marqueeEndedUntil;
}

if (typeof document !== "undefined") {
  document.addEventListener(
    "pointerdown",
    (e) => {
      lastPress = { x: e.clientX, y: e.clientY, target: e.target };
    },
    true,
  );
}

function isPlainBlankClick(e: ReactMouseEvent<HTMLElement>, extraExclude?: string): boolean {
  if (e.defaultPrevented) return false;
  if (wasMarqueeJustEnded()) return false;
  if (typeof window !== "undefined" && window.getSelection()?.toString()) return false;
  if (!isBlankSurfaceTarget(e.target, extraExclude)) return false;
  if (lastPress) {
    if (!isBlankSurfaceTarget(lastPress.target, extraExclude)) return false;
    if (Math.hypot(e.clientX - lastPress.x, e.clientY - lastPress.y) > CLICK_SLOP_PX) return false;
  }
  return true;
}

/** 桌機主要視圖容器點空白處：清空多選＋收起右側詳情側板 */
export function dismissOnBlankClick(e: ReactMouseEvent<HTMLElement>): void {
  if (!isPlainBlankClick(e)) return;
  const sel = useSelectionStore.getState();
  if (sel.ids.length) sel.clear();
  const ui = useUiStore.getState();
  if (ui.calendarDayPanel) ui.closeCalendarDay();
  if (ui.panelOpen) ui.setPanelOpen(false);
}

/** 手機視圖容器點空白處：清空多選 */
export function dismissSelectionOnBlankClick(e: ReactMouseEvent<HTMLElement>): void {
  if (!isPlainBlankClick(e)) return;
  const sel = useSelectionStore.getState();
  if (sel.ids.length) sel.clear();
}

/** 自訂頁面（如售票口、候車室）的空白處點擊判斷工具 */
export function runOnBlankClick(e: ReactMouseEvent<HTMLElement>, extraExclude: string, action: () => void): void {
  if (!isPlainBlankClick(e, extraExclude)) return;
  action();
}
