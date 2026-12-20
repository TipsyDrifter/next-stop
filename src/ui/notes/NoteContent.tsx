/**
 * NoteContent——筆記內容欄（桌機；車次①契約 §5.1；D-筆-1／6／24 ＋ v1.42 子頁面麵包屑、子頁面區塊、結構化 Markdown 與相片內嵌）。
 *
 *   - 頁首麵包屑：當處於子頁面樹中（有祖先或有子頁面）時顯示 `頂層筆記 › 母筆記 › 本頁`，點擊祖先先 `flush()` 再跳轉。
 *   - metaline：「掛在哪」（路線／節點）・日期・荷札小牌 ＋ 右側 `上層筆記 ▾`（共用 `PopMenu` 防環過濾）與 `＋ 子頁面` 按鈕。
 *   - 子頁面一覽：有子頁面時於標題下方呈現緊湊雅緻的「子頁面（N）」清單，點擊直入子頁。
 *   - 閱讀態：掛載 `<NoteToc />`（標題 ≥ 2 自動出現）與 `<MdBody />`（支援核取方塊回寫、燈箱改圖說／刪相片同步）。
 *   - 編輯態：掛載 `<NoteEditorToolbar />`、行首 `/` 斜線選單（`useSlashMenu`）、`#荷札` 補完（`useInlineTagSuggest`）
 *             與剪貼簿貼圖／拖放圖片（`useNotePhotoInsert`，未存新草稿自動 `materializeDraftNote`）。
 */
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import type { NoteListItem, NotePatch } from "../../data/noteRepository";
import { attachmentEntityKey } from "../../domain/attachments";
import { toggleMarkdownTaskAtLine } from "../../domain/markdown";
import { fmtMonthDay, noteTitle } from "../../domain/notes";
import { buildNoteTree, canSetNoteParent, noteBreadcrumbs } from "../../domain/notesTree";
import { todayKey } from "../../lib/date";
import { useAttachmentStore } from "../../store/attachmentStore";
import { runAtomicNav } from "../../store/navHistoryStore";
import { useNodeStore } from "../../store/nodeStore";
import { useNotesStore } from "../../store/notesStore";
import { useTagStore } from "../../store/tagStore";
import { useUiStore } from "../../store/uiStore";
import { AttachPicker } from "../common/AttachPicker";
import { AttachmentCountBadge } from "../common/attachments/AttachmentCountBadge";
import { DatePicker } from "../common/DatePicker";
import { IconChevron, IconPlus } from "../common/icons";
import { PopMenu, type PopMenuItem } from "../common/PopMenu";
import { EntityTagPills } from "../common/TagPills";
import {
  NoteEditorToolbar,
  NoteToc,
  useInlineMentionSuggest,
  useNotePhotoInsert,
  useSlashMenu,
} from "./editor";
import { resolveLeaveNote } from "./leaveSync";
import { MdBody } from "./md/MdBody";
import { NoteExternalUpdateBar } from "./NoteExternalUpdateBar";
import { Roundel, capsOf, dayOf, isoWithDay } from "./notesBits";
import { noteBackRef } from "./tags/backRefs";
import { useInlineTagSuggest } from "./tags/useInlineTagSuggest";
import { useNoteExternalUpdate } from "./useNoteExternalUpdate";
import { confirmOrDeleteNote } from "./useNotesKeyboard";

export type NotePopKind = "where" | "date";

export interface NoteContentProps {
  flushRef: MutableRefObject<(() => Promise<void>) | null>;
  pop: { id: string; kind: NotePopKind } | null;
  setPop(p: { id: string; kind: NotePopKind } | null): void;
  readRef: MutableRefObject<HTMLDivElement | null>;
  /** 刪除（NotesView 先把選取移到下一則再刪） */
  onDelete(id: string): void;
  /** 變待辦（NotesView 先 flush 再開預覽） */
  onTodo(id: string): void;
  /** 記成日記（車次②；NotesView 先 flush、把選取交給下一則再轉） */
  onToDiary(id: string): void;
  /** 回到清單焦點（標題欄 Esc） */
  onBackToList(): void;
}

