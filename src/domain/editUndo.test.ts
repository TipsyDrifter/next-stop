import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  EDIT_UNDO_MAX_DEPTH,
  createEditUndoState,
  finishEditUndo,
  formatEditUndoToast,
  popEditUndoEntry,
  pushEditUndoEntry,
} from "./editUndo.ts";

describe("editUndo (v1.47 D-1.47-2 跨模組輕量復原棧純領域邏輯)", () => {
  it("後進先出（LIFO）依序彈出，並以有界深度上限淘汰最舊紀錄", () => {
    let state = createEditUndoState();
    for (let i = 1; i <= EDIT_UNDO_MAX_DEPTH + 5; i++) {
      state = pushEditUndoEntry(state, { label: `步驟 ${i}`, undo: () => undefined });
    }
    assert.equal(state.stack.length, EDIT_UNDO_MAX_DEPTH);
    assert.equal(state.stack[0].label, "步驟 6");
    assert.equal(state.stack[state.stack.length - 1].label, `步驟 ${EDIT_UNDO_MAX_DEPTH + 5}`);

    const first = popEditUndoEntry(state);
    assert.equal(first.entry?.label, `步驟 ${EDIT_UNDO_MAX_DEPTH + 5}`);
    assert.equal(first.next.undoing, true);
    assert.equal(first.next.stack.length, EDIT_UNDO_MAX_DEPTH - 1);
  });

  it("重入保護守門：undoing 為 true 期間禁止壓入新項與重複彈出", () => {
    let state = createEditUndoState();
    state = pushEditUndoEntry(state, { label: "修改標題", scope: "node", undo: () => undefined });
    state = pushEditUndoEntry(state, { label: "修改帳目", scope: "ticket", undo: () => undefined });

    const popped = popEditUndoEntry(state);
    assert.equal(popped.entry?.label, "修改帳目");
    assert.equal(popped.next.undoing, true);

    // 復原寫回期間再次 push 或 pop 一律無效
    const ignoredPush = pushEditUndoEntry(popped.next, { label: "重入雜訊", undo: () => undefined });
    assert.equal(ignoredPush, popped.next);
    assert.equal(ignoredPush.stack.length, 1);

    const ignoredPop = popEditUndoEntry(popped.next);
    assert.equal(ignoredPop.entry, null);
    assert.equal(ignoredPop.next, popped.next);

    // 解除保護後可繼續彈出下一筆
    const done = finishEditUndo(popped.next);
    assert.equal(done.undoing, false);
    const popped2 = popEditUndoEntry(done);
    assert.equal(popped2.entry?.label, "修改標題");
    assert.equal(popped2.next.stack.length, 0);
  });

  it("空堆疊彈出安全回傳 null；Toast 文案格式正確", () => {
    const empty = createEditUndoState();
    const res = popEditUndoEntry(empty);
    assert.equal(res.entry, null);
    assert.equal(res.next.undoing, false);

    assert.equal(formatEditUndoToast("修改標題"), "已復原：修改標題");
    assert.equal(formatEditUndoToast("  修改乘車日  "), "已復原：修改乘車日");
    assert.equal(formatEditUndoToast("   "), "已復原上一步修改");
  });
});
