/**
 * MobileDiaryEntry——手機日記的一篇（車次②契約 §5.3；D-筆-1／24；原型 app.js diaryEntry／diaryBodyHtml 的 mob 分支）。
 * 同檔另有 `MobileDiaryDraft`（「寫日記／補記／再寫一篇」的草稿）。
 *
 * 一篇由上而下：metaline（「寫於 09:12」／「寫於 10/2 23:40（補記）」＋荷札空位＋「改日期」「刪除」）
 *   → 標題（選填）→ 內文讀寫兩態 → 右下字數。
 * 讀寫兩態（D-筆-24）：平常是 plainParagraphs 排的段落；點一下進打字框（store.setDiaryEditing）；
 *   打字框失焦（點外面）＝回閱讀並立即存檔。手機沒有 Esc，返回鍵＝離開打字框＝失焦，同一條路。
 * 存檔（與 MobileNotePage 同法）：本地 state 即時反映打字，去抖 500ms 呼叫 store.saveDiaryEntry（只送變了的欄）；
 *   失焦／改日期／刪除前／卸載（翻日、切 tab）立即送。所有存檔排成一條 promise 鏈依序送。
 * 同步後別台改了這一篇：沒在打字、也沒有還沒送出的字，才跟上新內容（契約 §3.6 末段，與 NoteContent 同法）。
 *
 * 草稿不落庫：內容只在本元件；按「存檔」才 store.saveDiaryDraft（空的＝丟棄、不 toast）。
 *   「取消」有內容時先亮一行提示，再按一次才放棄（與捕捉面板同一句）。Enter 是換行（手機鍵盤沒有 Ctrl+Enter），存檔靠按鈕。
 *   草稿內容另存在模組層（draftMemo）：切到別的 tab 再回來（元件卸載重掛）時同一天的草稿原樣還在。
 *   鍵盤彈出時把草稿捲進視野：打字框聚焦、視覺視窗變矮（軟鍵盤升起）時各捲一次，存檔鈕跟著打字框露出來。
 *
 * 車次③（契約 §5.5、0-13、0-6 甲）：
 *   - 閱讀態＝MobileMdBody（車次④：Markdown 排版，與桌機同一支；行內小牌；點了＝荷札清單頁，「回到剛才」＝回這一天、選中這一篇）。
 *   - 編輯中（既有篇與草稿）底部一條 MobileTagToolbar（「#」插入、游標處建議）；點選器開著時失焦不算離開編輯。
 *   - 既有篇離開編輯（失焦）＝存檔鏈送完後 `tagStore.syncNoteTags`；草稿的解析由 store 的 saveDiaryDraft 做。
 *   - 「改日期」的挑選器傳 `useDiaryPickMarks()`：自畫月格上寫過日記的日子有記號（D-筆-46 修訂）。
 *   - metaline 原本留給荷札的空位拿掉：內文就是正本，不另列一排（原型 7；桌機 DiaryEntry 同）。
 *
 * UI 丙-6（契約 §1 L2、L3、C3、S9）：
 *   - 草稿登記返回層 `notes.diary.draft`（kind "page"）：返回＝按「取消」——有字時第一下只亮「還沒存檔——再按一次就放棄」，
 *     第二下才放棄（之前返回鍵會直接離開旅客筆記回今日，草稿靠 draftMemo 留著但人被帶走）。
 *   - 既有一篇編輯中登記 `notes.diaryEntry.edit`（"page"）：返回＝離開打字框（失焦本來就存檔）。
 *   - 二次確認字跟捕捉框、桌機日記同一句（按「取消」也走這條，所以不提 Esc）。
 *   - 「改日期」面板給 `backId`＝殼換 MSheet、跟本檔登記的那層合併。
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MutableRefObject } from "react";
import { attachmentRepo } from "../../../data/attachmentRepo";
import type { NoteListItem } from "../../../data/noteRepository";
import { toggleMarkdownTaskAtLine } from "../../../domain/markdown";
import {
  diaryPlaceholder,
  diaryStreamDraftLabel,
  entryWrittenLabel,
  fmtMonthDay,
  fmtShortDay,
} from "../../../domain/notes";
import { addDays, dayKeyOf } from "../../../lib/date";
import { uuid } from "../../../lib/db";
import { useAttachmentStore } from "../../../store/attachmentStore";
import { runAtomicNav } from "../../../store/navHistoryStore";
import { registerStashedDiaryDraftFlush, useNotesStore } from "../../../store/notesStore";
import { useTagStore } from "../../../store/tagStore";
import { useUiStore } from "../../../store/uiStore";
import { MobileDatePicker } from "../../common/MobileDatePicker";
import { EntityTagPills } from "../../common/TagPills";
import { useBackLayer } from "../../mobile/backStack";
import { NoteToc, applyNoteSnippet, useNotePhotoInsert, type NoteSnippetKind } from "../editor";
import { resolveLeaveDiary } from "../leaveSync";
import { NoteExternalUpdateBar } from "../NoteExternalUpdateBar";
import { useDiaryPickMarks } from "../useDiaryPickMarks";
import { useNoteExternalUpdate } from "../useNoteExternalUpdate";
import { charCount, hhmm } from "./mobileDiaryBits";
import { MobileMdBody } from "./MobileMdBody";
import { insertTagsAt } from "./mobileTagBits";
import { MobileTagToolbar } from "./MobileTagToolbar";

/** IME 護欄：組字中（含 Android 部分 IME 只送 229、不帶 isComposing）一律不攔鍵 */
function imeBusy(e: KeyboardEvent, composing: MutableRefObject<boolean>): boolean {
  return e.nativeEvent.isComposing || e.keyCode === 229 || composing.current;
}

