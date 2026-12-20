/**
 * MobileNotePage——手機的筆記整頁（車次①契約 §5.3；D-筆-1／6／24；原型 app.js mobNotePage＋noteEditor 的 mob 分支）。
 *
 * 由上而下：左上「‹ 筆記」返回 → metaline（掛在哪・日期，各開一個底部面板）→ 標題（選填）
 *   → 內文讀寫兩態 → 底部「變待辦」「記成日記」「刪除」＋字數。
 * 「記成日記」（車次② 0-10）：先送出去抖中的字，再回列表、store.noteToDiary（就地改 kind；歸屬日＝筆記寫下那天）
 *   ——與刪除同法先關頁：那則已不是筆記，留在整頁上只會變成看得到、改不到的空殼。
 *
 * 讀寫兩態（D-筆-24）：閱讀態＝Markdown 排版（車次④，MobileMdBody）；點一下進打字框；
 *   打字框失焦（點外面）或按返回＝回閱讀並存檔。
 * 存檔：本地 state 即時反映打字，去抖 500ms 呼叫 store.saveNote；失焦／返回／卸載（切 tab）立即送。
 *   所有存檔排成一條 promise 鏈依序送——新筆記第一次存檔是 create，第二次必須等它回來（拿到 id）才是 update，
 *   否則連打會建出兩則。是不是草稿在鏈上**輪到時**才讀 store（不是排進去時）。
 * 新筆記（draftNew）：不打字就離開＝丟棄、不落庫、不吐 toast（原型施工決定 14）；掛在哪／日期在第一次存檔前不可改。
 *
 * 顯示用的那一則：store.notes 裡找；找不到時沿用上一次看到的（例：路線篩選開著、把它換掛到別條路線後，
 *   重載的列表裡就沒有它了——頁面不該因此自己關掉）。真正要關頁的兩種情況由本頁自己判：
 *   刪除（按鈕）與變待辦確定（預覽關掉時那則已不在）。
 *
 * 車次③（契約 §5.5、0-13）：
 *   - 閱讀態＝MobileMdBody（車次④：Markdown 排版，與桌機 MdBody 同一支；`#荷札` 變行內小牌，點了＝荷札清單頁，「回到剛才」回這一則；連結開系統瀏覽器、點了不進編輯）。
 *   - 編輯中底部一條 MobileTagToolbar：「#」開點選器（插入模式，插在按下時的游標處）；直接打 `#` 也有游標處建議。
 *     點選器開著時打字框失焦不算離開編輯（插完把焦點與游標放回來）。
 *   - 離開編輯（返回／記成日記／打字框失焦）＝存檔鏈送完後 `tagStore.syncNoteTags(id, body)`：內文是正本，
 *     解析一次掛多的、摘少的（不是每一次去抖存檔都解析——打到一半的 `#難` 不建）。
 *
 * UI 丙-6 S9：「改日期」面板給 `backId`＝殼換 MSheet、跟本檔登記的 `notes.notePage.date` 合併成一層（返回鍵按一次只關面板、整頁還在）。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { NoteListItem, NotePatch } from "../../../data/noteRepository";
import { attachmentEntityKey } from "../../../domain/attachments";
import { extractNoteAttachmentIds, toggleMarkdownTaskAtLine } from "../../../domain/markdown";
import { fmtMonthDay, noteTitle } from "../../../domain/notes";
import {
  buildNoteTree,
  canSetNoteParent,
  collectNoteSubtreeIds,
  noteBreadcrumbs,
} from "../../../domain/notesTree";
import { addDays, dayKeyOf, todayKey } from "../../../lib/date";
import { useAttachmentStore } from "../../../store/attachmentStore";
import { useNodeStore } from "../../../store/nodeStore";
import { useNotesStore } from "../../../store/notesStore";
import { useTagStore } from "../../../store/tagStore";
import { useUiStore } from "../../../store/uiStore";
import { AttachmentCountBadge } from "../../common/attachments/AttachmentCountBadge";
import { MobileAttachPicker } from "../../common/MobileAttachPicker";
import { MobileDatePicker } from "../../common/MobileDatePicker";
import { MSheet } from "../../common/MSheet";
import { RouteRoundel } from "../../common/RouteRoundel";
import { EntityTagPills } from "../../common/TagPills";
import { useBackLayer } from "../../mobile/backStack";
import { NoteToc, applyNoteSnippet, useNotePhotoInsert, type NoteSnippetKind } from "../editor";
import { resolveLeaveNote } from "../leaveSync";
import { NoteExternalUpdateBar } from "../NoteExternalUpdateBar";
import { notesFlush } from "../notesFlush";
import { useNoteExternalUpdate } from "../useNoteExternalUpdate";
import { shiftIsoToDay } from "./dayKeys";
import { MobileMdBody } from "./MobileMdBody";
import { rememberNoteTitles } from "./MobileNoteList";
import { IconCheck, insertTagsAt } from "./mobileTagBits";
import { MobileTagToolbar } from "./MobileTagToolbar";

const WEEK = ["日", "一", "二", "三", "四", "五", "六"];
function weekday(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  return WEEK[new Date(y, m - 1, d).getDay()];
}

/** 字數：去掉空白後的字元數（原型 charCount） */
function charCount(s: string): number {
  return s.replace(/\s/g, "").length;
}

