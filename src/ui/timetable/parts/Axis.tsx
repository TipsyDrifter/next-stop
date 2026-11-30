/**
 * Axis——運行圖（車次①a 契約 §5.1；乙席）。＝原型 `axisMount`（v-a.js:40-120）。兩殼共用 DOM。
 * section.ns-tt-axis[.is-self|.is-page]：
 *   DateNav.ns-tt-axis-nav（‹「M 月 D 日（週X）」› ＋「今天」；看今天時 › disabled；UI 丙-4 D9 換共用件）
 *   ＋ DaySummary ＋ div.ns-tt-sec「運行圖」＋「HH:00 起算」
 *   ＋ 每項一列 div.ns-tt-seg[.is-gap]（.ns-tt-seg-time 開始時刻／.ns-tt-seg-rail 線與站點／.ns-tt-seg-body）
 *       block ⇒ button.ns-tt-blk[.is-live][.is-long][.is-zero]（Badge sm＋名稱＋sub chips＋右側時長）
 *       gap   ⇒ button.ns-tt-hole「未記錄 Xm　補上 ›」（過去某天整天空白 ⇒「這一天沒有紀錄」＋「補上 ›」）
 *   ＋ 看今天時最後一列 div.ns-tt-nowline（時刻＋菱形＋「NOW」）。列高 `axisRowHeight`。
 * 捲動黏底：原本在底部 40px 內就維持黏底（＝原型 v-a.js:89-93）；`scroller="self"`＝本節自己捲、`"page"`＝最近的捲動祖先。
 *
 * 點擊語義（契約 §5.1）：gap ⇒ fill；已結束的塊（含零長度）⇒ 長時間運行未確認時 longRun，否則 edit；
 * 運行中的塊 ⇒ 長時間運行未確認時 longRun，否則 toast 13。
 *
 * 車次①b（①b①c 契約 §5.5）：「待確認」與 chip 一律看 `blockMarker`（門檻＝預估 → 分類預設 → 保險上限）。
 * chip：零長度「時刻待確認」；誤點「誤點 +X」（待確認加「・待確認」）；長時間運行（待確認加「・待確認」）；
 * none 不畫（F3：選了留白／其實在做別的、被切到門檻以下的塊不再掛記號）。運行中那一班有預估、還沒超過 ⇒「預估 1h」（＝原型）。
 * 合併預覽時（BlockPanel 的二次確認開著）那兩塊 `.is-mhl` 描金邊（D-時-33）。
 *
 * 車次②（② 契約 §5.9；乙席；長相＝原型 `v-f.js` axisHtml `.vf-bn`）：每一塊的分類名後接 span.ns-tt-link-bn「・任務名」
 * （`linkLabelOf`；只連路線＝路線名；刪掉＝「（原車票已刪除）」斜體淡字 `.is-gone`）；長的 CSS 省略號。
 * 已結束的塊點了照舊開改一塊面板（裡面有「連到」那一列）；門檻（blockMarker）多一層任務的預計時間。
 *
 * 時刻表⑦（契約 §5；原型題 5；A 席）：塊的備註＝名稱下一行淡字 span.ns-tt-blk-note（一行省略、滑過看全文；樣式在 blockNote.css）。
 * 名稱下那一行沒有小牌時備註就放那一行；有小牌另起一行。軸列是 min-height，多一行自己長高（「太矮只進 tooltip」不適用軸）。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  axisRowHeight,
  categoryColorCss,
  fmtClock,
  fmtDur,
  locationOf,
  msOf,
  noteOf,
  type AxisItem,
  type TimeBlockRow,
} from "../../../domain/timetable";
import { attachmentEntityKey } from "../../../domain/attachments";
import { filterTimetableDay } from "../../../domain/timetableFilter";
import { focusBlockTags } from "../../../domain/timetableTags";
import { linkLabelOf, linkOfRow } from "../../../domain/timetableLink";
import { useAttachmentStore } from "../../../store/attachmentStore";
import { useNodeStore } from "../../../store/nodeStore";
import { useTagStore } from "../../../store/tagStore";
import { TT_TEXT, blockMarker, useTimetableStore } from "../../../store/timetableStore";
import { useUiStore } from "../../../store/uiStore";
import { addDays, dayWindow } from "../../../lib/date";
import { AttachmentCountBadge } from "../../common/attachments/AttachmentCountBadge";
import { DateNav } from "../../common/DateNav";
import { EmptyState } from "../../common/EmptyState";
import { PeriodJump } from "../../common/periodJump/PeriodJump";
import { TagDotHint, TagPills } from "../../common/TagPills";
import { CategoryBadge } from "../CategoryBadge";
import { useMergeMarks } from "../panels/controls";
import { AxisFilterBar } from "./AxisFilterBar";
import { DaySummary } from "./DaySummary";
import { TtTag, tagNameOf, useTimetableTagMaps } from "./TimetableTagChips";
import { useNow } from "../useNow";
import "../blockNote.css";

export interface AxisProps {
  scroller: "self" | "page";
}

const WEEK_ZH = ["週日", "週一", "週二", "週三", "週四", "週五", "週六"];
const STICK_PX = 40;

function IconPin() {
  return (
    <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 1.5C5.5 1.5 3.5 3.4 3.5 5.9C3.5 9.1 8 14.2 8 14.2C8 14.2 12.5 9.1 12.5 5.9C12.5 3.4 10.5 1.5 8 1.5Z"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
      <circle cx="8" cy="5.9" r="1.5" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}

/** YYYY-MM-DD → 「M 月 D 日（週X）」（本地日期運算，不經 Date.parse） */
function dayLabel(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  return `${m} 月 ${d} 日（${WEEK_ZH[date.getDay()]}）`;
}

