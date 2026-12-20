/**
 * MobileNoteInbox——旅客筆記手機分頁的「收件匣」段（車次①契約 §5.3；D-筆-17；原型 app.js inboxItemHtml 的 mob 分支）。
 *
 * 卡片兩種、同桌機語彙但單欄：
 *   未整理的筆記＝紙片（上緣一排撕孔）＋右上受付章；
 *   沒日期、沒路線的臨時車票＝臨時券（虛線「臨」票根、標題排印不手寫——與 MobileTicket 同一條理由）＋受付章。
 * 受付章印內日期＝進收件匣那天（筆記 noted_at、車票 created_at 的本地日，依日界線換算）。
 *
 * 點一則＝選中並展開去處列（再點一次收起）；去處按鈕 ≥44px、三欄可兩排：
 *   筆記：變待辦（開全螢幕預覽）／留作筆記／記成日記（車次②：歸屬日＝筆記寫下那天）／刪除
 *   車票：排今天／排明天／排某天（日期面板）／更多…（己-2 A5，D-主-414：動作清單 sheet——掛進列車（挑選器：只列車與車廂可選）、
 *     掛上路線（挑選器：只路線）、荷札…、刪除；原本七顆攤開）
 * 寫入與 toast（含「復原」）都在 notesStore 的動作裡（契約 §3.6／§5.8）；本元件只轉呼叫。
 * 受付章 42px（D-筆-31，車次②；原 26px 太小讀不出日期）。「排某天」用共用的手機日期面板（D-筆-30）。
 *
 * UI 丙-6：段頂一行改寫「待整理 N 則」（M3：分頁籤上的數字拿掉、搬到這裡；原說明句照 10-20 文案規則拿掉）；
 *   空狀態換共用 EmptyState（E14：完成語氣 done＋淡受付章＋次鈕「記一句」；`ready` 之前不畫，免得進頁閃一下）；
 *   「排某天」日期面板給 `backId`（S9）＝殼換 MSheet，跟本檔登記的那層合併成一層（返回鍵按一次只關日期面板）。
 * 丁 D-主-237：段頂那一行右邊三顆選項 chip「全部／筆記／車票」＝桌機書封「篩選・種類」的手機版（同一份 `notesStore.inboxKind`）；
 *   兩種都有、或正在篩的時候才出現（只有一種時篩了也一樣）。
 */
import { useMemo, useRef, useState, type PointerEvent } from "react";
import { useUiStore } from "../../../store/uiStore";
import { useNotesStore, type InboxKind, type InboxRef } from "../../../store/notesStore";
import { useTagStore } from "../../../store/tagStore";
import { addDays, dayKeyOf, todayKey } from "../../../lib/date";
import { lineCount } from "../../../domain/notes";
import { buildInboxItems } from "../../../domain/notesFilter";
import type { NodeRow } from "../../../domain";
import type { NoteListItem } from "../../../data/noteRepository";
import { UketsukeSeal } from "../UketsukeSeal";
import { EmptyState } from "../../common/EmptyState";
import { EntityTagPills } from "../../common/TagPills";
import { MobileAttachPicker } from "../../common/MobileAttachPicker";
import { MSheet, MSheetItem } from "../../common/MSheet";
import { MobileDatePicker } from "../../common/MobileDatePicker";
import { SelectCheck } from "../../mobile/mobileSelect";
import { useInboxSelectStore, usePruneInboxSelection } from "../InboxSelectionBar";
import { NotesFilterBar } from "../NotesFilterBar";
import { nextMonday, shortDay } from "./dayKeys";
import { useBackLayer } from "../../mobile/backStack";

const INBOX_ENTITY_TYPES = ["note", "node"] as const;

type Item = { kind: "note"; id: string; at: string; note: NoteListItem } | { kind: "ticket"; id: string; at: string; ticket: NodeRow };