const DRAFT = "$draft";

export function NoteContent({
  flushRef,
  pop,
  setPop,
  readRef,
  onDelete,
  onTodo,
  onToDiary,
  onBackToList,
}: NoteContentProps) {
  const selectedId = useNotesStore((s) => s.selectedNoteId);
  const draftNew = useNotesStore((s) => s.draftNew);
  const editing = useNotesStore((s) => s.editing);
  const notes = useNotesStore((s) => s.notes);
  const notesSort = useNotesStore((s) => s.notesSort);
  const notesQuery = useNotesStore((s) => s.notesQuery);
  const notesTagKeys = useNotesStore((s) => s.notesTagKeys);
  const listEmpty = notes.length === 0;
  const note = useMemo(
    () => (selectedId ? (notes.find((n) => n.id === selectedId) ?? null) : null),
    [notes, selectedId],
  );
  const routes = useNodeStore((s) => s.routes);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const attCounts = useAttachmentStore((s) => s.counts);

  const key = selectedId ?? (draftNew ? DRAFT : null);

  /* ── 快取完整筆記池（避免關鍵字／#荷札篩選期間遺失祖先麵包屑與候選母筆記） ── */
  const knownByIdRef = useRef<Map<string, NoteListItem>>(new Map());
  const isUnfilteredAll =
    !(notesQuery.query ?? "").trim() &&
    notesTagKeys.length === 0 &&
    !notesQuery.routeId &&
    !notesQuery.underNode;
  if (isUnfilteredAll) {
    knownByIdRef.current = new Map(notes.map((n) => [n.id, n]));
  } else {
    for (const n of notes) {
      knownByIdRef.current.set(n.id, n);
    }
  }

  const knownNotesList = useMemo(() => {
    const map = new Map(knownByIdRef.current);
    for (const n of notes) map.set(n.id, n);
    return Array.from(map.values());
  }, [notes]);

  const fullTree = useMemo(
    () => buildNoteTree(knownNotesList, notesSort),
    [knownNotesList, notesSort],
  );

  /* ── 本地欄位（打字當下的真相；store 只在存檔後追上） ── */
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  /** 本地欄位目前是哪一則的內容（key）；null＝還沒從資料初始化 */
  const [initFor, setInitFor] = useState<string | null>(null);
  if (key !== initFor) {
    if (key === DRAFT) {
      setInitFor(DRAFT);
      setTitle("");
      setBody("");
    } else if (key && initFor === DRAFT) {
      setInitFor(key); // 草稿剛落庫：沿用正在打的字
    } else if (key && note) {
      setInitFor(key);
      setTitle(note.title ?? "");
      setBody(note.body);
    } else if (!key && initFor !== null) {
      setInitFor(null);
    }
  }

  /* ── 存檔佇列 ── */
  const pending = useRef<NotePatch>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chain = useRef<Promise<void>>(Promise.resolve());
  /** 這一則有字沒存成功（saveNote 回 false）：離開編輯時以本地為準，別讓 store 的舊值把本地的字換掉。換一則才清 */
  const saveFailed = useRef(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const latestLocalRef = useRef({ title, body });
  latestLocalRef.current = { title, body };

  const ext = useNoteExternalUpdate({
    id: note?.id ?? null,
    remote: note ? { title: note.title, body: note.body, updatedAt: note.updated_at } : null,
    local: { title, body },
    editing,
    isTitleFocused: () =>
      (titleRef.current !== null && document.activeElement === titleRef.current) ||
      (document.activeElement instanceof HTMLInputElement &&
        document.activeElement.classList.contains("ns-notes-titlein")),
    hasPendingLocalSave: () => Object.keys(pending.current).length > 0 || saveFailed.current,
    cancelPendingSave: () => {
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
      pending.current = {};
    },
    applyLocal: (next) => {
      latestLocalRef.current = next;
      setTitle(next.title);
      setBody(next.body);
    },
    persistSnapshot: async (targetId, next) => {
      const st = useNotesStore.getState();
      if (st.selectedNoteId !== targetId) st.selectNote(targetId);
      const ok = await useNotesStore.getState().saveNote({ title: next.title, body: next.body });
      saveFailed.current = !ok;
      return ok;
    },
  });

  const flush = useCallback((): Promise<void> => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (ext.hasConflictRef.current) return chain.current;
    const patch = pending.current;
    if (!Object.keys(patch).length) return chain.current;
    pending.current = {};
    ext.recordLocalCommit({
      title: patch.title !== undefined ? (patch.title ?? "") : latestLocalRef.current.title,
      body: patch.body !== undefined ? patch.body : latestLocalRef.current.body,
    });
    chain.current = chain.current
      .then(async () => {
        if (!(await useNotesStore.getState().saveNote(patch))) saveFailed.current = true;
      })
      .catch((e: unknown) => console.warn("NoteContent：存檔失敗", e));
    return chain.current;
  }, [ext.hasConflictRef, ext.recordLocalCommit]);

  const queue = useCallback(
    (patch: NotePatch) => {
      if (ext.hasConflictRef.current) return;
      Object.assign(pending.current, patch);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), 500);
    },
    [ext.hasConflictRef, flush],
  );

  const resolveOnLeaveRef = useRef(ext.resolveOnLeaveIfNeeded);
  resolveOnLeaveRef.current = ext.resolveOnLeaveIfNeeded;
  const flushOnSwitch = useCallback(async (): Promise<void> => {
    if (ext.hasConflictRef.current) {
      await resolveOnLeaveRef.current();
      return;
    }
    await flush();
  }, [ext.hasConflictRef, flush]);

  useEffect(() => {
    flushRef.current = flushOnSwitch;
    return () => {
      void flushOnSwitch(); // 離開本頁（換頁）：選取沒變，直接送出（若有未決外部衝突則零掉字合併）
      flushRef.current = null;
    };
  }, [flushOnSwitch, flushRef]);

  useEffect(() => {
    saveFailed.current = false;
    setParentMenuOpen(false);
  }, [key]);

  /* ── 編輯態與結構／相片控制器 ── */
  const taRef = useRef<HTMLTextAreaElement>(null);
  const toolbarMenuOpenRef = useRef(false);
  const focusReadNext = useRef(false);
  const dateBtnRef = useRef<HTMLButtonElement>(null);
  const parentBtnRef = useRef<HTMLButtonElement>(null);
  const [parentMenuOpen, setParentMenuOpen] = useState(false);

  const autosize = () => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${ta.scrollHeight}px`;
  };
  useLayoutEffect(() => {
    if (!editing) return;
    const ta = taRef.current;
    if (!ta) return;
    autosize();
    ta.focus({ preventScroll: true });
    const n = ta.value.length;
    ta.setSelectionRange(n, n);
  }, [editing, key]);
  useLayoutEffect(autosize, [body]);
  useEffect(() => {
    if (!editing && focusReadNext.current) {
      focusReadNext.current = false;
      readRef.current?.focus({ preventScroll: true });
    }
  }, [editing, readRef]);

  const photoInsert = useNotePhotoInsert({
    taRef,
    entityId: note?.id ?? null,
    ensureEntityId: async () => {
      const existingId = useNotesStore.getState().selectedNoteId;
      if (existingId) return existingId;
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
      pending.current = {};
      const snap = latestLocalRef.current;
      ext.recordLocalCommit(snap);
      return await useNotesStore.getState().materializeDraftNote({
        title: snap.title.trim() ? snap.title : undefined,
        body: snap.body,
      });
    },
    getBody: () => latestLocalRef.current.body,
    onChangeBody: (nextBody) => {
      latestLocalRef.current = { ...latestLocalRef.current, body: nextBody };
      setBody(nextBody);
      queue({ body: nextBody });
      void flush();
    },
  });

  const mentionSug = useInlineMentionSuggest(taRef, (next) => {
    latestLocalRef.current = { ...latestLocalRef.current, body: next };
    setBody(next);
    queue({ body: next });
  });

  const slashMenu = useSlashMenu({
    taRef,
    setText: (nextText) => {
      latestLocalRef.current = { ...latestLocalRef.current, body: nextText };
      setBody(nextText);
      queue({ body: nextText });
    },
    onInsertPhoto: photoInsert.openFilePicker,
    onTriggerMention: mentionSug.update,
  });

  const tagSug = useInlineTagSuggest(taRef, (next) => {
    latestLocalRef.current = { ...latestLocalRef.current, body: next };
    setBody(next);
    queue({ body: next });
  });

  /* ── 閱讀態核取方塊與燈箱同步回寫 ── */
  const handleToggleTask = useCallback(
    (lineIndex: number) => {
      const curBody = latestLocalRef.current.body;
      const res = toggleMarkdownTaskAtLine(curBody, lineIndex);
      if (!res) return;
      latestLocalRef.current = { ...latestLocalRef.current, body: res.body };
      setBody(res.body);
      queue({ body: res.body });
      void flush().then(() => {
        const nid = useNotesStore.getState().selectedNoteId;
        if (nid && !ext.hasConflictRef.current) {
          void useTagStore.getState().syncNoteTags(nid, res.body);
        }
      });
    },
    [ext.hasConflictRef, flush, queue],
  );

  const handleUpdateBodyFromReader = useCallback(
    (updater: (prev: string) => string) => {
      const curBody = latestLocalRef.current.body;
      const nextBody = updater(curBody);
      if (nextBody === curBody) return;
      latestLocalRef.current = { ...latestLocalRef.current, body: nextBody };
      setBody(nextBody);
      queue({ body: nextBody });
      void flush().then(() => {
        const nid = useNotesStore.getState().selectedNoteId;
        if (nid && !ext.hasConflictRef.current) {
          void useTagStore.getState().syncNoteTags(nid, nextBody);
        }
      });
    },
    [ext.hasConflictRef, flush, queue],
  );

  /* ── 層級脈絡：祖先麵包屑、子頁面與上層改掛選單 ── */
  const id = note?.id ?? null;
  const ancestors = useMemo(
    () => (id ? noteBreadcrumbs(fullTree.byId, id) : []),
    [fullTree.byId, id],
  );
  const children = useMemo(
    () => (id ? (fullTree.childrenByParent.get(id) ?? []) : []),
    [fullTree.childrenByParent, id],
  );
  const effectiveParentId = id ? (fullTree.effectiveParentById.get(id) ?? null) : null;
  const parentNote = effectiveParentId ? (fullTree.byId.get(effectiveParentId) ?? null) : null;

  const parentMenuItems = useMemo<PopMenuItem[]>(() => {
    if (!id) return [];
    const items: PopMenuItem[] = [
      {
        key: "$root",
        label: effectiveParentId === null ? "✓ 頂層筆記（無上層）" : "設為頂層筆記",
        disabled: effectiveParentId === null,
        why: effectiveParentId === null ? "目前已在頂層" : undefined,
        onSelect: () => {
          void (async () => {
            await flushOnSwitch();
            await useNotesStore.getState().moveNoteInTree(id, null);
          })();
        },
      },
    ];
    let firstCandidate = true;
    for (const r of fullTree.flatRows) {
      const cand = r.item;
      if (!canSetNoteParent(fullTree.byId, id, cand.id)) continue;
      const isCurParent = cand.id === effectiveParentId;
      const prefix =
        r.depth > 0 ? `${"　".repeat(Math.min(r.depth, 4))}↳ ` : "";
      items.push({
        key: cand.id,
        label: `${prefix}${noteTitle(cand)}`,
        caps: isCurParent ? "目前" : undefined,
        disabled: isCurParent,
        why: isCurParent ? "目前已掛在此筆記底下" : undefined,
        cut: firstCandidate,
        onSelect: () => {
          void (async () => {
            await flushOnSwitch();
            await useNotesStore.getState().moveNoteInTree(id, cand.id);
          })();
        },
      });
      firstCandidate = false;
    }
    return items;
  }, [effectiveParentId, flushOnSwitch, fullTree.byId, fullTree.flatRows, id]);

  const handleCreateSubpage = useCallback(async () => {
    setPop(null);
    setParentMenuOpen(false);
    await flushOnSwitch();
    let parentId = useNotesStore.getState().selectedNoteId;
    if (!parentId && useNotesStore.getState().draftNew) {
      const snap = latestLocalRef.current;
      parentId = await useNotesStore.getState().materializeDraftNote({
        title: snap.title.trim() ? snap.title : undefined,
        body: snap.body,
      });
    }
    if (!parentId) return;
    await useNotesStore.getState().createSubpage(parentId);
  }, [flushOnSwitch, setPop]);

  const leaveEditing = (focusRead: boolean) => {
    slashMenu.close();
    mentionSug.close();
    tagSug.close();
    const local = { title, body };
    const known = useNotesStore.getState().selectedNoteId;
    // 存檔鏈落地之後才解析（草稿的第一次存檔由 store 建檔，id 要等它回來才有）
    void flush().then(() => {
      const nid = known ?? useNotesStore.getState().selectedNoteId;
      if (!nid) return;
      // 編輯期間別台後寫贏了（store 的字和本地不同、本地又沒有沒送出的字）⇒ 本地換成 store 的、荷札依 store 的內文（leaveSync）
      const r = resolveLeaveNote(
        nid,
        local,
        Object.keys(pending.current).length > 0 || saveFailed.current,
        ext.hasConflictRef.current,
      );
      if (r.remote && useNotesStore.getState().selectedNoteId === nid) {
        ext.recordLocalCommit({ title: r.title, body: r.body });
        setBody(r.body);
        if (
          !(
            document.activeElement instanceof HTMLInputElement &&
            document.activeElement.classList.contains("ns-notes-titlein")
          )
        ) {
          setTitle(r.title);
        }
      }
      if (!ext.hasConflictRef.current) {
        void useTagStore.getState().syncNoteTags(nid, r.body);
      }
    });
    focusReadNext.current = focusRead;
    useNotesStore.getState().setEditing(false);
  };

  if (!key) {
    return (
      <section className="ns-notes-contentcol ns-notes-col techo-scroll" aria-label="筆記內容">
        <div className="ns-notes-sheetwrap">
          <article className="ns-notes-page">
            <div className="ns-notes-placeholder">{listEmpty ? null : <p>選一則筆記</p>}</div>
          </article>
        </div>
      </section>
    );
  }

  const today = todayKey(dayStartHour);
  const day = note ? dayOf(note.noted_at, dayStartHour) : today;
  const myPop = pop && id && pop.id === id ? pop.kind : null;
  const route = note?.route_id ? (routes.find((r) => r.id === note.route_id) ?? null) : null;

  let where;
  if (!note || !note.node_id) where = <span className="faint">沒掛</span>;
  else if (note.node_missing) where = <span className="faint">原本掛的地方已刪除</span>;
  else
    where = (
      <>
        <Roundel route={route} />
        <span>
          {route?.name ?? note.node_name ?? ""}
          {note.node_kind && note.node_kind !== "route" && note.node_name ? (
            <>
              <span className="ns-notes-metasep"> › </span>
              {note.node_name}
            </>
          ) : null}
        </span>
      </>
    );

  /** 小浮層收起（挑完或 Esc）：焦點回清單，鍵盤表接得上 */
  const closePop = () => {
    setPop(null);
    onBackToList();
  };

  const displayDocTitle = noteTitle({ title, body });
  const sourceLabel = displayDocTitle === "（空白）" ? "無題筆記" : displayDocTitle;
  const words = body.replace(/\s/g, "").length;
  const showBreadcrumbs = Boolean(id && (ancestors.length > 0 || children.length > 0));

  return (
    <section className="ns-notes-contentcol ns-notes-col techo-scroll" aria-label="筆記內容">
      <div className="ns-notes-sheetwrap">
        <article className="ns-notes-page">
          <div className="ns-notes-measure">
            {showBreadcrumbs && (
              <nav className="ns-notes-crumbs" aria-label="筆記層級路徑">
                {ancestors.map((anc) => (
                  <Fragment key={anc.id}>
                    <button
                      type="button"
                      className="ns-notes-crumb-btn"
                      title={`前往「${noteTitle(anc)}」`}
                      onClick={() => {
                        void flushOnSwitch().then(() => {
                          setPop(null);
                          setParentMenuOpen(false);
                          useNotesStore.getState().selectNote(anc.id);
                        });
                      }}
                    >
                      {noteTitle(anc)}
                    </button>
                    <span className="ns-notes-crumb-sep" aria-hidden="true">
                      ›
                    </span>
                  </Fragment>
                ))}
                <span className="ns-notes-crumb-cur" aria-current="page">
                  {displayDocTitle}
                </span>
              </nav>
            )}

            <div className="ns-notes-metaline">
              <button
                type="button"
                className="ns-notes-metabtn"
                data-pop-toggle=""
                aria-expanded={myPop === "where"}
                disabled={!id}
                title={!id ? "先輸入內容建立筆記後即可掛上路線" : "換掛或摘掉"}
                onClick={() => {
                  if (!id) return;
                  setParentMenuOpen(false);
                  setPop(myPop === "where" ? null : { id, kind: "where" });
                }}
              >
                {where}
              </button>
              <span className="sep">・</span>
              <button
                type="button"
                className="ns-notes-metabtn"
                data-pop-toggle=""
                aria-expanded={myPop === "date"}
                disabled={!id}
                ref={dateBtnRef}
                title={!id ? "先輸入內容建立筆記後即可改日期" : "改日期"}
                onClick={() => {
                  if (!id) return;
                  setParentMenuOpen(false);
                  setPop(myPop === "date" ? null : { id, kind: "date" });
                }}
              >
                {fmtMonthDay(day)}
              </button>
              {id && (
                <EntityTagPills
                  entityType="note"
                  entityId={id}
                  max={4}
                  compact
                  className="ns-note-ext-metatags"
                  onPick={(tagKey) =>
                    void runAtomicNav(() =>
                      useTagStore
                        .getState()
                        .openTagPage(tagKey, noteBackRef(id, note ? noteTitle({ title, body }) : "筆記")),
                    )
                  }
                />
              )}

              <span className="ns-notes-metaright">
                <button
                  ref={parentBtnRef}
                  type="button"
                  className="ns-notes-metabtn ns-notes-parentbtn"
                  aria-haspopup="menu"
                  aria-expanded={parentMenuOpen}
                  disabled={!id}
                  title={
                    !id
                      ? "先輸入內容建立筆記後即可設定上層筆記"
                      : parentNote
                        ? `目前上層：${noteTitle(parentNote)}（點此改掛或移回頂層）`
                        : "選擇上層母筆記"
                  }
                  onClick={() => {
                    if (!id) return;
                    setPop(null);
                    setParentMenuOpen((v) => !v);
                  }}
                >
                  <span className="ns-notes-parentbtn-txt">
                    {parentNote ? `上層：${noteTitle(parentNote)}` : "上層筆記"}
                  </span>
                  <span aria-hidden="true">▾</span>
                </button>

                <button
                  type="button"
                  className="ns-notes-metabtn ns-notes-addsubbtn"
                  title="在此筆記底下新增一頁子筆記"
                  onClick={() => void handleCreateSubpage()}
                >
                  <IconPlus size={12} />
                  <span>子頁面</span>
                </button>
              </span>

              {parentMenuOpen && id && (
                <PopMenu
                  anchor={parentBtnRef.current}
                  overline={{ zh: "上層筆記", latin: "Parent Note" }}
                  label="選擇上層筆記"
                  items={parentMenuItems}
                  onClose={() => setParentMenuOpen(false)}
                />
              )}

              {myPop === "where" && note && (
                <AttachPicker
                  float
                  depth="node"
                  label="掛到哪"
                  value={{
                    routeId: note.route_id,
                    nodeId: note.node_kind === "route" ? null : note.node_id,
                    nodeKind:
                      note.node_kind === "route"
                        ? "route"
                        : (note.node_kind as "branch" | "train" | "car" | null),
                  }}
                  onPick={(t) => {
                    closePop();
                    void useNotesStore.getState().setNoteAttach(note.id, t.nodeId ?? t.routeId);
                  }}
                  onClear={() => {
                    closePop();
                    void useNotesStore.getState().setNoteAttach(note.id, null);
                  }}
                  clearLabel="摘掉"
                  onClose={closePop}
                />
              )}
              {myPop === "date" && note && (
                <DatePicker
                  anchor={dateBtnRef.current}
                  label="改日期"
                  value={day}
                  max={today}
                  onPick={(d) => {
                    closePop();
                    void useNotesStore.getState().setNoteDate(note.id, isoWithDay(note.noted_at, d));
                  }}
                  onClose={closePop}
                />
              )}
            </div>

            <NoteExternalUpdateBar
              update={ext.externalUpdate}
              localTitle={title}
              localBody={body}
              onMergeBoth={ext.mergeBoth}
              onApplyRemote={ext.applyRemote}
              onKeepLocal={ext.keepLocal}
            />

            <input
              ref={titleRef}
              className="ns-notes-titlein"
              value={title}
              placeholder="標題（可不寫）"
              aria-label="標題"
              autoComplete="off"
              onChange={(e) => {
                latestLocalRef.current = { ...latestLocalRef.current, title: e.target.value };
                setTitle(e.target.value);
                queue({ title: e.target.value });
              }}
              onBlur={() => void flush()}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  void flush();
                  useNotesStore.getState().setEditing(true);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  void flush();
                  onBackToList();
                }
              }}
            />

            {id && children.length > 0 && (
              <div className="ns-notes-subpages" aria-label="子頁面清單">
                <div className="ns-notes-subpages-hd">
                  <span className="ns-notes-subpages-title">
                    子頁面 <span className="cnt">{children.length}</span>
                  </span>
                  <button
                    type="button"
                    className="ns-notes-subpages-add"
                    onClick={() => void handleCreateSubpage()}
                  >
                    <IconPlus size={11} />
                    <span>新增子頁</span>
                  </button>
                </div>
                <ul className="ns-notes-subpages-list">
                  {children.map((child) => {
                    const subKids = fullTree.childrenByParent.get(child.id)?.length ?? 0;
                    const childTitle = noteTitle(child);
                    const childBlank = childTitle === "（空白）";
                    const childAttCount =
                      attCounts[attachmentEntityKey("notes:note", child.id)] ?? 0;
                    return (
                      <li key={child.id}>
                        <button
                          type="button"
                          className="ns-notes-subpage-item"
                          onClick={() => {
                            void flushOnSwitch().then(() => {
                              setPop(null);
                              setParentMenuOpen(false);
                              useNotesStore.getState().selectNote(child.id);
                            });
                          }}
                        >
                          <span className="ns-notes-subpage-glyph" aria-hidden="true">
                            ↳
                          </span>
                          <span className={`ns-notes-subpage-name${childBlank ? " is-blank" : ""}`}>
                            {childBlank ? "無題子頁" : childTitle}
                          </span>
                          {subKids > 0 && (
                            <span className="ns-notes-subpage-meta">{subKids} 頁</span>
                          )}
                          {childAttCount > 0 && (
                            <AttachmentCountBadge count={childAttCount} />
                          )}
                          <IconChevron size={12} className="ns-notes-subpage-go" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            <div className="ns-notes-bodywrap">
              {photoInsert.fileInput}
              {slashMenu.popup}
              {mentionSug.popup}
              {tagSug.popup}
              {editing ? (
                <>
                  <NoteEditorToolbar
                    onInsertSnippet={slashMenu.insertSnippet}
                    onInsertMention={mentionSug.insertToken}
                    onTriggerMention={mentionSug.triggerAtCaret}
                    onInsertPhoto={() => photoInsert.openFilePicker()}
                    photoBusy={photoInsert.busy}
                    menuOpenRef={toolbarMenuOpenRef}
                    taRef={taRef}
                  />
                  <textarea
                    ref={taRef}
                    className="ns-notes-ta"
                    value={body}
                    placeholder="寫點什麼…（輸入 @ 可標註路線或日期，行首輸入 / 可插入表格、核取清單或相片）"
                    aria-label="內文"
                    onChange={(e) => {
                      latestLocalRef.current = { ...latestLocalRef.current, body: e.target.value };
                      setBody(e.target.value);
                      queue({ body: e.target.value });
                    }}
                    onSelect={() => {
                      mentionSug.bind.onSelect();
                      tagSug.bind.onSelect();
                      slashMenu.bind.onSelect();
                    }}
                    onKeyUp={() => {
                      mentionSug.bind.onKeyUp();
                      tagSug.bind.onKeyUp();
                      slashMenu.bind.onKeyUp();
                    }}
                    onClick={() => {
                      mentionSug.bind.onClick();
                      tagSug.bind.onClick();
                      slashMenu.bind.onClick();
                    }}
                    onPaste={photoInsert.handlePaste}
                    onDrop={photoInsert.handleDrop}
                    onDragOver={photoInsert.handleDragOver}
                    onBlur={() => {
                      if (toolbarMenuOpenRef.current || photoInsert.pickingPhotoRef.current) return;
                      leaveEditing(false);
                    }}
                    onKeyDown={(e) => {
                      if (slashMenu.onKeyDown(e)) return;
                      if (mentionSug.onKeyDown(e)) return;
                      if (tagSug.onKeyDown(e)) return;
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        leaveEditing(true);
                      }
                    }}
                  />
                </>
              ) : (
                <>
                  <NoteToc body={body} containerRef={readRef} />
                  <div
                    ref={readRef}
                    className="ns-notes-read ns-notes-md"
                    tabIndex={0}
                    role="textbox"
                    aria-readonly="true"
                    aria-label={`內文（按 ${capsOf("notes.open")} 編輯）`}
                    onClick={() => useNotesStore.getState().setEditing(true)}
                  >
                    <MdBody
                      body={body}
                      backRef={() => noteBackRef(id ?? "", note ? noteTitle({ title, body }) : "筆記")}
                      onToggleTask={handleToggleTask}
                      onUpdateBody={handleUpdateBodyFromReader}
                      sourceLabel={sourceLabel}
                    />
                  </div>
                  <div className="ns-notes-readhint">
                    點一下或按 {capsOf("notes.open")}編輯・{capsOf("notes.escape")}或點外面結束
                  </div>
                </>
              )}
            </div>

            <div className="ns-notes-actions">
              <button
                type="button"
                className="ns-notes-btn ns-btn ns-btn--sm btn-ghost"
                disabled={!id}
                onClick={() => id && onTodo(id)}
              >
                變待辦
              </button>
              <button
                type="button"
                className="ns-notes-btn ns-btn ns-btn--sm btn-ghost"
                disabled={!id}
                title="搬進當天的日記"
                onClick={() => id && onToDiary(id)}
              >
                記成日記
              </button>
              <button
                type="button"
                className="ns-notes-btn ns-btn ns-btn--sm btn-ghost ns-btn-danger"
                onClick={() =>
                  id
                    ? confirmOrDeleteNote(id, {
                        knownNotes: knownNotesList,
                        onSingleDelete: onDelete,
                      })
                    : useNotesStore.getState().selectNote(null)
                }
              >
                刪除
              </button>
              <span className="spacer" />
              <span className="ns-notes-wordcount">{words.toLocaleString()} 字</span>
            </div>
          </div>
        </article>
      </div>
    </section>
  );
}
