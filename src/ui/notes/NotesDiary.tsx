/**
 * NotesDiary——日記子畫面（桌機；v1.49 升級「連續時間流手札」3A-1～3A-3；D-1.47-6）。
 *
 * 版面：頁頂通欄頁首（DiaryHeader＝共用 PageHeader；搜尋展開時多一列）＋單欄沉靜閱讀書頁（`.ns-notes-dpage`）：
 *   - 頂端固定為今天區段：今天尚無日記且有歷史手札時，渲染輕盈安靜的「今日書寫引導信箋列」（不佔滿版，昨日前週一眼可看）；
 *     僅在全庫零日記且未開草稿時才顯示完整 EmptyState(tone="first")。
 *   - 下方依日期由新到舊（DESC）鋪開所有有寫過日記的日子（同日多篇依早→晚歸於同一枚日付標頭下，篇尾提供明確「＋ 再記一篇」）；
 *     未寫日記的日子自然略過（零空白頁焦慮）。
 *   - 點選側欄近 12 週方格或頁首日期挑選器選日：已有日記則平滑捲動定位並附 1.4s 溫和高亮；過去空日自動展開「補記 M月D日」信箋草稿；
 *     以頁首 ‹/› 單純翻日到過去空日則顯示輕巧補記引導卡（不強搶鍵盤焦點）。
 *   - 底端在 `diaryHasMore` 時放置 IntersectionObserver 自動續載哨兵與「載入更早的手札」按鈕。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type RefObject } from "react";
import { attachmentRepo } from "../../data/attachmentRepo";
import {
  buildDiaryStreamView,
  diaryDayHeading,
  diaryEmptyText,
  diaryPlaceholder,
  diaryStreamDraftLabel,
  fmtCompactMonthDay,
} from "../../domain/notes";
import { uuid } from "../../lib/db";
import { useAttachmentStore } from "../../store/attachmentStore";
import { useNotesStore } from "../../store/notesStore";
import { useUiStore } from "../../store/uiStore";
import { EmptyState } from "../common/EmptyState";
import { IconBack, IconEdit, IconPlus } from "../common/icons";
import { openReportDaySpread } from "../report/reportJumps";
import { DiaryDraft, DiaryEntry } from "./DiaryEntry";
import { DiaryHeader, DiarySearchBar } from "./DiaryHeader";
import { DiarySearchList } from "./DiarySearchList";
import { useNotePhotoInsert } from "./editor";
import { capsOf, reducedMotion, useTodayKey } from "./notesBits";
import "./diary-stream.css";

/** 日記子畫面的小浮層：大日期的挑選器／某一篇的改日期 */
export type DiaryPopKind = "day" | "entrydate";
/** 大日期挑選器的 pop id（不是任何一篇的 id） */
export const DIARY_DAY_POP = "$diaryday";

/** 給 NotesView 鍵盤表用的動作 */
export interface DiaryApi {
  /** Esc（焦點不在輸入框時）：清搜尋／草稿二段確認／離開編輯；回傳有沒有處理 */
  escape(): boolean;
  /** 結果列正在畫面上 ⇒ ↑↓ 把焦點交給它（回 true＝已處理） */
  moveInHits(delta: 1 | -1): boolean;
  /** W 鍵／頁首「✎ 寫日記／補記／再記一篇」：先回時間流視圖；草稿已在該日開著＝焦點到草稿，否則開該日草稿 */
  write(): void;
  /** `/` 鍵：展開搜尋列並聚焦（H3） */
  openSearch(): void;
}

export interface NotesDiaryProps {
  flushRef: MutableRefObject<(() => Promise<void>) | null>;
  apiRef: MutableRefObject<DiaryApi | null>;
  flushThen(fn: () => void): Promise<void>;
  pop: { id: string; kind: DiaryPopKind } | null;
  setPop(p: { id: string; kind: DiaryPopKind } | null): void;
  searchRef: RefObject<HTMLInputElement | null>;
  /** 焦點回頁面（鍵盤表接得上） */
  focusHome(): void;
  /** 刪除一篇（NotesView 先把選取移到下一篇） */
  onDelete(id: string): void;
}