/** 本地時刻 HH:MM */
function hhmm(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

type PopKind = "someday" | "attach" | "route" | "more";
type Pop = { id: string; kind: PopKind } | null;

function useCardLongPress(onHold: () => void) {
  const timer = useRef<number>(0);
  const startPos = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  const clear = () => {
    if (timer.current) {
      window.clearTimeout(timer.current);
      timer.current = 0;
    }
    startPos.current = null;
  };
  return {
    consumeHold: (): boolean => {
      if (!fired.current) return false;
      fired.current = false;
      return true;
    },
    bind: {
      onPointerDown: (e: PointerEvent<HTMLElement>) => {
        if (e.pointerType === "mouse") return;
        fired.current = false;
        startPos.current = { x: e.clientX, y: e.clientY };
        clear();
        startPos.current = { x: e.clientX, y: e.clientY };
        timer.current = window.setTimeout(() => {
          timer.current = 0;
          fired.current = true;
          onHold();
        }, 420);
      },
      onPointerMove: (e: PointerEvent<HTMLElement>) => {
        const p = startPos.current;
        if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) clear();
      },
      onPointerUp: clear,
      onPointerCancel: clear,
    },
  };
}

export function MobileNoteInbox({ ready }: { ready: boolean }) {
  const inboxNotes = useNotesStore((s) => s.inboxNotes);
  const inboxTickets = useNotesStore((s) => s.inboxTickets);
  const inboxKind = useNotesStore((s) => s.inboxKind);
  const inboxSort = useNotesStore((s) => s.inboxSort);
  const inboxTagKeys = useNotesStore((s) => s.inboxTagKeys);
  const setInboxKind = useNotesStore((s) => s.setInboxKind);
  const selected = useNotesStore((s) => s.inboxSelected);
  const selectInbox = useNotesStore((s) => s.selectInbox);
  const openCapture = useNotesStore((s) => s.openCapture);
  const tagIndex = useTagStore((s) => s.index);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const [pop, setPop] = useState<Pop>(null);
  // 磨光① 返回層：「排某天」面板＝同「取消」；兩個掛到哪的挑選器自己登記（MobileAttachPicker）
  //   UI 丙-6 S9：日期面板傳同一個 id（backId）＋同一個 kind（"sheet"）⇒ MSheet 殼合併成這一層
  useBackLayer("notes.inbox.someday", pop?.kind === "someday", () => setPop(null), "sheet");

  const items: Item[] = useMemo(
    () =>
      buildInboxItems({
        notes: inboxNotes,
        tickets: inboxTickets,
        kind: inboxKind,
        sort: inboxSort,
        tagKeys: inboxTagKeys,
        tagEnts: tagIndex?.ents ?? [],
      }),
    [inboxNotes, inboxTickets, inboxKind, inboxSort, inboxTagKeys, tagIndex],
  );
  const allowedIds = useMemo(
    () => new Set([...inboxNotes.map((x) => x.id), ...inboxTickets.map((x) => x.id)]),
    [inboxNotes, inboxTickets],
  );
  const total = inboxNotes.length + inboxTickets.length;
  const hasFilter = inboxKind !== "all" || inboxTagKeys.length > 0;
  const showKinds = inboxKind !== "all" || (inboxNotes.length > 0 && inboxTickets.length > 0);
  const kindChip = (k: InboxKind, label: string) => (
    <button key={k} type="button" className="chip ns-chip" aria-pressed={inboxKind === k} onClick={() => setInboxKind(k)}>
      {label}
    </button>
  );
  const kinds = showKinds && (
    <span className="ns-notes-mkinds" role="group" aria-label="只看哪一種">
      {kindChip("all", "全部")}
      {kindChip("note", "筆記")}
      {kindChip("ticket", "車票")}
    </span>
  );
  const filterBar = (total > 0 || hasFilter) && (
    <NotesFilterBar
      shell="mobile"
      sort={inboxSort}
      onSortChange={(s) => useNotesStore.getState().setInboxSort(s)}
      sortLabel="收件匣排序"
      selectedTagKeys={inboxTagKeys}
      onToggleTagKey={(k) => useNotesStore.getState().toggleInboxTagKey(k)}
      onClearTagKeys={() => useNotesStore.getState().setInboxTagKeys([])}
      hasExtraFilter={inboxKind !== "all"}
      onClearAll={() => useNotesStore.getState().clearInboxFilters()}
      entityTypes={INBOX_ENTITY_TYPES}
      allowedIds={allowedIds}
      backId="notes.inbox.tags"
    />
  );

  const visibleIds = useMemo(() => items.map((it) => it.id), [items]);
  usePruneInboxSelection(visibleIds);
  const selIds = useInboxSelectStore((s) => s.ids);
  const mobileMode = useInboxSelectStore((s) => s.mobileMode);
  const selecting = mobileMode || selIds.length > 0;
  const selSet = useMemo(() => new Set(selIds), [selIds]);

  const isSel = (it: Item) => !selecting && !!selected && selected.kind === it.kind && selected.id === it.id;
  const toggle = (it: Item) => {
    if (selecting) {
      useInboxSelectStore.getState().toggle(it.id, visibleIds);
      return;
    }
    const ref: InboxRef = { kind: it.kind, id: it.id };
    selectInbox(isSel(it) ? null : ref);
    setPop(null);
  };
  const holdSelect = (it: Item) => {
    selectInbox(null);
    setPop(null);
    useInboxSelectStore.getState().start(it.id);
  };

  return (
    <>
      {items.length === 0 && (total > 0 || hasFilter) ? (
        // 篩選（種類或 #荷札）把項目藏起來了（不是整理完了）
        <>
          <p className="ns-notes-mlede">
            待整理 <b>{total}</b> 則{kinds}
          </p>
          {filterBar}
          <EmptyState
            tone="nores"
            stamp={null}
            title={inboxTagKeys.length > 0 ? "沒有符合篩選的待整理項目" : "這一種沒有待整理的"}
            secondary={{ label: "清除篩選", onClick: () => useNotesStore.getState().clearInboxFilters() }}
          />
        </>
      ) : items.length === 0 ? (
        ready && (
          <EmptyState
            tone="done"
            stamp={<UketsukeSeal day={todayKey(dayStartHour)} size={88} />}
            title="都整理完了"
            desc="新記的一句會先放進這裡"
            action={{ label: "記一句", onClick: () => openCapture() }}
          />
        )
      ) : (
        <>
          <p className="ns-notes-mlede">
            待整理 <b>{total}</b> 則
            {kinds}
            <button
              type="button"
              className="ns-notes-mselbtn"
              aria-pressed={selecting}
              onClick={() => {
                selectInbox(null);
                setPop(null);
                useInboxSelectStore.getState().setMobileMode(!selecting);
              }}
            >
              {selecting ? "完成" : "選取"}
            </button>
          </p>
          {filterBar}
          <ul className="ns-notes-milist">
            {items.map((it) =>
              it.kind === "note" ? (
                <NoteCard
                  key={it.id}
                  n={it.note}
                  at={it.at}
                  day={dayKeyOf(it.at, dayStartHour)}
                  stampDay={dayKeyOf(it.note.noted_at, dayStartHour)}
                  inboxSort={inboxSort}
                  sel={isSel(it)}
                  selecting={selecting}
                  picked={selSet.has(it.id)}
                  onToggle={() => toggle(it)}
                  onHold={() => holdSelect(it)}
                />
              ) : (
                <TicketCard
                  key={it.id}
                  t={it.ticket}
                  day={dayKeyOf(it.at, dayStartHour)}
                  stampDay={dayKeyOf(it.ticket.created_at, dayStartHour)}
                  inboxSort={inboxSort}
                  sel={isSel(it)}
                  selecting={selecting}
                  picked={selSet.has(it.id)}
                  onToggle={() => toggle(it)}
                  onHold={() => holdSelect(it)}
                  onPop={(kind) => setPop({ id: it.id, kind })}
                  more={pop?.id === it.id && pop.kind === "more"}
                  onCloseMore={() => setPop(null)}
                />
              ),
            )}
          </ul>
        </>
      )}
      {pop && pop.kind !== "more" && <TicketPop pop={{ id: pop.id, kind: pop.kind }} onClose={() => setPop(null)} />}
    </>
  );
}

