/**
 * NotesList——筆記列表欄（桌機；車次①契約 §5.1；D-筆-23 舒適密度 ＋ v1.42 多層子頁面樹、拖曳改層級與右鍵選單）。
 *
 * UI 丙-6 K4：整欄是一張**區塊卡**（紙材、--radius-card、--shadow-card、不全高；清單在卡內捲），浮在天上、不貼左邊。
 *   「＋ 新筆記」搬到頁首（NotesView 的 PageHeader；H2／N6），卡頂只留搜尋框（工具列不放放大鏡，免同頁兩個搜尋）。
 *   - 樹模式（無搜尋字詞且無 #荷札 篩選拆散）：以 `buildNoteTree` 渲染多層子頁面樹（最多縮排 6 層），
 *     左側展開／收合小箭頭、子頁數微標記、Hover 右側 `＋` 新增子頁面與 `⋯` 選單，並接入共用 `useDragReorder`（`tree` 模式）
 *     支援同層排序與拖入母筆記成為子頁面（即時以 `canSetNoteParent` 守門防環）。
 *   - 搜尋／#荷札 篩選命中模式：維持清爽平面命中列表，若命中項有母筆記，於副標溫和顯示 `母筆記名 ›` 上層脈絡。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
  type UIEvent,
} from "react";
import type { NodeRow } from "../../domain";
import type { NoteListItem } from "../../data/noteRepository";
import { attachmentEntityKey } from "../../domain/attachments";
import { excerpt, fmtMonthHeader, monthKey, noteTitle } from "../../domain/notes";
import { noteTimestampOf } from "../../domain/notesFilter";
import {
  buildNoteTree,
  canSetNoteParent,
  collectNoteSubtreeIds,
  noteBreadcrumbs,
} from "../../domain/notesTree";
import { useAttachmentStore } from "../../store/attachmentStore";
import { useNodeStore } from "../../store/nodeStore";
import { useNotesStore } from "../../store/notesStore";
import { useUiStore } from "../../store/uiStore";
import { AttachmentCountBadge } from "../common/attachments/AttachmentCountBadge";
import { rowContextMenu, type ContextMenuSpec } from "../common/contextMenu";
import { indexOfAnchor, useDragReorder, type DropPlace } from "../common/dragReorder";
import { EmptyState } from "../common/EmptyState";
import { IconChevron, IconDots, IconPlus } from "../common/icons";
import { PopMenu, type PopMenuItem } from "../common/PopMenu";
import { EntityTagPills } from "../common/TagPills";
import { IconSearch, Roundel, dayOf, fmtShort, highlight } from "./notesBits";
import { NotesFilterBar } from "./NotesFilterBar";
import { notesFlush } from "./notesFlush";
import { confirmOrDeleteNote, visibleDesktopNoteIds } from "./useNotesKeyboard";

const NOTE_ENTITY_TYPES = ["note"] as const;
const DIARY_EXCLUDE_KINDS = ["diary"] as const;
const TREE_INDENT_PX = 16;

export interface NotesListProps {
  listRef: RefObject<HTMLUListElement | null>;
  searchRef: RefObject<HTMLInputElement | null>;
  /** 進頁那一趟載入回來了沒：沒回來前清單空著也不畫空狀態 */
  ready: boolean;
  onSelect(id: string): void;
  /** 空狀態「新筆記」（＝頁首「＋ 新筆記」同一支） */
  onNew(): void;
  /** 篩選無結果的「清除篩選」（NotesView 先存正在打的字再清） */
  onClearFilter(): void;
}