export interface MobileNotePageProps {
  onBack(): void;
  /** 閱讀態的行內小牌：進荷札清單頁（MobileNotes 負責「回到剛才」把整頁再打開）；noteId＝這一則（草稿還沒存＝null） */
  onOpenTag(key: string, noteId: string | null): void;
}

export function MobileNotePage({ onBack, onOpenTag }: MobileNotePageProps) {
  const selectedNoteId = useNotesStore((s) => s.selectedNoteId);
  const draftNew = useNotesStore((s) => s.draftNew);
  const editing = useNotesStore((s) => s.editing);
  const hasPreview = useNotesStore((s) => s.preview !== null);
  const notes = useNotesStore((s) => s.notes);
  const notesSort = useNotesStore((s) => s.notesSort);
  const found = useNotesStore((s) => (s.selectedNoteId ? (s.notes.find((n) => n.id === s.selectedNoteId) ?? null) : null));
  const setEditing = useNotesStore((s) => s.setEditing);
  const selectNote = useNotesStore((s) => s.selectNote);
  const setNoteDate = useNotesStore((s) => s.setNoteDate);
  const setNoteAttach = useNotesStore((s) => s.setNoteAttach);
  const deleteNote = useNotesStore((s) => s.deleteNote);
  const deleteNoteSubtree = useNotesStore((s) => s.deleteNoteSubtree);
  const createSubpage = useNotesStore((s) => s.createSubpage);
  const moveNoteInTree = useNotesStore((s) => s.moveNoteInTree);
  const materializeDraftNote = useNotesStore((s) => s.materializeDraftNote);
  const noteToDiary = useNotesStore((s) => s.noteToDiary);
  const openPreviewFromNotePage = useNotesStore((s) => s.openPreviewFromNotePage);
  const routes = useNodeStore((s) => s.routes);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const attCounts = useAttachmentStore((s) => s.counts);

  rememberNoteTitles(notes);

  /* 顯示用的那一則（見檔頭）＋換掛後的就地覆寫 */
  const lastNote = useRef<NoteListItem | null>(found);
  if (found) lastNote.current = found;
  const note = found ?? (selectedNoteId && lastNote.current?.id === selectedNoteId ? lastNote.current : null);

  const tree = useMemo(() => {
    const list = note && !notes.some((x) => x.id === note.id) ? [...notes, note] : notes;
    return buildNoteTree(list, notesSort);
  }, [notes, note, notesSort]);

  const ancestors = useMemo(() => (note ? noteBreadcrumbs(tree.byId, note.id) : []), [tree, note]);
  const directChildren = useMemo(() => (note ? (tree.childrenByParent.get(note.id) ?? []) : []), [tree, note]);
  const descendantIds = useMemo(
    () => (note ? collectNoteSubtreeIds(tree.childrenByParent, note.id) : []),
    [tree, note],
  );
  const effectiveParentId = note ? (tree.effectiveParentById.get(note.id) ?? null) : null;

  const [title, setTitle] = useState(note?.title ?? "");
  const [body, setBody] = useState(note?.body ?? "");
  const [pop, setPop] = useState<"attach" | "date" | "parent" | null>(null);
  const [parentQuery, setParentQuery] = useState("");
  const latest = useRef({ title, body });
  latest.current = { title, body };
  const saved = useRef({ title: note?.title ?? "", body: note?.body ?? "" });
  const inited = useRef(!!note || draftNew);
  const activeNoteKeyRef = useRef<string | null>(selectedNoteId);
  const wasDraftRef = useRef<boolean>(draftNew);
  const chain = useRef<Promise<void>>(Promise.resolve());
  /** 有字沒存成功（saveNote 回 false）：離開編輯時以本地為準，別讓 store 的舊值把本地的字換掉（leaveSync） */
  const saveFailed = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const pendingTimer = useRef(false);
  const titleFocused = useRef(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const bodyWrapRef = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const leaving = useRef(false);
  /** 變待辦預覽是從本頁開的（記那則的 id）：預覽關掉時若這則已不在＝已變成車票，關頁 */
  const fromPreview = useRef<string | null>(null);

  const ext = useNoteExternalUpdate({
    id: note?.id ?? null,
    remote: note ? { title: note.title, body: note.body, updatedAt: note.updated_at } : null,
    local: { title, body },
    editing,
    isTitleFocused: () =>
      titleFocused.current ||
      (document.activeElement instanceof HTMLInputElement && document.activeElement.classList.contains("ns-notes-mtitlein")),
    hasPendingLocalSave: () =>
      pendingTimer.current ||
      saveFailed.current ||
      latest.current.title !== saved.current.title ||
      latest.current.body !== saved.current.body,
    cancelPendingSave: () => {
      window.clearTimeout(timer.current);
      pendingTimer.current = false;
    },
    applyLocal: (next) => {
      latest.current = { ...next };
      saved.current = { ...next };
      setTitle(next.title);
      setBody(next.body);
    },
    persistSnapshot: async (targetId, next) => {
      const st = useNotesStore.getState();
      if (st.selectedNoteId !== targetId) st.selectNote(targetId);
      saved.current = { ...next };
      const ok = await useNotesStore.getState().saveNote({ title: next.title, body: next.body });
      saveFailed.current = !ok;
      return ok;
    },
  });

  // 打開時 store 還沒載到這一則（少見）：載到的第一刻補初值
  useEffect(() => {
    if (inited.current || !note) return;
    inited.current = true;
    const initSnap = { title: note.title ?? "", body: note.body };
    setTitle(initSnap.title);
    setBody(initSnap.body);
    latest.current = { ...initSnap };
    saved.current = { ...initSnap };
    ext.recordLocalCommit(initSnap);
  }, [note, ext.recordLocalCommit]);

  // 麵包屑／子頁面／新增子頁切換 selectedNoteId 時，無縫重置本地標題與內文（排除 draftNew 首次落庫的原地賦 id）
  useLayoutEffect(() => {
    if (wasDraftRef.current && activeNoteKeyRef.current === null && selectedNoteId !== null) {
      activeNoteKeyRef.current = selectedNoteId;
      wasDraftRef.current = false;
      syncedBody.current = latest.current.body;
      return;
    }
    if (selectedNoteId === activeNoteKeyRef.current && draftNew === wasDraftRef.current) return;

    activeNoteKeyRef.current = selectedNoteId;
    wasDraftRef.current = draftNew;
    window.clearTimeout(timer.current);
    pendingTimer.current = false;
    saveFailed.current = false;
    setPop(null);
    setParentQuery("");

    const st = useNotesStore.getState();
    const target = selectedNoteId ? (st.notes.find((x) => x.id === selectedNoteId) ?? null) : null;
    lastNote.current = target;
    inited.current = !!target || draftNew;
    const snap = { title: target?.title ?? "", body: target?.body ?? "" };
    latest.current = { ...snap };
    saved.current = { ...snap };
    syncedBody.current = target?.body ?? null;
    setTitle(snap.title);
    setBody(snap.body);
    ext.recordLocalCommit(snap);

    const scroller = typeof document !== "undefined" ? document.querySelector<HTMLElement>(".m-page.ns-notes-m") : null;
    if (scroller) scroller.scrollTop = 0;
  }, [selectedNoteId, draftNew, ext.recordLocalCommit]);

  /** 排一次存檔到鏈尾；回傳鏈尾（await 它＝之前排的全部送完） */
  const enqueueSave = (): Promise<void> => {
    window.clearTimeout(timer.current);
    pendingTimer.current = false;
    if (ext.hasConflictRef.current) return chain.current;
    chain.current = chain.current
      .then(async () => {
        if (ext.hasConflictRef.current) return;
        const cur = latest.current;
        const st = useNotesStore.getState();
        if (st.draftNew) {
          if (!cur.title.trim() && !cur.body.trim()) return; // 空筆記不建
          saved.current = { ...cur };
          ext.recordLocalCommit(cur);
          if (!(await st.saveNote({ title: cur.title, body: cur.body }))) saveFailed.current = true;
          return;
        }
        if (!st.selectedNoteId) return;
        const patch: NotePatch = {};
        if (cur.title !== saved.current.title) patch.title = cur.title;
        if (cur.body !== saved.current.body) patch.body = cur.body;
        if (patch.title === undefined && patch.body === undefined) return;
        saved.current = { ...cur };
        ext.recordLocalCommit(cur);
        if (!(await st.saveNote(patch))) saveFailed.current = true;
      })
      .catch((e) => console.warn("MobileNotePage 存檔失敗", e));
    return chain.current;
  };
  const scheduleSave = () => {
    if (ext.hasConflictRef.current) return;
    window.clearTimeout(timer.current);
    pendingTimer.current = true;
    timer.current = window.setTimeout(() => void enqueueSave(), 500);
  };

  const resolveOnLeaveRef = useRef(ext.resolveOnLeaveIfNeeded);
  resolveOnLeaveRef.current = ext.resolveOnLeaveIfNeeded;
  const flushOrResolveLeave = async (): Promise<void> => {
    if (ext.hasConflictRef.current) {
      await resolveOnLeaveRef.current();
      return;
    }
    await enqueueSave();
  };

  /** 上一次解析荷札時的內文（同一份不重送；契約 0-13） */
  const syncedBody = useRef<string | null>(note?.body ?? null);
  /** 離開編輯：存檔鏈送完後解析內文的 #荷札（新筆記第一次存檔後才有 id，所以在鏈尾讀） */
  const syncTags = () => {
    const id = useNotesStore.getState().selectedNoteId;
    if (!id) return;
    // 編輯期間別台後寫贏了（store 的字和本地不同、本地又沒有沒送出的字）⇒ 本地換成 store 的、荷札依 store 的內文（leaveSync）
    const unsent =
      saveFailed.current || latest.current.title !== saved.current.title || latest.current.body !== saved.current.body;
    const r = resolveLeaveNote(id, latest.current, unsent, ext.hasConflictRef.current);
    if (r.remote) {
      const isTitleIn =
        titleFocused.current ||
        (document.activeElement instanceof HTMLInputElement && document.activeElement.classList.contains("ns-notes-mtitlein"));
      const next = { title: isTitleIn ? latest.current.title : r.title, body: r.body };
      latest.current = next;
      saved.current = { ...next };
      ext.recordLocalCommit(next);
      setTitle(next.title);
      setBody(next.body);
    }
    if (ext.hasConflictRef.current) return;
    const b = r.body;
    if (b === syncedBody.current) return;
    syncedBody.current = b;
    void useTagStore.getState().syncNoteTags(id, b);
  };

  /** 插入荷札／結構片段後要放回去的游標或選取範圍（下一次 render 後設） */
  const pendingSel = useRef<{ start: number; end: number } | null>(null);
  useLayoutEffect(() => {
    const ta = taRef.current;
    const sel = pendingSel.current;
    if (!ta || !sel) return;
    pendingSel.current = null;
    const a = Math.max(0, Math.min(ta.value.length, sel.start));
    const b = Math.max(a, Math.min(ta.value.length, sel.end));
    ta.setSelectionRange(a, b);
  }, [body]);

  /** 工具列／點選器改了內文：更新、排存檔、焦點與游標放回打字框 */
  const applyEdit = (next: { text: string; caret?: number; selStart?: number; selEnd?: number }) => {
    const start = next.selStart ?? next.caret ?? next.text.length;
    const end = next.selEnd ?? next.caret ?? start;
    setBody(next.text);
    latest.current = { ...latest.current, body: next.text };
    scheduleSave();
    pendingSel.current = { start, end };
    const ta = taRef.current;
    if (ta) {
      ta.focus();
      if (ta.value === next.text) ta.setSelectionRange(start, end);
    } else setEditing(true);
  };

  const handleInsertSnippet = (kind: NoteSnippetKind) => {
    const ta = taRef.current;
    const cur = latest.current.body;
    const s = ta ? ta.selectionStart : cur.length;
    const e = ta ? ta.selectionEnd : cur.length;
    const res = applyNoteSnippet(cur, s, e, kind);
    applyEdit({ text: res.text, selStart: res.selStart, selEnd: res.selEnd });
  };

  const photoInsert = useNotePhotoInsert({
    taRef,
    getBody: () => latest.current.body,
    onChangeBody: (nextBody) => {
      latest.current = { ...latest.current, body: nextBody };
      setBody(nextBody);
      void enqueueSave().then(syncTags);
    },
    entityId: note?.id ?? selectedNoteId,
    ensureEntityId: async () => {
      const existingId = useNotesStore.getState().selectedNoteId;
      if (existingId) return existingId;
      const createdId = await materializeDraftNote({
        title: latest.current.title,
        body: latest.current.body,
      });
      if (createdId) {
        saved.current = { ...latest.current };
        ext.recordLocalCommit(latest.current);
      }
      return createdId;
    },
  });

  // 掛載期間將本頁 flush 接上 notesFlush（閱讀態點擊 @路線／@日期 跨頁前自動存妥未送出修改），卸載立即送出
  useEffect(() => {
    const fn = () => flushOrResolveLeave();
    notesFlush.fn = fn;
    return () => {
      if (notesFlush.fn === fn) notesFlush.fn = null;
      window.clearTimeout(timer.current);
      if (!leaving.current) void flushOrResolveLeave();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 變待辦確定後這則已被 soft delete：store.confirmPreview 收預覽時把 selectedNoteId 清成 null（契約 §3.6 實作），
  // 取消則原樣留著 ⇒ 預覽關掉時選取已不是那則、或列表裡已沒它 ＝ 回列表
  useEffect(() => {
    const id = fromPreview.current;
    if (hasPreview || !id) return;
    fromPreview.current = null;
    const st = useNotesStore.getState();
    if (st.selectedNoteId !== id || !st.notes.some((n) => n.id === id)) {
      leaving.current = true;
      setEditing(false);
      selectNote(null);
      onBack();
    }
  }, [hasPreview, selectNote, setEditing, onBack]);

  // 打字框自動長高；進編輯時游標放末尾
  useLayoutEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = ta.scrollHeight + "px";
  }, [body, editing]);
  useEffect(() => {
    const ta = taRef.current;
    if (!editing || !ta) return;
    ta.focus();
    const end = ta.value.length;
    ta.setSelectionRange(end, end);
  }, [editing, selectedNoteId]);

  const back = async () => {
    leaving.current = true;
    await flushOrResolveLeave();
    syncTags();
    setEditing(false);
    selectNote(null); // 草稿還空著＝丟棄（store.selectNote 的規則）
    onBack();
  };

  /** 麵包屑／子頁面卡片跳轉：先存妥目前這頁並同步荷札，再切換選取 */
  const switchToNote = async (targetId: string) => {
    if (!targetId || targetId === useNotesStore.getState().selectedNoteId) return;
    await flushOrResolveLeave();
    syncTags();
    setEditing(false);
    selectNote(targetId);
  };

  /** 建立並進入子頁面（若目前為尚未落庫的 draftNew，先 materialize 取得母筆記 id） */
  const handleCreateSubpage = async () => {
    await flushOrResolveLeave();
    syncTags();
    let parentId = useNotesStore.getState().selectedNoteId;
    if (!parentId) {
      parentId = await materializeDraftNote({
        title: latest.current.title,
        body: latest.current.body,
      });
      if (parentId) {
        saved.current = { ...latest.current };
        ext.recordLocalCommit(latest.current);
      }
    }
    if (!parentId) return;
    await createSubpage(parentId);
  };

  const openParentPicker = async () => {
    await flushOrResolveLeave();
    let curId = useNotesStore.getState().selectedNoteId;
    if (!curId && (latest.current.title.trim() || latest.current.body.trim())) {
      curId = await materializeDraftNote({
        title: latest.current.title,
        body: latest.current.body,
      });
      if (curId) {
        saved.current = { ...latest.current };
        ext.recordLocalCommit(latest.current);
      }
    }
    if (!curId) return;
    setParentQuery("");
    setPop("parent");
  };

  const toTodo = async () => {
    await flushOrResolveLeave();
    const id = useNotesStore.getState().selectedNoteId;
    if (!id) return; // 空草稿：沒有東西可變
    setEditing(false);
    fromPreview.current = id;
    openPreviewFromNotePage(id);
  };

  const toDiary = async () => {
    leaving.current = true;
    await flushOrResolveLeave();
    const id = useNotesStore.getState().selectedNoteId;
    if (!id) {
      leaving.current = false; // 空草稿：沒有東西可記
      return;
    }
    syncTags(); // 記成日記不換 id（就地改 kind）；荷札跟著那一則走
    setEditing(false);
    selectNote(null);
    onBack();
    void noteToDiary(id);
  };

  const remove = async () => {
    window.clearTimeout(timer.current);
    pendingTimer.current = false;
    await chain.current;
    const id = useNotesStore.getState().selectedNoteId;
    if (!id) {
      leaving.current = true;
      setEditing(false);
      selectNote(null);
      onBack();
      return;
    }
    if (note && descendantIds.length > 0) {
      const targetTitle = noteTitle(note);
      const count = descendantIds.length;
      useUiStore.getState().askConfirm({
        title: `刪除「${targetTitle}」與子頁面？`,
        body: `這則筆記底下共有 ${count} 則子頁面，將一併刪除（6 秒內可整樹復原）。`,
        confirmLabel: "一併刪除",
        danger: true,
        onConfirm: () => {
          leaving.current = true;
          ext.hasConflictRef.current = false;
          setEditing(false);
          selectNote(null);
          onBack();
          void deleteNoteSubtree(id);
        },
      });
      return;
    }
    leaving.current = true;
    ext.hasConflictRef.current = false;
    setEditing(false);
    selectNote(null);
    onBack();
    void deleteNote(id);
  };

  /** 閱讀態直點核取方塊：不進編輯打字框，立即翻轉並存檔 */
  const handleToggleTask = (lineIndex: number) => {
    const res = toggleMarkdownTaskAtLine(latest.current.body, lineIndex);
    if (!res) return;
    latest.current = { ...latest.current, body: res.body };
    setBody(res.body);
    void enqueueSave().then(syncTags);
  };

  /** 燈箱修改圖說或移除相片：即時回寫 Markdown 並存檔 */
  const handleUpdateBodyFromLightbox = (updater: (prev: string) => string) => {
    const nextBody = updater(latest.current.body);
    if (nextBody === latest.current.body) return;
    latest.current = { ...latest.current, body: nextBody };
    setBody(nextBody);
    void enqueueSave().then(syncTags);
  };

  // 磨光① 返回層：本頁只在打開時掛 ⇒ 子頁一直 active；返回＝「‹ 筆記」（會存檔）。back() 是 async，
  //   存檔還在送時再按一下不重跑（leaving 已立）。日期挑選／上層筆記 sheet 登記在這裡（MSheet 同 id 合併成一層）
  useBackLayer("notes.notePage", true, () => {
    if (!leaving.current) void back();
  }, "page");
  useBackLayer("notes.notePage.date", pop === "date" && !!note, () => setPop(null), "sheet");
  useBackLayer("notes.parentPick", pop === "parent" && !!note, () => setPop(null), "dialog");

  const imeBusy = (e: KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229 || composing.current;

  /* metaline */
  const today = todayKey(dayStartHour);
  const day = note ? dayKeyOf(note.noted_at, dayStartHour) : today;
  const route = note?.route_id ? (routes.find((r) => r.id === note.route_id) ?? null) : null;
  const nodeLabel = note && note.node_kind && note.node_kind !== "route" ? note.node_name : null;
  const canMeta = !!note;
  const canSetParent = !!note || !!(title.trim() || body.trim());
  const sourceLabel = title.trim() || (note ? noteTitle(note) : "筆記");

  const parentCandidates = useMemo(() => {
    if (!note) return [];
    const qLower = parentQuery.trim().toLowerCase();
    return tree.flatRows.filter((r) => {
      if (!canSetNoteParent(tree.byId, note.id, r.item.id)) return false;
      if (!qLower) return true;
      return noteTitle(r.item).toLowerCase().includes(qLower);
    });
  }, [note, tree, parentQuery]);

  return (
    <div className="ns-notes-mpage">
      {photoInsert.fileInput}

      <div className="ns-notes-mback">
        <button type="button" className="b" onClick={() => void back()}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
            <path d="M10 3.5L5.5 8l4.5 4.5" />
          </svg>
          筆記
        </button>
      </div>

      <article className="ns-notes-msheetpage">
        <div className="ns-notes-mmetaline">
          <button
            type="button"
            className="ns-notes-mmetabtn"
            disabled={!canMeta}
            aria-label="掛在哪（換掛或摘掉）"
            onClick={() => setPop("attach")}
          >
            {note?.node_missing ? (
              <span className="faint">原本掛的地方已刪除</span>
            ) : route ? (
              <>
                <RouteRoundel route={route} size={15} className="ns-notes-mroundel xs" />
                <span>
                  {route.name}
                  {nodeLabel && <span className="faint"> › {nodeLabel}</span>}
                </span>
              </>
            ) : (
              <span>沒掛</span>
            )}
          </button>
          <span className="sep" aria-hidden>
            ・
          </span>
          <button
            type="button"
            className="ns-notes-mmetabtn"
            disabled={!canMeta}
            aria-label="改日期"
            onClick={() => setPop("date")}
          >
            {fmtMonthDay(day)}（{weekday(day)}）
          </button>
          {note && (
            <EntityTagPills
              entityType="note"
              entityId={note.id}
              max={3}
              compact
              className="ns-note-ext-metatags"
              onPick={(tagKey) => onOpenTag(tagKey, note.id)}
            />
          )}
        </div>

        {ancestors.length > 0 && (
          <nav className="ns-notes-mcrumbs" aria-label="上層筆記路徑">
            {ancestors.map((anc, idx) => (
              <span key={anc.id} className="ns-notes-mcrumb-seg">
                {idx === 0 ? (
                  <span className="ns-notes-mcrumb-lead" aria-hidden="true">‹</span>
                ) : (
                  <span className="ns-notes-mcrumb-sep" aria-hidden="true">›</span>
                )}
                <button
                  type="button"
                  className="ns-notes-mcrumb-btn"
                  onClick={() => void switchToNote(anc.id)}
                >
                  {noteTitle(anc)}
                </button>
              </span>
            ))}
          </nav>
        )}

        <NoteExternalUpdateBar
          update={ext.externalUpdate}
          localTitle={title}
          localBody={body}
          onMergeBoth={ext.mergeBoth}
          onApplyRemote={ext.applyRemote}
          onKeepLocal={ext.keepLocal}
        />

        <input
          className="ns-notes-mtitlein"
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            latest.current = { ...latest.current, title: e.target.value };
            scheduleSave();
          }}
          onFocus={() => {
            titleFocused.current = true;
          }}
          onBlur={() => {
            titleFocused.current = false;
            void enqueueSave();
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || imeBusy(e)) return;
            e.preventDefault();
            setEditing(true);
          }}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          placeholder="標題（可不寫）"
          aria-label="標題"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="next"
        />

        <div className="ns-notes-mbodywrap" ref={bodyWrapRef}>
          {editing ? (
            <textarea
              ref={taRef}
              className="ns-notes-mta"
              value={body}
              onChange={(e) => {
                setBody(e.target.value);
                latest.current = { ...latest.current, body: e.target.value };
                scheduleSave();
              }}
              onPaste={photoInsert.handlePaste}
              onDrop={photoInsert.handleDrop}
              onDragOver={photoInsert.handleDragOver}
              onBlur={() => {
                // 開啟系統相簿選圖期間：擋住失焦退出編輯態！
                if (photoInsert.pickingPhotoRef.current) {
                  void enqueueSave();
                  return;
                }
                // 點選器（插入模式）開著：打字框失焦是因為點了點選器裡的東西，不算離開編輯（插完會把焦點放回來）
                if (useTagStore.getState().picker?.mode === "insert") {
                  void enqueueSave();
                  return;
                }
                void enqueueSave().then(syncTags);
                setEditing(false);
              }}
              onCompositionStart={() => {
                composing.current = true;
              }}
              onCompositionEnd={() => {
                composing.current = false;
              }}
              placeholder="寫點什麼…（輸入 @ 可標註路線或日期）"
              aria-label="內文"
              spellCheck={false}
            />
          ) : (
            <>
              <NoteToc key={note?.id ?? "draft"} body={body} containerRef={bodyWrapRef} />
              <div
                className="ns-notes-mread ns-notes-mmd"
                role="button"
                tabIndex={0}
                aria-label="內文（點一下編輯）"
                onClick={() => setEditing(true)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || imeBusy(e)) return;
                  e.preventDefault();
                  setEditing(true);
                }}
              >
                <MobileMdBody
                  body={body}
                  placeholder="（空白，點一下開始寫）"
                  onOpenTag={(key) => onOpenTag(key, useNotesStore.getState().selectedNoteId)}
                  onToggleTask={handleToggleTask}
                  onUpdateBody={handleUpdateBodyFromLightbox}
                  sourceLabel={sourceLabel}
                />
              </div>
            </>
          )}
        </div>

        <section
          className={"ns-notes-msubpages" + (directChildren.length === 0 ? " is-empty" : "")}
          aria-label="子頁面"
        >
          {directChildren.length > 0 ? (
            <>
              <div className="ns-notes-msubhead">
                <span className="lbl">子頁面</span>
                <span className="cnt">{directChildren.length}</span>
                <button
                  type="button"
                  className="ns-notes-msubadd"
                  onClick={() => void handleCreateSubpage()}
                >
                  ＋ 新增子頁面
                </button>
              </div>
              <ul className="ns-notes-msublist">
                {directChildren.map((child) => {
                  const subKids = tree.childrenByParent.get(child.id)?.length ?? 0;
                  const cStoreAtt = attCounts[attachmentEntityKey("notes:note", child.id)] ?? 0;
                  const cAtt = Math.max(cStoreAtt, extractNoteAttachmentIds(child.body).length);
                  return (
                    <li key={child.id}>
                      <button
                        type="button"
                        className="ns-notes-msubrow"
                        onClick={() => void switchToNote(child.id)}
                      >
                        <span className="nm">{noteTitle(child)}</span>
                        {subKids > 0 && <span className="subc">{subKids} 子頁</span>}
                        {cAtt > 0 && <AttachmentCountBadge count={cAtt} />}
                        <span className="arr" aria-hidden="true">›</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : (
            <button
              type="button"
              className="ns-notes-msubadd-inline"
              onClick={() => void handleCreateSubpage()}
            >
              ＋ 新增子頁面
            </button>
          )}
        </section>

        <div className="ns-notes-mactions">
          <button
            type="button"
            className="ns-notes-mbtn ns-btn btn-ghost"
            onClick={() => void openParentPicker()}
            disabled={!canSetParent}
          >
            上層筆記
          </button>
          <button
            type="button"
            className="ns-notes-mbtn ns-btn btn-ghost"
            onClick={() => void toTodo()}
            disabled={!body.trim() && !title.trim()}
          >
            變待辦
          </button>
          <button
            type="button"
            className="ns-notes-mbtn ns-btn btn-ghost"
            onClick={() => void toDiary()}
            disabled={!body.trim() && !title.trim()}
          >
            記成日記
          </button>
          <button type="button" className="ns-notes-mbtn ns-btn btn-ghost ns-btn-danger" onClick={() => void remove()}>
            刪除
          </button>
          <span className="ns-notes-mwordcount">{charCount(body).toLocaleString()} 字</span>
        </div>
      </article>

      {editing && (
        <MobileTagToolbar
          taRef={taRef}
          value={body}
          onReplace={applyEdit}
          onInsertTags={(names, caret) => applyEdit(insertTagsAt(latest.current.body, caret, names))}
          onInsertSnippet={handleInsertSnippet}
          onPickPhoto={() => photoInsert.openFilePicker()}
          photoBusy={photoInsert.busy}
        />
      )}

      {pop === "attach" && note && (
        <MobileAttachPicker
          title="掛在哪"
          depth="node"
          value={{
            routeId: note.route_id,
            nodeId: note.node_kind && note.node_kind !== "route" ? note.node_id : null,
            nodeKind: (note.node_kind as "route" | "branch" | "train" | "car" | null) ?? null,
          }}
          onPick={(t) => {
            setPop(null);
            void setNoteAttach(note.id, t.nodeId ?? t.routeId);
          }}
          onClear={
            note.node_id
              ? () => {
                  setPop(null);
                  void setNoteAttach(note.id, null);
                }
              : undefined
          }
          clearLabel="摘掉"
          onClose={() => setPop(null)}
        />
      )}
      {pop === "date" && note && (
        <MobileDatePicker
          title="改日期"
          value={day}
          max={today}
          quick={[
            { label: "今天", day: today },
            { label: "昨天", day: addDays(today, -1) },
          ]}
          onPick={(d) => {
            setPop(null);
            if (d !== day) void setNoteDate(note.id, shiftIsoToDay(note.noted_at, day, d));
          }}
          onClose={() => setPop(null)}
          backId="notes.notePage.date"
          backKind="sheet"
        />
      )}
      {pop === "parent" && note && (
        <MSheet
          backId="notes.parentPick"
          backKind="dialog"
          title="設定上層筆記"
          height="half"
          className="ns-notes-mparentsheet"
          onClose={() => setPop(null)}
        >
          <div className="ns-notes-mparentwrap">
            {tree.flatRows.length >= 5 && (
              <label className="ns-notes-msearch ns-notes-mparentsearch">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
                  <circle cx="7" cy="7" r="4.6" />
                  <path d="M10.4 10.4l3.4 3.4" />
                </svg>
                <input
                  className="ns-notes-minput"
                  type="search"
                  value={parentQuery}
                  onChange={(e) => setParentQuery(e.target.value)}
                  placeholder="篩選可選的母筆記"
                  aria-label="篩選可選的母筆記"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
            )}

            <div className="ns-notes-mparentlist" role="listbox" aria-label="上層筆記清單">
              <button
                type="button"
                role="option"
                aria-selected={effectiveParentId === null}
                className={"ns-notes-mparentrow is-root" + (effectiveParentId === null ? " is-cur" : "")}
                onClick={() => {
                  setPop(null);
                  if (effectiveParentId !== null) void moveNoteInTree(note.id, null);
                }}
              >
                <span className="nm">設為頂層筆記（無上層）</span>
                {effectiveParentId === null && (
                  <span className="chk" aria-hidden="true">
                    <IconCheck size={13} />
                  </span>
                )}
              </button>

              {parentCandidates.length === 0 ? (
                <p className="ns-notes-mpkhint">
                  {parentQuery.trim() ? `找不到「${parentQuery.trim()}」` : "目前沒有其他可作為母頁面的筆記"}
                </p>
              ) : (
                parentCandidates.map((r) => {
                  const isCur = effectiveParentId === r.item.id;
                  const depth = parentQuery.trim() ? 0 : Math.min(r.displayDepth, 5);
                  return (
                    <button
                      key={r.item.id}
                      type="button"
                      role="option"
                      aria-selected={isCur}
                      className={"ns-notes-mparentrow" + (isCur ? " is-cur" : "")}
                      style={depth > 0 ? ({ "--ns-nd": depth } as CSSProperties) : undefined}
                      onClick={() => {
                        setPop(null);
                        if (!isCur) void moveNoteInTree(note.id, r.item.id);
                      }}
                    >
                      {depth > 0 && <span className="ind" aria-hidden="true">└</span>}
                      <span className="nm">{noteTitle(r.item)}</span>
                      {isCur && (
                        <span className="chk" aria-hidden="true">
                          <IconCheck size={13} />
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </MSheet>
      )}
    </div>
  );
}
