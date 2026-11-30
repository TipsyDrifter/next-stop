/**
 * useNotesKeyboard——旅客筆記頁的「導航模式」按鍵表（車次①契約 §5.6；scope `notes`）。
 *
 * 鍵位本身由 registry 決定（`src/lines/notes.manifest.ts` 的 hotkeys → `resolveHotkey("notes", e)`）；
 * 這裡只做「id → 動作」的接線，動作由 NotesView 依子畫面（收件匣／筆記）分派。
 * `pnpm probe:hotkeys` 牙齒 3／4 要求每個 wired 的 `notes.*` id 以字串字面值出現在本檔、且本檔沒有 registry
 * 沒登錄的 id（本檔任何引號字串都不要以那個前綴加點開頭，否則會被當成 id 對帳）。
 *
 * 鐵則（與 useTodayKeyboard 同）：
 *   1. 組字中（IME，isComposing／keyCode 229）一律不攔
 *   2. target 是 input／textarea／select／contentEditable 時整張表停用（輸入框自理：內文 Esc 回閱讀、小浮層 Esc 收起）
 *   3. 聚焦中的 <button> 上的 Enter／Space 讓按鈕自己啟動
 *   4. Ctrl／Alt 組合鍵不在本表（registry 沒有不放寬 Ctrl 的 notes 鍵）⇒ resolveHotkey 回 null 放行給全域
 *
 * `disabled`＝小浮層（排某天／掛進列車／掛上路線／換掛／改日期）開著：整張表停用，只留 Esc 收起浮層
 * （浮層裡的 chip 是 button，按 T 不能被當成「排今天」）。
 */
import type { KeyboardEvent } from "react";
import type { NoteListItem } from "../../data/noteRepository";
import { noteTitle } from "../../domain/notes";
import { buildNoteTree, collectNoteSubtreeIds } from "../../domain/notesTree";
import { useNotesStore } from "../../store/notesStore";
import { useUiStore } from "../../store/uiStore";
import { isEditableTarget, resolveHotkey } from "../shell/hotkeys";
import { notesFlush } from "./notesFlush";

export interface NotesKeyActions {
  /** ↑↓：收件匣／筆記列表移動選取 */
  move(delta: 1 | -1): void;
  /** Enter：收件匣＝焦點移到去處列第一顆；筆記＝內文進編輯（D-筆-24） */
  open(): void;
  /** T：筆記＝變待辦（開預覽）；車票＝排今天 */
  todo(): void;
  /** Shift+T：車票＝排明天 */
  tomorrow(): void;
  /** N：收件匣筆記＝留作筆記 */
  keep(): void;
  /** L：收件匣車票＝開「掛進列車」浮層 */
  attach(): void;
  /** R：收件匣車票＝開「掛上路線」浮層 */
  route(): void;
  /** Delete：刪除選中的那一則／張（可復原） */
  del(): void;
  /** /：筆記＝焦點到搜尋框 */
  search(): void;
  /** Esc：收起小浮層／編輯回閱讀；回傳有沒有處理（沒處理就不吃掉這顆鍵） */
  escape(): boolean;
  /* ── 車次②（契約 §5.6）：選填；沒給＝這顆鍵放行不吃（NotesView 依子畫面給：D 只在收件匣、其餘只在日記頁） ── */
  /** D：收件匣筆記＝記成日記 */
  toDiary?(): void;
  /** ←／→：日記頁翻日 */
  stepDay?(dir: 1 | -1): void;
  /** Shift+←／Shift+→：足跡欄獨立翻日 */
  stepFp?(dir: 1 | -1): void;
  /** Home：日記回到今天 */
  today?(): void;
  /** B：足跡回到本文那天 */
  fpBack?(): void;
  /** G：開大日期的挑選器 */
  pick?(): void;
  /** W：寫日記／補記／再寫一篇（草稿已開＝焦點到內文框） */
  write?(): void;
  /* ── 車次③（契約 §5.6）：選填；NotesView 只在荷札子畫面（section==="tags"）給 ── */
  /** F2：改名目前的荷札 */
  rename?(): void;
  /** M：併入…（開併入挑選） */
  merge?(): void;
  /** Backspace：有「回到剛才」就回去並回 true；沒有回 false＝放行不吃 */
  tagBack?(): boolean;
}

/** 選填動作：有給才吃掉這顆鍵 */
function run(e: KeyboardEvent<HTMLElement>, fn: (() => void) | undefined): void {
  if (!fn) return;
  e.preventDefault();
  fn();
}

function focusNotesListDom(): void {
  if (typeof document === "undefined") return;
  document.querySelector<HTMLElement>(".ns-notes-list")?.focus({ preventScroll: true });
}

