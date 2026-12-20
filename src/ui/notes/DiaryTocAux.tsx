/**
 * DiaryTocAux——桌機書封〈日記〉頁務件下方的兩層「目次・手札」（v1.49 第三梯追加 3A-6；D-1.47-9）。
 *
 * 結構與行為鐵則：
 *   1. 小標 `h2.sub.ns-notes-auxcap` 寫「`<b>目次</b>・手札`」，支援點擊收合整個目次段；全庫 0 篇日記時不渲染目次段。
 *   2. 嚴守兩層結構（月份 `▾ 2026年 12月   4` ▸ 篇目 `14  標題／首句微摘要`），不做三層日期資料夾，空白日完全不列。
 *   3. 預設僅展開「最近一個有日記的月份」，其餘舊月份全部預設收合；單純點開／收合舊月份資料夾時，絕不搶跳右側主畫面或上方 12 週方格。
 *   4. 點擊單篇：先 `await notesFlush.fn?.()` 防掉字，再呼叫 `openDiaryHit(item.id, item.entry_date)` 平滑捲動定位並連動上方 12 週方格。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  diaryTocLabel,
  fmtMonthDay,
  groupDiaryTocByMonth,
  type DiaryTocItem,
} from "../../domain/notes";
import { useNotesStore } from "../../store/notesStore";
import { notesFlush } from "./notesFlush";

export interface DiaryTocAuxProps {
  folded: boolean;
  onToggleFold: () => void;
}

export function DiaryTocAux({ folded, onToggleFold }: DiaryTocAuxProps) {
  const diaryToc = useNotesStore((s) => s.diaryToc);
  const diaryDay = useNotesStore((s) => s.diaryDay);
  const diarySelectedId = useNotesStore((s) => s.diarySelectedId);
  const diaryJumpTick = useNotesStore((s) => s.diaryJumpTick);

  const [monthOverrides, setMonthOverrides] = useState<Record<string, boolean>>({});
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void useNotesStore.getState().loadDiaryToc();
  }, []);

  const groups = useMemo(() => groupDiaryTocByMonth(diaryToc), [diaryToc]);

  const dayEntryCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const it of diaryToc) {
      counts.set(it.entry_date, (counts.get(it.entry_date) ?? 0) + 1);
    }
    return counts;
  }, [diaryToc]);

  const latestMonth = groups[0]?.month ?? null;

  // 當外部（如搜尋結果、內文 @YYYY-MM-DD 小牌、頁首挑日期）觸發明確跳轉至某舊月且該月有手札時，順手展開該月讓選中列可見
  const lastJumpRef = useRef(diaryJumpTick);
  useEffect(() => {
    if (lastJumpRef.current === diaryJumpTick) return;
    lastJumpRef.current = diaryJumpTick;
    const targetMonth = diaryDay.slice(0, 7);
    if (!targetMonth || !groups.some((g) => g.month === targetMonth)) return;
    setMonthOverrides((prev) => (prev[targetMonth] === true ? prev : { ...prev, [targetMonth]: true }));
  }, [diaryJumpTick, diaryDay, groups]);

  const activeItemId = useMemo(() => {
    if (diarySelectedId !== null) {
      return diaryToc.some((it) => it.id === diarySelectedId) ? diarySelectedId : null;
    }
    if ((dayEntryCounts.get(diaryDay) ?? 0) === 1) {
      return diaryToc.find((it) => it.entry_date === diaryDay)?.id ?? null;
    }
    return null;
  }, [diarySelectedId, diaryDay, diaryToc, dayEntryCounts]);

  useEffect(() => {
    if (!activeItemId || folded) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-toc-id="${CSS.escape(activeItemId)}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [activeItemId, folded]);

  if (groups.length === 0) return null;

  const isMonthOpen = (month: string): boolean => monthOverrides[month] ?? month === latestMonth;

  const toggleMonth = (month: string) => {
    setMonthOverrides((prev) => {
      const cur = prev[month] ?? month === latestMonth;
      return { ...prev, [month]: !cur };
    });
  };

  const pickEntry = async (item: DiaryTocItem) => {
    await notesFlush.fn?.();
    await useNotesStore.getState().openDiaryHit(item.id, item.entry_date);
  };

  return (
    <div className="ns-diary-toc" role="navigation" aria-label="手札目次">
      <h2
        className={`sub ns-notes-auxcap trunk-toggle${folded ? " is-folded" : ""}`}
        role="button"
        tabIndex={0}
        aria-expanded={!folded}
        onClick={onToggleFold}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggleFold();
          }
        }}
      >
        <span>
          <b>目次</b>・手札
        </span>
        <span className="trunk-caret" aria-hidden="true">
          {folded ? "▸" : "▾"}
        </span>
      </h2>

      {!folded && (
        <div ref={listRef} className="ns-diary-toc-list">
          {groups.map((g) => {
            const open = isMonthOpen(g.month);
            return (
              <div key={g.month} className={`ns-diary-toc-group${open ? " is-open" : ""}`}>
                <button
                  type="button"
                  className={`ns-diary-toc-month${open ? " is-open" : ""}`}
                  aria-expanded={open}
                  onClick={() => toggleMonth(g.month)}
                >
                  <span className="ns-diary-toc-caret" aria-hidden="true">
                    {open ? "▾" : "▸"}
                  </span>
                  <span className="ns-diary-toc-mlabel">{g.label}</span>
                  <span className="n">{g.count}</span>
                </button>

                {open && (
                  <div className="ns-diary-toc-items" role="group" aria-label={`${g.label} 手札篇目`}>
                    {g.items.map((item) => {
                      const dayNum = item.entry_date.slice(8, 10);
                      const label = diaryTocLabel(item);
                      const active = activeItemId === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          data-toc-id={item.id}
                          className={`line-item ns-diary-toc-item${active ? " active" : ""}`}
                          aria-current={active ? "true" : undefined}
                          title={`${fmtMonthDay(item.entry_date)} · ${label}`}
                          onClick={() => void pickEntry(item)}
                        >
                          <span className="ns-diary-toc-day">{dayNum}</span>
                          <span className="line-name ns-diary-toc-title">{label}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
