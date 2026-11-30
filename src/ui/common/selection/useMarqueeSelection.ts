/**
 * useMarqueeSelection——全站桌機「空白處拉框多選」共用引擎（v1.41 回饋 14）。
 *
 * 行為契約：
 *   1. 啟動守門：僅滑鼠左鍵（`pointerType === "mouse" && button === 0`）、非手機殼，且起點不在卡片／列／按鈕
 *      （例外放行月曆格背景 `.ns-daycell-hit`）／輸入框／頁首／橫帶／浮層上；按住拖移超過 `5px` 才啟動拉框。
 *      純點擊 `<= 5px` 完全不介入，照舊執行取消選取或點開月曆一日行路日頁。
 *   2. GPU 合成與零裸色碼：選取框 `.ns-marquee-box` 以 `transform: translate3d(...)` 定位，
 *      搭配 `requestAnimationFrame` 節流即時高亮命中項。
 *   3. 修飾鍵語意：
 *      - 無修飾鍵：即時以框內命中項取代選取
 *      - 按住 `Shift`：在起手既有選取上追加框內命中項（Union）
 *      - 按住 `Ctrl / ⌘`：對起手既有選取做反選切換（XOR）
 *   4. 邊緣自動捲頁：滑鼠貼近捲動容器邊緣 `40px` 內時平順捲動，錨點隨捲動位移補償，已掃過項目不脫落。
 *   5. 放手防呆：結束時標記 `markMarqueeJustEnded(250)` 並攔截緊隨其後的合成 `click`，
 *      防止誤觸 `dismissOnBlankClick` 或月曆格點擊。
 */
import { useEffect, useRef, type RefObject } from "react";
import { markMarqueeJustEnded } from "./desktopSelection";

const START_SLOP_PX = 5;
const EDGE_ZONE_PX = 40;
const EDGE_MAX_STEP_PX = 16;

function edgeScrollStep(pos: number, minEdge: number, maxEdge: number, zone: number, maxStep: number): number {
  if (maxEdge - minEdge <= zone * 2) return 0;
  if (pos >= minEdge - 24 && pos < minEdge + zone) {
    const ratio = Math.min(1, Math.max(0, (minEdge + zone - pos) / zone));
    return -Math.max(1, Math.round(ratio * ratio * maxStep));
  }
  if (pos <= maxEdge + 24 && pos > maxEdge - zone) {
    const ratio = Math.min(1, Math.max(0, (pos - (maxEdge - zone)) / zone));
    return Math.max(1, Math.round(ratio * ratio * maxStep));
  }
  return 0;
}

const DEFAULT_EXCLUDE_SELECTOR = [
  "button:not(.ns-daycell-hit)",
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
  "[contenteditable='true']",
  "[data-drag-id]",
  "[data-marquee-id]",
  ".ticket",
  ".ticket-li",
  ".prow",
  ".ns-bc-li",
  ".ns-bd-card",
  ".ns-notes-iitem",
  ".ns-wr-row",
  ".cal-cell .it",
  ".cal-ribbon",
  ".wk-card",
  ".wk-ribbon",
  ".ns-sch-due",
  "header",
  ".techo-header",
  ".ns-cal-head",
  ".ns-cal-monthnotes",
  ".ns-rm-head",
  ".ns-rm-ststrip",
  ".ns-rm-filterbar",
  ".ns-rm-edit",
  ".ns-notes-top",
  ".ns-wr-head",
  ".ns-wr-form",
  ".ns-wr-edit",
  ".ns-chapter",
  ".ns-ov-card",
  ".ns-bf-grp",
  ".ns-range-drawer-head",
  ".ns-cdp-head",
  ".ns-cdp-foot",
  ".ns-cdp-backbar",
  ".ns-selbar",
  ".ns-selbar-dock",
  ".ns-qa-li",
  ".ns-qa-compact",
  ".ns-qa-inline",
  ".ns-qa-launch",
  ".ns-qa-pop",
  ".ns-popmenu",
  ".ns-bd-namepop",
  ".ns-select-pop",
  ".ns-datepick",
  ".ns-notes-pop",
  ".ns-msheet",
  ".complete-card",
  ".duetip",
].join(", ");

interface ScrollTrack {
  el: HTMLElement;
  startLeft: number;
  startTop: number;
  canScrollX: boolean;
  canScrollY: boolean;
}