function isNotesTreeMode(): boolean {
  const st = useNotesStore.getState();
  return !(st.notesQuery.query ?? "").trim() && st.notesTagKeys.length === 0;
}

/** 計算目前桌機筆記列表的實際可視順序 id 清單（樹模式依展開狀態前序攤平；搜尋／荷札篩選維持平面順序） */
export function visibleDesktopNoteIds(): string[] {
  const st = useNotesStore.getState();
  if (isNotesTreeMode()) {
    return buildNoteTree(st.notes, st.notesSort, st.collapsedNoteIds).flatRows.map((r) => r.item.id);
  }
  return st.notes.map((n) => n.id);
}

/**
 * 桌機筆記刪除統一入口（含子頁面樹感知與二次確認）：
 *   - 若該筆記底下有子頁面，彈共用 `ConfirmDialog` 確認「一併刪除『標題』與底下 N 頁子筆記？」，確認後呼叫 `deleteNoteSubtree`。
 *   - 若無子頁面，先將選取交給可視鄰居再刪除（6 秒內可復原）。
 */
export function confirmOrDeleteNote(
  id: string,
  opts?: { knownNotes?: readonly NoteListItem[]; onSingleDelete?: (id: string) => void },
): void {
  if (!id) return;
  const st = useNotesStore.getState();
  const pool = opts?.knownNotes && opts.knownNotes.length >= st.notes.length ? opts.knownNotes : st.notes;
  const fullTree = buildNoteTree(pool, st.notesSort);
  const subIds = collectNoteSubtreeIds(fullTree.childrenByParent, id);
  const target = fullTree.byId.get(id) ?? st.notes.find((n) => n.id === id) ?? null;

  const selectSurvivingNeighbor = (removingIds: ReadonlySet<string>) => {
    const curSt = useNotesStore.getState();
    if (!curSt.selectedNoteId || !removingIds.has(curSt.selectedNoteId)) return;
    const flat = visibleDesktopNoteIds();
    const anchorIdx = Math.max(0, flat.indexOf(id));
    let nextId: string | null = null;
    for (let i = anchorIdx + 1; i < flat.length; i++) {
      if (!removingIds.has(flat[i])) {
        nextId = flat[i];
        break;
      }
    }
    if (!nextId) {
      for (let i = anchorIdx - 1; i >= 0; i--) {
        if (!removingIds.has(flat[i])) {
          nextId = flat[i];
          break;
        }
      }
    }
    curSt.selectNote(nextId);
    focusNotesListDom();
  };

  if (subIds.length > 0) {
    const title = target ? noteTitle(target) : "無題筆記";
    useUiStore.getState().askConfirm({
      title: `一併刪除「${title}」與底下 ${subIds.length} 頁子筆記？`,
      body: "6 秒內可按下方復原鈕整棵找回，30 天內也可在「最近刪除」撿回。",
      confirmLabel: "一併刪除",
      danger: true,
      onConfirm: () => {
        void (async () => {
          await notesFlush.fn?.();
          const latestSt = useNotesStore.getState();
          const latestPool =
            opts?.knownNotes && opts.knownNotes.length >= latestSt.notes.length
              ? opts.knownNotes
              : latestSt.notes;
          const latestTree = buildNoteTree(latestPool, latestSt.notesSort);
          const removing = new Set([id, ...collectNoteSubtreeIds(latestTree.childrenByParent, id)]);
          selectSurvivingNeighbor(removing);
          await useNotesStore.getState().deleteNoteSubtree(id);
        })();
      },
    });
    return;
  }

  if (opts?.onSingleDelete) {
    opts.onSingleDelete(id);
    return;
  }

  void (async () => {
    await notesFlush.fn?.();
    selectSurvivingNeighbor(new Set([id]));
    await useNotesStore.getState().deleteNoteSubtree(id);
  })();
}

function moveInNotesSection(delta: 1 | -1): boolean {
  const st = useNotesStore.getState();
  if (st.section !== "notes") return false;
  const visibleIds = visibleDesktopNoteIds();
  if (!visibleIds.length) return true;
  let i = st.selectedNoteId ? visibleIds.indexOf(st.selectedNoteId) : -1;
  i = i < 0 ? (delta > 0 ? 0 : visibleIds.length - 1) : Math.min(visibleIds.length - 1, Math.max(0, i + delta));
  const nextId = visibleIds[i];
  if (!nextId) return true;
  void (async () => {
    await notesFlush.fn?.();
    useNotesStore.getState().selectNote(nextId);
    focusNotesListDom();
  })();
  return true;
}

