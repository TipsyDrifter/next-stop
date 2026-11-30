/**
 * 旅客筆記線的登記檔・元件與掛點（並行地基・契約 §5.1；增補二）。**只有旅客筆記線改這個檔。**
 *
 * - `desktopView`：桌機頁面元件（`notes.manifest.ts` 的 `page.status` 是 "open" 才會被畫出來）
 * - `mobileView` ：手機頁面元件（`mobile.status` 是 "open" 才會被畫出來）
 * - `reload`     ：同步拉到東西／本機被整批換掉之後，重載這條線的畫面狀態（`syncStore` 呼叫）
 * - 選填 `desktopOverlay`／`mobileOverlay`／`globalHotkeyHandlers`：全域浮層與全域快捷鍵（增補二；未通車不生效）
 *
 * 車次①（契約 §6.1）：Stage 0 寫入最終版；`sidebarTool`（側欄捕捉鈕 CaptureButton，0-1 甲）由整合席在乙席出貨後填上。
 * 車次②（契約 §6.1）：`calendarDayMarks`（日曆格內日記記號，0-2 乙）由整合席在調度放行後填上。
 * 車次③（契約 §6.1、0-17）：`sidebarAux`＝書封頁務件 NotesCoverAux（插槽 #50 已在 main；旅客筆記頁拿掉獨立頁務件欄的同一批）。
 *   `nodeFields`（荷札欄）／`quickJump`（Ctrl+P 打 #）由整合席接好集中檔渲染點後填；`ticketSheetItems`（手機票卡 ⋯）在主線 v1.6.0 進 main 後補。
 * 車次④（契約 §5、§6.1）：`nodeFields` 第二筆「筆記」（側板筆記區；手機路線圖詳情＋路線抬頭下的收合區）、`quickJump` 改三組陣列、
 *   `nodeDeleteHints`（刪除確認句）、`calendarDayAux`（日曆當日清單的日記列）——四個插槽都已在 main（接縫 #62），整合席一併填上。
 * 寫法約束（probe）：`desktopView`／`mobileView` 的欄位與值寫同一行（registry 牙齒 9）；
 * 全域鍵的處理函式物件必須寫在本檔、鍵用字串字面值（hotkeys 牙齒 3 在本檔找 "notes.capture"）。
 */
import type { LineMount, NodeFieldSpec, SyncRowLabel, TicketSheetItemSpec } from "./types";
import { KIND_LABEL, type NodeKind } from "../domain";
import { NOTE_NODE_KINDS, firstLine, fmtShortDay, noteTitle } from "../domain/notes";
import { clipLabel } from "../domain/syncMerge";
import { TAG_ENTITY_NODE_KINDS } from "../domain/tags";
import { NotesView, NotesDesktopOverlay, CaptureButton, NotesCoverAux, TagField, NoteField, CalendarDiaryAux, NOTES_QUICK_JUMPS } from "../ui/notes/desktop";
import { notesDeleteHint } from "../ui/notes/deleteHint";
import { MobileNotes, NotesMobileOverlay, MobileTagRow, MobileTagSheetItem, MobileNoteField } from "../ui/notes/mobile";
import { useNotesStore } from "../store/notesStore";
import { useTagStore } from "../store/tagStore";
import { useUiStore } from "../store/uiStore";
import { runAtomicNav } from "../store/navHistoryStore";
import { SYNC_LABEL_FALLBACK } from "../store/syncMergeLabels";
import { nodeRepo, syncRepo } from "../data";
import { MOCK_FIRST_NOTE, type SyncTaggingRef } from "../data/syncRepository";
import { noteRepo } from "../data/noteRepo";
import type { NoteListItem } from "../data/noteRepository";
import { tagRepo } from "../data/tagRepo";
import { followRename, taggingId, type TagEntityType } from "../data/tagRepository";
import { dayKeyOf } from "../lib/date";
import { lineTagEntities } from "./runtime";
import { jumpToNode } from "../ui/common/QuickJump";
import { jumpToNodeMobile } from "../ui/mobile/routeMapReveal";
import { jumpDiary, jumpNote } from "../ui/notes/quickJumpNotes";
import { notesFlush } from "../ui/notes/notesFlush";
import { NotesNavBadge, notesNavHint } from "../ui/notes/NotesNavBadge";
import { notesReportJump } from "./notesReport";