export interface UseMarqueeSelectionOptions {
  /** 監聽空白處按下與查詢可選子項目的根容器 */
  containerRef: RefObject<HTMLElement | null>;
  /** 可被框選的項目 CSS selector（於 `containerRef.current` 內查詢） */
  itemSelector: string;
  /** 由命中 DOM 元素取出選取 ID；預設依序讀 `data-marquee-id`、`data-node-id`、`data-iid`、`data-drag-id` */
  getItemId?: (el: HTMLElement) => string | null;
  /** 讀取當前已選 ID（供 Shift 追加／Ctrl 反選快照起手狀態） */
  getSelectedIds: () => readonly string[];
  /** 寫入最新框選結果 */
  onSelectIds: (ids: string[]) => void;
  /** 停用拉框（例如車庫封存態、行內編輯中、空清單） */
  disabled?: boolean;
  /** 額外禁止起手的區域 selector */
  excludeSelector?: string;
}

function defaultGetItemId(el: HTMLElement): string | null {
  return (
    el.dataset.marqueeId ??
    el.dataset.nodeId ??
    el.dataset.iid ??
    el.dataset.dragId ??
    null
  );
}

function isScrollableAxis(overflow: string, scrollSize: number, clientSize: number): boolean {
  return (overflow === "auto" || overflow === "scroll" || overflow === "overlay") && scrollSize > clientSize + 1;
}

function collectScrollTracks(startEl: Element, stopAbove?: HTMLElement | null): ScrollTrack[] {
  const tracks: ScrollTrack[] = [];
  let cur: HTMLElement | null = startEl instanceof HTMLElement ? startEl : startEl.parentElement;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const cs = window.getComputedStyle(cur);
    const canScrollX = isScrollableAxis(cs.overflowX, cur.scrollWidth, cur.clientWidth);
    const canScrollY = isScrollableAxis(cs.overflowY, cur.scrollHeight, cur.clientHeight);
    if (canScrollX || canScrollY) {
      tracks.push({
        el: cur,
        startLeft: cur.scrollLeft,
        startTop: cur.scrollTop,
        canScrollX,
        canScrollY,
      });
    }
    if (stopAbove && cur === stopAbove) break;
    cur = cur.parentElement;
  }
  return tracks;
}

