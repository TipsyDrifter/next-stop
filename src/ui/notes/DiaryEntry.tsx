/**
 * DiaryEntry——日記的一篇與草稿（桌機；車次②契約 §5.1；D-筆-1／10／24 ＋ v1.42 結構化 Markdown 與內嵌相片）。
 *
 * 一篇（DiaryEntry）：
 *   - 閱讀態：`<NoteToc />`（標題 ≥ 2 自動出現）＋ `<MdBody />`（核取方塊即時回寫、燈箱改圖說／刪相片同步）。
 *   - 編輯態：`<NoteEditorToolbar />` ＋ 行首 `/` 斜線選單（`useSlashMenu`）＋ `#荷札` 建議（`useInlineTagSuggest`）
 *             ＋ 剪貼簿貼圖／拖放圖片（`useNotePhotoInsert`），`menuOpenRef` 與 `pickingPhotoRef` 納入 `onBlur` 守門。
 * 草稿（DiaryDraft）：
 *   - 支援 `<NoteEditorToolbar />`、`/` 斜線選單、剪貼簿貼圖與拖放圖片（貼圖時由 `NotesDiary` 先行落地建檔再接續編輯，零丟圖）。
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";
import type { NoteListItem } from "../../data/noteRepository";
import { toggleMarkdownTaskAtLine } from "../../domain/markdown";
import { entryWrittenLabel, fmtMonthDay } from "../../domain/notes";
import { addDays } from "../../lib/date";
import { runAtomicNav } from "../../store/navHistoryStore";
import { useNotesStore } from "../../store/notesStore";
import { useTagStore } from "../../store/tagStore";
import { DatePicker } from "../common/DatePicker";
import { EntityTagPills } from "../common/TagPills";
import { matches } from "../shell/hotkeys";
import {
  NoteEditorToolbar,
  NoteToc,
  useInlineMentionSuggest,
  useNotePhotoInsert,
  useSlashMenu,
  type InsertPhotoRange,
} from "./editor";
import { resolveLeaveDiary } from "./leaveSync";
import { MdBody } from "./md/MdBody";
import { NoteExternalUpdateBar } from "./NoteExternalUpdateBar";
import { Kbd, capsOf, dayOf, fmtShort, fmtTime } from "./notesBits";
import { diaryBackRef } from "./tags/backRefs";
import { useInlineTagSuggest } from "./tags/useInlineTagSuggest";
import { useDiaryPickMarks } from "./useDiaryPickMarks";
import { useNoteExternalUpdate } from "./useNoteExternalUpdate";

type Patch = { title?: string; body?: string };

const countChars = (s: string) => s.replace(/\s/g, "").length;

function autosize(ta: HTMLTextAreaElement | null) {
  if (!ta) return;
  ta.style.height = "auto";
  ta.style.height = `${ta.scrollHeight}px`;
}

/* ═══════════ 一篇 ═══════════ */

export interface DiaryEntryProps {
  item: NoteListItem;
  selected: boolean;
  editing: boolean;
  jumpHighlighted?: boolean;
  today: string;
  dayStartHour: number;
  /** 「改日期」小浮層開著（只會開在一篇上） */
  datePopOpen: boolean;
  onToggleDatePop(): void;
  onCloseDatePop(): void;
  onPickDate(day: string): void;
  onDelete(): void;
  /** 交出這一篇的 flush；回傳取消登記 */
  register(id: string, flush: () => Promise<void>): () => void;
}