/**
 * 節點詳情欄位（車次③「荷札」＋車次④「筆記」）：桌機 Desktop＋手機 Mobile 各組成一筆。
 * 「筆記」＝掛在這個節點與底下的筆記（路線／支線／列車／車廂；車票不出）；`top`＝多列內容、標籤靠上對齊（接縫 #62）。
 */
const NOTES_NODE_FIELDS: readonly NodeFieldSpec[] = [
  { id: "notes.tags", label: "荷札", kinds: TAG_ENTITY_NODE_KINDS as readonly NodeKind[], section: "meta", Desktop: TagField, Mobile: MobileTagRow },
  { id: "notes.notes", label: "筆記", kinds: NOTE_NODE_KINDS, top: true, section: "footprint", Desktop: NoteField, Mobile: MobileNoteField },
];

/** 手機今日／行程表票卡 ⋯ 的「荷札…」（車次③ 0-3；渲染點在 MobileTicketSheet） */
const NOTES_TICKET_SHEET_ITEMS: readonly TicketSheetItemSpec[] = [{ id: "notes.tags", Item: MobileTagSheetItem }];

export const NOTES_MOUNT: LineMount = {
  desktopView: NotesView,
  mobileView: MobileNotes,
  reload: (ctx) => useNotesStore.getState().reload(ctx),
  desktopOverlay: NotesDesktopOverlay,
  mobileOverlay: NotesMobileOverlay,
  // 書封搜尋鈕左側的「記一句」（0-1 甲；無 props＝書封款）
  sidebarTool: CaptureButton,
  // 鍵以字串字面值寫在本檔（probe 牙齒 3 在本檔找 "notes.capture"；§13〈新增全域浮層〉第 1 點）
  globalHotkeyHandlers: { "notes.capture": () => useNotesStore.getState().openCapture() },
  // 日曆格內記號＝有日記的日子（車次② 0-2 乙；listDiaryDays 回升冪的日 key）
  calendarDayMarks: (from, to) => noteRepo.listDiaryDays(from, to),
  // 書封頁務件（車次③ 0-17）：旅客筆記頁時取代「我的路線」
  sidebarAux: NotesCoverAux,
  // 任務側板／手機路線圖唯讀詳情的「荷札」列（車次③ 0-2／0-4；渲染點在 TaskFields、MobileRouteMap）
  nodeFields: NOTES_NODE_FIELDS,
  // Ctrl+P：打 # 只找荷札、一般結果後多三組「荷札」「筆記」「日記」（車次③ 0-5、車次④ 0-3；組序＝陣列序）
  quickJump: NOTES_QUICK_JUMPS,
  // 手機票卡 ⋯ sheet 的「荷札…」（車次③ 0-3；主對話 10-14 裁併進 1.7.0）
  ticketSheetItems: NOTES_TICKET_SHEET_ITEMS,
  // 刪除確認框的附加句「有 N 則筆記掛在這裡」（車次④ 0-4 乙；四個桌機刪除入口經核心 collectDeleteHints 問）
  nodeDeleteHints: notesDeleteHint,
  // 日曆當日清單浮層底部的「日記」一段（車次④ 0-5 甲／D-筆-28）
  calendarDayAux: CalendarDiaryAux,
  // 書封與手機 tab 的數字小標＝收件匣待整理數（主線回饋甲 D-主-130；墨色膠囊，0 不畫）＋桌機 tooltip 尾巴
  navBadge: NotesNavBadge,
  navHint: notesNavHint,
  // 第九本 2B（B4）：同步衝突清單與「待送出修改」檢視器的白話名稱與點擊直達（notes／tags／taggings）
  syncRowLabel: notesSyncRowLabel,
  // ② 運行報告：卡片小元件與表格某一天點下去的去處（D-主-188；跳法在 notesReport.ts）
  reportJump: notesReportJump,
};