export function NotesList({ listRef, searchRef, ready, onSelect, onNew, onClearFilter }: NotesListProps) {
  const notes = useNotesStore((s) => s.notes);
  const inboxNotes = useNotesStore((s) => s.inboxNotes);
  const diaryEntries = useNotesStore((s) => s.diaryEntries);
  const q = useNotesStore((s) => s.notesQuery);
  const notesSort = useNotesStore((s) => s.notesSort);
  const notesTagKeys = useNotesStore((s) => s.notesTagKeys);
  const collapsedNoteIds = useNotesStore((s) => s.collapsedNoteIds);
  const selectedId = useNotesStore((s) => s.selectedNoteId);
  const hasMore = useNotesStore((s) => s.notesHasMore);
  const routes = useNodeStore((s) => s.routes);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const attCounts = useAttachmentStore((s) => s.counts);

  useEffect(() => {
    if (!useAttachmentStore.getState().loadedTypes["notes:note"]) {
      void useAttachmentStore.getState().loadCounts("notes:note");
    }
  }, []);

  const [text, setText] = useState(q.query ?? "");
  // 若外部（如 createSubpage 或 goNote）清空了 store 的 query，同步回搜尋框
  useEffect(() => {
    const storeQ = q.query ?? "";
    if (!storeQ && text.trim()) {
      setText("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.query]);

  // 搜尋去抖 150ms（契約 §3.6 setNotesQuery 註解）
  useEffect(() => {
    const t = setTimeout(() => {
      const cur = useNotesStore.getState().notesQuery;
      const v = text.trim();
      if ((cur.query ?? "") === v) return;
      void useNotesStore.getState().setNotesQuery({ ...cur, query: v || undefined });
    }, 150);
    return () => clearTimeout(t);
  }, [text]);

  // 選取換了就捲進視野
  useEffect(() => {
    if (!selectedId) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-nid="${CSS.escape(selectedId)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [selectedId, listRef, collapsedNoteIds]);

  // 快取已知完整筆記表，供關鍵字／#荷札篩選模式下仍能反查未命中母筆記的標題脈絡（排除收件匣／日記／已刪列）
  const knownByIdRef = useRef<Map<string, NoteListItem>>(new Map());
  const query = (q.query ?? "").trim();
  const isSubsetFiltered = q.routeId != null || q.underNode != null;
  const isUnfilteredAll = !query && notesTagKeys.length === 0 && !isSubsetFiltered && !hasMore;
  if (isUnfilteredAll) {
    knownByIdRef.current = new Map(
      notes
        .filter((n) => n.deleted_at === null && n.inbox === 0 && n.kind === "note")
        .map((n) => [n.id, n]),
    );
  } else {
    for (const n of notes) {
      if (n.deleted_at === null && n.inbox === 0 && n.kind === "note") {
        knownByIdRef.current.set(n.id, n);
      } else {
        knownByIdRef.current.delete(n.id);
      }
    }
    for (const inb of inboxNotes) knownByIdRef.current.delete(inb.id);
    for (const dry of diaryEntries) knownByIdRef.current.delete(dry.id);
  }

  const knownNotesList = useMemo(() => {
    const map = new Map(knownByIdRef.current);
    for (const n of notes) {
      if (n.deleted_at === null && n.inbox === 0 && n.kind === "note") {
        map.set(n.id, n);
      } else {
        map.delete(n.id);
      }
    }
    return Array.from(map.values());
  }, [notes, inboxNotes, diaryEntries]);

  const fullLookupTree = useMemo(
    () => buildNoteTree(knownNotesList, notesSort),
    [knownNotesList, notesSort],
  );

  const isTreeMode = !query && notesTagKeys.length === 0;
  // 路線／節點篩選開啟時兄弟清單僅為篩選子集，停用拖曳改層級／排序，避免以子集索引寫入全表兄弟陣列錯位
  const canDragTree = isTreeMode && q.routeId == null && q.underNode == null;
  const treeResult = useMemo(
    () => buildNoteTree(notes, notesSort, collapsedNoteIds),
    [notes, notesSort, collapsedNoteIds],
  );

  /* ── 捲動與拖曳改層級／排序 ── */
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [listEl, setListEl] = useState<HTMLUListElement | null>(null);
  const bindListRef = useCallback(
    (el: HTMLUListElement | null) => {
      (listRef as MutableRefObject<HTMLUListElement | null>).current = el;
      setListEl(el);
    },
    [listRef],
  );

  const dragItems = useMemo(
    () => (canDragTree ? treeResult.flatRows.map((r) => ({ id: r.item.id, depth: r.depth })) : []),
    [canDragTree, treeResult.flatRows],
  );

  const carried = useCallback(
    (ids: readonly string[]): string[] => {
      const out: string[] = [];
      const set = new Set(ids);
      const seen = new Set<string>();
      for (let i = 0; i < dragItems.length; i++) {
        if (!set.has(dragItems[i].id)) continue;
        const d = dragItems[i].depth;
        for (let j = i + 1; j < dragItems.length && dragItems[j].depth > d; j++) {
          const cid = dragItems[j].id;
          if (!set.has(cid) && !seen.has(cid)) {
            seen.add(cid);
            out.push(cid);
          }
        }
      }
      return out;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dragItems.map((r) => `${r.id}:${r.depth}`).join("|")],
  );

  useDragReorder({
    root: listEl,
    scrollRef: scrollContainerRef,
    items: dragItems,
    disabled: !canDragTree || dragItems.length === 0,
    onRefuse: (_id, why) => useUiStore.getState().showToast({ message: why }, 3600),
    tree: {
      indent: TREE_INDENT_PX,
      carried,
      collapsed: (id) =>
        !!useNotesStore.getState().collapsedNoteIds[id] &&
        (treeResult.childrenByParent.get(id)?.length ?? 0) > 0,
      expand: (id) => useNotesStore.getState().setNoteCollapsed(id, false),
    },
    resolve: (ids, place: DropPlace) => {
      if (!canDragTree || place.kind !== "slot" || !ids.length) return "這裡放不下";
      const draggedId = ids[0];
      if (!canSetNoteParent(fullLookupTree.byId, draggedId, place.parent)) {
        return "無法搬移至自己的子頁面底下";
      }
      return true;
    },
    onDrop: (ids, place) => {
      if (!canDragTree || place.kind !== "slot" || !ids.length) return;
      const draggedId = ids[0];
      const targetParentId = place.parent;
      if (!canSetNoteParent(fullLookupTree.byId, draggedId, targetParentId)) return;
      const siblings = treeResult.childrenByParent.get(targetParentId) ?? [];
      const siblingIds = siblings.map((s) => s.id);
      const wasCollapsed =
        targetParentId !== null && !!useNotesStore.getState().collapsedNoteIds[targetParentId];
      const targetIndex =
        wasCollapsed && place.after === null && place.before === null
          ? undefined
          : (indexOfAnchor(siblingIds, draggedId, { after: place.after, before: place.before }) ??
            undefined);
      void (async () => {
        await notesFlush.fn?.();
        await useNotesStore.getState().moveNoteInTree(draggedId, targetParentId, targetIndex);
      })();
    },
  });

  // 捲到底再載下一頁（store.loadMoreNotes：同一個 notesQuery、offset＝目前筆數，接在尾端）
  const loadingMore = useRef(false);
  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (loadingMore.current || !hasMore) return;
    if (el.scrollTop + el.clientHeight < el.scrollHeight - 80) return;
    loadingMore.current = true;
    void useNotesStore
      .getState()
      .loadMoreNotes()
      .finally(() => {
        loadingMore.current = false;
      });
  };

  /* ── 列上 `⋯` 彈出選單狀態 ── */
  const [rowMenu, setRowMenu] = useState<{ id: string; anchor: HTMLElement } | null>(null);

  const buildMenuSpec = useCallback(
    (n: NoteListItem): ContextMenuSpec => {
      const subIds = collectNoteSubtreeIds(fullLookupTree.childrenByParent, n.id);
      const effectiveParentId = isTreeMode
        ? (treeResult.effectiveParentById.get(n.id) ?? null)
        : (() => {
            if (!n.parent_id) return null;
            const parent = fullLookupTree.byId.get(n.parent_id);
            if (!parent || parent.deleted_at !== null || parent.inbox !== 0 || parent.kind !== "note") {
              return null;
            }
            return fullLookupTree.effectiveParentById.get(n.id) ?? null;
          })();
      const hasParent = effectiveParentId !== null;
      const items: PopMenuItem[] = [
        {
          key: "subpage",
          label: "新增子頁面",
          onSelect: () => {
            void (async () => {
              await notesFlush.fn?.();
              await useNotesStore.getState().createSubpage(n.id);
            })();
          },
        },
      ];
      if (hasParent) {
        items.push({
          key: "toRoot",
          label: "移回頂層筆記",
          onSelect: () => {
            void (async () => {
              await notesFlush.fn?.();
              await useNotesStore.getState().moveNoteInTree(n.id, null);
            })();
          },
        });
      }
      items.push(
        {
          key: "todo",
          label: "變待辦",
          cut: true,
          onSelect: () => {
            void (async () => {
              await notesFlush.fn?.();
              useNotesStore.getState().openPreviewFromNotePage(n.id);
            })();
          },
        },
        {
          key: "diary",
          label: "記成日記",
          onSelect: () => {
            void (async () => {
              await notesFlush.fn?.();
              await useNotesStore.getState().noteToDiary(n.id);
            })();
          },
        },
        {
          key: "delete",
          label: subIds.length > 0 ? `刪除（含 ${subIds.length} 頁子筆記）` : "刪除",
          danger: true,
          cut: true,
          onSelect: () => confirmOrDeleteNote(n.id, { knownNotes: knownNotesList }),
        },
      );
      return {
        overline: { zh: "這則筆記", latin: "Note" },
        label: noteTitle(n),
        items,
      };
    },
    [fullLookupTree.byId, fullLookupTree.childrenByParent, fullLookupTree.effectiveParentById, isTreeMode, knownNotesList, treeResult.effectiveParentById],
  );

  const routeById = useMemo(() => new Map(routes.map((r) => [r.id, r])), [routes]);
  const anyTreeHierarchy = isTreeMode && treeResult.flatRows.some((r) => r.hasChildren || r.depth > 0);

  const rows: ReactNode[] = [];
  if (isTreeMode) {
    let lastMonth = "";
    for (const r of treeResult.flatRows) {
      const n = r.item;
      const day = dayOf(noteTimestampOf(n, notesSort), dayStartHour);
      // 僅對未手動排過順序的頂層根筆記插入月份分隔，避免切斷母子筆記階層或干擾手動排序區
      if (r.depth === 0 && n.sort_key === null) {
        const mk = monthKey(day);
        if (mk !== lastMonth) {
          rows.push(
            <li key={`$m${mk}`} className="ns-notes-month" role="presentation">
              {fmtMonthHeader(mk)}
            </li>,
          );
          lastMonth = mk;
        }
      }
      const attCount = attCounts[attachmentEntityKey("notes:note", n.id)] ?? 0;
      rows.push(
        <NoteRowItem
          key={n.id}
          n={n}
          day={day}
          active={n.id === selectedId}
          query=""
          route={n.route_id ? (routeById.get(n.route_id) ?? null) : null}
          attCount={attCount}
          isTreeMode
          canDrag={canDragTree}
          showTwistySlot={anyTreeHierarchy}
          depth={r.depth}
          displayDepth={r.displayDepth}
          hasChildren={r.hasChildren}
          childCount={r.childCount}
          descendantCount={r.descendantCount}
          collapsed={r.collapsed}
          parentCrumb={null}
          menuOpen={rowMenu?.id === n.id}
          onOpenMenu={(anchor) =>
            setRowMenu((prev) => (prev?.id === n.id ? null : { id: n.id, anchor }))
          }
          buildMenuSpec={buildMenuSpec}
          onSelect={onSelect}
        />,
      );
    }
  } else {
    let lastMonth = "";
    for (const n of notes) {
      const day = dayOf(noteTimestampOf(n, notesSort), dayStartHour);
      const mk = monthKey(day);
      if (mk !== lastMonth) {
        rows.push(
          <li key={`$m${mk}`} className="ns-notes-month" role="presentation">
            {fmtMonthHeader(mk)}
          </li>,
        );
        lastMonth = mk;
      }
      const directParent = n.parent_id ? fullLookupTree.byId.get(n.parent_id) : undefined;
      const crumbs =
        directParent &&
        directParent.deleted_at === null &&
        directParent.inbox === 0 &&
        directParent.kind === "note"
          ? noteBreadcrumbs(fullLookupTree.byId, n.id)
          : [];
      const parentCrumb =
        crumbs.length > 0 ? crumbs.map((anc) => noteTitle(anc)).join(" › ") : null;
      const attCount = attCounts[attachmentEntityKey("notes:note", n.id)] ?? 0;
      rows.push(
        <NoteRowItem
          key={n.id}
          n={n}
          day={day}
          active={n.id === selectedId}
          query={query}
          route={n.route_id ? (routeById.get(n.route_id) ?? null) : null}
          attCount={attCount}
          isTreeMode={false}
          canDrag={false}
          showTwistySlot={false}
          depth={0}
          displayDepth={0}
          hasChildren={false}
          childCount={0}
          descendantCount={0}
          collapsed={false}
          parentCrumb={parentCrumb}
          menuOpen={rowMenu?.id === n.id}
          onOpenMenu={(anchor) =>
            setRowMenu((prev) => (prev?.id === n.id ? null : { id: n.id, anchor }))
          }
          buildMenuSpec={buildMenuSpec}
          onSelect={onSelect}
        />,
      );
    }
  }

  const clearSearch = () => {
    setText("");
    searchRef.current?.focus(); // 空狀態連同這顆鈕一起消失：焦點留在搜尋框，鍵盤表接得上
  };

  let empty: ReactNode = null;
  if (!notes.length && ready) {
    if (query)
      empty = (
        <EmptyState
          tone="nores"
          title={`找不到「${query}」`}
          secondary={{ label: "清除搜尋", onClick: clearSearch }}
        />
      );
    else if (notesTagKeys.length > 0 || q.underNode || q.routeId)
      empty = (
        <EmptyState
          tone="nores"
          stamp={null}
          title={
            notesTagKeys.length > 0
              ? "沒有符合篩選的筆記"
              : q.underNode
                ? "這裡還沒有筆記"
                : "這條路線還沒有筆記"
          }
          secondary={{ label: "清除篩選", onClick: onClearFilter }}
        />
      );
    else
      empty = (
        <EmptyState
          tone="first"
          title="還沒有筆記"
          action={{ label: "新筆記", icon: <IconPlus />, onClick: onNew }}
        />
      );
  }

  const activeMenuNote = rowMenu ? (notes.find((x) => x.id === rowMenu.id) ?? null) : null;
  const activeMenuSpec = activeMenuNote ? buildMenuSpec(activeMenuNote) : null;

  return (
    <section className="ns-notes-listcol" aria-label="筆記列表">
      <div className="ns-notes-listtop">
        <label className="ns-notes-searchwrap">
          <IconSearch size={12} />
          <input
            ref={searchRef}
            className="techo-input ns-notes-search"
            placeholder="搜尋筆記"
            aria-label="搜尋筆記"
            autoComplete="off"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                if (text) setText("");
                else listRef.current?.focus({ preventScroll: true });
              } else if (e.key === "ArrowDown" || e.key === "Enter") {
                // 從搜尋框往下＝回到清單（可視第一則）
                e.preventDefault();
                const firstId = visibleDesktopNoteIds()[0];
                if (firstId) onSelect(firstId);
                listRef.current?.focus({ preventScroll: true });
              }
            }}
          />
        </label>
        <NotesFilterBar
          shell="desktop"
          sort={notesSort}
          onSortChange={(s) =>
            void (async () => {
              await notesFlush.fn?.();
              await useNotesStore.getState().setNotesSort(s);
            })()
          }
          sortLabel="筆記排序"
          selectedTagKeys={notesTagKeys}
          onToggleTagKey={(k) =>
            void (async () => {
              await notesFlush.fn?.();
              await useNotesStore.getState().toggleNotesTagKey(k);
            })()
          }
          onClearTagKeys={() =>
            void (async () => {
              await notesFlush.fn?.();
              await useNotesStore.getState().setNotesTagKeys([]);
            })()
          }
          entityTypes={NOTE_ENTITY_TYPES}
          excludeKinds={DIARY_EXCLUDE_KINDS}
          backId="notes.list.tags"
          syncNotesOnTagChange
        />
      </div>
      <div ref={scrollContainerRef} className="ns-notes-listscroll techo-scroll" onScroll={onScroll}>
        {empty ? (
          <div className="ns-notes-listempty">{empty}</div>
        ) : !notes.length ? null : (
          <ul
            ref={bindListRef}
            className={`ns-notes-list${isTreeMode ? " is-tree" : ""}`}
            role="listbox"
            aria-label="筆記"
            tabIndex={0}
            aria-activedescendant={selectedId ? `ns-notes-n-${selectedId}` : undefined}
          >
            {rows}
          </ul>
        )}
        {!empty && hasMore && <p className="ns-notes-more">往下滑載入更多…</p>}
      </div>

      {rowMenu && activeMenuSpec && (
        <PopMenu
          anchor={rowMenu.anchor}
          overline={activeMenuSpec.overline}
          label={activeMenuSpec.label}
          items={activeMenuSpec.items}
          onClose={() => setRowMenu(null)}
        />
      )}
    </section>
  );
}

interface NoteRowItemProps {
  n: NoteListItem;
  day: string;
  active: boolean;
  query: string;
  route: NodeRow | null;
  attCount: number;
  isTreeMode: boolean;
  canDrag: boolean;
  showTwistySlot: boolean;
  depth: number;
  displayDepth: number;
  hasChildren: boolean;
  childCount: number;
  descendantCount: number;
  collapsed: boolean;
  parentCrumb: string | null;
  menuOpen: boolean;
  onOpenMenu: (anchor: HTMLElement) => void;
  buildMenuSpec: (n: NoteListItem) => ContextMenuSpec;
  onSelect: (id: string) => void;
}

function NoteRowItem({
  n,
  day,
  active,
  query,
  route,
  attCount,
  isTreeMode,
  canDrag,
  showTwistySlot,
  depth,
  displayDepth,
  hasChildren,
  childCount,
  descendantCount,
  collapsed,
  parentCrumb,
  menuOpen,
  onOpenMenu,
  buildMenuSpec,
  onSelect,
}: NoteRowItemProps) {
  const title = noteTitle(n);
  const ex = excerpt(n, 90);
  let where: ReactNode;
  if (n.node_missing) where = <span className="w">原本掛的地方已刪除</span>;
  else if (!n.node_id) where = <span className="w">無路線</span>;
  else
    where = (
      <>
        <Roundel route={route} xs />
        <span className="w">
          {route?.name ?? n.node_name ?? ""}
          {n.node_kind && n.node_kind !== "route" && n.node_name ? ` › ${n.node_name}` : ""}
        </span>
      </>
    );

  const rowStyle: CSSProperties | undefined =
    isTreeMode && displayDepth > 0
      ? ({ "--note-depth": displayDepth } as CSSProperties)
      : undefined;

  return (
    <li
      id={`ns-notes-n-${n.id}`}
      data-nid={n.id}
      data-drag-id={canDrag ? n.id : undefined}
      style={rowStyle}
      className={
        `ns-notes-row` +
        (active ? " is-active" : "") +
        (depth > 0 ? " is-subpage" : "") +
        (menuOpen ? " is-menu-open" : "")
      }
      role="option"
      aria-selected={active}
      aria-level={isTreeMode ? depth + 1 : undefined}
      aria-expanded={isTreeMode && hasChildren ? !collapsed : undefined}
      onClick={() => onSelect(n.id)}
      onContextMenu={rowContextMenu(() => buildMenuSpec(n))}
    >
      <span className="in">
        <span className="ns-notes-row-head">
          {showTwistySlot && (
            <span className="ns-notes-twisty-slot">
              {hasChildren ? (
                <button
                  type="button"
                  className="ns-notes-twisty"
                  aria-label={collapsed ? `展開 ${childCount} 頁子筆記` : "收合子筆記"}
                  aria-expanded={!collapsed}
                  title={collapsed ? `展開 ${childCount} 頁子筆記` : "收合子筆記"}
                  onClick={(e) => {
                    e.stopPropagation();
                    useNotesStore.getState().toggleNoteCollapsed(n.id);
                  }}
                >
                  <IconChevron open={!collapsed} size={12} />
                </button>
              ) : depth > 0 ? (
                <span className="ns-notes-leafdot" aria-hidden="true" />
              ) : null}
            </span>
          )}

          <span className={`t${title === "（空白）" ? " blank" : ""}`}>{highlight(title, query)}</span>

          {isTreeMode && hasChildren && (
            <span
              className={`ns-notes-subcount${collapsed ? " is-collapsed" : ""}`}
              title={`含 ${descendantCount} 頁子筆記`}
            >
              {childCount}
            </span>
          )}

          {attCount > 0 && <AttachmentCountBadge count={attCount} className="ns-notes-attbadge" />}

          <span className="ns-notes-row-acts">
            <button
              type="button"
              className="ns-notes-row-actbtn"
              aria-label="新增子頁面"
              title="新增子頁面"
              onClick={(e) => {
                e.stopPropagation();
                void (async () => {
                  await notesFlush.fn?.();
                  await useNotesStore.getState().createSubpage(n.id);
                })();
              }}
            >
              <IconPlus size={12} />
            </button>
            <button
              type="button"
              className="ns-notes-row-actbtn is-more"
              aria-label="更多動作"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              title="更多動作"
              onClick={(e) => {
                e.stopPropagation();
                onOpenMenu(e.currentTarget);
              }}
            >
              <IconDots size={13} />
            </button>
          </span>
        </span>

        {parentCrumb && (
          <span className="ns-notes-parentcrumb" title={`上層筆記：${parentCrumb}`}>
            {parentCrumb} ›
          </span>
        )}

        {ex && <span className="x">{highlight(ex, query)}</span>}
        <span className="m">
          <span>{fmtShort(day)}</span>
          <span>・</span>
          {where}
        </span>
        <EntityTagPills entityType="note" entityId={n.id} max={3} compact className="ns-notes-rtags" />
      </span>
    </li>
  );
}
