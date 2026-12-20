import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const toasts: Array<{ message: string }> = [];

const FAKE_UI_STORE = `
export const useUiStore = {
  getState: () => ({
    showToast: (t) => {
      globalThis.__editUndoTestToasts.push(t);
    },
  }),
};
`;

(globalThis as Record<string, unknown>).__editUndoTestToasts = toasts;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "./uiStore" || specifier === "./uiStore.ts") {
      return {
        url: `data:text/javascript;base64,${Buffer.from(FAKE_UI_STORE).toString("base64")}`,
        shortCircuit: true,
      };
    }
    try {
      return nextResolve(specifier, context);
    } catch {
      if (specifier.startsWith(".") && !specifier.endsWith(".ts")) {
        return nextResolve(`${specifier}.ts`, context);
      }
      throw new Error(`Unable to resolve ${specifier}`);
    }
  },
});

const {
  consumeEditUndoToken,
  isEditUndoing,
  pushEditUndo,
  runWithoutEditUndo,
  undoLastEdit,
  useEditUndoStore,
} = await import("./editUndoStore.ts");

describe("editUndoStore (v1.47 D-1.47-2 跨模組 Ctrl+Z 狀態層)", () => {
  beforeEach(() => {
    toasts.length = 0;
    useEditUndoStore.getState().clearEditUndo();
  });

  it("依 LIFO 復原並彈出「已復原：...」Toast，空堆疊時靜默回傳 false", async () => {
    assert.equal(await undoLastEdit(), false);
    assert.equal(toasts.length, 0);

    const log: string[] = [];
    pushEditUndo({ label: "修改標題", scope: "node", undo: () => { log.push("title"); } });
    pushEditUndo({ label: "修改帳目", scope: "ticket", undo: async () => { log.push("ticket"); } });

    assert.equal(useEditUndoStore.getState().stack.length, 2);
    assert.equal(await undoLastEdit(), true);
    assert.deepEqual(log, ["ticket"]);
    assert.equal(toasts[0]?.message, "已復原：修改帳目");

    assert.equal(await undoLastEdit(), true);
    assert.deepEqual(log, ["ticket", "title"]);
    assert.equal(toasts[1]?.message, "已復原：修改標題");

    assert.equal(await undoLastEdit(), false);
    assert.equal(toasts.length, 2);
  });

  it("重入保護守門：undo() 期間與 runWithoutEditUndo 期間呼叫 pushEditUndo 不造成循環寫入", async () => {
    let sawUndoingInside = false;
    pushEditUndo({
      label: "修改乘車日",
      scope: "node",
      undo: async () => {
        sawUndoingInside = isEditUndoing();
        // 模擬復原寫回資料庫時 store 再次觸發 pushEditUndo
        pushEditUndo({ label: "不應入棧的循環修改", undo: () => undefined });
      },
    });

    assert.equal(await undoLastEdit(), true);
    assert.equal(sawUndoingInside, true);
    assert.equal(isEditUndoing(), false);
    assert.equal(useEditUndoStore.getState().stack.length, 0);

    // runWithoutEditUndo 巢狀包裹既有 Toast 復原也不壓棧
    await runWithoutEditUndo(async () => {
      assert.equal(isEditUndoing(), true);
      pushEditUndo({ label: "Toast 復原雜訊", undo: () => undefined });
      await runWithoutEditUndo(async () => {
        assert.equal(isEditUndoing(), true);
      });
      assert.equal(isEditUndoing(), true);
    });
    assert.equal(isEditUndoing(), false);
    assert.equal(useEditUndoStore.getState().stack.length, 0);
  });

  it("Toast「復原」與 Ctrl+Z 共享 token 去重：任一方先觸發後，另一方不會二次執行或延遲入棧", async () => {
    const log: string[] = [];
    pushEditUndo({ label: "修改標題", scope: "node", token: "node:1", undo: () => { log.push("undo-1"); } });
    pushEditUndo({ label: "修改乘車日", scope: "node", token: "node:2", undo: () => { log.push("undo-2"); } });

    // 情境 A：先點第二筆的 Toast「復原」→ 同步移出 Ctrl+Z 堆疊，接著按 Ctrl+Z 直接復原第一筆
    assert.equal(consumeEditUndoToken("node:2"), true);
    assert.equal(consumeEditUndoToken("node:2"), false); // 重複點擊不重入
    assert.equal(useEditUndoStore.getState().stack.length, 1);

    assert.equal(await undoLastEdit(), true);
    assert.deepEqual(log, ["undo-1"]);
    // 第一筆已被 Ctrl+Z 消費，若舊 Toast 回呼再觸發也安全略過
    assert.equal(consumeEditUndoToken("node:1"), false);

    // 情境 B：非同步 store 動作在 Toast 已被點按消費後才抵達 pushEditUndo，亦自動跳過不殘留
    assert.equal(consumeEditUndoToken("node:3"), true);
    pushEditUndo({ label: "遲到的非同步收據", scope: "node", token: "node:3", undo: () => { log.push("undo-3"); } });
    assert.equal(useEditUndoStore.getState().stack.length, 0);
  });
});