/* ───────── 第九本 2B：syncRowLabel（區分收件匣便簽／日記／筆記，並翻譯 tags 與 taggings／entity_tags） ───────── */

const NOTE_SYNC_COLS: Readonly<Record<string, string>> = {
  title: "標題",
  body: "內文",
  entry_date: "日期",
  noted_at: "記錄時刻",
  node_id: "掛載位置",
  inbox: "收件匣狀態",
  kind: "種類",
  parent_id: "上層筆記",
  sort_key: "順序",
};

const TAG_SYNC_COLS: Readonly<Record<string, string>> = {
  name: "名稱",
  name_key: "名稱",
  renamed_to: "改名去向",
};

const TAGGING_SYNC_COLS: Readonly<Record<string, string>> = {
  entity_type: "掛載類型",
  entity_id: "掛載對象",
  tag_id: "荷札",
};

function describeNoteRow(
  row: NoteListItem,
  shell: "desktop" | "mobile",
): { label: string; open: () => Promise<void> } {
  if (row.kind === "diary") {
    const dsh = useUiStore.getState().dayStartHour;
    const day = row.entry_date || dayKeyOf(row.noted_at, dsh);
    const short = fmtShortDay(day);
    const summary = (row.title ?? "").trim() || firstLine(row.body);
    const label = clipLabel(summary ? `日記「${short} ${summary}」` : `日記「${short}」`, 22);
    return {
      label,
      open: () =>
        runAtomicNav(async () => {
          if (shell === "desktop") useUiStore.getState().setSettingsOpen(false);
          await jumpDiary(row.id, day);
        }),
    };
  }
  if (row.inbox) {
    const label = clipLabel(`收件匣便簽「${noteTitle(row)}」`, 22);
    return {
      label,
      open: () =>
        runAtomicNav(async () => {
          const ui = useUiStore.getState();
          if (shell === "desktop") ui.setSettingsOpen(false);
          await notesFlush.fn?.();
          if (shell === "mobile") {
            useNotesStore.getState().setSection("inbox");
            useNotesStore.getState().selectInbox({ kind: "note", id: row.id });
            ui.setMobileTab("notes");
          } else {
            ui.setPage("notes");
            useNotesStore.getState().setSection("inbox");
            useNotesStore.getState().selectInbox({ kind: "note", id: row.id });
          }
        }),
    };
  }
  const label = clipLabel(`筆記「${noteTitle(row)}」`, 22);
  return {
    label,
    open: () =>
      runAtomicNav(async () => {
        if (shell === "desktop") useUiStore.getState().setSettingsOpen(false);
        await jumpNote(row.id);
      }),
  };
}

async function resolveTaggingRef(rowId: string): Promise<SyncTaggingRef | null> {
  const fromDb = await syncRepo.getTaggingRow(rowId);
  if (fromDb) return fromDb;
  // ?mock=1 記憶體模式兜底：掃描 loadIndexSource 比對決定性 taggingId
  try {
    const src = await tagRepo.loadIndexSource();
    for (const g of src.taggings) {
      const id = await taggingId(g.entityType as TagEntityType, g.entityId, g.tagId);
      if (id === rowId) {
        return { entity_type: g.entityType, entity_id: g.entityId, tag_id: g.tagId, deleted_at: null };
      }
    }
  } catch {
    /* 讀取失敗略過 */
  }
  return null;
}