/* ───────── 筆記紙片 ───────── */

function NoteCard({
  n,
  at,
  day,
  stampDay,
  inboxSort,
  sel,
  selecting,
  picked,
  onToggle,
  onHold,
}: {
  n: NoteListItem;
  at: string;
  day: string;
  stampDay: string;
  inboxSort: "updated" | "created";
  sel: boolean;
  selecting: boolean;
  picked: boolean;
  onToggle(): void;
  onHold(): void;
}) {
  const keepNote = useNotesStore((s) => s.keepNote);
  const deleteNote = useNotesStore((s) => s.deleteNote);
  const openPreviewFromNote = useNotesStore((s) => s.openPreviewFromNote);
  const noteToDiary = useNotesStore((s) => s.noteToDiary);
  const hold = useCardLongPress(onHold);
  const lines = lineCount(n.body);
  const text = n.body.trim() ? n.body : (n.title ?? "");
  return (
    <li className={"ns-notes-mitem" + (sel ? " is-sel" : "") + (selecting ? " is-selecting" : "") + (picked ? " is-picked" : "")}>
      <div className="ns-notes-mslip">
        <div
          role="button"
          tabIndex={0}
          className="ns-notes-mslip-body"
          aria-expanded={selecting ? undefined : sel}
          aria-pressed={selecting ? picked : undefined}
          onClick={() => {
            if (hold.consumeHold()) return;
            onToggle();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onToggle();
            }
          }}
          {...hold.bind}
        >
          {selecting && <SelectCheck picked={picked} />}
          <span className="ns-notes-mslip-main">
            <span className="ns-notes-mslip-text">{text}</span>
            <span className="ns-notes-mmeta">
              <span className="ns-notes-mkind">未整理的筆記</span>
              <span className="sep">・</span>
              <span>
                {shortDay(day)} {hhmm(at)}
                {inboxSort === "updated" && n.updated_at !== n.noted_at ? " 修改" : ""}
              </span>
              {lines > 1 && (
                <>
                  <span className="sep">・</span>
                  <span>{lines} 行</span>
                </>
              )}
            </span>
            <EntityTagPills
              entityType="note"
              entityId={n.id}
              max={3}
              compact
              onPick={selecting ? false : undefined}
              className="ns-notes-mitags"
            />
          </span>
          <span className="ns-notes-mslip-stamp">
            <UketsukeSeal day={stampDay} size={42} />
          </span>
        </div>
        <div className="ns-notes-mdest-wrap" inert={!sel}>
          <div className="ns-notes-mdest-clip">
            <div className="ns-notes-mdest is-four" role="group" aria-label="去處">
              <button type="button" className="ns-notes-mact" onClick={() => openPreviewFromNote(n.id)}>
                變待辦
              </button>
              <button type="button" className="ns-notes-mact" onClick={() => void keepNote(n.id)}>
                留作筆記
              </button>
              <button type="button" className="ns-notes-mact" onClick={() => void noteToDiary(n.id)}>
                記成日記
              </button>
              <button type="button" className="ns-notes-mact quiet ns-btn-danger" onClick={() => void deleteNote(n.id)}>
                刪除
              </button>
            </div>
          </div>
        </div>
      </div>
    </li>
  );
}

