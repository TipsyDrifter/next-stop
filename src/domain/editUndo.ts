/**
 * editUndo — 跨模組輕量 Ctrl+Z（macOS ⌘Z）最近修改復原棧的純領域核心（v1.47 D-1.47-2）。
 *
 * 零 React／零 DOM／零 Tauri 依賴，符合《程式庫索引》§1 領域層純淨鐵律。
 *
 * 設計契約：
 *   1. 有界記憶體堆疊（預設上限 20 步），避免長時間不關機佔用過多記憶體；
 *   2. 內建重入保護旗標（`undoing`）：執行復原寫回資料庫期間，所有新觸發的 `pushEditUndoEntry`
 *      一律靜默忽略，防止復原動作自己再把自己壓回堆疊造成無限循環；
 *   3. 跨模組通用介面（`label` + `undo` + 選填 `scope`），車票詳情（`nodeStore`）與
 *      售票口帳目（`ticketStore`）共用同一支復原棧。
 */

/** 復原棧最大深度上限（超出時自動淘汰最舊一筆） */
export const EDIT_UNDO_MAX_DEPTH = 20;

export interface EditUndoEntry {
  /** 顯示於 Toast 的簡短操作說明（不含「已復原：」前綴，例：「修改標題」「修改乘車日」「修改帳目」） */
  label: string;
  /** 執行還原（支援同步或非同步） */
  undo: () => void | Promise<void>;
  /** 選填：所屬模組識別（例："node" | "ticket"） */
  scope?: string;
  /** 選填：唯一收據識別碼（當使用者改由 Toast「復原」鈕觸發時，可將同一筆從堆疊移除防重複復原） */
  token?: string;
  /** 記錄時間戳（ms） */
  at?: number;
}

export interface EditUndoStackState {
  readonly stack: readonly EditUndoEntry[];
  readonly undoing: boolean;
}

export function createEditUndoState(): EditUndoStackState {
  return { stack: [], undoing: false };
}

/**
 * 壓入一筆可復原修改。
 * 若目前正處於 `undoing === true`（正在執行復原寫回），直接原樣退回以防重入循環。
 */
export function pushEditUndoEntry(
  state: EditUndoStackState,
  entry: EditUndoEntry,
  maxDepth: number = EDIT_UNDO_MAX_DEPTH,
): EditUndoStackState {
  if (state.undoing) return state;
  const limit = Math.max(1, Math.floor(maxDepth));
  const nextStack = state.stack.length >= limit
    ? [...state.stack.slice(-(limit - 1)), entry]
    : [...state.stack, entry];
  return { stack: nextStack, undoing: false };
}

/**
 * 取出最近一筆待復原項目並進入 `undoing = true` 重入保護態。
 * 若堆疊為空或已在復原中，回傳 `entry: null` 且狀態不動。
 */
export function popEditUndoEntry(state: EditUndoStackState): {
  entry: EditUndoEntry | null;
  next: EditUndoStackState;
} {
  if (state.undoing || state.stack.length === 0) {
    return { entry: null, next: state };
  }
  const entry = state.stack[state.stack.length - 1];
  return {
    entry,
    next: {
      stack: state.stack.slice(0, -1),
      undoing: true,
    },
  };
}

/** 結束復原重入保護態 */
export function finishEditUndo(state: EditUndoStackState): EditUndoStackState {
  if (!state.undoing) return state;
  return { ...state, undoing: false };
}

/** 組合復原成功 Toast 文案 */
export function formatEditUndoToast(label: string): string {
  const clean = label.trim();
  return clean ? `已復原：${clean}` : "已復原上一步修改";
}