/** 桌機草稿放棄時清理該草稿預配 id 已寫入的孤兒相片附件 */
async function cleanupDesktopDraftAttachments(entityId: string): Promise<void> {
  if (!entityId) return;
  try {
    const rows = await attachmentRepo.listByEntity("notes:note", entityId);
    if (rows.length === 0) return;
    for (const r of rows) {
      await attachmentRepo.deleteAttachment(r.id);
    }
    useAttachmentStore.getState().bumpCount("notes:note", entityId, -rows.length);
  } catch (e) {
    console.warn("[NotesDiary] 清理放棄草稿相片失敗", e);
  }
}

export function NotesDiary({
  flushRef,
  apiRef,
  flushThen,
  pop,
  setPop,
  searchRef,
  focusHome,
  onDelete,
}: NotesDiaryProps) {
  const day = useNotesStore((s) => s.diaryDay);
  const entries = useNotesStore((s) => s.diaryEntries);
  const hasMore = useNotesStore((s) => s.diaryHasMore);
  const loadingMore = useNotesStore((s) => s.diaryLoadingMore);
  const draftDay = useNotesStore((s) => s.diaryDraftDay);
  const jumpTick = useNotesStore((s) => s.diaryJumpTick);
  const selectedId = useNotesStore((s) => s.diarySelectedId);
  const editingId = useNotesStore((s) => s.diaryEditingId);
  const draftOpen = useNotesStore((s) => s.diaryDraftOpen);
  const query = useNotesStore((s) => s.diaryQuery);
  const hits = useNotesStore((s) => s.diaryHits);
  const loading = useNotesStore((s) => s.diaryLoading);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const today = useTodayKey();
  const st = useNotesStore.getState;

  const colRef = useRef<HTMLElement>(null);
  const hitsRef = useRef<HTMLUListElement>(null);
  const moreSentinelRef = useRef<HTMLDivElement>(null);

  const streamView = useMemo(
    () =>
      buildDiaryStreamView({
        entries,
        today,
        diaryDay: day,
        draftOpen,
        draftDay,
        hasMore,
      }),
    [entries, today, day, draftOpen, draftDay, hasMore],
  );

  const dayHasEntries = useMemo(() => entries.some((n) => n.entry_date === day), [entries, day]);

  /* ── 搜尋結果 vs 時間流視圖 ── */
  const [browsing, setBrowsing] = useState(false);
  const showHits = !!query.trim() && !browsing;
  useEffect(() => {
    if (!query.trim()) setBrowsing(false);
  }, [query]);

  // 外部（如書封 SideWeeks）觸發明確選日／跳轉時，若正在看搜尋結果則自動切回時間流以定位目標日
  const lastSeenJumpRef = useRef(jumpTick);
  useEffect(() => {
    if (lastSeenJumpRef.current === jumpTick) return;
    lastSeenJumpRef.current = jumpTick;
    if (query.trim()) setBrowsing(true);
  }, [jumpTick, query]);

  /* ── 搜尋列（H3：頁首放大鏡點了才展開；有搜尋字時一定開著） ── */
  const [searchOpen, setSearchOpen] = useState(() => !!useNotesStore.getState().diaryQuery.trim());
  useEffect(() => {
    if (query.trim()) setSearchOpen(true);
  }, [query]);
  const openSearch = () => {
    setSearchOpen(true);
    setTimeout(() => {
      searchRef.current?.focus();
      searchRef.current?.select();
    }, 0);
  };
  const closeSearch = () => {
    setSearchOpen(false);
    focusHome();
  };
  const onSearchButton = () => {
    if (
      searchOpen &&
      !useNotesStore.getState().diaryQuery.trim() &&
      !searchRef.current?.value.trim()
    )
      closeSearch();
    else openSearch();
  };

  /* ── 草稿（本地；預配穩定 draftEntityId 讓貼圖全程留在草稿內不閃退，放棄時自動清理孤兒相片） ── */
  const [draft, setDraft] = useState({ title: "", body: "" });
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [draftEntityId, setDraftEntityId] = useState<string>(() => uuid());
  const draftEntityIdRef = useRef(draftEntityId);
  draftEntityIdRef.current = draftEntityId;
  const rotateDraftEntityId = useCallback(() => {
    const nextId = uuid();
    draftEntityIdRef.current = nextId;
    setDraftEntityId(nextId);
  }, []);
  const draftTaRef = useRef<HTMLTextAreaElement>(null);
  const [confirmEsc, setConfirmEsc] = useState(false);
  useEffect(() => {
    if (draftOpen) return;
    setDraft({ title: "", body: "" });
    setConfirmEsc(false);
  }, [draftOpen]);
  const draftHasText = () => !!(draftRef.current.title.trim() || draftRef.current.body.trim());

  const draftPhotoInsert = useNotePhotoInsert({
    taRef: draftTaRef,
    entityId: draftEntityId,
    ensureEntityId: async () => draftEntityIdRef.current,
    getBody: () => draftRef.current.body,
    onChangeBody: (nextBody) => {
      setDraft((prev) => {
        const next = { ...prev, body: nextBody };
        draftRef.current = next;
        return next;
      });
      setConfirmEsc(false);
    },
  });

  const saveDraft = async () => {
    if (draftPhotoInsert.busy) return;
    const curEntityId = draftEntityIdRef.current;
    const emptyBeforeSave = !draftHasText();
    const id = await st().saveDiaryDraft({
      id: curEntityId,
      ...draftRef.current,
      day: st().diaryDraftDay,
    });
    if (id || !st().diaryDraftOpen) {
      if (emptyBeforeSave) void cleanupDesktopDraftAttachments(curEntityId);
      draftRef.current = { title: "", body: "" };
      setDraft({ title: "", body: "" });
      setConfirmEsc(false);
      rotateDraftEntityId();
      focusHome();
    }
  };
  const cancelDraft = () => {
    const orphanId = draftEntityIdRef.current;
    void cleanupDesktopDraftAttachments(orphanId);
    draftRef.current = { title: "", body: "" };
    setDraft({ title: "", body: "" });
    setConfirmEsc(false);
    rotateDraftEntityId();
    st().cancelDiaryDraft();
    focusHome();
  };
  const escapeDraft = () => {
    if (draftHasText() && !confirmEsc) setConfirmEsc(true);
    else cancelDraft();
  };

  const openDraftForDay = (targetDay: string) => {
    setBrowsing(true);
    const cur = useNotesStore.getState();
    if (cur.diaryDraftOpen && cur.diaryDraftDay === targetDay) {
      const ta = colRef.current?.querySelector<HTMLTextAreaElement>(".ns-notes-entry.is-draft textarea");
      ta?.focus();
      ta?.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "nearest" });
      return;
    }
    void flushThen(() => {
      if (draftHasText() && useNotesStore.getState().diaryDraftOpen) return;
      draftRef.current = { title: "", body: "" };
      setDraft({ title: "", body: "" });
      setConfirmEsc(false);
      rotateDraftEntityId();
      st().openDiaryDraft(targetDay);
    });
  };

  const write = () => openDraftForDay(useNotesStore.getState().diaryDay);

  /* ── flush：各篇沒送出的字＋草稿（非空＝自動存在草稿歸屬日；空＝清理孤兒附件並丟棄） ── */
  const flushers = useRef(new Map<string, () => Promise<void>>());
  const register = useCallback((id: string, fn: () => Promise<void>) => {
    flushers.current.set(id, fn);
    return () => {
      if (flushers.current.get(id) === fn) flushers.current.delete(id);
    };
  }, []);
  const flush = useCallback(async () => {
    await Promise.all([...flushers.current.values()].map((f) => f()));
    const s = useNotesStore.getState();
    if (!s.diaryDraftOpen) return;
    const d = draftRef.current;
    const curEntityId = draftEntityIdRef.current;
    if (d.title.trim() || d.body.trim()) {
      const savedId = await s.saveDiaryDraft({
        id: curEntityId,
        ...d,
        day: s.diaryDraftDay,
      });
      if (savedId) {
        draftRef.current = { title: "", body: "" };
        setDraft({ title: "", body: "" });
        setConfirmEsc(false);
        rotateDraftEntityId();
      }
    } else {
      void cleanupDesktopDraftAttachments(curEntityId);
      rotateDraftEntityId();
      s.cancelDiaryDraft();
    }
  }, [rotateDraftEntityId]);
  useEffect(() => {
    flushRef.current = flush;
    return () => {
      void flush();
      if (flushRef.current === flush) flushRef.current = null;
    };
  }, [flush, flushRef]);

  /* ── 給鍵盤表的動作 ── */
  useEffect(() => {
    apiRef.current = {
      escape() {
        const s = useNotesStore.getState();
        if (s.diaryQuery.trim()) {
          void s.setDiaryQuery("");
          setSearchOpen(false);
          return true;
        }
        if (s.diaryDraftOpen) {
          escapeDraft();
          return true;
        }
        if (s.diaryEditingId) {
          s.setDiaryEditing(null);
          return true;
        }
        if (searchOpen) {
          closeSearch();
          return true;
        }
        return false;
      },
      moveInHits(delta) {
        if (!showHits) return false;
        const btns = hitsRef.current?.querySelectorAll<HTMLButtonElement>(".ns-notes-dhit > button");
        if (!btns?.length) return true;
        btns[delta > 0 ? 0 : btns.length - 1].focus();
        return true;
      },
      write,
      openSearch,
    };
    return () => {
      apiRef.current = null;
    };
  });

  /* ── 鍵盤 ↑↓ 選中的那一篇捲進視野 ── */
  useEffect(() => {
    if (!selectedId || showHits) return;
    colRef.current
      ?.querySelector<HTMLElement>(`[data-did="${CSS.escape(selectedId)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [selectedId, showHits]);

  /* ── 明確選日／跳轉定位與 1.4 秒溫和選中色高亮（3A-3） ── */
  const lastScrolledTick = useRef(day < today || selectedId !== null ? -1 : jumpTick);
  const [jumpHi, setJumpHi] = useState<{ day: string; entryId: string | null; tick: number } | null>(null);
  useEffect(() => {
    if (showHits) return;
    if (jumpTick === lastScrolledTick.current) return;
    if (loading && !entries.some((n) => n.entry_date === day) && !(draftOpen && draftDay === day)) return;
    lastScrolledTick.current = jumpTick;
    if (jumpTick <= 0 && day === today && !selectedId) return;

    const curSel = useNotesStore.getState().diarySelectedId;
    const selOnDay = curSel && entries.some((n) => n.id === curSel && n.entry_date === day) ? curSel : null;
    const container = colRef.current;
    if (container) {
      const targetEl = selOnDay
        ? container.querySelector<HTMLElement>(`[data-did="${CSS.escape(selOnDay)}"]`)
        : container.querySelector<HTMLElement>(`[data-diary-day="${CSS.escape(day)}"]`);
      if (targetEl) {
        targetEl.scrollIntoView({
          behavior: reducedMotion() ? "auto" : "smooth",
          block: selOnDay ? "center" : "start",
        });
      } else if (day === today) {
        container.scrollTo({ top: 0, behavior: reducedMotion() ? "auto" : "smooth" });
      }
    }
    setJumpHi({ day, entryId: selOnDay, tick: jumpTick });
  }, [jumpTick, showHits, loading, entries, day, today, selectedId, draftOpen, draftDay]);

  useEffect(() => {
    if (!jumpHi) return;
    const t = window.setTimeout(() => {
      setJumpHi((cur) => (cur && cur.tick === jumpHi.tick ? null : cur));
    }, 1450);
    return () => window.clearTimeout(t);
  }, [jumpHi]);

  /* ── 時間流底端 IntersectionObserver 自動續載 ── */
  useEffect(() => {
    const el = moreSentinelRef.current;
    const root = colRef.current;
    if (!el || !hasMore || showHits || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (obsEntries) => {
        if (!obsEntries.some((e) => e.isIntersecting)) return;
        const cur = useNotesStore.getState();
        if (cur.diaryLoadingMore || !cur.diaryHasMore) return;
        void cur.loadMoreDiary();
      },
      { root, rootMargin: "0px 0px 200px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, entries.length, showHits]);

  /* ── 焦點保全：聚焦中的元素因刪除／存檔消失掉到 body 時接回頁根 ── */
  useEffect(() => {
    const a = document.activeElement;
    if (!a || a === document.body) focusHome();
  }, [day, entries.length, draftOpen, showHits, editingId, focusHome]);

  const go = (fn: () => void) => {
    setPop(null);
    void flushThen(() => {
      if (draftHasText() && useNotesStore.getState().diaryDraftOpen) return;
      fn();
    });
  };
  const openHit = (id: string, d: string) => {
    setBrowsing(true);
    go(() => void st().openDiaryHit(id, d));
    focusHome();
  };

  const dayPopOpen = pop?.kind === "day";
  const empty = diaryEmptyText(true);
  const emptyShown = !showHits && streamView.isFirstEmpty && !loading;
  const hitQ = query.trim();
  const todayHead = diaryDayHeading(today, today);

  let main;
  if (showHits) {
    main = (
      <article className="ns-notes-page ns-notes-dpage ns-notes-hitpage">
        <DiarySearchList
          query={query}
          hits={hits}
          dayStartHour={dayStartHour}
          listRef={hitsRef}
          onOpen={openHit}
          onExitTop={() => searchRef.current?.focus()}
          onClear={() => {
            void st().setDiaryQuery("");
            searchRef.current?.focus();
          }}
        />
      </article>
    );
  } else {
    main = (
      <article className="ns-notes-page ns-notes-dpage">
        <div className="ns-notes-measure">
          {draftPhotoInsert.fileInput}

          {hitQ && browsing && (
            <button type="button" className="ns-diary-hitsback" onClick={() => setBrowsing(false)}>
              <IconBack size={13} />
              回到「{hitQ}」的 {hits.length} 則結果
            </button>
          )}

          {streamView.showTodayCompactPrompt && (
            <section
              className={`ns-diary-todayprompt${jumpHi?.day === today && !jumpHi.entryId ? " is-jump-highlight" : ""}`}
              data-diary-day={today}
              aria-label={`今天 · ${todayHead.dateText}`}
            >
              <div className="ns-diary-todayprompt-copy">
                <div className="ns-diary-todayprompt-meta">
                  <span className="ns-diary-relbadge is-today">今天</span>
                  <span>
                    {todayHead.dateText} {todayHead.weekdayText}
                  </span>
                </div>
                <p className="ns-diary-todayprompt-hint">記下今天的一段風景或心情…</p>
              </div>
              <div className="ns-diary-todayprompt-actions">
                <button
                  type="button"
                  className="ns-diary-reportlink"
                  title={`前往 ${todayHead.dateText} 一日運行專頁`}
                  onClick={() => go(() => openReportDaySpread(today, "desktop"))}
                >
                  運行實績 ›
                </button>
                <button
                  type="button"
                  className="ns-btn btn-ghost"
                  onClick={() => openDraftForDay(today)}
                >
                  <IconEdit />
                  <span>寫今天的日記</span>
                </button>
              </div>
            </section>
          )}

          {streamView.sections.map((sec) => {
            const head = diaryDayHeading(sec.day, today);
            const secHighlighted = jumpHi?.day === sec.day && !jumpHi.entryId;
            return (
              <section
                key={sec.day}
                className={`ns-diary-daysec${sec.day === day ? " is-focused-day" : ""}${secHighlighted ? " is-jump-highlight" : ""}`}
                data-diary-day={sec.day}
                aria-label={`${head.yearText ? head.yearText + " " : ""}${head.dateText} 日記`}
              >
                <header className="ns-diary-dayhead">
                  <div className="ns-diary-daytitle">
                    {sec.isToday && (
                      <>
                        <span className="ns-diary-relbadge is-today">今天</span>
                        <span className="ns-diary-relsep" aria-hidden="true">
                          ·
                        </span>
                      </>
                    )}
                    {head.yearText && <span className="ns-diary-year">{head.yearText}</span>}
                    <h2 className="ns-diary-datetext">{head.dateText}</h2>
                    <span className="ns-diary-weekday">{head.weekdayText}</span>
                    {!sec.isToday && head.relBadge && (
                      <span className="ns-diary-relbadge">{head.relBadge}</span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="ns-diary-reportlink"
                    title={`前往 ${head.dateText} 一日運行專頁`}
                    onClick={() => go(() => openReportDaySpread(sec.day, "desktop"))}
                  >
                    運行實績 ›
                  </button>
                </header>

                {sec.entries.map((n) => (
                  <DiaryEntry
                    key={n.id}
                    item={n}
                    selected={selectedId === n.id}
                    editing={editingId === n.id}
                    jumpHighlighted={jumpHi?.entryId === n.id}
                    today={today}
                    dayStartHour={dayStartHour}
                    datePopOpen={pop?.kind === "entrydate" && pop.id === n.id}
                    onToggleDatePop={() =>
                      setPop(
                        pop?.kind === "entrydate" && pop.id === n.id
                          ? null
                          : { id: n.id, kind: "entrydate" },
                      )
                    }
                    onCloseDatePop={() => {
                      setPop(null);
                      focusHome();
                    }}
                    onPickDate={(d) => {
                      setPop(null);
                      focusHome();
                      void flushThen(() => void st().setDiaryEntryDate(n.id, d));
                    }}
                    onDelete={() => onDelete(n.id)}
                    register={register}
                  />
                ))}

                {sec.hasDraft ? (
                  <DiaryDraft
                    label={diaryStreamDraftLabel(sec.day, today, sec.entries.length)}
                    placeholder={diaryPlaceholder(sec.isToday)}
                    title={draft.title}
                    body={draft.body}
                    taRef={draftTaRef}
                    photoBusy={draftPhotoInsert.busy}
                    onInsertPhoto={draftPhotoInsert.openFilePicker}
                    onPastePhoto={draftPhotoInsert.handlePaste}
                    onDropPhoto={draftPhotoInsert.handleDrop}
                    onDragOverPhoto={draftPhotoInsert.handleDragOver}
                    onChange={(next) => {
                      setDraft(next);
                      setConfirmEsc(false);
                    }}
                    onSave={() => void saveDraft()}
                    onCancel={escapeDraft}
                    confirmEsc={confirmEsc}
                    onEscape={escapeDraft}
                  />
                ) : sec.entries.length > 0 ? (
                  <div className="ns-diary-addmore">
                    <button
                      type="button"
                      className="ns-btn btn-ghost"
                      onClick={() => openDraftForDay(sec.day)}
                    >
                      <IconPlus />
                      <span>再記一篇</span>
                    </button>
                  </div>
                ) : sec.isEmptyBackfillPrompt ? (
                  <div className="ns-diary-backfillcard">
                    <p className="ns-diary-backfillcard-text">這一天沒有留下日記</p>
                    <button
                      type="button"
                      className="ns-btn btn-ghost"
                      onClick={() => openDraftForDay(sec.day)}
                    >
                      <IconEdit />
                      <span>補記 {fmtCompactMonthDay(sec.day)}</span>
                    </button>
                  </div>
                ) : null}
              </section>
            );
          })}

          {hasMore && (
            <div ref={moreSentinelRef} className="ns-diary-loadmore">
              <button
                type="button"
                className="ns-btn btn-ghost"
                disabled={loadingMore}
                onClick={() => void st().loadMoreDiary()}
              >
                {loadingMore ? "載入更早的手札…" : "載入更早的手札"}
              </button>
            </div>
          )}
        </div>

        {emptyShown && (
          <EmptyState
            tone="first"
            className="ns-notes-nodiary"
            title={empty.text}
            action={{
              label: empty.button,
              icon: <IconEdit />,
              kbd: capsOf("notes.diary.write"),
              onClick: () => openDraftForDay(today),
            }}
          />
        )}
      </article>
    );
  }

  return (
    <>
      <DiaryHeader
        day={day}
        today={today}
        dayHasEntries={dayHasEntries}
        pickOpen={dayPopOpen}
        onTogglePick={() => setPop(dayPopOpen ? null : { id: DIARY_DAY_POP, kind: "day" })}
        onClosePick={() => {
          setPop(null);
          focusHome();
        }}
        onPick={(d) => {
          go(() => void st().setDiaryDay(d, { openBackfillIfEmpty: d < today }));
          focusHome();
        }}
        onStep={(dir) => go(() => st().stepDiaryDay(dir))}
        onToday={() => go(() => st().goDiaryToday())}
        onWrite={emptyShown ? null : write}
        searchOpen={searchOpen}
        onSearchButton={onSearchButton}
        onOpenReport={() => go(() => openReportDaySpread(day, "desktop"))}
      />
      {searchOpen && (
        <DiarySearchBar
          searchRef={searchRef}
          onSearchEnter={() => {
            const first = useNotesStore.getState().diaryHits[0];
            if (first) openHit(first.id, first.entry_date ?? day);
          }}
          onSearchDown={() => {
            setBrowsing(false);
            setTimeout(
              () => hitsRef.current?.querySelector<HTMLButtonElement>(".ns-notes-dhit > button")?.focus(),
              0,
            );
          }}
          onSearchTyping={() => setBrowsing(false)}
          onSearchLeave={closeSearch}
        />
      )}
      <div className="ns-notes-body ns-notes-dbody">
        <div className="ns-notes-dmain">
          <section ref={colRef} className="ns-notes-diarycol ns-notes-col techo-scroll" aria-label="日記">
            {main}
          </section>
        </div>
      </div>
    </>
  );
}