/** 點選器（插入模式）開著：打字框失焦是點了點選器，不算離開編輯 */
function pickerInserting(): boolean {
  return useTagStore.getState().picker?.mode === "insert";
}

/** 草稿放棄時清理該草稿預配 id 已寫入的孤兒相片附件 */
export async function cleanupDraftAttachments(entityId: string): Promise<void> {
  if (!entityId) return;
  try {
    const rows = await attachmentRepo.listByEntity("notes:note", entityId);
    if (rows.length === 0) return;
    for (const r of rows) {
      await attachmentRepo.deleteAttachment(r.id);
    }
    useAttachmentStore.getState().bumpCount("notes:note", entityId, -rows.length);
  } catch (e) {
    console.warn("[MobileDiaryDraft] 清理放棄草稿相片失敗", e);
  }
}

/**
 * 工具列／點選器改了內文之後：焦點與游標／選取放回打字框（setBody 之後下一次 render 才是新字，游標在 layout effect 設）。
 * 回傳 `apply(next)` 給呼叫端；`setText` 是呼叫端的 setBody＋排存檔。
 */
function useTagEdit(
  taRef: MutableRefObject<HTMLTextAreaElement | null>,
  body: string,
  setText: (text: string) => void,
): (next: { text: string; caret?: number; selStart?: number; selEnd?: number }) => void {
  const pendingSel = useRef<{ start: number; end: number } | null>(null);
  useLayoutEffect(() => {
    const ta = taRef.current;
    const sel = pendingSel.current;
    if (!ta || !sel) return;
    pendingSel.current = null;
    const a = Math.max(0, Math.min(ta.value.length, sel.start));
    const b = Math.max(a, Math.min(ta.value.length, sel.end));
    ta.setSelectionRange(a, b);
  }, [taRef, body]);
  return (next) => {
    const start = next.selStart ?? next.caret ?? next.text.length;
    const end = next.selEnd ?? next.caret ?? start;
    setText(next.text);
    pendingSel.current = { start, end };
    const ta = taRef.current;
    if (ta) {
      ta.focus();
      if (ta.value === next.text) ta.setSelectionRange(start, end);
    }
  };
}