async function notesSyncRowLabel(
  tbl: string,
  rowId: string,
  shell: "desktop" | "mobile",
): Promise<SyncRowLabel | null> {
  if (tbl === "notes") {
    let row: NoteListItem | null = null;
    if (rowId === MOCK_FIRST_NOTE) {
      const notes = await noteRepo.listNotes({ limit: 1 });
      row = notes[0] ?? (await noteRepo.listInbox())[0] ?? null;
    } else {
      row = await noteRepo.getNote(rowId);
    }
    if (!row) return null;
    const allNotes = await noteRepo.listNotes({ limit: 5000 }).catch(() => [] as NoteListItem[]);
    const titleById = new Map<string, string>();
    for (const x of allNotes) titleById.set(x.id, noteTitle(x));
    if (row.parent_id && !titleById.has(row.parent_id)) {
      const p = await noteRepo.getNote(row.parent_id, { withDeleted: true }).catch(() => null);
      if (p) titleById.set(p.id, noteTitle(p));
    }
    const desc = describeNoteRow(row, shell);
    return {
      label: desc.label,
      cols: NOTE_SYNC_COLS,
      open: desc.open,
      fmt: (col, v) => {
        if (col === "inbox") return v === 1 || v === true ? "收件匣" : v === 0 || v === false ? "已整理" : null;
        if (col === "kind") return v === "diary" ? "日記" : v === "note" ? "筆記" : null;
        if (col === "parent_id") {
          if (v === null || v === undefined || v === "") return "頂層筆記";
          if (typeof v === "string") return titleById.get(v) ?? "（上層筆記已不在）";
          return null;
        }
        return null;
      },
    };
  }

  if (tbl === "tags") {
    const t = await tagRepo.getTagRow(rowId);
    if (!t) return null;
    const out: SyncRowLabel = {
      label: `#${t.name}`,
      cols: TAG_SYNC_COLS,
      ...(t.deleted_at === null
        ? {
            open: () =>
              runAtomicNav(async () => {
                if (shell === "desktop") useUiStore.getState().setSettingsOpen(false);
                await useTagStore.getState().openTagPage(t.name_key);
              }),
          }
        : {}),
    };
    if (t.renamed_to && t.deleted_at !== null) {
      const toId = await followRename(t.id, (id) => tagRepo.getTagRow(id));
      const to = toId ? await tagRepo.getTagRow(toId) : null;
      if (to) out.note = `已改名為「#${to.name}」，掛在上面的東西跟過去了`;
    }
    return out;
  }

  if (tbl === "taggings" || tbl === "entity_tags") {
    const g = await resolveTaggingRef(rowId);
    if (!g) return null;
    const tag = await tagRepo.getTagRow(g.tag_id);
    const tagLabel = tag ? `#${tag.name}` : "荷札";
    let targetLabel: string | null = null;
    let openTarget: (() => void | Promise<void>) | undefined;

    if (g.entity_type === "node") {
      const node = await nodeRepo.getNode(g.entity_id).catch(() => null);
      if (node && node.deleted_at === null) {
        targetLabel = clipLabel(`${KIND_LABEL[node.kind] ?? "車票"}「${node.name}」`, 16);
        openTarget = () =>
          runAtomicNav(async () => {
            if (shell === "desktop") {
              useUiStore.getState().setSettingsOpen(false);
              await jumpToNode(node);
            } else {
              await jumpToNodeMobile(node);
            }
          });
      }
    } else if (g.entity_type === "note") {
      const note = await noteRepo.getNote(g.entity_id).catch(() => null);
      if (note) {
        const desc = describeNoteRow(note, shell);
        targetLabel = clipLabel(desc.label, 16);
        openTarget = desc.open;
      }
    } else {
      const spec = lineTagEntities(shell).find((s) => s.type === g.entity_type);
      if (spec) {
        const map = await spec.describe([g.entity_id]).catch(() => ({} as Record<string, null>));
        const d = map[g.entity_id];
        if (d) {
          targetLabel = clipLabel(d.label, 16);
          if (d.open) {
            const fn = d.open;
            openTarget = () =>
              runAtomicNav(() => {
                if (shell === "desktop") useUiStore.getState().setSettingsOpen(false);
                fn();
              });
          }
        }
      }
    }

    const fallbackTagOpen =
      tag && tag.deleted_at === null
        ? () =>
            runAtomicNav(async () => {
              if (shell === "desktop") useUiStore.getState().setSettingsOpen(false);
              await useTagStore.getState().openTagPage(tag.name_key);
            })
        : undefined;

    return {
      label: targetLabel ? `${targetLabel} · ${tagLabel}` : tagLabel,
      cols: TAGGING_SYNC_COLS,
      open: g.deleted_at === null ? (openTarget ?? fallbackTagOpen) : fallbackTagOpen,
    };
  }

  return SYNC_LABEL_FALLBACK;
}