/* ───────── 臨時券 ───────── */

function TicketCard({
  t,
  day,
  stampDay,
  inboxSort,
  sel,
  selecting,
  picked,
  onToggle,
  onHold,
  onPop,
  more,
  onCloseMore,
}: {
  t: NodeRow;
  day: string;
  stampDay: string;
  inboxSort: "updated" | "created";
  sel: boolean;
  selecting: boolean;
  picked: boolean;
  onToggle(): void;
  onHold(): void;
  onPop(kind: PopKind): void;
  /** 「更多」的動作清單開著（只會開在選中的那一張） */
  more: boolean;
  onCloseMore(): void;
}) {
  const scheduleTicket = useNotesStore((s) => s.scheduleTicket);
  const deleteTicket = useNotesStore((s) => s.deleteTicket);
  const openPicker = useTagStore((s) => s.openPicker);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const today = todayKey(dayStartHour);
  const hold = useCardLongPress(onHold);
  return (
    <li className={"ns-notes-mitem" + (sel ? " is-sel" : "") + (selecting ? " is-selecting" : "") + (picked ? " is-picked" : "")}>
      <article className="ns-notes-mtk">
        <div
          role="button"
          tabIndex={0}
          className="ns-notes-mtk-face"
          aria-expanded={selecting ? undefined : sel}
          aria-pressed={selecting ? picked : undefined}
          onClick={() => {
            if (hold.consumeHold()) return;
            onToggle();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onToggle();
            }
          }}
          {...hold.bind}
        >
          {selecting && <SelectCheck picked={picked} />}
          <span className="ns-notes-mtk-stub" aria-hidden>
            <span className="badge">臨</span>
          </span>
          <span className="ns-notes-mtk-body">
            <span className="fare">臨時券</span>
            <span className="ns-notes-mtk-title">{t.name}</span>
            <span className="ns-notes-mmeta">
              <span className="ns-notes-mkind">臨時車票</span>
              <span className="sep">・</span>
              <span>沒有日期</span>
              <span className="sep">・</span>
              <span>
                {shortDay(day)} {inboxSort === "updated" && t.updated_at !== t.created_at ? "修改" : "建立"}
              </span>
            </span>
            <EntityTagPills
              entityType="node"
              entityId={t.id}
              max={3}
              compact
              onPick={selecting ? false : undefined}
              className="ns-notes-mitags"
            />
          </span>
          <span className="ns-notes-mtk-stamp">
            <UketsukeSeal day={stampDay} size={42} />
          </span>
        </div>
        {/* 己-2 A5（D-主-414）＋ 3A-4：面上留排日期的三顆＋「更多」；常駐 DOM 搭配 grid-template-rows: 0fr -> 1fr 與 inert 平滑過渡 */}
        <div className="ns-notes-mdest-wrap" inert={!sel}>
          <div className="ns-notes-mdest-clip">
            <div className="ns-notes-mdest is-four" role="group" aria-label="去處">
              <button type="button" className="ns-notes-mact" onClick={() => void scheduleTicket(t.id, today)}>
                排今天
              </button>
              <button type="button" className="ns-notes-mact" onClick={() => void scheduleTicket(t.id, addDays(today, 1))}>
                排明天
              </button>
              <button type="button" className="ns-notes-mact" onClick={() => onPop("someday")}>
                挑日期
              </button>
              <button type="button" className="ns-notes-mact" aria-haspopup="dialog" onClick={() => onPop("more")}>
                更多…
              </button>
            </div>
          </div>
        </div>
        {more && (
          <MSheet list title={t.name} onClose={onCloseMore} backId="notes.inbox.more" backKind="sheet">
            <MSheetItem
              onClick={() => {
                onCloseMore();
                onHold();
              }}
            >
              選取多則…
            </MSheetItem>
            <MSheetItem cut onClick={() => onPop("attach")}>掛進列車…</MSheetItem>
            <MSheetItem onClick={() => onPop("route")}>掛上路線…</MSheetItem>
            {/* 掛荷札（D-筆-48）：手機上沒日期沒路線的臨時票唯一的入口——與桌機側板的荷札欄對等 */}
            <MSheetItem
              onClick={() => {
                onCloseMore();
                openPicker({ mode: "entity", entityType: "node", entityId: t.id, name: t.name });
              }}
            >
              荷札…
            </MSheetItem>
            <MSheetItem
              cut
              danger
              onClick={() => {
                onCloseMore();
                void deleteTicket(t.id);
              }}
            >
              刪除
            </MSheetItem>
          </MSheet>
        )}
      </article>
    </li>
  );
}