/** 打字框自動長高 */
function useAutoGrow(ref: MutableRefObject<HTMLTextAreaElement | null>, deps: unknown[]): void {
  useLayoutEffect(() => {
    const ta = ref.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = ta.scrollHeight + "px";
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/**
 * 軟鍵盤升起時把 el 捲進 `.m-page` 的視野（block: nearest＝已經看得到就不動）。
 * visualViewport 在鍵盤升起時變矮（useViewportHeight 也吃同一個事件）；聚焦當下鍵盤可能還沒升好，所以兩邊都捲。
 */
function useKeepInView(active: boolean, target: MutableRefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (!active) return;
    const vv = window.visualViewport;
    const reveal = () => window.setTimeout(() => target.current?.scrollIntoView({ block: "nearest" }), 60);
    reveal();
    vv?.addEventListener("resize", reveal);
    return () => vv?.removeEventListener("resize", reveal);
  }, [active, target]);
}

/* ═════════════════════ 既有的一篇 ═════════════════════ */

export interface MobileDiaryEntryProps {
  n: NoteListItem;
  today: string;
  jumpHighlighted?: boolean;
  /** 掛載期間向父層 MobileDiary 常駐登記本篇 flush（涵蓋編輯態內文與閱讀態標題／待辦去抖沖刷），卸載時解除登記 */
  registerFlush?: (id: string, flush: () => Promise<void>) => () => void;
}

export function MobileDiaryEntry({
  n,
  today,
  jumpHighlighted = false,
  registerFlush,
}: MobileDiaryEntryProps) {
  const editing = useNotesStore((s) => s.diaryEditingId === n.id);
  const selected = useNotesStore((s) => s.diarySelectedId === n.id);
  const setDiaryEditing = useNotesStore((s) => s.setDiaryEditing);
  const selectDiaryEntry = useNotesStore((s) => s.selectDiaryEntry);
  const saveDiaryEntry = useNotesStore((s) => s.saveDiaryEntry);
  const setDiaryEntryDate = useNotesStore((s) => s.setDiaryEntryDate);
  const deleteDiaryEntry = useNotesStore((s) => s.deleteDiaryEntry);
  const dayStartHour = useUiStore((s) => s.dayStartHour);

  const [title, setTitle] = useState(n.title ?? "");
  const [body, setBody] = useState(n.body);
  const [pickDate, setPickDate] = useState(false);
  // 磨光① 返回層：改日期面板＝同「取消」（同時只會有一篇開著它）
  //   UI 丙-6 S9：面板傳同一個 id＋kind（backId／backKind）⇒ MSheet 殼合併成這一層
  useBackLayer("notes.diaryEntry.pickDate", pickDate, () => setPickDate(false), "sheet");
  const latest = useRef({ title, body });
  latest.current = { title, body };
  const saved = useRef({ title: n.title ?? "", body: n.body });
  const chain = useRef<Promise<void>>(Promise.resolve());
  /** 有字沒存成功（saveDiaryEntry 回 false）：離開編輯時以本地為準，別讓 store 的舊值把本地的字換掉（leaveSync） */
  const saveFailed = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef(false);
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const composing = useRef(false);
  const titleFocused = useRef(false);

  const ext = useNoteExternalUpdate({
    id: n.id,
    remote: { title: n.title, body: n.body, updatedAt: n.updated_at },
    local: { title, body },
    editing,
    isTitleFocused: () => titleFocused.current,
    hasPendingLocalSave: () =>
      pending.current ||
      saveFailed.current ||
      latest.current.title !== saved.current.title ||
      latest.current.body !== saved.current.body,
    cancelPendingSave: () => {
      window.clearTimeout(timer.current);
      pending.current = false;
    },
    applyLocal: (next) => {
      latest.current = { ...next };
      saved.current = { ...next };
      setTitle(next.title);
      setBody(next.body);
    },
    persistSnapshot: async (targetId, next) => {
      saved.current = { ...next };
      const ok = await saveDiaryEntry(targetId, { title: next.title, body: next.body });
      saveFailed.current = !ok;
      return ok;
    },
  });

  /** 排一次存檔到鏈尾；回傳鏈尾（await 它＝之前排的全部送完） */
  const enqueueSave = (): Promise<void> => {
    window.clearTimeout(timer.current);
    pending.current = false;
    if (ext.hasConflictRef.current) return chain.current;
    chain.current = chain.current
      .then(async () => {
        if (ext.hasConflictRef.current) return;
        const cur = latest.current;
        const patch: { title?: string; body?: string } = {};
        if (cur.title !== saved.current.title) patch.title = cur.title;
        if (cur.body !== saved.current.body) patch.body = cur.body;
        if (patch.title === undefined && patch.body === undefined) return;
        saved.current = { ...cur };
        ext.recordLocalCommit(cur);
        if (!(await saveDiaryEntry(n.id, patch))) saveFailed.current = true;
      })
      .catch((e) => console.warn("MobileDiaryEntry 存檔失敗", e));
    return chain.current;
  };
  const scheduleSave = () => {
    if (ext.hasConflictRef.current) return;
    window.clearTimeout(timer.current);
    pending.current = true;
    timer.current = window.setTimeout(() => void enqueueSave(), 500);
  };

  const resolveOnLeaveRef = useRef(ext.resolveOnLeaveIfNeeded);
  resolveOnLeaveRef.current = ext.resolveOnLeaveIfNeeded;

  /** 上一次解析荷札時的內文（同一份不重送；契約 0-13） */
  const syncedBody = useRef(n.body);
  const syncTags = () => {
    // 編輯期間別台後寫贏了（store 的字和本地不同、本地又沒有沒送出的字）⇒ 本地換成 store 的、荷札依 store 的內文（leaveSync）
    const unsent =
      saveFailed.current || latest.current.title !== saved.current.title || latest.current.body !== saved.current.body;
    const r = resolveLeaveDiary(n.id, latest.current, unsent, ext.hasConflictRef.current);
    if (r.remote) {
      const next = { title: titleFocused.current ? latest.current.title : r.title, body: r.body };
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
    void useTagStore.getState().syncNoteTags(n.id, b);
  };
  const bodyWrapRef = useRef<HTMLDivElement | null>(null);
  const applyTagEdit = useTagEdit(taRef, body, (text) => {
    setBody(text);
    latest.current = { ...latest.current, body: text };
    scheduleSave();
  });
  const pickMarks = useDiaryPickMarks();

  const handleInsertSnippet = (kind: NoteSnippetKind) => {
    const ta = taRef.current;
    const cur = latest.current.body;
    const s = ta ? ta.selectionStart : cur.length;
    const e = ta ? ta.selectionEnd : cur.length;
    const res = applyNoteSnippet(cur, s, e, kind);
    applyTagEdit({ text: res.text, selStart: res.selStart, selEnd: res.selEnd });
  };

  const photoInsert = useNotePhotoInsert({
    taRef,
    getBody: () => latest.current.body,
    onChangeBody: (nextBody) => {
      latest.current = { ...latest.current, body: nextBody };
      setBody(nextBody);
      void enqueueSave().then(syncTags);
    },
    entityId: n.id,
    ensureEntityId: async () => n.id,
  });

  const handleToggleTask = (lineIndex: number) => {
    const res = toggleMarkdownTaskAtLine(latest.current.body, lineIndex);
    if (!res) return;
    latest.current = { ...latest.current, body: res.body };
    setBody(res.body);
    void enqueueSave().then(syncTags);
  };

  const handleUpdateBodyFromLightbox = (updater: (prev: string) => string) => {
    const nextBody = updater(latest.current.body);
    if (nextBody === latest.current.body) return;
    latest.current = { ...latest.current, body: nextBody };
    setBody(nextBody);
    void enqueueSave().then(syncTags);
  };

  /**
   * 離開編輯＝存檔送完 → 回閱讀態 → 解析荷札。
   * UI 丙-6 修：回閱讀態要等存檔送完——store.setDiaryEditing(null) 會順手 loadDiary 重載當天，原本跟存檔同一拍出發，
   *   重載先讀到舊字、晚於存檔寫回 store，syncTags 再拿舊字當「別台後寫贏了」把本地換掉＝剛打的字不見（mock 實測失焦與返回都會；
   *   下次再打字就把舊字存回去）。排在存檔鏈後面，重載讀到的就是新字。
   */
  const leaveEdit = () => {
    void enqueueSave().then(() => {
      // 失焦時若 store 已換成別篇（點了另一篇的內文）就不清——那一篇的 setDiaryEditing 已經接手
      if (useNotesStore.getState().diaryEditingId === n.id) setDiaryEditing(null);
      syncTags();
    });
  };
  // UI 丙-6 L3：編輯中按返回＝離開打字框（失焦就存）。焦點不在打字框時（例：點選器剛關、焦點沒回來）blur 沒有作用，直接走同一條離開路
  useBackLayer(
    "notes.diaryEntry.edit",
    editing,
    () => {
      const ta = taRef.current;
      if (ta && document.activeElement === ta) ta.blur();
      else leaveEdit();
    },
    "page",
  );

  // 掛載期間向 MobileDiary 常駐登記本篇 flush（涵蓋編輯態內文與閱讀態標題／待辦去抖沖刷），不直接覆寫全域 notesFlush.fn；卸載時解除登記並立即送出未決修改
  const flushPending = async (): Promise<void> => {
    if (ext.hasConflictRef.current) {
      await resolveOnLeaveRef.current();
      return;
    }
    if (
      pending.current ||
      latest.current.title !== saved.current.title ||
      latest.current.body !== saved.current.body
    ) {
      await enqueueSave();
    } else {
      await chain.current;
    }
  };
  const flushPendingRef = useRef(flushPending);
  flushPendingRef.current = flushPending;

  useEffect(() => {
    const fn = () => flushPendingRef.current();
    const off = registerFlush?.(n.id, fn);
    return () => {
      off?.();
      void flushPendingRef.current();
    };
  }, [n.id, registerFlush]);

  useAutoGrow(taRef, [body, editing]);
  useEffect(() => {
    const ta = taRef.current;
    if (!editing || !ta) return;
    ta.focus();
    const end = ta.value.length;
    ta.setSelectionRange(end, end);
  }, [editing]);
  useKeepInView(editing, taRef as MutableRefObject<HTMLElement | null>);

  const notedDay = dayKeyOf(n.noted_at, dayStartHour);
  const entryDate = n.entry_date ?? notedDay;
  const meta = entryWrittenLabel(entryDate, notedDay, hhmm(n.noted_at), fmtShortDay(notedDay));
  const sourceLabel = title.trim()
    ? `${fmtMonthDay(entryDate)} · ${title.trim()}`
    : `${fmtMonthDay(entryDate)}的日記`;

  const changeDate = async (d: string) => {
    setPickDate(false);
    if (d === entryDate) return;
    if (ext.hasConflictRef.current) await resolveOnLeaveRef.current();
    else await enqueueSave();
    void setDiaryEntryDate(n.id, d);
  };
  const remove = async () => {
    ext.hasConflictRef.current = false;
    window.clearTimeout(timer.current);
    pending.current = false;
    await chain.current;
    void deleteDiaryEntry(n.id);
  };

  return (
    <div
      className={"ns-notes-mentry" + (selected ? " is-sel" : "") + (jumpHighlighted ? " is-jump-highlight" : "")}
      data-entry-id={n.id}
    >
      {photoInsert.fileInput}

      <div className="ns-notes-mentrymeta">
        <span className="w">{meta}</span>
        <EntityTagPills
          entityType="note"
          entityId={n.id}
          max={3}
          compact
          className="ns-note-ext-metatags"
          onPick={(tagKey) =>
            void runAtomicNav(() =>
              useTagStore.getState().openTagPage(tagKey, {
                label: `${fmtMonthDay(entryDate)}的日記`,
                restore: () => {
                  void useNotesStore.getState().openDiaryAt(entryDate, n.id);
                },
              }),
            )
          }
        />
        <span className="sp" />
        <button type="button" className="ns-notes-mmetabtn" aria-label="改這篇的日期" onClick={() => setPickDate(true)}>
          改日期
        </button>
        <button type="button" className="ns-notes-mmetabtn quiet ns-btn-danger" onClick={() => void remove()}>
          刪除
        </button>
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
        className="ns-notes-mtitlein"
        value={title}
        onChange={(e) => {
          setTitle(e.target.value);
          latest.current = { ...latest.current, title: e.target.value };
          scheduleSave();
        }}
        onFocus={() => {
          titleFocused.current = true;
          selectDiaryEntry(n.id);
          if (n.entry_date) useNotesStore.getState().focusDiaryDayQuiet(n.entry_date);
        }}
        onBlur={() => {
          titleFocused.current = false;
          void enqueueSave();
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || imeBusy(e, composing)) return;
          e.preventDefault();
          setDiaryEditing(n.id);
        }}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
        placeholder="標題（可不寫）"
        aria-label="日記標題"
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
              if (photoInsert.pickingPhotoRef.current || pickerInserting()) {
                void enqueueSave();
                return;
              }
              leaveEdit();
            }}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
            placeholder="寫點什麼…（輸入 @ 可標註路線或日期）"
            aria-label="日記內文"
            spellCheck={false}
          />
        ) : (
          <>
            <NoteToc key={n.id} body={body} containerRef={bodyWrapRef} />
            <div
              className="ns-notes-mread ns-notes-mmd"
              role="button"
              tabIndex={0}
              aria-label="日記內文（點一下編輯）"
              onClick={() => {
                selectDiaryEntry(n.id);
                if (n.entry_date) useNotesStore.getState().focusDiaryDayQuiet(n.entry_date);
                setDiaryEditing(n.id);
              }}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || imeBusy(e, composing)) return;
                e.preventDefault();
                selectDiaryEntry(n.id);
                if (n.entry_date) useNotesStore.getState().focusDiaryDayQuiet(n.entry_date);
                setDiaryEditing(n.id);
              }}
            >
              <MobileMdBody
                body={body}
                placeholder="（空白，點一下開始寫）"
                onOpenTag={(key) =>
                  void useTagStore.getState().openTagPage(key, {
                    label: `${fmtMonthDay(entryDate)}的日記`,
                    restore: () => {
                      void useNotesStore.getState().openDiaryAt(entryDate, n.id);
                    },
                  })
                }
                onToggleTask={handleToggleTask}
                onUpdateBody={handleUpdateBodyFromLightbox}
                sourceLabel={sourceLabel}
              />
            </div>
          </>
        )}
      </div>
      <p className="ns-notes-mentrywc">{charCount(body).toLocaleString()} 字</p>
      {editing && (
        <MobileTagToolbar
          taRef={taRef}
          value={body}
          onReplace={applyTagEdit}
          onInsertTags={(names, caret) => applyTagEdit(insertTagsAt(latest.current.body, caret, names))}
          onInsertSnippet={handleInsertSnippet}
          onPickPhoto={() => photoInsert.openFilePicker()}
          photoBusy={photoInsert.busy}
        />
      )}

      {pickDate && (
        <MobileDatePicker
          title="改到哪一天"
          value={entryDate}
          max={today}
          today={today}
          {...pickMarks}
          quick={[
            { label: "今天", day: today },
            { label: "昨天", day: addDays(today, -1) },
          ]}
          onPick={(d) => void changeDate(d)}
          onClose={() => setPickDate(false)}
          backId="notes.diaryEntry.pickDate"
          backKind="sheet"
        />
      )}
    </div>
  );
}