function stepNoteTreeCollapseOrExpand(dir: -1 | 1): boolean {
  const st = useNotesStore.getState();
  if (st.section !== "notes" || !isNotesTreeMode() || !st.selectedNoteId) return false;
  const tree = buildNoteTree(st.notes, st.notesSort, st.collapsedNoteIds);
  const row = tree.flatRows.find((r) => r.item.id === st.selectedNoteId);
  if (!row) return false;

  if (dir === -1) {
    if (row.hasChildren && !row.collapsed) {
      st.setNoteCollapsed(row.item.id, true);
      focusNotesListDom();
      return true;
    }
    if (row.ancestorIds.length > 0) {
      const parentId = row.ancestorIds[row.ancestorIds.length - 1];
      void (async () => {
        await notesFlush.fn?.();
        useNotesStore.getState().selectNote(parentId);
        focusNotesListDom();
      })();
      return true;
    }
    return false;
  }

  if (row.hasChildren && row.collapsed) {
    st.setNoteCollapsed(row.item.id, false);
    focusNotesListDom();
    return true;
  }
  if (row.hasChildren && !row.collapsed) {
    const firstChild = tree.childrenByParent.get(row.item.id)?.[0];
    if (firstChild) {
      void (async () => {
        await notesFlush.fn?.();
        useNotesStore.getState().selectNote(firstChild.id);
        focusNotesListDom();
      })();
      return true;
    }
  }
  return false;
}

export function useNotesKeyboard(a: NotesKeyActions, disabled = false) {
  return (e: KeyboardEvent<HTMLElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (isEditableTarget(e.target)) return;
    const hk = resolveHotkey("notes", e);
    if (disabled) {
      if (hk?.id === "notes.escape" && a.escape()) {
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }
    const onButton = e.target instanceof HTMLElement && e.target.tagName === "BUTTON";
    if (onButton && (e.key === "Enter" || e.key === " ")) return;

    // 筆記子畫面樹狀列表：左右鍵收合／展開母筆記（若使用者自訂改了日記翻日鍵，原生左右鍵在列表導航仍可用）
    if (
      useNotesStore.getState().section === "notes" &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !e.shiftKey &&
      (e.key === "ArrowLeft" || e.key === "ArrowRight")
    ) {
      if (stepNoteTreeCollapseOrExpand(e.key === "ArrowLeft" ? -1 : 1)) {
        e.preventDefault();
      }
      return;
    }

    if (!hk) return;
    switch (hk.id) {
      case "notes.move.up":
        e.preventDefault();
        if (!moveInNotesSection(-1)) a.move(-1);
        break;
      case "notes.move.down":
        e.preventDefault();
        if (!moveInNotesSection(1)) a.move(1);
        break;
      case "notes.open":
        e.preventDefault();
        a.open();
        break;
      case "notes.inbox.todo":
        e.preventDefault();
        a.todo();
        break;
      case "notes.inbox.tomorrow":
        e.preventDefault();
        a.tomorrow();
        break;
      case "notes.inbox.keep":
        e.preventDefault();
        a.keep();
        break;
      case "notes.inbox.attach":
        e.preventDefault();
        a.attach();
        break;
      case "notes.inbox.route":
        e.preventDefault();
        a.route();
        break;
      case "notes.delete": {
        e.preventDefault();
        const st = useNotesStore.getState();
        if (st.section === "notes" && st.selectedNoteId) {
          confirmOrDeleteNote(st.selectedNoteId);
        } else {
          a.del();
        }
        break;
      }
      case "notes.search":
        e.preventDefault();
        a.search();
        break;
      case "notes.escape":
        if (a.escape()) {
          e.preventDefault();
          e.stopPropagation();
        }
        break;
      case "notes.inbox.diary":
        run(e, a.toDiary);
        break;
      case "notes.diary.prev":
        if (a.stepDay) run(e, () => a.stepDay!(-1));
        else if (stepNoteTreeCollapseOrExpand(-1)) e.preventDefault();
        break;
      case "notes.diary.next":
        if (a.stepDay) run(e, () => a.stepDay!(1));
        else if (stepNoteTreeCollapseOrExpand(1)) e.preventDefault();
        break;
      case "notes.diary.fp.prev":
        run(e, a.stepFp && (() => a.stepFp!(-1)));
        break;
      case "notes.diary.fp.next":
        run(e, a.stepFp && (() => a.stepFp!(1)));
        break;
      case "notes.diary.today":
        run(e, a.today);
        break;
      case "notes.diary.fp.back":
        run(e, a.fpBack);
        break;
      case "notes.diary.pick":
        run(e, a.pick);
        break;
      case "notes.diary.write":
        run(e, a.write);
        break;
      case "notes.tags.rename":
        run(e, a.rename);
        break;
      case "notes.tags.merge":
        run(e, a.merge);
        break;
      case "notes.tags.back":
        if (a.tagBack && a.tagBack()) e.preventDefault();
        break;
    }
  };
}
