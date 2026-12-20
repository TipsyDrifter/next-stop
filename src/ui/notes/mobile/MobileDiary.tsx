/**
 * MobileDiary——旅客筆記手機分頁的第三段「日記」（v1.49 升級「連續時間流手札」3A-1～3A-3；D-1.47-6）。
 *
 * 由上而下：月份記號條（MobileDiaryStrip）→ 大日期導覽列（‹ 大日期 › 今天 · 運行實績 ›）→ 搜尋框
 *   → 連續時間流手札（頂端今日書寫區／輕盈引導列 ＋ 下方按日期 DESC 展開的有日記過去日區段、同日「＋ 再記一篇」、過去空日補記信箋與底端自動續載）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { attachmentEntityKey } from "../../../domain/attachments";
import { extractNoteAttachmentIds } from "../../../domain/markdown";
import {
  buildDiaryStreamView,
  diaryDayHeading,
  diaryEmptyText,
  fmtCompactMonthDay,
  fmtMonthDay,
  fmtShortDay,
  isBackfilled,
  toDiaryHit,
  weekdayZh,
} from "../../../domain/notes";
import { addDays, dayKeyOf } from "../../../lib/date";
import { uuid } from "../../../lib/db";
import { useAttachmentStore } from "../../../store/attachmentStore";
import { useNotesStore } from "../../../store/notesStore";
import { useUiStore } from "../../../store/uiStore";
import { AttachmentCountBadge } from "../../common/attachments/AttachmentCountBadge";
import { EmptyState } from "../../common/EmptyState";
import { MobileDatePicker } from "../../common/MobileDatePicker";
import { useBackLayer } from "../../mobile/backStack";
import { openReportDaySpread } from "../../report/reportJumps";
import { notesFlush } from "../notesFlush";
import { useDiaryPickMarks } from "../useDiaryPickMarks";
import {
  cleanupDraftAttachments,
  clearMobileDiaryDraftMemo,
  MobileDiaryDraft,
  MobileDiaryEntry,
  type DraftHandle,
} from "./MobileDiaryEntry";
import { MobileDiaryStrip } from "./MobileDiaryStrip";
import {
  IconLeft,
  IconPen,
  IconPlus,
  IconRight,
  IconSearch,
  IconX,
  highlight,
  reducedMotion,
  useTodayKey,
} from "./mobileDiaryBits";
import "../diary-stream.css";

function stripDiaryAttSyntax(body: string): string {
  if (!body || !body.includes("ns-att://")) return body;
  return body
    .replace(/!\[([^\[\]\n]*)\]\(ns-att:\/\/[A-Za-z0-9_-]+\)/g, (_, alt: string) => {
      const trimmed = alt.trim();
      return trimmed && trimmed !== "相片" ? trimmed : "";
    })
    .replace(/\n{3,}/g, "\n\n");
}

export function MobileDiary() {
  const diaryDay = useNotesStore((s) => s.diaryDay);
  const allEntries = useNotesStore((s) => s.diaryEntries);
  const hasMore = useNotesStore((s) => s.diaryHasMore);
  const loadingMore = useNotesStore((s) => s.diaryLoadingMore);
  const draftDay = useNotesStore((s) => s.diaryDraftDay);
  const jumpTick = useNotesStore((s) => s.diaryJumpTick);
  const selectedId = useNotesStore((s) => s.diarySelectedId);
  const loading = useNotesStore((s) => s.diaryLoading);
  const draftOpen = useNotesStore((s) => s.diaryDraftOpen);
  const diaryQuery = useNotesStore((s) => s.diaryQuery);
  const hits = useNotesStore((s) => s.diaryHits);
  const marksMonth = useNotesStore((s) => s.marksMonth);
  const diaryMarks = useNotesStore((s) => s.diaryMarks);
  const footprintDays = useNotesStore((s) => s.footprintDays);
  const setDiaryDay = useNotesStore((s) => s.setDiaryDay);
  const openDiaryDraft = useNotesStore((s) => s.openDiaryDraft);
  const setDiaryQuery = useNotesStore((s) => s.setDiaryQuery);
  const openDiaryHit = useNotesStore((s) => s.openDiaryHit);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const attCounts = useAttachmentStore((s) => s.counts);
  const today = useTodayKey();

  const streamView = useMemo(
    () =>
      buildDiaryStreamView({
        entries: allEntries,
        today,
        diaryDay,
        draftOpen,
        draftDay,
        hasMore,
      }),
    [allEntries, today, diaryDay, draftOpen, draftDay, hasMore],
  );

  const [pickDay, setPickDay] = useState(false);
  useBackLayer("notes.diary.pickDay", pickDay, () => setPickDay(false), "sheet");
  const pickMarks = useDiaryPickMarks();
  const [q, setQ] = useState(diaryQuery);
  /** 搜尋字還在、但主人點了某一則或選日跳過去了 ⇒ 先看時間流視圖 */
  const [hitsHidden, setHitsHidden] = useState(false);
  const composing = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const draft = useRef<DraftHandle>({ title: "", body: "" });
  const draftEntityId = useMemo(() => (draftOpen ? uuid() : ""), [draftOpen, draftDay]);
  const rootRef = useRef<HTMLDivElement>(null);
  const moreSentinelRef = useRef<HTMLDivElement>(null);

  // 進頁：以 store 目前狀態把時間流與記號補一次
  useEffect(() => {
    const st = useNotesStore.getState();
    void useAttachmentStore.getState().loadCounts("notes:note");
    void st.loadDiary();
    void st.loadMarks();
    return () => window.clearTimeout(timer.current);
  }, []);

  const entryFlushesRef = useRef<Map<string, () => Promise<void>>>(new Map());
  const registerFlush = useCallback((id: string, fn: () => Promise<void>) => {
    entryFlushesRef.current.set(id, fn);
    return () => {
      if (entryFlushesRef.current.get(id) === fn) {
        entryFlushesRef.current.delete(id);
      }
    };
  }, []);

  /** 換日／開別日草稿／跨頁跳荷札前：目前開著的草稿若有字先存到原草稿日（帶預配 id 確保內嵌相片對齊），空草稿則清理孤兒附件並收起 */
  const flushDraftBeforeLeave = useCallback(async (): Promise<boolean> => {
    const st = useNotesStore.getState();
    if (st.diaryDraftOpen && (draft.current.title.trim() || draft.current.body.trim())) {
      const cur = draft.current;
      const id = await st.saveDiaryDraft({
        id: cur.entityId,
        title: cur.title,
        body: cur.body,
        day: st.diaryDraftDay,
      });
      if (!id && useNotesStore.getState().diaryDraftOpen) return false;
      cur.settled = true;
      clearMobileDiaryDraftMemo();
      draft.current = { title: "", body: "", entityId: uuid(), settled: true };
    } else if (st.diaryDraftOpen) {
      const orphanId = draft.current.entityId;
      draft.current.settled = true;
      clearMobileDiaryDraftMemo();
      if (orphanId) void cleanupDraftAttachments(orphanId);
      st.cancelDiaryDraft();
    }
    return true;
  }, []);

  useEffect(() => {
    const fn = async () => {
      await Promise.all([...entryFlushesRef.current.values()].map((flushFn) => flushFn()));
      await flushDraftBeforeLeave();
    };
    notesFlush.fn = fn;
    return () => {
      if (notesFlush.fn === fn) notesFlush.fn = null;
    };
  }, [flushDraftBeforeLeave]);

  const leaveDay = async (go: () => void) => {
    await Promise.all([...entryFlushesRef.current.values()].map((flushFn) => flushFn()));
    if (!(await flushDraftBeforeLeave())) return;
    go();
  };

  /** 明確從月份條或日期挑選器選日：過去空日自動展開「補記 M月D日」草稿 */
  const goPickDay = (d: string) =>
    void leaveDay(() => {
      setHitsHidden(true);
      void setDiaryDay(d, { openBackfillIfEmpty: d < today });
    });

  /** 頁首 ‹ / › 單純翻日或「今天」：過去空日顯示輕巧補記引導卡，不強彈軟鍵盤 */
  const goStepDay = (d: string) =>
    void leaveDay(() => {
      setHitsHidden(true);
      void setDiaryDay(d);
    });

  const openDraftAt = (d: string) => {
    const cur = useNotesStore.getState();
    if (cur.diaryDraftOpen && cur.diaryDraftDay === d) {
      const ta = rootRef.current?.querySelector<HTMLTextAreaElement>(".ns-notes-mentry.is-draft textarea");
      ta?.focus();
      ta?.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "nearest" });
      return;
    }
    void leaveDay(() => {
      setHitsHidden(true);
      openDiaryDraft(d);
    });
  };

  /* 搜尋 */
  const pushQuery = (text: string) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setHitsHidden(false);
      if (useNotesStore.getState().diaryQuery === text) return;
      void setDiaryQuery(text);
    }, 150);
  };
  const clearQuery = () => {
    window.clearTimeout(timer.current);
    setQ("");
    setHitsHidden(false);
    void setDiaryQuery("");
  };
  const showHits = !!diaryQuery.trim() && !hitsHidden;
  const hitQ = diaryQuery.trim();
  useBackLayer("notes.diary.search", !!hitQ && !hitsHidden, clearQuery, "page");
  useBackLayer("notes.diary.searchBrowse", !!hitQ && hitsHidden, () => setHitsHidden(false), "page");

  const openHit = (id: string, day: string) =>
    void leaveDay(() => {
      setHitsHidden(true);
      void openDiaryHit(id, day);
    });

  useEffect(() => {
    if (!diaryQuery) setQ((cur) => (composing.current ? cur : ""));
  }, [diaryQuery]);

  /* ── 明確選日／搜尋命中跳轉捲動定位與 1.4 秒溫和高亮（3A-3） ── */
  const lastScrolledTick = useRef(diaryDay < today || selectedId !== null ? -1 : jumpTick);
  const [jumpHi, setJumpHi] = useState<{ day: string; entryId: string | null; tick: number } | null>(null);
  useEffect(() => {
    if (showHits) return;
    if (jumpTick === lastScrolledTick.current) return;
    if (loading && !allEntries.some((n) => n.entry_date === diaryDay) && !(draftOpen && draftDay === diaryDay)) return;
    lastScrolledTick.current = jumpTick;
    if (jumpTick <= 0 && diaryDay === today && !selectedId) return;

    const curSel = useNotesStore.getState().diarySelectedId;
    const selOnDay = curSel && allEntries.some((n) => n.id === curSel && n.entry_date === diaryDay) ? curSel : null;
    const container = rootRef.current;
    if (container) {
      const targetEl = selOnDay
        ? container.querySelector<HTMLElement>(`[data-entry-id="${CSS.escape(selOnDay)}"]`)
        : container.querySelector<HTMLElement>(`[data-diary-day="${CSS.escape(diaryDay)}"]`);
      if (targetEl) {
        targetEl.scrollIntoView({
          behavior: reducedMotion() ? "auto" : "smooth",
          block: selOnDay ? "center" : "start",
        });
      }
    }
    setJumpHi({ day: diaryDay, entryId: selOnDay, tick: jumpTick });
  }, [jumpTick, showHits, loading, allEntries, diaryDay, today, selectedId, draftOpen, draftDay]);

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
    if (!el || !hasMore || showHits || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (obsEntries) => {
        if (!obsEntries.some((e) => e.isIntersecting)) return;
        const cur = useNotesStore.getState();
        if (cur.diaryLoadingMore || !cur.diaryHasMore) return;
        void cur.loadMoreDiary();
      },
      { root: el.closest(".m-page"), rootMargin: "0px 0px 180px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, allEntries.length, showHits]);

  const isToday = diaryDay === today;
  const empty = diaryEmptyText(true);
  const todayHead = diaryDayHeading(today, today);

  return (
    <div className="ns-notes-mdiary" ref={rootRef}>
      <MobileDiaryStrip
        month={marksMonth}
        day={diaryDay}
        today={today}
        diaryMarks={diaryMarks}
        footprintDays={footprintDays}
        onPick={goPickDay}
        onStepMonth={goStepDay}
      />

      <div className="ns-notes-mdateline">
        <button
          type="button"
          className="ns-notes-marrow"
          aria-label="前一天"
          onClick={() => goStepDay(addDays(diaryDay, -1))}
        >
          <IconLeft />
        </button>
        <button
          type="button"
          className="ns-notes-mbigdate"
          aria-label={`${fmtMonthDay(diaryDay)}，點一下換日期`}
          onClick={() => setPickDay(true)}
        >
          {fmtMonthDay(diaryDay)}
          <span className="w">· {weekdayZh(diaryDay)}</span>
        </button>
        <button
          type="button"
          className="ns-notes-marrow"
          aria-label="後一天"
          disabled={diaryDay >= today}
          onClick={() => goStepDay(addDays(diaryDay, 1))}
        >
          <IconRight />
        </button>
        <button
          type="button"
          className="ns-notes-mtodaybtn"
          aria-current={isToday ? "date" : undefined}
          onClick={() => goStepDay(today)}
        >
          今天
        </button>
        <button
          type="button"
          className="ns-notes-mreportbtn"
          aria-label={`前往 ${fmtMonthDay(diaryDay)} 一日運行專頁`}
          onClick={() => void leaveDay(() => openReportDaySpread(diaryDay, "mobile"))}
        >
          運行實績 ›
        </button>
      </div>

      <div className="ns-notes-mtools">
        <label className="ns-notes-msearch">
          <IconSearch />
          <input
            className="ns-notes-minput"
            type="search"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              if (!composing.current) pushQuery(e.target.value);
            }}
            onFocus={() => setHitsHidden(false)}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={(e) => {
              composing.current = false;
              pushQuery(e.currentTarget.value);
            }}
            placeholder="搜尋日記"
            aria-label="搜尋日記"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="search"
          />
          {q && (
            <button type="button" className="ns-notes-mclear" aria-label="清除搜尋" onClick={clearQuery}>
              <IconX />
            </button>
          )}
        </label>
      </div>
      {hitQ && hitsHidden && (
        <button type="button" className="ns-notes-mhitsback" onClick={() => setHitsHidden(false)}>
          <IconLeft size={13} />
          回到「{hitQ}」的 {hits.length} 則結果
        </button>
      )}

      {showHits ? (
        hits.length === 0 ? (
          <EmptyState tone="nores" title={`找不到「${hitQ}」`} secondary={{ label: "清除搜尋", onClick: clearQuery }} />
        ) : (
          <ul className="ns-notes-mdhits">
            {hits.map((n) => {
              const cleaned = n.body.includes("ns-att://") ? { ...n, body: stripDiaryAttSyntax(n.body) } : n;
              const h = toDiaryHit(cleaned, 80);
              const back = isBackfilled(h.day, dayKeyOf(n.noted_at, dayStartHour));
              const attCount = Math.max(
                attCounts[attachmentEntityKey("notes:note", n.id)] ?? 0,
                extractNoteAttachmentIds(n.body).length,
              );
              return (
                <li key={n.id}>
                  <button type="button" className="ns-notes-mdhit" onClick={() => openHit(n.id, h.day)}>
                    <span className="d">
                      {fmtShortDay(h.day)}（{weekdayZh(h.day)}）{back && <span className="bk">補記</span>}
                      {attCount > 0 && <AttachmentCountBadge count={attCount} className="ns-notes-mdhit-att" />}
                    </span>
                    <span className="t">{highlight(h.title, hitQ)}</span>
                    {h.excerpt && <span className="x">{highlight(h.excerpt, hitQ)}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )
      ) : (
        <article className="ns-notes-msheetpage ns-notes-mdiarypage">
          {streamView.isFirstEmpty && !loading ? (
            <EmptyState
              tone="first"
              stamp={null}
              className="ns-notes-mnodiary"
              title={empty.text}
              action={{ label: empty.button, icon: <IconPen />, onClick: () => openDraftAt(today) }}
            />
          ) : (
            <>
              {streamView.showTodayCompactPrompt && (
                <section
                  className={`ns-diary-todayprompt${jumpHi?.day === today && !jumpHi.entryId ? " is-jump-highlight" : ""}`}
                  data-diary-day={today}
                  aria-label={`今天 · ${todayHead.dateText}`}
                >
                  <div className="ns-diary-todayprompt-top">
                    <div className="ns-diary-todayprompt-meta">
                      <span className="ns-diary-relbadge is-today">今天</span>
                      <span>
                        {todayHead.dateText} {todayHead.weekdayText}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="ns-diary-reportlink"
                      aria-label={`前往 ${todayHead.dateText} 一日運行專頁`}
                      onClick={() => void leaveDay(() => openReportDaySpread(today, "mobile"))}
                    >
                      運行實績 ›
                    </button>
                  </div>
                  <div className="ns-diary-todayprompt-row">
                    <p className="ns-diary-todayprompt-hint">記下今天的一段風景或心情…</p>
                    <button
                      type="button"
                      className="ns-notes-mbtn ns-btn btn-ghost"
                      onClick={() => openDraftAt(today)}
                    >
                      <IconPen />
                      寫今天的日記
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
                    className={`ns-diary-daysec${sec.day === diaryDay ? " is-focused-day" : ""}${secHighlighted ? " is-jump-highlight" : ""}`}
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
                        aria-label={`前往 ${head.dateText} 一日運行專頁`}
                        onClick={() => void leaveDay(() => openReportDaySpread(sec.day, "mobile"))}
                      >
                        運行實績 ›
                      </button>
                    </header>

                    {sec.entries.map((n) => (
                      <MobileDiaryEntry
                        key={n.id}
                        n={n}
                        today={today}
                        jumpHighlighted={jumpHi?.entryId === n.id}
                        registerFlush={registerFlush}
                      />
                    ))}

                    {sec.hasDraft ? (
                      <MobileDiaryDraft
                        key={`${sec.day}:${draftEntityId}`}
                        day={sec.day}
                        today={today}
                        existingCount={sec.entries.length}
                        handle={draft}
                        initialEntityId={draftEntityId}
                      />
                    ) : sec.entries.length > 0 ? (
                      <div className="ns-diary-addmore">
                        <button
                          type="button"
                          className="ns-notes-mbtn ns-btn btn-ghost"
                          onClick={() => openDraftAt(sec.day)}
                        >
                          <IconPlus />
                          再記一篇
                        </button>
                      </div>
                    ) : sec.isEmptyBackfillPrompt ? (
                      <div className="ns-diary-backfillcard">
                        <p className="ns-diary-backfillcard-text">這一天沒有留下日記</p>
                        <button
                          type="button"
                          className="ns-notes-mbtn ns-btn btn-ghost"
                          onClick={() => openDraftAt(sec.day)}
                        >
                          <IconPen />
                          補記 {fmtCompactMonthDay(sec.day)}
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
                    className="ns-notes-mbtn ns-btn btn-ghost"
                    disabled={loadingMore}
                    onClick={() => void useNotesStore.getState().loadMoreDiary()}
                  >
                    {loadingMore ? "載入更早的手札…" : "載入更早的手札"}
                  </button>
                </div>
              )}
            </>
          )}
        </article>
      )}

      {pickDay && (
        <MobileDatePicker
          title="跳到哪一天"
          value={diaryDay}
          max={today}
          today={today}
          {...pickMarks}
          quick={[
            { label: "今天", day: today },
            { label: "昨天", day: addDays(today, -1) },
            { label: "前天", day: addDays(today, -2) },
          ]}
          onPick={(d) => {
            setPickDay(false);
            goPickDay(d);
          }}
          onClose={() => setPickDay(false)}
          backId="notes.diary.pickDay"
          backKind="sheet"
        />
      )}
    </div>
  );
}
