/**
 * edgeSwipeBackCore——iOS 左緣右滑返回手勢的純邏輯狀態機（專卷 α 第三梯）。
 * 不依賴 React 或 DOM，讓 `node --test` 直接驗證邊緣命中、防誤觸車票右滑蓋済、垂直捲動放棄與提交門檻。
 */

/** 起手點必須落在螢幕最左側 24px（含安全區左緣偏移）以內，避免搶到票卡右滑蓋済或頁面左右滑動 */
export const EDGE_START_MAX_PX = 24;
/** 鎖定為左緣返回手勢的最小向右位移 */
export const EDGE_LOCK_DX_PX = 12;
/** 水平主導比例：dx 至少是 |dy| 的 1.4 倍才鎖定，避免垂直捲動誤觸 */
export const EDGE_AXIS_RATIO = 1.4;
/** 放手即觸發返回的位移門檻 */
export const EDGE_COMMIT_DX_PX = 72;
/** 快速輕彈（flick）門檻：位移達 36px 且平均速度 ≥ 0.45 px/ms */
export const EDGE_FLICK_DX_PX = 36;
export const EDGE_FLICK_VELOCITY = 0.45;
/** 視覺指示膠囊的最大跟隨位移（超過後以阻尼收斂） */
export const EDGE_TRACK_MAX_PX = 120;

export type EdgePhase = "idle" | "arming" | "tracking";

export interface EdgeGestureState {
  phase: EdgePhase;
  pointerId: number;
  x0: number;
  y0: number;
  t0: number;
  dx: number;
  progress: number;
  ready: boolean;
}

export const IDLE_EDGE_STATE: EdgeGestureState = {
  phase: "idle",
  pointerId: -1,
  x0: 0,
  y0: 0,
  t0: 0,
  dx: 0,
  progress: 0,
  ready: false,
};

export function startEdgeGesture(
  pointerId: number,
  x: number,
  y: number,
  t: number,
  canGoBack: boolean,
  safeLeftPx = 0,
): EdgeGestureState {
  if (!canGoBack) return IDLE_EDGE_STATE;
  const maxStart = EDGE_START_MAX_PX + Math.max(0, safeLeftPx);
  if (x < 0 || x > maxStart) return IDLE_EDGE_STATE;
  return {
    phase: "arming",
    pointerId,
    x0: x,
    y0: y,
    t0: t,
    dx: 0,
    progress: 0,
    ready: false,
  };
}

export function moveEdgeGesture(
  state: EdgeGestureState,
  pointerId: number,
  x: number,
  y: number,
): EdgeGestureState {
  if (state.phase === "idle" || state.pointerId !== pointerId) return state;
  const dx = x - state.x0;
  const dy = y - state.y0;
  if (state.phase === "arming") {
    // 明顯往左滑或往上下捲動 ⇒ 放棄這次左緣手勢，還給頁面捲動或其他手勢
    if (dx < -4 || Math.abs(dy) > EDGE_LOCK_DX_PX) {
      if (Math.abs(dy) >= Math.abs(dx) || dx < EDGE_LOCK_DX_PX) {
        return IDLE_EDGE_STATE;
      }
    }
    if (dx < EDGE_LOCK_DX_PX) return state;
    if (dx < Math.abs(dy) * EDGE_AXIS_RATIO) return IDLE_EDGE_STATE;
    const clamped = Math.min(EDGE_TRACK_MAX_PX, Math.max(0, dx));
    return {
      ...state,
      phase: "tracking",
      dx: clamped,
      progress: Math.min(1, clamped / EDGE_COMMIT_DX_PX),
      ready: clamped >= EDGE_COMMIT_DX_PX,
    };
  }
  const clamped = Math.min(EDGE_TRACK_MAX_PX, Math.max(0, dx));
  return {
    ...state,
    dx: clamped,
    progress: Math.min(1, clamped / EDGE_COMMIT_DX_PX),
    ready: clamped >= EDGE_COMMIT_DX_PX,
  };
}

export function endEdgeGesture(
  state: EdgeGestureState,
  pointerId: number,
  x: number,
  t: number,
  cancelled = false,
): { next: EdgeGestureState; commit: boolean } {
  if (state.phase !== "tracking" || state.pointerId !== pointerId) {
    return { next: IDLE_EDGE_STATE, commit: false };
  }
  if (cancelled) return { next: IDLE_EDGE_STATE, commit: false };
  const dx = Math.max(0, x - state.x0);
  const dt = Math.max(1, t - state.t0);
  const velocity = dx / dt;
  const commit = dx >= EDGE_COMMIT_DX_PX || (dx >= EDGE_FLICK_DX_PX && velocity >= EDGE_FLICK_VELOCITY);
  return { next: IDLE_EDGE_STATE, commit };
}