export function DiaryEntry({
  item,
  selected,
  editing,
  jumpHighlighted = false,
  today,
  dayStartHour,
  datePopOpen,
  onToggleDatePop,
  onCloseDatePop,
  onPickDate,
  onDelete,
  register,
}: DiaryEntryProps) {
  const id = item.id;
  const [title, setTitle] = useState(item.title ?? "");
  const [body, setBody] = useState(item.body);

  /* ── 存檔佇列 ── */
  const pending = useRef<Patch>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chain = useRef<Promise<void>>(Promise.resolve());
  /** 這一篇有字沒存成功（saveDiaryEntry 回 false）：離開編輯時以本地為準（見 leaveSync） */
  const saveFailed = useRef(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const latestLocalRef = useRef({ title, body });
  latestLocalRef.current = { title, body };

  const ext = useNoteExternalUpdate({
    id,
    remote: { title: item.title, body: item.body, updatedAt: item.updated_at },
    local: { title, body },
    editing,
    isTitleFocused: () => titleRef.current !== null && document.activeElement === titleRef.current,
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
      const ok = await useNotesStore
        .getState()
        .saveDiaryEntry(targetId, { title: next.title, body: next.body });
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
      title: patch.title !== undefined ? patch.title : latestLocalRef.current.title,
      body: patch.body !== undefined ? patch.body : latestLocalRef.current.body,
    });
    chain.current = chain.current
      .then(async () => {
        if (!(await useNotesStore.getState().saveDiaryEntry(id, patch))) saveFailed.current = true;
      })
      .catch((e: unknown) => console.warn("DiaryEntry：存檔失敗", e));
    return chain.current;
  }, [id, ext.hasConflictRef, ext.recordLocalCommit]);

  const queue = useCallback(
    (patch: Patch) => {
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
    const off = register(id, flushOnSwitch);
    return () => {
      void flushOnSwitch(); // 這一篇離開畫面（換日、被刪、改到別天）：沒送出的字照樣送（若有未決外部衝突則零掉字合併）
      off();
    };
  }, [id, flushOnSwitch, register]);

  /* ── 讀寫兩態與結構／相片控制器 ── */
  const taRef = useRef<HTMLTextAreaElement>(null);
  const readRef = useRef<HTMLDivElement>(null);
  const toolbarMenuOpenRef = useRef(false);
  const focusReadNext = useRef(false);
  useLayoutEffect(() => {
    if (!editing) return;
    const ta = taRef.current;
    if (!ta) return;
    autosize(ta);
    ta.focus({ preventScroll: true });
    const n = ta.value.length;
    ta.setSelectionRange(n, n);
  }, [editing]);
  useLayoutEffect(() => autosize(taRef.current), [body]);
  useEffect(() => {
    if (!editing && focusReadNext.current) {
      focusReadNext.current = false;
      readRef.current?.focus({ preventScroll: true });
    }
  }, [editing]);

  const st = useNotesStore.getState;
  const pickMarks = useDiaryPickMarks();

  const photoInsert = useNotePhotoInsert({
    taRef,
    entityId: id,
    ensureEntityId: async () => id,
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

  const handleToggleTask = useCallback(
    (lineIndex: number) => {
      const curBody = latestLocalRef.current.body;
      const res = toggleMarkdownTaskAtLine(curBody, lineIndex);
      if (!res) return;
      latestLocalRef.current = { ...latestLocalRef.current, body: res.body };
      setBody(res.body);
      queue({ body: res.body });
      void flush().then(() => {
        if (!ext.hasConflictRef.current) {
          void useTagStore.getState().syncNoteTags(id, res.body);
        }
      });
    },
    [ext.hasConflictRef, flush, id, queue],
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
        if (!ext.hasConflictRef.current) {
          void useTagStore.getState().syncNoteTags(id, nextBody);
        }
      });
    },
    [ext.hasConflictRef, flush, id, queue],
  );

  const focusThisEntry = () => {
    st().selectDiaryEntry(id);
    if (item.entry_date) st().focusDiaryDayQuiet(item.entry_date);
  };

  const startEditing = () => {
    focusThisEntry();
    st().setDiaryEditing(id);
  };

  /**
   * 離開編輯＝存檔送完 → 回閱讀態 → 解析荷札（與手機 MobileDiaryEntry.leaveEdit 同法）。
   */
  const leaveEditing = (focusRead: boolean) => {
    slashMenu.close();
    mentionSug.close();
    tagSug.close();
    const local = { title, body };
    if (focusRead) focusReadNext.current = true;
    void flush().then(() => {
      if (st().diaryEditingId === id) st().setDiaryEditing(null);
      else if (focusRead) readRef.current?.focus({ preventScroll: true });
      const r = resolveLeaveDiary(
        id,
        local,
        Object.keys(pending.current).length > 0 || saveFailed.current,
        ext.hasConflictRef.current,
      );
      if (r.remote) {
        ext.recordLocalCommit({ title: r.title, body: r.body });
        setBody(r.body);
        if (document.activeElement !== titleRef.current) setTitle(r.title);
      }
      if (!ext.hasConflictRef.current) {
        void useTagStore.getState().syncNoteTags(id, r.body);
      }
    });
  };

  const notedDay = dayOf(item.noted_at, dayStartHour);
  const meta = entryWrittenLabel(
    item.entry_date ?? notedDay,
    notedDay,
    fmtTime(item.noted_at),
    fmtShort(notedDay),
  );
  const entryDay = item.entry_date ?? notedDay;
  const sourceLabel = `${fmtMonthDay(entryDay)} 日記${title.trim() ? ` · ${title.trim()}` : ""}`;

  return (
    <div
      className={`ns-notes-entry${selected ? " is-sel" : ""}${jumpHighlighted ? " is-jump-highlight" : ""}`}
      data-did={id}
      onMouseDown={() => {
        if (!selected || st().diaryDay !== item.entry_date) focusThisEntry();
      }}
    >
      <div className="ns-notes-entrymeta">
        <span className="w">{meta}</span>
        <EntityTagPills
          entityType="note"
          entityId={id}
          max={4}
          compact
          className="ns-note-ext-metatags"
          onPick={(tagKey) =>
            void runAtomicNav(() =>
              useTagStore.getState().openTagPage(tagKey, diaryBackRef(id, entryDay)),
            )
          }
        />
        <button
          type="button"
          className="ns-notes-metabtn"
          data-pop-toggle=""
          aria-expanded={datePopOpen}
          title="改到別天"
          onClick={onToggleDatePop}
        >
          改日期
        </button>
        {datePopOpen && (
          <DatePicker
            float
            className="ns-notes-dpop"
            label="改到哪一天"
            value={entryDay}
            max={today}
            today={today}
            markValue
            quick={[
              { label: "今天", day: today },
              { label: "昨天", day: addDays(today, -1) },
              { label: "前天", day: addDays(today, -2) },
            ]}
            {...pickMarks}
            onPick={onPickDate}
            onClose={onCloseDatePop}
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
        aria-label="日記標題"
        autoComplete="off"
        onFocus={focusThisEntry}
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
            startEditing();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            void flush();
            readRef.current?.focus({ preventScroll: true });
          }
        }}
      />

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
              placeholder="寫點什麼…（輸入 @ 可標註路線或日期）"
              aria-label="日記內文"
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
              aria-label={`日記內文（按 ${capsOf("notes.open")} 編輯）`}
              onFocus={focusThisEntry}
              onClick={startEditing}
            >
              <MdBody
                body={body}
                backRef={() => diaryBackRef(id, entryDay)}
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
        <span className="spacer" />
        <span className="ns-notes-wordcount">{countChars(body).toLocaleString()} 字</span>
        <button
          type="button"
          className="ns-notes-act quiet ns-btn ns-btn--sm btn-ghost ns-btn-danger"
          onClick={onDelete}
        >
          刪除
        </button>
      </div>
    </div>
  );
}