function computeClipBounds(container: HTMLElement, tracks: readonly ScrollTrack[]) {
  let left = 0;
  let top = 0;
  let right = window.innerWidth;
  let bottom = window.innerHeight;

  for (const t of tracks) {
    if (t.el.contains(container) || container.contains(t.el)) {
      // 只以包裹整個 container 的外層捲動視口做視覺裁切（如 <main>、.panel-scroll、.ns-notes-body）
      if (t.el.contains(container)) {
        const r = t.el.getBoundingClientRect();
        left = Math.max(left, r.left);
        top = Math.max(top, r.top);
        right = Math.min(right, r.right);
        bottom = Math.min(bottom, r.bottom);
      }
    }
  }
  return { left, top, right, bottom };
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function useMarqueeSelection({
  containerRef,
  itemSelector,
  getItemId = defaultGetItemId,
  getSelectedIds,
  onSelectIds,
  disabled = false,
  excludeSelector,
}: UseMarqueeSelectionOptions): void {
  const latestRef = useRef({
    itemSelector,
    getItemId,
    getSelectedIds,
    onSelectIds,
    disabled,
    excludeSelector,
  });
  latestRef.current = {
    itemSelector,
    getItemId,
    getSelectedIds,
    onSelectIds,
    disabled,
    excludeSelector,
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container || disabled) return;

    let cleanupActive: (() => void) | null = null;

    const onPointerDown = (e: PointerEvent) => {
      const cfg = latestRef.current;
      if (cfg.disabled) return;
      if (document.documentElement.dataset.shell === "mobile") return;
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      if (e.defaultPrevented) return;

      const root = containerRef.current;
      if (!root) return;
      const target = e.target;
      if (!(target instanceof Element) || !root.contains(target)) return;
      if (target.closest(DEFAULT_EXCLUDE_SELECTOR)) return;
      if (cfg.excludeSelector && target.closest(cfg.excludeSelector)) return;

      cleanupActive?.();

      const startX = e.clientX;
      const startY = e.clientY;
      let curX = startX;
      let curY = startY;
      let shiftKey = e.shiftKey;
      let ctrlKey = e.ctrlKey || e.metaKey;
      let active = false;
      let rafId = 0;
      let autoScrollRaf = 0;
      let boxEl: HTMLDivElement | null = null;
      let prevUserSelect = "";
      let baseIds: string[] = [];
      let baseSet = new Set<string>();
      let lastCommitted: string[] | null = null;

      const tracks = collectScrollTracks(target);

      const getAnchorPoint = () => {
        let dx = 0;
        let dy = 0;
        for (const t of tracks) {
          dx += t.el.scrollLeft - t.startLeft;
          dy += t.el.scrollTop - t.startTop;
        }
        return { ax: startX - dx, ay: startY - dy };
      };

      const renderAndHitTest = () => {
        rafId = 0;
        const curRoot = containerRef.current;
        if (!active || !boxEl || !curRoot) return;

        const { ax, ay } = getAnchorPoint();
        const rawLeft = Math.min(ax, curX);
        const rawRight = Math.max(ax, curX);
        const rawTop = Math.min(ay, curY);
        const rawBottom = Math.max(ay, curY);

        const clip = computeClipBounds(curRoot, tracks);
        const visLeft = Math.max(clip.left, rawLeft);
        const visTop = Math.max(clip.top, rawTop);
        const visRight = Math.min(clip.right, rawRight);
        const visBottom = Math.min(clip.bottom, rawBottom);
        const visW = Math.max(0, visRight - visLeft);
        const visH = Math.max(0, visBottom - visTop);

        boxEl.style.transform = `translate3d(${Math.round(visLeft)}px, ${Math.round(visTop)}px, 0)`;
        boxEl.style.width = `${Math.round(visW)}px`;
        boxEl.style.height = `${Math.round(visH)}px`;

        const liveCfg = latestRef.current;
        const nodes = curRoot.querySelectorAll<HTMLElement>(liveCfg.itemSelector);
        const domOrder: string[] = [];
        const seenDom = new Set<string>();
        const hitSet = new Set<string>();

        for (let i = 0; i < nodes.length; i++) {
          const el = nodes[i];
          const id = liveCfg.getItemId(el);
          if (!id) continue;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 && r.height <= 0) continue;
          if (!seenDom.has(id)) {
            seenDom.add(id);
            domOrder.push(id);
          }
          if (
            r.right >= rawLeft &&
            r.left <= rawRight &&
            r.bottom >= rawTop &&
            r.top <= rawBottom
          ) {
            hitSet.add(id);
          }
        }

        let next: string[];
        if (ctrlKey) {
          const keptOffDom = baseIds.filter((id) => !seenDom.has(id));
          const toggledInDom = domOrder.filter((id) => baseSet.has(id) !== hitSet.has(id));
          next = [...keptOffDom, ...toggledInDom];
        } else if (shiftKey) {
          const keptOffDom = baseIds.filter((id) => !seenDom.has(id));
          const unionInDom = domOrder.filter((id) => baseSet.has(id) || hitSet.has(id));
          next = [...keptOffDom, ...unionInDom];
        } else {
          next = domOrder.filter((id) => hitSet.has(id));
        }

        if (!lastCommitted || !sameStringArray(lastCommitted, next)) {
          lastCommitted = next;
          liveCfg.onSelectIds(next);
        }
      };

      const scheduleFrame = () => {
        if (!rafId) {
          rafId = window.requestAnimationFrame(renderAndHitTest);
        }
      };

      const stepAutoScroll = () => {
        autoScrollRaf = 0;
        if (!active) return;
        let scrolled = false;

        for (const t of tracks) {
          const rect = t.el.getBoundingClientRect();
          if (t.canScrollY) {
            const dy = edgeScrollStep(curY, rect.top, rect.bottom, EDGE_ZONE_PX, EDGE_MAX_STEP_PX);
            if (dy !== 0) {
              const prev = t.el.scrollTop;
              t.el.scrollTop += dy;
              if (t.el.scrollTop !== prev) scrolled = true;
            }
          }
          if (t.canScrollX) {
            const dx = edgeScrollStep(curX, rect.left, rect.right, EDGE_ZONE_PX, EDGE_MAX_STEP_PX);
            if (dx !== 0) {
              const prev = t.el.scrollLeft;
              t.el.scrollLeft += dx;
              if (t.el.scrollLeft !== prev) scrolled = true;
            }
          }
        }

        if (scrolled) {
          renderAndHitTest();
          autoScrollRaf = window.requestAnimationFrame(stepAutoScroll);
        } else {
          // 即使尚未捲動，只要指標仍停留在邊緣區就持續待命（以防剛進入邊緣）
          let nearEdge = false;
          for (const t of tracks) {
            const rect = t.el.getBoundingClientRect();
            if (
              (t.canScrollY && edgeScrollStep(curY, rect.top, rect.bottom, EDGE_ZONE_PX, EDGE_MAX_STEP_PX) !== 0) ||
              (t.canScrollX && edgeScrollStep(curX, rect.left, rect.right, EDGE_ZONE_PX, EDGE_MAX_STEP_PX) !== 0)
            ) {
              nearEdge = true;
              break;
            }
          }
          if (nearEdge) {
            autoScrollRaf = window.requestAnimationFrame(stepAutoScroll);
          }
        }
      };

      const activateMarquee = () => {
        active = true;
        const snap = latestRef.current.getSelectedIds();
        baseIds = [...snap];
        baseSet = new Set(baseIds);
        lastCommitted = [...snap];

        window.getSelection()?.removeAllRanges();
        prevUserSelect = document.body.style.userSelect;
        document.body.style.userSelect = "none";

        boxEl = document.createElement("div");
        boxEl.className = "ns-marquee-box";
        boxEl.setAttribute("aria-hidden", "true");
        document.body.appendChild(boxEl);
      };

      const onPointerMove = (ev: PointerEvent) => {
        curX = ev.clientX;
        curY = ev.clientY;
        shiftKey = ev.shiftKey;
        ctrlKey = ev.ctrlKey || ev.metaKey;

        if (!active) {
          if (Math.hypot(curX - startX, curY - startY) <= START_SLOP_PX) return;
          activateMarquee();
        }

        ev.preventDefault();
        scheduleFrame();
        if (!autoScrollRaf) {
          autoScrollRaf = window.requestAnimationFrame(stepAutoScroll);
        }
      };

      const onKeyChange = (ev: KeyboardEvent) => {
        if (!active) return;
        if (ev.key === "Escape") {
          ev.preventDefault();
          ev.stopPropagation();
          // Esc 取消本次拉框並還原起手選取
          latestRef.current.onSelectIds(baseIds);
          teardown(true);
          return;
        }
        const nextShift = ev.shiftKey;
        const nextCtrl = ev.ctrlKey || ev.metaKey;
        if (nextShift !== shiftKey || nextCtrl !== ctrlKey) {
          shiftKey = nextShift;
          ctrlKey = nextCtrl;
          scheduleFrame();
        }
      };

      const teardown = (suppressClick: boolean) => {
        window.removeEventListener("pointermove", onPointerMove, true);
        window.removeEventListener("pointerup", onPointerUp, true);
        window.removeEventListener("pointercancel", onPointerCancel, true);
        window.removeEventListener("keydown", onKeyChange, true);
        window.removeEventListener("keyup", onKeyChange, true);
        window.removeEventListener("blur", onWindowBlur);

        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
        if (autoScrollRaf) {
          window.cancelAnimationFrame(autoScrollRaf);
          autoScrollRaf = 0;
        }
        if (boxEl) {
          boxEl.remove();
          boxEl = null;
        }
        if (active) {
          document.body.style.userSelect = prevUserSelect;
        }
        if (suppressClick) {
          markMarqueeJustEnded(250);
          const swallowClick = (ck: MouseEvent) => {
            ck.preventDefault();
            ck.stopPropagation();
            window.removeEventListener("click", swallowClick, true);
          };
          window.addEventListener("click", swallowClick, true);
          window.setTimeout(() => {
            window.removeEventListener("click", swallowClick, true);
          }, 250);
        }
        active = false;
        cleanupActive = null;
      };

      const onPointerUp = (ev: PointerEvent) => {
        if (active) {
          curX = ev.clientX;
          curY = ev.clientY;
          shiftKey = ev.shiftKey;
          ctrlKey = ev.ctrlKey || ev.metaKey;
          renderAndHitTest();
          teardown(true);
        } else {
          teardown(false);
        }
      };

      const onPointerCancel = () => {
        teardown(active);
      };

      const onWindowBlur = () => {
        teardown(active);
      };

      cleanupActive = () => teardown(false);

      window.addEventListener("pointermove", onPointerMove, true);
      window.addEventListener("pointerup", onPointerUp, true);
      window.addEventListener("pointercancel", onPointerCancel, true);
      window.addEventListener("keydown", onKeyChange, true);
      window.addEventListener("keyup", onKeyChange, true);
      window.addEventListener("blur", onWindowBlur);
    };

    container.addEventListener("pointerdown", onPointerDown);
    return () => {
      container.removeEventListener("pointerdown", onPointerDown);
      cleanupActive?.();
    };
  }, [containerRef, disabled]);
}