/* ═════════════════════ 草稿 ═════════════════════ */

/** 切 tab（卸載）再回來時還原同一天的草稿；存檔成功或放棄就清掉 */
let draftMemo: { day: string; title: string; body: string; entityId: string } | null = null;

function setDraftMemo(next: { day: string; title: string; body: string; entityId: string } | null): void {
  draftMemo = next;
  registerStashedDiaryDraftFlush(next ? flushStashedDraftMemo : null);
}

async function flushStashedDraftMemo(): Promise<void> {
  const m = draftMemo;
  if (!m) return;
  setDraftMemo(null);
  if (!m.title.trim() && !m.body.trim()) {
    if (m.entityId) await cleanupDraftAttachments(m.entityId);
    return;
  }
  const savedId = await useNotesStore.getState().saveDiaryDraft({
    id: m.entityId,
    title: m.title,
    body: m.body,
    day: m.day,
  });
  if (!savedId) {
    setDraftMemo(m);
  }
}

export function clearMobileDiaryDraftMemo(): void {
  setDraftMemo(null);
}

export interface DraftHandle {
  /** 草稿目前的內容（MobileDiary 翻日前用：有字就先存再翻） */
  title: string;
  body: string;
  /** 新日記草稿預配的穩定實體 id（供第一拍選圖即刻綁定附件） */
  entityId?: string;
  /** 父層或本實例已結算存檔／取消時設為 true，防止 React 同拍卸載把已落庫 id 寫回 draftMemo */
  settled?: boolean;
}