/* ═══════════ 草稿 ═══════════ */

export interface DiaryDraftProps {
  /** 「今天的日記」／「補記 10 月 2 日」 */
  label: string;
  placeholder: string;
  title: string;
  body: string;
  taRef?: RefObject<HTMLTextAreaElement | null>;
  photoBusy?: boolean;
  onInsertPhoto?: (replaceRange?: InsertPhotoRange) => void;
  onPastePhoto?: (e: ClipboardEvent<HTMLTextAreaElement>) => void;
  onDropPhoto?: (e: DragEvent<HTMLTextAreaElement>) => void;
  onDragOverPhoto?: (e: DragEvent<HTMLTextAreaElement>) => void;
  onChange(next: { title: string; body: string }): void;
  /** 存檔（Ctrl+Enter 或「存檔」鈕） */
  onSave(): void;
  /** 「取消」鈕（NotesDiary 給的是跟 Esc 同一條二段確認） */
  onCancel(): void;
  /** 二段確認的第一下已按過（Esc 或「取消」；顯示「還沒存檔——再按一次就放棄」） */
  confirmEsc: boolean;
  /** 草稿欄位裡按 Esc：由 NotesDiary 判斷要先問還是直接收 */
  onEscape(): void;
}

export function DiaryDraft({
  label,
  placeholder,
  title,
  body,
  taRef: externalTaRef,
  photoBusy = false,
  onInsertPhoto,
  onPastePhoto,
  onDropPhoto,
  onDragOverPhoto,
  onChange,
  onSave,
  onCancel,
  confirmEsc,
  onEscape,
}: DiaryDraftProps) {
  const internalTaRef = useRef<HTMLTextAreaElement>(null);
  const taRef = externalTaRef ?? internalTaRef;
  const toolbarMenuOpenRef = useRef(false);

  const mentionSug = useInlineMentionSuggest(taRef, (next) => onChange({ title, body: next }));

  const slashMenu = useSlashMenu({
    taRef,
    setText: (next) => onChange({ title, body: next }),
    onInsertPhoto,
    onTriggerMention: mentionSug.update,
  });

  const tagSug = useInlineTagSuggest(taRef, (next) => onChange({ title, body: next }));

  useLayoutEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    autosize(ta);
  }, [body, taRef]);

  useEffect(() => {
    taRef.current?.focus({ preventScroll: true });
    taRef.current?.scrollIntoView({ block: "nearest" });
  }, [taRef]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (matches(e, "notes.diary.save")) {
      e.preventDefault();
      onSave();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onEscape();
    }
  };

  return (
    <div className="ns-notes-entry is-draft">
      <div className="ns-notes-entrymeta">
        <span className="w">{label}</span>
      </div>
      <input
        className="ns-notes-titlein"
        value={title}
        placeholder="標題（可不寫）"
        aria-label="日記標題"
        autoComplete="off"
        onChange={(e) => onChange({ title: e.target.value, body })}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            taRef.current?.focus();
            return;
          }
          onKeyDown(e);
        }}
      />
      <div className="ns-notes-bodywrap">
        {slashMenu.popup}
        {mentionSug.popup}
        {tagSug.popup}
        <NoteEditorToolbar
          onInsertSnippet={slashMenu.insertSnippet}
          onInsertMention={mentionSug.insertToken}
          onTriggerMention={mentionSug.triggerAtCaret}
          onInsertPhoto={onInsertPhoto ? () => onInsertPhoto() : undefined}
          photoBusy={photoBusy}
          menuOpenRef={toolbarMenuOpenRef}
          taRef={taRef}
        />
        <textarea
          ref={taRef}
          className="ns-notes-ta"
          value={body}
          placeholder={placeholder}
          aria-label="日記內文"
          onChange={(e) => onChange({ title, body: e.target.value })}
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
          onPaste={onPastePhoto}
          onDrop={onDropPhoto}
          onDragOver={onDragOverPhoto}
          onBlur={() => {
            if (toolbarMenuOpenRef.current) return;
            slashMenu.close();
            mentionSug.close();
            tagSug.close();
          }}
          onKeyDown={(e) => {
            if (slashMenu.onKeyDown(e)) return;
            if (mentionSug.onKeyDown(e)) return;
            if (tagSug.onKeyDown(e)) return;
            onKeyDown(e);
          }}
        />
      </div>
      <div className="ns-notes-draftbar">
        {confirmEsc ? (
          <span className="hint warn" role="status">
            還沒存檔——再按一次就放棄
          </span>
        ) : (
          <span className="hint">
            <Kbd id="notes.diary.save" />
            存檔
          </span>
        )}
        <button type="button" className="ns-notes-btn ns-btn btn-ghost" onClick={onCancel}>
          取消
        </button>
        <button type="button" className="ns-notes-btn ns-btn btn-seal" onClick={onSave}>
          存檔
        </button>
      </div>
    </div>
  );
}
