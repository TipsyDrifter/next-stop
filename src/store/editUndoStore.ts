/**
 * editUndoStore — 跨模組輕量 Ctrl+Z（macOS ⌘Z）最近修改復原棧狀態層（v1.47 D-1.47-2）。
 *
 * 任何 store（如 `nodeStore`、`ticketStore`）在執行欄位修改／新增／刪除前拍下舊快照，
 * 透過 `pushEditUndo({ label, scope, undo })` 壓入復原棧即可無縫接入全域 `Ctrl+Z`／`⌘Z`：
 *
 *   if (!isEditUndoing()) {
 *     pushEditUndo({ label: "修改帳目", scope: "ticket", undo: async () => { ... } });
 *   }
 *
 * 重入守門：`undoLastEdit()` 執行期間 `isUndoing` 為 `true`（另支援 `runWithoutEditUndo` 供既有
 * Toast 復原鈕包裹），確保復原寫回不會再次觸發 `pushEditUndo` 造成循環寫入。
 */
import { create } from "zustand";
import {
  EDIT_UNDO_MAX_DEPTH,
  finishEditUndo,
  formatEditUndoToast,
  popEditUndoEntry,
  pushEditUndoEntry,
  type EditUndoEntry,
} from "../domain/editUndo";
import { useUiStore } from "./uiStore";

export type PushEditUndoInput = Omit<EditUndoEntry, "at">;

export interface EditUndoStore {
  stack: readonly EditUndoEntry[];
  /** 是否正處於復原寫回或抑制寫入中（防循環寫入守門） */
  isUndoing: boolean;
  pushEditUndo: (entry: PushEditUndoInput) => void;
  discardEditUndo: (token: string) => void;
  undoLastEdit: () => Promise<boolean>;
  clearEditUndo: () => void;
}

/** 巢狀 `runWithoutEditUndo` 計數，避免內層提早解除外層的防循環守門 */
let suppressDepth = 0;

/** 已由 Toast「復原」或 `Ctrl+Z` 消費過的 token 記憶集（有界上限 128 筆，防止非同步落差或雙向重複觸發） */
const consumedTokens = new Set<string>();
const CONSUMED_TOKEN_CAP = 128;

function markTokenConsumed(token: string | undefined): void {
  if (!token) return;
  if (consumedTokens.size >= CONSUMED_TOKEN_CAP) {
    const oldest = consumedTokens.values().next().value;
    if (oldest !== undefined) consumedTokens.delete(oldest);
  }
  consumedTokens.add(token);
}

export function isEditUndoTokenConsumed(token: string | undefined): boolean {
  return !!token && consumedTokens.has(token);
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export const useEditUndoStore = create<EditUndoStore>((set, get) => ({
  stack: [],
  isUndoing: false,

  pushEditUndo(entry) {
    if (suppressDepth > 0 || get().isUndoing || isEditUndoTokenConsumed(entry.token)) return;
    set((s) => {
      const next = pushEditUndoEntry(
        { stack: s.stack, undoing: s.isUndoing },
        { ...entry, at: Date.now() },
        EDIT_UNDO_MAX_DEPTH,
      );
      return { stack: next.stack, isUndoing: next.undoing };
    });
  },

  async undoLastEdit() {
    const cur = get();
    if (cur.isUndoing || suppressDepth > 0 || cur.stack.length === 0) return false;
    const { entry, next } = popEditUndoEntry({ stack: cur.stack, undoing: cur.isUndoing });
    if (!entry) return false;

    markTokenConsumed(entry.token);
    suppressDepth += 1;
    set({ stack: next.stack, isUndoing: true });
    try {
      await entry.undo();
      useUiStore.getState().showToast({ message: formatEditUndoToast(entry.label) });
      return true;
    } catch (e) {
      console.warn("[next-stop] 復原修改失敗：", e);
      useUiStore.getState().showToast({ message: `復原失敗：${messageOf(e)}` });
      return false;
    } finally {
      suppressDepth = Math.max(0, suppressDepth - 1);
      set((s) => {
        const done = finishEditUndo({ stack: s.stack, undoing: suppressDepth > 0 ? true : s.isUndoing });
        return { isUndoing: suppressDepth > 0 ? true : done.undoing };
      });
    }
  },

  clearEditUndo() {
    consumedTokens.clear();
    set({ stack: [] });
  },

  discardEditUndo(token) {
    if (!token) return;
    set((s) => {
      if (!s.stack.some((item) => item.token === token)) return s;
      return { stack: s.stack.filter((item) => item.token !== token) };
    });
  },
}));

/** 快捷函式：壓入一筆可復原修改（正處於復原寫回期間自動靜默忽略） */
export function pushEditUndo(entry: PushEditUndoInput): void {
  useEditUndoStore.getState().pushEditUndo(entry);
}

/** 快捷函式：從復原棧移除已由 Toast「復原」鈕提前消費的收據 */
export function discardEditUndo(token: string): void {
  useEditUndoStore.getState().discardEditUndo(token);
}

/**
 * 快捷函式：由 Toast「復原」鈕宣告消費指定 `token` 的收據並同步移出 `Ctrl+Z` 堆疊。
 * 若該收據先前已被 `Ctrl+Z` 消費過，回傳 `false` 以防雙重複原。
 */
export function consumeEditUndoToken(token: string | undefined): boolean {
  if (!token) return true;
  if (consumedTokens.has(token)) return false;
  markTokenConsumed(token);
  useEditUndoStore.getState().discardEditUndo(token);
  return true;
}

/** 快捷函式：執行最近一筆修改復原並彈出 Toast */
export function undoLastEdit(): Promise<boolean> {
  return useEditUndoStore.getState().undoLastEdit();
}

/** 快捷函式：查詢目前是否正在復原寫回中（供各 store 寫入前決定是否省略拍快照） */
export function isEditUndoing(): boolean {
  return suppressDepth > 0 || useEditUndoStore.getState().isUndoing;
}

/**
 * 快捷函式：在不記錄進 `editUndoStore` 的保護下執行既有復原回呼（例如 Toast 上的「復原」鈕），
 * 避免既有 Toast 復原又把還原動作當成一次新編輯壓進 `Ctrl+Z` 堆疊。
 */
export async function runWithoutEditUndo<T>(fn: () => Promise<T>): Promise<T> {
  suppressDepth += 1;
  if (!useEditUndoStore.getState().isUndoing) {
    useEditUndoStore.setState({ isUndoing: true });
  }
  try {
    return await fn();
  } finally {
    suppressDepth = Math.max(0, suppressDepth - 1);
    if (suppressDepth === 0) {
      useEditUndoStore.setState({ isUndoing: false });
    }
  }
}
