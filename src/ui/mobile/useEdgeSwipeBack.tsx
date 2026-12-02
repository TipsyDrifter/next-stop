/**
 * useEdgeSwipeBack——iOS 原生風格「左緣右滑返回」手勢與磨砂指示膠囊（專卷 α 第三梯）。
 *
 * - 只在 `isIosUi()`（真實 iOS／iPadOS 或瀏覽器 `?platform=ios` 預覽）生效，Android 維持系統返回鍵不重疊。
 * - 透過 `canGoBack()`／`triggerBack()` 直接接通全站統一的 `backStack`：
 *   無論是車票詳情全螢幕頁（MFullPage）、底部面板（MSheet）、路線圖子層，還是「更多／車庫／運行報告」子頁，
 *   左緣右滑一律與原生返回語意 100% 一致，也會尊重 `dismissable={false}`。
 * - 視覺反饋全程只動 `transform` 與 `opacity`（compositor-only），不觸發版面重排。
 */
import { useEffect, useRef, useState } from "react";
import { isIosUi } from "../../lib/platform";
import { canGoBack, triggerBack } from "./backStack";
import {
  IDLE_EDGE_STATE,
  endEdgeGesture,
  moveEdgeGesture,
  startEdgeGesture,
  type EdgeGestureState,
} from "./edgeSwipeBackCore";

function readSafeLeftPx(): number {
  if (typeof window === "undefined") return 0;
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--m-safe-left").trim();
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function IosEdgeSwipeBack() {
  const ios = isIosUi();
  const stateRef = useRef<EdgeGestureState>(IDLE_EDGE_STATE);
  const [visual, setVisual] = useState<{ active: boolean; y: number; dx: number; progress: number; ready: boolean }>({
    active: false,
    y: 0,
    dx: 0,
    progress: 0,
    ready: false,
  });

  useEffect(() => {
    if (!ios || typeof window === "undefined") return;

    const resetVisual = () => setVisual((v) => (v.active ? { active: false, y: 0, dx: 0, progress: 0, ready: false } : v));

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        stateRef.current = IDLE_EDGE_STATE;
        resetVisual();
        return;
      }
      const t = e.touches[0];
      stateRef.current = startEdgeGesture(
        t.identifier,
        t.clientX,
        t.clientY,
        e.timeStamp,
        canGoBack(),
        readSafeLeftPx(),
      );
    };

    const onTouchMove = (e: TouchEvent) => {
      const cur = stateRef.current;
      if (cur.phase === "idle") return;
      const t = Array.from(e.touches).find((item) => item.identifier === cur.pointerId);
      if (!t) return;
      const next = moveEdgeGesture(cur, t.identifier, t.clientX, t.clientY);
      stateRef.current = next;
      if (next.phase === "tracking") {
        // 已鎖定為左緣返回手勢：避免 WKWebView 觸發預設橡皮筋水平回彈
        if (e.cancelable) e.preventDefault();
        setVisual({
          active: true,
          y: next.y0,
          dx: next.dx,
          progress: next.progress,
          ready: next.ready,
        });
      } else if (next.phase === "idle") {
        resetVisual();
      }
    };

    const finish = (e: TouchEvent, cancelled: boolean) => {
      const cur = stateRef.current;
      if (cur.phase === "idle") return;
      const t = Array.from(e.changedTouches).find((item) => item.identifier === cur.pointerId);
      if (!t) return;
      const { next, commit } = endEdgeGesture(cur, t.identifier, t.clientX, e.timeStamp, cancelled);
      stateRef.current = next;
      resetVisual();
      if (commit) triggerBack();
    };

    const onTouchEnd = (e: TouchEvent) => finish(e, false);
    const onTouchCancel = (e: TouchEvent) => finish(e, true);

    window.addEventListener("touchstart", onTouchStart, { passive: true, capture: true });
    window.addEventListener("touchmove", onTouchMove, { passive: false, capture: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true, capture: true });
    window.addEventListener("touchcancel", onTouchCancel, { passive: true, capture: true });
    return () => {
      window.removeEventListener("touchstart", onTouchStart, true);
      window.removeEventListener("touchmove", onTouchMove, true);
      window.removeEventListener("touchend", onTouchEnd, true);
      window.removeEventListener("touchcancel", onTouchCancel, true);
    };
  }, [ios]);

  if (!ios || !visual.active) return null;

  const shiftX = Math.min(28, Math.round(visual.dx * 0.34));
  const clampedY =
    typeof window !== "undefined" ? Math.max(96, Math.min(window.innerHeight - 96, visual.y)) : visual.y;

  return (
    <div
      className={"ns-ios-edge-back" + (visual.ready ? " is-ready" : "")}
      aria-hidden="true"
      style={{
        top: `${clampedY}px`,
        opacity: Math.min(1, 0.25 + visual.progress * 0.75),
        transform: `translate3d(${shiftX}px, -50%, 0) scale(${0.86 + visual.progress * 0.14})`,
      }}
    >
      <span className="ns-ios-edge-back-chev">‹</span>
    </div>
  );
}