export interface MobileDiaryDraftProps {
  day: string;
  today: string;
  /** 該日目前已存在的日記篇數（>0 時眉標補「· 再記一篇」） */
  existingCount?: number;
  /** 由 MobileDiary 持有：每次打字更新，翻日／跳搜尋結果前讀它 */
  handle: MutableRefObject<DraftHandle>;
  /** 選填：由父層預配穩定草稿 id */
  initialEntityId?: string;
}

export function MobileDiaryDraft({ day, today, existingCount = 0, handle, initialEntityId }: MobileDiaryDraftProps) {
  const saveDiaryDraft = useNotesStore((s) => s.saveDiaryDraft);
  const cancelDiaryDraft = useNotesStore((s) => s.cancelDiaryDraft);
  const restored = draftMemo && draftMemo.day === day ? draftMemo : null;
  const [draftEntityId, setDraftEntityId] = useState<string>(() => restored?.entityId || initialEntityId || uuid());
  const [title, setTitle] = useState(restored?.title ?? "");
  const [body, setBody] = useState(restored?.body ?? "");
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [saving, setSaving] = useState(false);
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const composing = useRef(false);
  const settledRef = useRef(false);
  const [focused, setFocused] = useState(false);
  const isToday = day === today;

  handle.current = { title, body, entityId: draftEntityId, settled: settledRef.current };
  const hasText = !!(title.trim() || body.trim());

  // 卸載時記住（僅當本實例尚未結算、草稿仍開在同一個歸屬日且有字時才記）
  const memoRef = useRef({ day, title, body, entityId: draftEntityId });
  memoRef.current = { day, title, body, entityId: draftEntityId };
  useEffect(
    () => () => {
      const m = memoRef.current;
      const st = useNotesStore.getState();
      if (
        !settledRef.current &&
        !handle.current.settled &&
        st.diaryDraftOpen &&
        st.diaryDraftDay === m.day &&
        (m.title.trim() || m.body.trim())
      ) {
        setDraftMemo({ ...m });
      }
    },
    [handle],
  );

  useAutoGrow(taRef, [body]);
  useEffect(() => {
    taRef.current?.focus();
  }, []);
  useKeepInView(focused, wrapRef);

  const save = async () => {
    if (saving || photoInsert.busy) return;
    setSaving(true);
    try {
      const emptyBeforeSave = !title.trim() && !body.trim();
      const id = await saveDiaryDraft({ id: draftEntityId, title, body, day });
      // 成功（回 id）或空草稿（回 null 且 store 已關草稿）都清掉記憶，並預配下一輪新草稿 id；失敗時草稿還開著，內容與原 id 留著
      if (id || !useNotesStore.getState().diaryDraftOpen) {
        settledRef.current = true;
        setDraftMemo(null);
        if (emptyBeforeSave) void cleanupDraftAttachments(draftEntityId);
        const nextEntityId = uuid();
        setDraftEntityId(nextEntityId);
        handle.current = { title: "", body: "", entityId: nextEntityId, settled: true };
      }
    } finally {
      setSaving(false);
    }
  };

  const cancel = () => {
    if (hasText && !confirmCancel) {
      setConfirmCancel(true);
      return;
    }
    settledRef.current = true;
    handle.current.settled = true;
    setDraftMemo(null);
    void cleanupDraftAttachments(draftEntityId);
    cancelDiaryDraft();
  };
  // UI 丙-6 L2：草稿開著時返回＝按「取消」（有字時第一下只亮提示）。kind "page"：不收浮鈕、toast 不搬家（寫日記不是 sheet）
  useBackLayer("notes.diary.draft", true, cancel, "page");

  const onType = () => {
    if (confirmCancel) setConfirmCancel(false);
  };
  const bodyNow = useRef(body);
  bodyNow.current = body;
  const applyTagEdit = useTagEdit(taRef, body, (text) => {
    setBody(text);
    bodyNow.current = text;
    onType();
  });

  const handleInsertSnippet = (kind: NoteSnippetKind) => {
    const ta = taRef.current;
    const cur = bodyNow.current;
    const s = ta ? ta.selectionStart : cur.length;
    const e = ta ? ta.selectionEnd : cur.length;
    const res = applyNoteSnippet(cur, s, e, kind);
    applyTagEdit({ text: res.text, selStart: res.selStart, selEnd: res.selEnd });
  };

  const photoInsert = useNotePhotoInsert({
    taRef,
    getBody: () => bodyNow.current,
    onChangeBody: (nextBody) => {
      bodyNow.current = nextBody;
      setBody(nextBody);
      onType();
      setFocused(true);
    },
    entityId: draftEntityId,
    ensureEntityId: async () => draftEntityId,
  });

  return (
    <div className="ns-notes-mentry is-draft" ref={wrapRef}>
      {photoInsert.fileInput}
      <div className="ns-notes-mentrymeta">
        <span className="w">{diaryStreamDraftLabel(day, today, existingCount)}</span>
      </div>
      <input
        className="ns-notes-mtitlein"
        value={title}
        onChange={(e) => {
          setTitle(e.target.value);
          onType();
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || imeBusy(e, composing)) return;
          e.preventDefault();
          taRef.current?.focus();
        }}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
        placeholder="標題（可不寫）"
        aria-label="日記標題"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="next"
      />
      <div className="ns-notes-mbodywrap">
        <textarea
          ref={taRef}
          className="ns-notes-mta is-draft"
          value={body}
          onChange={(e) => {
            setBody(e.target.value);
            onType();
          }}
          onPaste={photoInsert.handlePaste}
          onDrop={photoInsert.handleDrop}
          onDragOver={photoInsert.handleDragOver}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            if (photoInsert.pickingPhotoRef.current || pickerInserting()) return;
            setFocused(false);
          }}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          placeholder={diaryPlaceholder(isToday)}
          aria-label="日記內文"
          spellCheck={false}
        />
      </div>
      {focused && (
        <MobileTagToolbar
          taRef={taRef}
          value={body}
          onReplace={applyTagEdit}
          onInsertTags={(names, caret) => applyTagEdit(insertTagsAt(bodyNow.current, caret, names))}
          onInsertSnippet={handleInsertSnippet}
          onPickPhoto={() => photoInsert.openFilePicker()}
          photoBusy={photoInsert.busy}
        />
      )}
      {confirmCancel && <p className="ns-notes-mwarn">還沒存檔——再按一次就放棄</p>}
      <div className="ns-notes-mdraftbar">
        {/* 取消在左、主鈕在右（視覺規範 §2.3；UI 丙-1 起從「主鈕在左」換過來，同桌機日記草稿列） */}
        <button type="button" className="ns-notes-mbtn ns-btn btn-ghost" onMouseDown={(e) => e.preventDefault()} onClick={cancel}>
          取消
        </button>
        <button
          type="button"
          className="ns-notes-mbtn ns-btn btn-seal"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void save()}
          disabled={saving || photoInsert.busy}
        >
          {photoInsert.busy ? "壓縮相片中…" : "存檔"}
        </button>
      </div>
    </div>
  );
}
