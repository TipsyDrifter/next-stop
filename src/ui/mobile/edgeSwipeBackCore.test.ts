import test from "node:test";
import assert from "node:assert/strict";
import {
  EDGE_COMMIT_DX_PX,
  EDGE_START_MAX_PX,
  IDLE_EDGE_STATE,
  endEdgeGesture,
  moveEdgeGesture,
  startEdgeGesture,
} from "./edgeSwipeBackCore.ts";

test("左緣右滑：非左緣起手或無上一層時不觸發（不干擾票卡右滑蓋済）", () => {
  assert.equal(startEdgeGesture(1, EDGE_START_MAX_PX + 10, 200, 0, true).phase, "idle");
  assert.equal(startEdgeGesture(1, 8, 200, 0, false).phase, "idle");
  assert.equal(startEdgeGesture(1, 10, 200, 0, true).phase, "arming");
});

test("左緣右滑：橫屏左側有安全區（動態島）時起手判定順延安全距離", () => {
  // 橫向 safeLeft=59px，在 x=70 起手仍在 59+24=83 內
  assert.equal(startEdgeGesture(1, 70, 180, 0, true, 59).phase, "arming");
  assert.equal(startEdgeGesture(1, 95, 180, 0, true, 59).phase, "idle");
});

test("左緣右滑：垂直捲動立即放棄，不搶頁面捲動", () => {
  let st = startEdgeGesture(1, 12, 300, 0, true);
  st = moveEdgeGesture(st, 1, 18, 325);
  assert.equal(st.phase, "idle");
});

test("左緣右滑：滑過提交門檻放手即 commit，未達且慢滑則取消", () => {
  let st = startEdgeGesture(1, 8, 240, 100, true);
  st = moveEdgeGesture(st, 1, 32, 244);
  assert.equal(st.phase, "tracking");
  assert.equal(st.ready, false);

  // 未達門檻且慢滑（300ms 只滑 40px）⇒ 不提交
  const cancelRes = endEdgeGesture(st, 1, 48, 400, false);
  assert.equal(cancelRes.commit, false);
  assert.equal(cancelRes.next, IDLE_EDGE_STATE);

  // 滑過 72px ⇒ 提交
  let st2 = startEdgeGesture(2, 6, 240, 100, true);
  st2 = moveEdgeGesture(st2, 2, 6 + EDGE_COMMIT_DX_PX + 6, 242);
  assert.equal(st2.ready, true);
  const okRes = endEdgeGesture(st2, 2, 6 + EDGE_COMMIT_DX_PX + 6, 360, false);
  assert.equal(okRes.commit, true);
});

test("左緣右滑：快速輕彈（flick）即使未達 72px 也能流暢退回", () => {
  let st = startEdgeGesture(3, 10, 200, 1000, true);
  st = moveEdgeGesture(st, 3, 52, 204);
  assert.equal(st.phase, "tracking");
  // 50ms 內右滑 44px（0.88 px/ms ≥ 0.45）
  const flick = endEdgeGesture(st, 3, 54, 1050, false);
  assert.equal(flick.commit, true);
});