/* ───────── 車票的三個小面板（排某天／掛進列車／掛上路線） ───────── */

function TicketPop({ pop, onClose }: { pop: { id: string; kind: Exclude<PopKind, "more"> }; onClose(): void }) {
  const scheduleTicket = useNotesStore((s) => s.scheduleTicket);
  const attachTicket = useNotesStore((s) => s.attachTicket);
  const tagTicket = useNotesStore((s) => s.tagTicket);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const today = todayKey(dayStartHour);

  if (pop.kind === "someday") {
    return (
      <MobileDatePicker
        title="排到哪一天"
        value={null}
        min={today}
        quick={[
          { label: "明天", day: addDays(today, 1) },
          { label: "後天", day: addDays(today, 2) },
          { label: "下週一", day: nextMonday(today) },
        ]}
        onPick={(d) => {
          onClose();
          void scheduleTicket(pop.id, d);
        }}
        onClose={onClose}
        backId="notes.inbox.someday"
        backKind="sheet"
      />
    );
  }
  if (pop.kind === "attach") {
    return (
      <MobileAttachPicker
        title="掛進哪班列車或車廂"
        depth="node"
        kinds={["train", "car"]}
        routeSelectable={false}
        onPick={(t) => {
          onClose();
          if (t.nodeId) void attachTicket(pop.id, t.nodeId);
        }}
        onClose={onClose}
      />
    );
  }
  return (
    <MobileAttachPicker
      title="掛上哪條路線"
      depth="route"
      onPick={(t) => {
        onClose();
        if (t.routeId) void tagTicket(pop.id, t.routeId);
      }}
      onClose={onClose}
    />
  );
}
