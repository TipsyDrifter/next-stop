/**
 * NotesDiary——日記子畫面（桌機；車次②契約 §5.1；D-筆-10／11／22／24／27；原型 app.js deskDiary）。
 *
 * 版面（UI 丙-6 H0／H3／K5）：頁頂通欄的頁首（DiaryHeader＝共用 PageHeader；搜尋展開時多一列）＋下面橫排兩塊：
 *   本文欄（一天的各篇／草稿／空狀態，或頁內搜尋結果；欄自己捲）｜當天足跡卡（Footprints；右側區塊卡、不全高、卡內捲）。
 * 日記以日為單位：一天可多篇（舊在上、新在下，契約 0-4）；草稿永遠接在當天末尾。
 *
 * v1.42 3B：新日記草稿框（`DiaryDraft`）支援剪貼簿貼圖／拖放圖片／工具列插入相片——
 *   貼圖當下立即透過 `saveDiaryDraft` 落地建檔取得穩定 `id`，壓縮寫入相片後回寫內文並無縫切入該篇編輯態，100% 零丟圖、零孤兒附件。
 */
import { useCallback, useEffect, useRef, useState, type MutableRefObject, type RefObject } from "react";
import { diaryDraftMeta, diaryEmptyText, diaryPlaceholder } from "../../domain/notes";
import { useNotesStore } from "../../store/notesStore";
import { useTagStore } from "../../store/tagStore";
import { useUiStore } from "../../store/uiStore";
import { EmptyState } from "../common/EmptyState";
import { IconEdit } from "../common/icons";
import { openReportDaySpread } from "../report/reportJumps";
import { DiaryDraft, DiaryEntry } from "./DiaryEntry";
import { DiaryHeader, DiarySearchBar } from "./DiaryHeader";
import { DiarySearchList } from "./DiarySearchList";
import { useNotePhotoInsert } from "./editor";
import { capsOf, useTodayKey } from "./notesBits";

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
  /** W 鍵／頁首「✎ 寫日記」：先回日視圖；草稿已開＝焦點到草稿，否則開草稿（D2：鍵與鈕同一支） */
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
  const selectedId = useNotesStore((s) => s.diarySelectedId);
  const editingId = useNotesStore((s) => s.diaryEditingId);
  const draftOpen = useNotesStore((s) => s.diaryDraftOpen);
  const query = useNotesStore((s) => s.diaryQuery);
  const hits = useNotesStore((s) => s.diaryHits);
  const loading = useNotesStore((s) => s.diaryLoading);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const today = useTodayKey();
  const isToday = day === today;
  const st = useNotesStore.getState;

  const colRef = useRef<HTMLElement>(null);
  const hitsRef = useRef<HTMLUListElement>(null);

  /* ── 搜尋結果 vs 日視圖 ── */
  const [browsing, setBrowsing] = useState(false);
  const showHits = !!query.trim() && !browsing;
  // 翻到別天（箭頭、月曆、跳轉）＝在看那一天
  const lastDay = useRef(day);
  useEffect(() => {
    if (lastDay.current === day) return;
    lastDay.current = day;
    if (query.trim()) setBrowsing(true);
    colRef.current?.scrollTo({ top: 0 }); // 契約 §5.1：換日後本文欄捲回頂
  }, [day, query]);
  useEffect(() => {
    if (!query.trim()) setBrowsing(false);
  }, [query]);

  /* ── 搜尋列（H3：頁首放大鏡點了才展開；有搜尋字時一定開著——離頁再回來、同步重載都一樣） ── */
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
  /** 放大鏡：沒開＝展開並聚焦；開著沒字＝收起；開著有字＝聚焦框（不丟掉搜尋字；同售票口 A3） */
  const onSearchButton = () => {
    if (
      searchOpen &&
      !useNotesStore.getState().diaryQuery.trim() &&
      !searchRef.current?.value.trim()
    )
      closeSearch();
    else openSearch();
  };

  /* ── 草稿（本地；不落庫，貼圖時立即落地建檔再接續編輯） ── */
  const [draft, setDraft] = useState({ title: "", body: "" });
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const draftTaRef = useRef<HTMLTextAreaElement>(null);
  const materializedDraftRef = useRef<{ id: string; initBody: string } | null>(null);
  const [confirmEsc, setConfirmEsc] = useState(false);
  useEffect(() => {
    if (draftOpen) return;
    setDraft({ title: "", body: "" }); // 收起（存檔、取消、換日）＝下次打開是空白的
    setConfirmEsc(false);
  }, [draftOpen]);
  const draftHasText = () => !!(draftRef.current.title.trim() || draftRef.current.body.trim());

  const draftPhotoInsert = useNotePhotoInsert({
    taRef: draftTaRef,
    ensureEntityId: async () => {
      if (materializedDraftRef.current) return materializedDraftRef.current.id;
      const curTitle = draftRef.current.title;
      const curBody = draftRef.current.body;
      const createdId = await st().saveDiaryDraft({
        title: curTitle,
        body: curBody,
        silent: true,
      });
      if (createdId) {
        materializedDraftRef.current = { id: createdId, initBody: curBody };
      }
      return createdId;
    },
    getBody: () =>
      materializedDraftRef.current ? materializedDraftRef.current.initBody : draftRef.current.body,
    onChangeBody: (nextBody) => {
      const mat = materializedDraftRef.current;
      materializedDraftRef.current = null;
      if (mat) {
        void (async () => {
          await useNotesStore.getState().saveDiaryEntry(mat.id, { body: nextBody });
          await useTagStore.getState().syncNoteTags(mat.id, nextBody);
          useNotesStore.getState().setDiaryEditing(mat.id);
        })();
      } else {
        setDraft((prev) => ({ ...prev, body: nextBody }));
        setConfirmEsc(false);
      }
    },
  });

  // 若草稿已為貼圖靜默落庫，但隨後圖片壓縮失敗而未走到 onChangeBody：直接切入該篇編輯態供繼續輸入
  useEffect(() => {
    if (draftPhotoInsert.busy || !materializedDraftRef.current) return;
    const aborted = materializedDraftRef.current;
    materializedDraftRef.current = null;
    useNotesStore.getState().setDiaryEditing(aborted.id);
  }, [draftPhotoInsert.busy]);

  const saveDraft = async () => {
    const id = await st().saveDiaryDraft(draftRef.current);
    if (id) focusHome();
  };
  const cancelDraft = () => {
    st().cancelDiaryDraft();
    focusHome();
  };
  /** Esc 與「取消」鈕同一條（C3）：有字的第一下只亮「還沒存檔——再按一次就放棄」，第二下才放棄 */
  const escapeDraft = () => {
    if (draftHasText() && !confirmEsc) setConfirmEsc(true);
    else cancelDraft();
  };
  const write = () => {
    setBrowsing(true); // 搜尋字還在、畫面是結果列時：先回日視圖
    if (useNotesStore.getState().diaryDraftOpen)
      colRef.current?.querySelector<HTMLTextAreaElement>(".ns-notes-entry.is-draft textarea")?.focus();
    else st().openDiaryDraft();
  };

  /* ── flush：各篇沒送出的字＋草稿（非空＝自動存在原本那天；空＝丟棄） ── */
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
    if (d.title.trim() || d.body.trim()) await s.saveDiaryDraft(d);
    else s.cancelDiaryDraft();
  }, []);
  useEffect(() => {
    flushRef.current = flush;
    return () => {
      void flush(); // 離開本頁或換子畫面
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

  /* ── 選中的那一篇捲進視野（鍵盤 ↑↓、從搜尋跳來） ── */
  useEffect(() => {
    if (!selectedId) return;
    colRef.current
      ?.querySelector<HTMLElement>(`[data-did="${CSS.escape(selectedId)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [selectedId, entries]);

  /* ── 焦點保全：聚焦中的那一篇跟著換日／刪除／存檔消失時，焦點會掉到 body、鍵盤表就斷線——接回頁根 ── */
  const visibleCount = entries.filter((n) => n.entry_date === day).length;
  useEffect(() => {
    const a = document.activeElement;
    if (!a || a === document.body) focusHome();
  }, [day, visibleCount, draftOpen, showHits, editingId, focusHome]);

  const go = (fn: () => void) => {
    setPop(null);
    void flushThen(fn);
  };
  const openHit = (id: string, d: string) => {
    setBrowsing(true);
    go(() => st().openDiaryHit(id, d));
    focusHome();
  };

  // 剛翻日、新的一天還沒載回來：store 裡還是上一天的篇——只畫歸屬這一天的，免得上一天閃一下
  const visible = entries.filter((n) => n.entry_date === day);
  const dayPopOpen = pop?.kind === "day";
  const empty = diaryEmptyText(isToday);
  const emptyShown = !showHits && !draftOpen && visible.length === 0 && !loading;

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
          {visible.map((n) => (
            <DiaryEntry
              key={n.id}
              item={n}
              selected={selectedId === n.id}
              editing={editingId === n.id}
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
          {draftOpen ? (
            <DiaryDraft
              label={diaryDraftMeta(isToday, day)}
              placeholder={diaryPlaceholder(isToday)}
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
          ) : null}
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
              onClick: write,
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
        pickOpen={dayPopOpen}
        onTogglePick={() => setPop(dayPopOpen ? null : { id: DIARY_DAY_POP, kind: "day" })}
        onClosePick={() => {
          setPop(null);
          focusHome();
        }}
        onPick={(d) => {
          go(() => st().setDiaryDay(d));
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