const pad2 = (n: number): string => (n < 10 ? "0" + n : String(n));

/** 最近的捲動祖先（overflow-y auto／scroll） */
function scrollParentOf(el: HTMLElement | null): HTMLElement | null {
  let cur = el?.parentElement ?? null;
  while (cur) {
    const oy = getComputedStyle(cur).overflowY;
    if (oy === "auto" || oy === "scroll") return cur;
    cur = cur.parentElement;
  }
  return null;
}

export function Axis({ scroller }: AxisProps) {
  const dayKey = useTimetableStore((s) => s.dayKey);
  const todayKey = useTimetableStore((s) => s.todayKey);
  const dayBlocks = useTimetableStore((s) => s.dayBlocks);
  const categories = useTimetableStore((s) => s.categories);
  const catById = useTimetableStore((s) => s.catById);
  const longRunMaxMin = useTimetableStore((s) => s.longRunMaxMin);
  const linkInfo = useTimetableStore((s) => s.linkInfo);
  const axisFilter = useTimetableStore((s) => s.axisFilter);
  const axisBranchNodeIds = useTimetableStore((s) => s.axisBranchNodeIds);
  const clearAxisFilter = useTimetableStore((s) => s.clearAxisFilter);
  const setDayKey = useTimetableStore((s) => s.setDayKey);
  const openSheet = useTimetableStore((s) => s.openSheet);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const routes = useNodeStore((s) => s.routes);
  const tagIndex = useTagStore((s) => s.index);
  const tagMaps = useTimetableTagMaps();
  const attCounts = useAttachmentStore((s) => s.counts);
  const now = useNow(1000);
  const mergeMarks = useMergeMarks();
  const [jumpAnchor, setJumpAnchor] = useState<HTMLElement | null>(null);
  const jumpOpen = jumpAnchor !== null;

  useEffect(() => {
    setJumpAnchor(null);
  }, [dayKey]);

  useEffect(() => {
    void useAttachmentStore.getState().loadCounts("timetable:block");
  }, []);

  const isToday = dayKey === todayKey;
  const w = useMemo(() => {
    const dw = dayWindow(dayKey, dayStartHour);
    return { start: msOf(dw.start), end: msOf(dw.end) };
  }, [dayKey, dayStartHour]);
  const rowsById = useMemo(() => {
    const m: Record<string, TimeBlockRow> = {};
    for (const r of dayBlocks) m[r.id] = r;
    return m;
  }, [dayBlocks]);
  const routeNames = useMemo(() => {
    const m: Record<string, string> = {};
    for (const r of routes) m[r.id] = r.name;
    return m;
  }, [routes]);
  const tagNames = useMemo(() => {
    const m: Record<string, string> = {};
    if (tagIndex) {
      for (const [k, node] of Object.entries(tagIndex.byKey)) m[k] = node.name;
    }
    return m;
  }, [tagIndex]);
  const filterResult = useMemo(
    () =>
      filterTimetableDay({
        dayBlocks,
        window: w,
        now,
        filter: axisFilter,
        categories,
        links: linkInfo,
        tagMaps,
        tagNames,
        routeNames,
        branchNodeIds: axisBranchNodeIds,
      }),
    [dayBlocks, w, now, axisFilter, categories, linkInfo, tagMaps, tagNames, routeNames, axisBranchNodeIds],
  );
  const items = filterResult.axisItems;
  /** 過去某天、整天一個 gap ⇒「這一天沒有紀錄」 */
  const emptyPastDay = !isToday && items.length === 1 && items[0].kind === "gap" && dayBlocks.length === 0;

  /* ── 捲動黏底 ── */
  const ref = useRef<HTMLElement>(null);
  const stick = useRef(true);
  const scrollerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = scroller === "self" ? ref.current : scrollParentOf(ref.current);
    scrollerRef.current = el;
    if (!el) return;
    const onScroll = (): void => {
      stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [scroller]);
  // 換天：看今天 ⇒ 重新黏底；看過去 ⇒ 回頂端
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    stick.current = isToday;
    if (el && !isToday) el.scrollTop = 0;
  }, [dayKey, isToday]);
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (el && stick.current && !filterResult.active) el.scrollTop = el.scrollHeight;
  });

  /* ── 點擊 ── */
  const onBlock = (it: Extract<AxisItem, { kind: "block" }>): void => {
    const row = rowsById[it.span.id];
    const m = row ? blockMarker(row, catById, longRunMaxMin, now, linkInfo) : null;
    const long = !!m && m.kind !== "none" && m.pending;
    if (long) {
      openSheet({ kind: "longRun", blockId: it.span.id, then: null });
      return;
    }
    // 磨光⑦（D-時-152）：運行中那班也開同一個編輯面板（改分類、出發時間、連結、荷札）
    openSheet({ kind: "edit", blockId: it.span.id });
  };

  return (
    <section ref={ref} className={"ns-tt-axis is-" + scroller} aria-label="運行圖">
      {/* UI 丙-4 D9：自畫的 ‹ 今天 › 換共用 DateNav（同行程表、售票口）。動作＝鍵盤 ←／→／T 的同一支 setDayKey；
          看今天時 › 停用（軸不記未來）；「今天」chip 照 DateNav 一律可按，已在今天就原地不動（不重載同一天） */}
      <DateNav
        className="ns-tt-dnav ns-tt-axis-nav ns-washi-strip"
        title={dayLabel(dayKey)}
        onPrev={() => void setDayKey(addDays(dayKey, -1))}
        onNext={() => void setDayKey(addDays(dayKey, 1))}
        nextDisabled={isToday}
        onToday={() => {
          if (!isToday) void setDayKey(todayKey);
        }}
        isToday={isToday}
        onTitle={(el) => setJumpAnchor((cur) => (cur ? null : el))}
        titleExpanded={jumpOpen}
      />
      {jumpOpen && (
        <PeriodJump
          unit="day"
          anchor={jumpAnchor}
          value={dayKey}
          today={todayKey}
          maxDate={todayKey}
          onPickDay={(d) => void setDayKey(d)}
          onClose={() => setJumpAnchor(null)}
          backId="timetable.axis.jumpDay"
        />
      )}

      <DaySummary dayKey={dayKey} />

      <div className="ns-tt-sec ns-washi-strip">
        <h3>運行圖</h3>
        <span className="ns-tt-sec-rule" />
        <span className="ns-tt-sec-note">{pad2(dayStartHour)}:00 起算</span>
      </div>

      <AxisFilterBar />

      {filterResult.active ? (
        <>
          <div className="ns-tt-fsum" role="status">
            <span className="ns-tt-fsum-txt">
              共 <span className="ns-tt-num">{filterResult.count}</span> 塊 · 合計{" "}
              <span className="ns-tt-num">{fmtDur(filterResult.totalMs)}</span>
            </span>
            <button
              type="button"
              className="ns-btn btn-text ns-btn--sm"
              onClick={clearAxisFilter}
            >
              清除
            </button>
          </div>
          {filterResult.blocks.length === 0 ? (
            <EmptyState
              tone="nores"
              title="沒有符合篩選的時間塊"
              desc={filterResult.hasCriteria ? "試試放寬分類、路線或荷札條件" : "這天還沒有時間塊紀錄"}
              secondary={{
                label: filterResult.hasCriteria ? "清除篩選" : "恢復預設排序",
                onClick: clearAxisFilter,
              }}
            />
          ) : (
            <div className="ns-tt-ledger">
              {filterResult.blocks.map(({ item: it, row, durMs, tagKeys }) => {
                const cat = catById[it.span.categoryId] ?? null;
                const m = blockMarker(row, catById, longRunMaxMin, now, linkInfo);
                const long = m.kind !== "none" && m.pending;
                const est = it.running ? row.estimate_min : null;
                const label = linkLabelOf(row, linkInfo);
                const lk = linkOfRow(row);
                const lkInfo = linkInfo[lk.nodeId ?? lk.routeId ?? ""];
                const gone = !!lkInfo && (lkInfo.deleted || lkInfo.missing);
                const note = noteOf(row);
                const loc = locationOf(row);
                const attCount = attCounts[attachmentEntityKey("timetable:block", it.span.id)] ?? 0;
                const style = { "--c": categoryColorCss(cat, 8) } as CSSProperties;
                const cls =
                  "ns-tt-blk ns-tt-ledger-row" +
                  (it.running ? " is-live" : "") +
                  (long ? " is-long" : "") +
                  (it.zero ? " is-zero" : "") +
                  (mergeMarks.includes(it.span.id) ? " is-mhl" : "");
                return (
                  <button
                    key={it.span.id + ":" + it.from}
                    type="button"
                    className={cls}
                    style={style}
                    onClick={() => onBlock(it)}
                  >
                    <CategoryBadge cat={cat} size="sm" live={it.running} />
                    <span className="ns-tt-blk-main">
                      <span className={"ns-tt-blk-name" + (label !== null ? " ns-tt-link-has" : "")}>
                        {label === null ? (
                          (cat?.name ?? "？")
                        ) : (
                          <>
                            <span className="ns-tt-link-bn-cat">{cat?.name ?? "？"}</span>
                            <span className={"ns-tt-link-bn" + (gone ? " is-gone" : "")}>・{label}</span>
                          </>
                        )}
                      </span>
                      <span className="ns-tt-blk-sub">
                        <span className="ns-tt-ledger-time ns-tt-num">
                          {fmtClock(it.from)}–{it.running ? "運行中" : fmtClock(it.to)}
                        </span>
                        {loc !== null && (
                          <span className="ns-tt-blk-loc" title={loc}>
                            <IconPin />
                            {loc}
                          </span>
                        )}
                        <AttachmentCountBadge count={attCount} />
                        {it.contFromPrev && <span className="ns-tt-chip">續・{fmtClock(it.span.start)} 発</span>}
                        {it.contToNext && (
                          <span className="ns-tt-chip">{it.span.end === null ? "續 ›" : `續・${fmtClock(it.span.end)} 着`}</span>
                        )}
                        {it.zero ? (
                          <span className="ns-tt-chip is-late">時刻待確認</span>
                        ) : m.kind === "late" ? (
                          <span className="ns-tt-chip is-late">{m.pending ? TT_TEXT.latePending(m.overMs) : TT_TEXT.late(m.overMs)}</span>
                        ) : m.kind === "long" ? (
                          <span className={"ns-tt-chip" + (m.pending ? " is-late" : "")}>{m.pending ? "長時間運行・待確認" : "長時間運行"}</span>
                        ) : est !== null ? (
                          <span className="ns-tt-chip is-solid">{TT_TEXT.estimateChip(est)}</span>
                        ) : null}
                      </span>
                      {tagKeys.length > 0 && (
                        <span className="ns-tt-blk-sub ns-tt-ledger-tags">
                          {tagKeys.map((k) => (
                            <TtTag key={k} name={tagNameOf(k)} sm />
                          ))}
                        </span>
                      )}
                      {note !== null && (
                        <span className="ns-tt-blk-sub">
                          <span className="ns-tt-blk-note" title={note}>
                            {note}
                          </span>
                        </span>
                      )}
                    </span>
                    <span className="ns-tt-blk-dur ns-tt-num">{fmtDur(durMs)}</span>
                  </button>
                );
              })}
            </div>
          )}
        </>
      ) : (
        <>
          {items.map((it, i) => {
            const dur = Math.max(0, it.to - it.from);
            if (it.kind === "gap") {
              const h = Math.max(52, axisRowHeight(dur) - 10);
              return (
                <div className="ns-tt-seg is-gap" key={"g" + i} style={{ minHeight: h }}>
                  <div className="ns-tt-seg-time ns-tt-num">{fmtClock(it.from)}</div>
                  <div className="ns-tt-seg-rail" />
                  <div className="ns-tt-seg-body">
                    <button type="button" className="ns-tt-hole" onClick={() => openSheet({ kind: "fill", start: it.from, end: it.to })}>
                      {emptyPastDay ? (
                        <span>這天沒有紀錄</span>
                      ) : (
                        <span>
                          未記錄 <span className="ns-tt-num">{fmtDur(dur)}</span>
                        </span>
                      )}
                      <span className="ns-tt-hole-go">補記 ›</span>
                    </button>
                  </div>
                </div>
              );
            }
            const row = rowsById[it.span.id];
            const cat = catById[it.span.categoryId] ?? null;
            const m = row ? blockMarker(row, catById, longRunMaxMin, now, linkInfo) : ({ kind: "none" } as const);
            const long = m.kind !== "none" && m.pending;
            const est = it.running && row ? row.estimate_min : null;
            const label = row ? linkLabelOf(row, linkInfo) : null;
            const lk = row ? linkOfRow(row) : null;
            const lkInfo = lk ? linkInfo[lk.nodeId ?? lk.routeId ?? ""] : undefined;
            const gone = !!lkInfo && (lkInfo.deleted || lkInfo.missing);
            const note = noteOf(row);
            const loc = locationOf(row);
            const attCount = attCounts[attachmentEntityKey("timetable:block", it.span.id)] ?? 0;
            const focusTags = row ? focusBlockTags({ id: it.span.id, categoryId: it.span.categoryId }, categories, tagMaps) : [];
            const rowH = axisRowHeight(dur);
            const narrowTag = it.zero || rowH < 52;
            // 名稱下那一行有沒有小牌（運行中、續、時刻待確認、誤點、長時間運行、預估、窄塊 #、地點、相片數）——沒有就不畫空的那行，備註直接頂上
            const hasChip =
              it.running ||
              it.contFromPrev ||
              it.contToNext ||
              it.zero ||
              m.kind === "late" ||
              m.kind === "long" ||
              est !== null ||
              loc !== null ||
              attCount > 0 ||
              (narrowTag && focusTags.length > 0);
            const style = { "--c": categoryColorCss(cat, 8), minHeight: rowH } as CSSProperties;
            const cls =
              "ns-tt-blk" +
              (it.running ? " is-live" : "") +
              (long ? " is-long" : "") +
              (it.zero ? " is-zero" : "") +
              (mergeMarks.includes(it.span.id) ? " is-mhl" : "");
            return (
              <div className="ns-tt-seg" key={it.span.id + ":" + it.from} style={style}>
                <div className="ns-tt-seg-time ns-tt-num">{fmtClock(it.from)}</div>
                <div className="ns-tt-seg-rail" />
                <div className="ns-tt-seg-body">
                  <button type="button" className={cls} onClick={() => onBlock(it)}>
                    <CategoryBadge cat={cat} size="sm" live={it.running} />
                    <span className="ns-tt-blk-main">
                      <span className={"ns-tt-blk-name" + (label !== null ? " ns-tt-link-has" : "")}>
                        {label === null ? (
                          (cat?.name ?? "？")
                        ) : (
                          <>
                            <span className="ns-tt-link-bn-cat">{cat?.name ?? "？"}</span>
                            <span className={"ns-tt-link-bn" + (gone ? " is-gone" : "")}>・{label}</span>
                          </>
                        )}
                      </span>
                      {(hasChip || note === null) && (
                        <span className="ns-tt-blk-sub">
                          {/* UI 丙-7：呼吸點移到圓徽右上肩（CategoryBadge live），這裡只留字 */}
                          {it.running && <span>運行中</span>}
                          {loc !== null && (
                            <span className="ns-tt-blk-loc" title={loc}>
                              <IconPin />
                              {loc}
                            </span>
                          )}
                          <AttachmentCountBadge count={attCount} />
                          {it.contFromPrev && <span className="ns-tt-chip">續・{fmtClock(it.span.start)} 発</span>}
                          {/* 跨日界線往後一天延伸（沙盒回報 D2，調度裁定兩天都標「續」）：已結束的寫真實到着時刻；
                              運行中的沒有結束時刻，只標「續 ›」 */}
                          {it.contToNext && (
                            <span className="ns-tt-chip">{it.span.end === null ? "續 ›" : `續・${fmtClock(it.span.end)} 着`}</span>
                          )}
                          {it.zero ? (
                            <span className="ns-tt-chip is-late">時刻待確認</span>
                          ) : m.kind === "late" ? (
                            <span className="ns-tt-chip is-late">{m.pending ? TT_TEXT.latePending(m.overMs) : TT_TEXT.late(m.overMs)}</span>
                          ) : m.kind === "long" ? (
                            <span className={"ns-tt-chip" + (m.pending ? " is-late" : "")}>{m.pending ? "長時間運行・待確認" : "長時間運行"}</span>
                          ) : est !== null ? (
                            <span className="ns-tt-chip is-solid">{TT_TEXT.estimateChip(est)}</span>
                          ) : null}
                          {narrowTag && focusTags.length > 0 && <TagDotHint keys={focusTags} />}
                        </span>
                      )}
                      {!narrowTag && focusTags.length > 0 && (
                        <span className="ns-tt-blk-sub ns-tt-axis-tags">
                          <TagPills keys={focusTags} max={3} compact onPick={false} />
                        </span>
                      )}
                      {/* ⑦（原型題 5）：沒有小牌＝備註就在名稱下那一行；有小牌另起一行（接在小牌後面窄欄會被擠成「…」） */}
                      {note !== null && (
                        <span className="ns-tt-blk-sub">
                          <span className="ns-tt-blk-note" title={note}>
                            {note}
                          </span>
                        </span>
                      )}
                    </span>
                    <span className="ns-tt-blk-dur ns-tt-num">{fmtDur(dur)}</span>
                  </button>
                </div>
              </div>
            );
          })}

          {isToday && (
            <div className="ns-tt-nowline" aria-hidden="true">
              <span className="ns-tt-nowline-t ns-tt-num">{fmtClock(now)}</span>
              <span className="ns-tt-nowline-d" />
              <span className="ns-tt-nowline-r">
                <span>NOW</span>
              </span>
            </div>
          )}
        </>
      )}
    </section>
  );
}
