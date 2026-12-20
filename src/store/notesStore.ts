/**
 * notesStore——旅客筆記線的畫面狀態與動作（車次①；契約 §3.6）。
 *
 * 桌機（乙席）與手機（丙席）共用這一份：子畫面與選取、捕捉框狀態機、變待辦預覽（契約 0-6
 * 「共用狀態機＋純函式、元件各寫」）。UI 只讀 store、呼叫動作，**不自己碰 repository**。
 *
 * 錯誤處理：寫入失敗一律 toast（`useUiStore.getState().showToast`），不寫 `error` 欄位釘紅字橫幅
 * （`nodeStore.ts` 的教訓）；`error` 只給載入失敗用。
 *
 * 狀態形狀與動作名在 Stage 0 定稿（契約 §2.5 第 3 點：之後只加不改）。甲席 §2.1 之後另加的：
 * `freshNoteId`（剛捕捉進收件匣那一則，受付章 fresh 用）、`notesHasMore`＋`loadMoreNotes`（列表分頁）。
 *
 * 車次②（契約 §3.6；Stage 0 定稿、只加不改）：`section` 加 "diary"、日記／足跡／月份記號三組狀態與動作、
 * 捕捉框的日記票根真的落庫、別線登記的捕捉目的地（`captureStubList`／`captureTargetOf`，D-筆-36）。
 *
 * 建車票一律經既有 `nodeRepo.create`／`nodeStore` 的動作（D-筆-18）；變待辦不是單一交易（契約 0-9）：
 * 中途失敗＝已建的票留著、筆記不刪、toast 說明＋復原鈕刪掉已建的。
 */
import { create } from "zustand";
import { nodeRepo } from "../data";
import { uuid } from "../lib/db";
import { confirmAndDeleteNode } from "../ui/common/deleteNodeFlow";
import { noteRepo } from "../data/noteRepo";
import { tagRepo } from "../data/tagRepo";
import { bodyWithTag, normalizeName, parseTags, removeTagText } from "../domain/tags";
import { useNodeStore } from "./nodeStore";
import { useUiStore } from "./uiStore";
import { addDays, dayKeyOf, todayKey } from "../lib/date";
import { dayBlocksProvider } from "../ui/notes/footprintBlocks";
import type { CaptureSaveResult, CaptureTargetSpec, LineReloadContext } from "../lines/types";
import { lineCaptureTargets } from "../lines/runtime";
import { useTagStore } from "./tagStore";
import type { NodeRow } from "../domain";
import { anchorAround } from "../domain/nodeOrder";
import { isValidKey, keyForSlot } from "../domain/fracIndex";
import {
  CAPTURE_STUBS,
  captureToast,
  clampDay,
  compareDiaryStreamEntries,
  diaryToast,
  diaryTocBodyHead,
  diaryTocExcerpt,
  diaryWeekGridRange,
  isBuiltinStub,
  fmtMonthDay,
  monthDays,
  monthKey,
  noteTitle,
  type DiaryTocItem,
  type FootprintDay,
  lineCount,
  nextStub,
  needsPreview,
  parseRoutePrefix,
  previewDestination,
  resolveDestination,
  applyCapturePreset,
  exclusiveNodeFilter,
  splitTodoLines,
  type AttachTarget,
  type CaptureStub,
  type Destination,
  type NodeNotesSummary,
  type RouteLike,
  type RoutePrefix,
  type TodoLine,
} from "../domain/notes";
import {
  buildNoteTree,
  canSetNoteParent,
  collectNoteSubtreeIds,
  computeNoteMovePatch,
  noteBreadcrumbs,
} from "../domain/notesTree";
import type { NoteListItem, NotePatch, NotesQuery } from "../data/noteRepository";
import {
  matchingEntityIdsByTags,
  normalizeTagFilterKeys,
  sortNoteItems,
  type NoteSort,
} from "../domain/notesFilter";
import { isMobileShell } from "../lib/shell";

export type InboxRef = { kind: "note"; id: string } | { kind: "ticket"; id: string };

export interface CaptureState {
  text: string;
  /** 內建票根或別線登記的捕捉目的地 id（車次② D-筆-36；清單見 `captureStubList(shell)`） */
  stub: CaptureStub;
  /** 主人按 × 或在開頭 Backspace 取消過的前綴字串（＝parseRoutePrefix().matched）；文字一變就重新判 */
  dismissedPrefix: string | null;
  /** Esc 二段確認：有內容時第一次 Esc 只亮提示 */
  confirmEsc: boolean;
}

export interface PreviewState {
  source: "capture" | "note";
  /** source==="note" 時＝要 soft delete 的筆記 */
  noteId: string | null;
  /** 去掉路線前綴後的內文 */
  text: string;
  /** splitTodoLines(text)；single 時只有一筆 */
  lines: TodoLine[];
  /** lineCount(text) <= 1 ⇒ 不顯示清單、只顯示欄位列 */
  single: boolean;
  /** 「掛到哪」（D-筆-26 合成一欄） */
  attach: AttachTarget;
  /** 預設 todayKey(dayStartHour)；null＝清除（沒路線也沒節點＝留在收件匣） */
  scheduledOn: string | null;
}

/** 捕捉框的預掛節點（階段④ 0-2 甲：側板「＋ 在這裡記一則」）；落點列顯示「→ 筆記 · 路線 › 節點」 */
export interface CapturePreset {
  /** 筆記存檔時的 node_id（路線／支線／列車／車廂） */
  nodeId: string;
  /** 該節點所屬路線（節點本身是路線＝它自己）；路線已不在＝null */
  routeId: string | null;
  /** 落點列用的字，例「私鐵手帳 › 第三列車」 */
  label: string;
}

/** 旅客筆記的子畫面（車次②加 "diary"；車次③加 "tags"） */
export type NotesSection = "inbox" | "notes" | "diary" | "tags";
/** 收件匣的種類篩選（丁 D-主-237：書封頁務件「篩選・種類」、手機收件匣頂端一列）；不存設定，換頁回來照舊 */
export type InboxKind = "all" | "note" | "ticket";

export interface NotesStore {
  /* ── 子畫面與列表 ── */
  section: NotesSection;
  inboxNotes: NoteListItem[];
  inboxTickets: NodeRow[];
  inboxSelected: InboxRef | null;
  /** 收件匣只看哪一種（丁 D-主-237） */
  inboxKind: InboxKind;
  /** v1.32 2B-2：收件匣排序（"created"＝建立時間｜"updated"＝最近修改） */
  inboxSort: NoteSort;
  /** v1.32 2B-2：收件匣 #荷札 組合篩選 keys（AND 交集，父含子） */
  inboxTagKeys: string[];
  notes: NoteListItem[];
  /** { routeId?: string|"none"; query?: string } */
  notesQuery: NotesQuery;
  /** v1.32 2B-2：筆記列表排序（"created"＝建立時間｜"updated"＝最近修改） */
  notesSort: NoteSort;
  /** v1.32 2B-2：筆記列表 #荷札 組合篩選 keys（AND 交集，父含子） */
  notesTagKeys: string[];
  /** v1.42 3A：子頁面樹收合狀態（key＝已收合的母筆記 id） */
  collapsedNoteIds: Record<string, boolean>;
  selectedNoteId: string | null;
  /** 寫與讀分兩態（D-筆-24）：true＝內文是打字框 */
  editing: boolean;
  /** 「新筆記」按下、還沒寫字：不落庫（空筆記不建）；第一次非空存檔才 create */
  draftNew: boolean;
  loading: boolean;
  error: string | null;
  /* ── 浮層狀態機（桌機與手機共用） ── */
  capture: CaptureState | null;
  preview: PreviewState | null;
  /** 剛從捕捉框存進收件匣的那一則（受付章 `fresh`／toast 旁小章用）；下一次捕捉或 reload(wiped) 換掉 */
  freshNoteId: string | null;
  /** 筆記列表還有下一頁（上一次載入剛好滿一頁） */
  notesHasMore: boolean;

  /* ── 階段④・筆記掛樹（契約 §3.3；Stage 0 定稿、只加不改） ── */
  /** 側板筆記區的快取：key＝節點 id；value＝{ items（≤5，直接掛的在前）, total（含底下的總數） }。`reloadLists`／`reload` 會清空，元件看到快取消失就重載 */
  nodeNotes: Record<string, NodeNotesSummary<NoteListItem>>;
  /** 筆記的家的總數（countNotes；書封「筆記 N」、手機「筆記 N」）；null＝還沒載。loadNotes／reloadLists／saveCapture 之後一併更新 */
  notesTotal: number | null;
  /** 手機：請 MobileNotes 開這一則的整頁（0-12）；MobileNotes 接手後清回 null */
  mobileOpenNoteId: string | null;
  /** 捕捉框的預掛節點（0-2 甲）；`openCapture` 第二參數帶進來，存檔時 nodeId＝它；框關掉後不再有意義（下一次 openCapture 會覆寫） */
  capturePreset: CapturePreset | null;

  /* ── 車次②・日記（v1.49 升級連續時間流手札；契約 §3.6 ＋ D-1.47-6） ── */
  /** 目前聚焦／頁首顯示的日；初值＝建立當下的 todayKey(dayStartHour)，第一次進日記子畫面時以當下設定重算 */
  diaryDay: string;
  /** 目前已載入時間流的所有日記篇目（entry_date DESC, noted_at ASC, created_at ASC） */
  diaryEntries: NoteListItem[];
  /** 時間流是否還有更早的有日記日子可續載 */
  diaryHasMore: boolean;
  /** 時間流底端續載中 */
  diaryLoadingMore: boolean;
  /** 目前開啟草稿歸屬的日期（預設 today） */
  diaryDraftDay: string;
  /** 目前時間流已展開涵蓋的最早日期（重載時以 throughDay 保住已捲開的深度不縮回第一頁） */
  diaryStreamOldestDay: string | null;
  /** 明確選日／跳轉計數器（每次遞增驅動 UI 平滑捲動定位與 1.4s 溫和高亮） */
  diaryJumpTick: number;
  /** 鍵盤 ↑↓／Enter／Delete 的目標篇 */
  diarySelectedId: string | null;
  /** 讀寫兩態：正在打字的那一篇（D-筆-24）；null＝全部閱讀態 */
  diaryEditingId: string | null;
  /** 「寫日記／補記／再記一篇」草稿開著（內容在 UI 本地，不落庫；空的離開＝丟棄） */
  diaryDraftOpen: boolean;
  /** 頁內搜尋字；空＝時間流視圖 */
  diaryQuery: string;
  /** searchDiary 結果（diaryQuery 非空時） */
  diaryHits: NoteListItem[];
  diaryLoading: boolean;
  /* ── 車次②・當天足跡 ── */
  /** 足跡欄的日；setDiaryDay 時跟著設；可獨立翻 */
  fpDay: string;
  /** listFootprints(fpDay)＋時間塊插槽；null＝還沒載 */
  footprint: FootprintDay | null;
  /* ── 車次②・月份記號（頁務件月曆／手機月份條） ── */
  /** YYYY-MM；初值＝diaryDay 的月 */
  marksMonth: string;
  /** listDiaryMarks(月首, 月底)：{ [day]: 篇數 } */
  diaryMarks: Record<string, number>;
  /** listFootprintDays(月首, 月底, h) */
  footprintDays: string[];
  /* ── 車次③・近 12 週方格（D-筆-45；契約 §5.7） ＋ v1.49（3A-6）書封手札目次與舊月份區間記號 ── */
  /** listDiaryMarks(本週末日往前 83 天, 本週末日)：{ [day]: 篇數 }（週首照 uiStore.weekStart） */
  weekMarks: Record<string, number>;
  /** 非近期 12 週歷史視窗的二元記號快取（key＝`${from}..${to}`；日記寫入／重載時自動失效重查） */
  weekRangeMarks: Record<string, Record<string, number>>;
  /** 全庫存活日記輕量目次（entry_date DESC, noted_at ASC, created_at ASC） */
  diaryToc: DiaryTocItem[];

  /* ── 載入 ── */
  setSection(s: NotesSection): void;
  /** 收件匣的種類篩選；選中的那一則被篩掉就放掉選取 */
  setInboxKind(k: InboxKind): void;
  /** v1.32 2B-2：收件匣排序切換與 #荷札 組合篩選 */
  setInboxSort(sort: NoteSort): void;
  toggleInboxTagKey(key: string): void;
  setInboxTagKeys(keys: readonly string[]): void;
  clearInboxFilters(): void;
  /** Promise.all([noteRepo.listInbox(), noteRepo.listInboxTickets()]) */
  loadInbox(): Promise<void>;
  /** noteRepo.listNotes(notesQuery) */
  loadNotes(): Promise<void>;
  /**
   * 設完立刻 loadNotes（搜尋由 UI 去抖 150ms 再叫）。
   * 階段④ P5：`routeId` 與 `underNode` 互斥——兩個同時有值時，與目前篩選不同的那個（剛設的）勝出、另一個清掉
   */
  setNotesQuery(q: NotesQuery): Promise<void>;
  /** v1.32 2B-2：筆記列表排序切換與 #荷札 組合篩選（設完立即重載，分頁與列表完全一致） */
  setNotesSort(sort: NoteSort): Promise<void>;
  toggleNotesTagKey(key: string): Promise<void>;
  setNotesTagKeys(keys: readonly string[]): Promise<void>;
  /** 清除路線／支線節點篩選與 #荷札 組合篩選（保留搜尋字） */
  clearNotesFilters(): Promise<void>;
  /** 捲到底：同一個 notesQuery 再載下一頁（offset＝目前筆數），接在尾端 */
  loadMoreNotes(): Promise<void>;
  /** mount 檔的 reload 指到這裡（契約 §3.7） */
  reload(ctx: LineReloadContext): Promise<void>;
  /**
   * 載某節點（含子孫）的筆記，寫入 `nodeNotes[nodeId]`（items ≤ 5、直接掛的在前；total＝含底下的總數）。
   * `descendantIds` 由呼叫端給（`domain/notes.descendantIds`）；失敗＝console.warn、快取不寫（元件顯示空）
   */
  loadNodeNotes(nodeId: string, descendantIds: readonly string[]): Promise<void>;
  /** 手機：請 MobileNotes 開這一則的整頁（0-12）；`mobileOpenNoteId` 設成 id，MobileNotes 的 effect 接手後清回 null */
  requestMobileOpenNote(id: string): void;

  /* ── 收件匣 ── */
  selectInbox(ref: InboxRef | null): void;
  /** update {inbox:false} → loadInbox → toast 7（undo: update {inbox:true}） */
  keepNote(id: string): Promise<void>;
  /** softDelete → loadInbox/loadNotes → toast 8／13（undo: restore） */
  deleteNote(id: string): Promise<void>;
  /** preview={source:"note", attach 預設＝筆記所掛的路線（route_id）…} */
  openPreviewFromNote(id: string): void;
  /** 車票：四個去處都轉呼叫 nodeStore，完成後 loadInbox */
  scheduleTicket(id: string, date: string): Promise<void>;
  attachTicket(id: string, parentId: string): Promise<void>;
  tagTicket(id: string, routeId: string): Promise<void>;
  /** 共用刪除流程（confirmAndDeleteNode）。`around`＝真的要刪的那一刻（桌機收件匣在這裡播離場動畫、交選取；按確認框取消就不會動） */
  deleteTicket(id: string, around?: (del: () => Promise<boolean>) => void): Promise<void>;
  /** 操作 9 跨頁對齊（D-FB-4）：收件匣多選批量整理（排乘車日、掛路線、掛／摘 #荷札、刪除附復原） */
  batchScheduleInbox(refs: readonly InboxRef[], date: string): Promise<void>;
  batchAttachInboxToTarget(refs: readonly InboxRef[], target: AttachTarget): Promise<void>;
  batchAttachInboxTag(refs: readonly InboxRef[], rawName: string): Promise<void>;
  batchDetachInboxTag(refs: readonly InboxRef[], key: string): Promise<void>;
  batchDeleteInbox(refs: readonly InboxRef[]): Promise<void>;

  /* ── 筆記頁 ── */
  /** 換選取：若上一則是 draftNew 且空 ⇒ 丟棄；editing=false；並自動展開目標祖先節點 */
  selectNote(id: string | null): void;
  /** draftNew=true, selectedNoteId=null, editing=true */
  startNewNote(): void;
  setEditing(on: boolean): void;
  /** 內文／標題自動存檔入口（UI 去抖 500ms＋blur／Esc 立即）：draftNew 且內容非空 ⇒ create 後 selectedNoteId=新 id */
  /** 回傳＝這一筆有沒有寫成功（失敗時已 toast；呼叫端用它記「有字沒存出去」，離開編輯時才不會被 store 的舊值蓋掉本地的字） */
  saveNote(patch: NotePatch): Promise<boolean>;
  /** v1.42 3B：新筆記草稿尚未落庫即貼相片時，立即以當前標題／內文建檔並回傳穩定 id */
  materializeDraftNote(initial?: { title?: string; body?: string; parentId?: string | null }): Promise<string | null>;
  /** update {noted_at} */
  setNoteDate(id: string, notedAt: string): Promise<void>;
  /** update {node_id}（null＝摘掉） */
  setNoteAttach(id: string, nodeId: string | null): Promise<void>;
  /** ＝openPreviewFromNote */
  openPreviewFromNotePage(id: string): void;
  /* ── v1.42 3A：筆記多層子頁面樹動作 ── */
  toggleNoteCollapsed(id: string): void;
  setNoteCollapsed(id: string, collapsed: boolean): void;
  expandNoteAncestors(id: string): void;
  /** 在指定母筆記底下新增子頁面（繼承母筆記 `node_id`，排入子頁末尾，切入編輯並回傳新 `id`） */
  createSubpage(parentId: string): Promise<string | null>;
  /** 搬移筆記層級或調整同層順序（`targetParentId=null` 為移回頂層；內建防自指／防環守門與復原 Toast） */
  moveNoteInTree(noteId: string, targetParentId: string | null, targetIndex?: number): Promise<boolean>;
  /** 整棵子頁面樹批次軟刪（收集 `[rootId, ...descendantIds]`，6 秒 Toast 一鍵整樹復原） */
  deleteNoteSubtree(rootId: string): Promise<void>;
  /** 僅刪單一母筆記並將直接子頁面升層至 `orig.parent_id ?? null`（附復原 Toast） */
  promoteChildrenAndDeleteNote(id: string): Promise<void>;

  /* ── 捕捉 ── */
  /**
   * 互斥規則見契約 §5.2；preview 開著時不開。
   * 階段④：第二參數＝預掛節點（0-2 甲）——帶了就票根預選「筆記」（沒指定 stub 時）、落點「→ 筆記 · 路線 › 節點」、存檔時 node_id＝它；
   * 沒帶＝清掉上一次的預掛
   */
  openCapture(stub?: CaptureStub, preset?: CapturePreset): void;
  closeCapture(): void;
  /** 文字變了就把 confirmEsc 清掉；若 parseRoutePrefix().matched !== dismissedPrefix ⇒ dismissedPrefix=null */
  setCaptureText(text: string): void;
  setCaptureStub(stub: CaptureStub): void;
  /** nextStub 在 captureStubList("desktop") 間輪（內建四枚＋別線登記的；車次② D-筆-36） */
  cycleStub(dir: 1 | -1): void;
  /** dismissedPrefix = parseRoutePrefix(text).matched */
  dismissRoute(): void;
  /** 有內容且 !confirmEsc ⇒ confirmEsc=true；否則 closeCapture */
  escapeCapture(): void;
  /**
   * 存檔分流（resolveDestination）。回 "empty"（沒內容）／"preview"（多行待辦 ⇒ 已開預覽）／"saved"／
   * "failed"（寫入失敗：已出失敗 toast、框留著；磨光① #65 後半——手機不重新聚焦，免得鍵盤彈回來蓋住 toast）
   */
  saveCapture(): Promise<"empty" | "preview" | "saved" | "failed">;

  /* ── 變待辦預覽 ── */
  setPreviewLine(i: number, checked: boolean): void;
  setPreviewAttach(t: AttachTarget): void;
  setPreviewDate(d: string | null): void;
  cancelPreview(): void;
  confirmPreview(): Promise<void>;

  /* ── 車次②・日記動作（v1.49 升級連續時間流手札） ── */
  /** 夾到 today；更新 diaryDay／fpDay／marksMonth、遞增 diaryJumpTick、載入 throughDay；若 openBackfillIfEmpty 且過去空日則自動展開補記草稿 */
  setDiaryDay(day: string, opts?: { openBackfillIfEmpty?: boolean }): Promise<void>;
  /** 安靜同步 diaryDay（與跨月時 marksMonth＋loadMarks），不關草稿、不退編輯、不觸發跳轉捲動 */
  focusDiaryDayQuiet(day: string): void;
  /** dir=1 且已在今天 ⇒ 不動 */
  stepDiaryDay(dir: 1 | -1): void;
  goDiaryToday(): void;
  loadDiary(opts?: { throughDay?: string }): Promise<void>;
  /** 以 beforeDay: oldestDay 續載下一批 20 個有日記的日子並去重接在尾端 */
  loadMoreDiary(): Promise<void>;
  selectDiaryEntry(id: string | null): void;
  setDiaryEditing(id: string | null): void;
  /** 設定 diaryDraftDay（預設目前 diaryDay）、diaryDay=diaryDraftDay、diaryDraftOpen=true、diaryEditingId=null */
  openDiaryDraft(forDay?: string): void;
  cancelDiaryDraft(): void;
  /** 草稿存檔：以 draft?.day ?? diaryDraftDay ?? diaryDay 落庫；非 silent 且空白＝關草稿回 null */
  saveDiaryDraft(draft?: {
    id?: string;
    title?: string;
    body?: string;
    day?: string;
    silent?: boolean;
  }): Promise<string | null>;
  /** 既有篇的自動存檔（UI 去抖 500ms＋blur／Esc 立即）；只改 title／body，就地合併不整份重載 */
  /** 回傳＝有沒有寫成功（同 saveNote） */
  saveDiaryEntry(id: string, patch: Pick<NotePatch, "title" | "body">): Promise<boolean>;
  /** 改歸屬日（0-5，只改 entry_date）→ toast 21（復原＝改回來） */
  setDiaryEntryDate(id: string, day: string): Promise<void>;
  /** softDelete → toast 20（復原＝restore） */
  deleteDiaryEntry(id: string): Promise<void>;
  /** 設完就 searchDiary（UI 去抖 150ms 再叫）；空字串 ⇒ diaryHits=[] */
  setDiaryQuery(q: string): Promise<void>;
  /** 搜尋結果點一則：確保載入 throughDay: day、選中那篇並遞增 diaryJumpTick 捲動定位；diaryQuery 保留（Esc 才清） */
  openDiaryHit(id: string, day: string): Promise<void>;
  /** 收件匣／筆記頁「記成日記」（0-10 就地改 kind；歸屬日＝dayKeyOf(noted_at, h)）→ toast 18（復原＝反向 patch） */
  noteToDiary(id: string): Promise<void>;
  /** 外部入口：setSection("diary")；帶 entryId 時對齊 openDiaryHit 鎖定該篇不誤開補記草稿，否則 setDiaryDay(day, { openBackfillIfEmpty: clamped < today }) */
  openDiaryAt(day: string, entryId?: string): Promise<void>;
  /* ── 車次②・足跡動作 ── */
  /** 夾到 today；loadFootprint */
  setFpDay(day: string): void;
  /** dir=1 且已在今天 ⇒ 不動 */
  stepFpDay(dir: 1 | -1): void;
  /** fpDay = diaryDay */
  fpBackToDiaryDay(): void;
  /** listFootprints(fpDay, h)；blocks＝footprintBlocks 插槽（時刻表的時間塊；讀失敗＝null，不擋足跡） */
  loadFootprint(): Promise<void>;
  /* ── 車次②・記號 ── */
  /** 不可晚於今天的月；loadMarks */
  setMarksMonth(month: string): Promise<void>;
  /** listDiaryMarks＋listFootprintDays（marksMonth 的月首～月底） */
  loadMarks(): Promise<void>;
  /* ── 車次③ ＋ v1.49（3A-6） ── */
  /** 近 12 週方格的資料（契約 §5.7）；日記寫入後、進日記子畫面、同步重載時都會叫 */
  loadWeekMarks(): Promise<void>;
  /** 載入任意 12 週視窗 `[from, to]` 的日記記號並寫入 `weekRangeMarks` 快取 */
  loadWeekRangeMarks(from: string, to: string): Promise<Record<string, number>>;
  /** 載入全庫輕量手札目次（`diaryToc`） */
  loadDiaryToc(): Promise<void>;
  /** 日期挑選器自畫月格的記號（0-6 甲、D-筆-46 修訂）：month（YYYY-MM）裡有日記的日子，升冪；失敗＝[]。不動 store 狀態 */
  diaryDaysOf(month: string): Promise<string[]>;
}

/* ───────── 純輔助（UI 也可用：捕捉框的路線票根與落點要即時顯示） ───────── */

/**
 * 捕捉框該畫的票根列（車次② D-筆-36）：內建（`CAPTURE_STUBS`）＋該殼通車的線登記的捕捉目的地 id。
 * 桌機 CaptureOverlay 傳 "desktop"、手機 MobileCaptureSheet 傳 "mobile"；Tab 輪替（`cycleStub`）用桌機這份。
 */
export function captureStubList(shell: "desktop" | "mobile"): CaptureStub[] {
  return [...CAPTURE_STUBS, ...lineCaptureTargets(shell).map((t) => t.id)];
}

/** 登記的票根 id → 它的 spec（內建票根或該線已不通車＝null）。兩殼都找：票根是哪一殼選的，store 不必知道 */
export function captureTargetOf(stub: CaptureStub): CaptureTargetSpec | null {
  if (isBuiltinStub(stub)) return null;
  return [...lineCaptureTargets("desktop"), ...lineCaptureTargets("mobile")].find((t) => t.id === stub) ?? null;
}

/** 捕捉框目前認到的路線前綴；主人取消過的（dismissedPrefix）不算 */
export function captureRouteOf(c: CaptureState, routes: readonly RouteLike[]): RoutePrefix | null {
  const p = parseRoutePrefix(c.text, routes);
  if (!p || p.matched === c.dismissedPrefix) return null;
  return p;
}

/* ───────── 內部輔助 ───────── */

/** 筆記列表搜尋模式一頁幾則（契約 §5.1：預設 200，捲到底再載下一頁） */
const NOTES_PAGE = 200;
/** v1.42 3A：樹模式（無搜尋字詞）載入上限拉高至 2000，避免母子筆記被 SQL 分頁拆散 */
export const NOTES_TREE_LIMIT = 2000;
const COLLAPSED_NOTES_KEY = "ns_notes_collapsed_v1";

function readCollapsedNoteIds(): Record<string, boolean> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(COLLAPSED_NOTES_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v === true && k) out[k] = true;
    }
    return out;
  } catch {
    return {};
  }
}

function writeCollapsedNoteIds(map: Record<string, boolean>): void {
  if (typeof localStorage === "undefined") return;
  try {
    const keys = Object.keys(map).filter((k) => map[k]);
    if (!keys.length) localStorage.removeItem(COLLAPSED_NOTES_KEY);
    else localStorage.setItem(COLLAPSED_NOTES_KEY, JSON.stringify(map));
  } catch {
    /* localStorage 不可用時退回記憶體狀態 */
  }
}

// 車庫與回顧 D-主-206 #14：路線前綴與掛路線只認還在跑的路線
const routesNow = (): readonly NodeRow[] => useNodeStore.getState().liveRoutes;
const todayNow = (): string => todayKey(useUiStore.getState().dayStartHour);
const routeName = (id: string | null | undefined): string =>
  (id && routesNow().find((r) => r.id === id)?.name) || "";

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e ?? "");
}

/** toast（契約 §5.8）：有復原動作就帶「復原」鈕 */
function toast(text: string, undo?: () => Promise<void>): void {
  useUiStore.getState().showToast(
    undo ? { message: text, actionLabel: "復原", onAction: () => void undo() } : { message: text },
  );
}

/** toast 15：任何寫入失敗（錯誤訊息有內容就吐它） */
function failToast(e: unknown): void {
  console.warn("notesStore 寫入失敗", e);
  toast(message(e).trim() || "存檔失敗——請再試一次");
}

/** 復原動作本身失敗也只 toast，不讓 Promise 漏成 unhandled rejection */
function safeUndo(fn: () => Promise<void>): () => Promise<void> {
  return async () => {
    try {
      await fn();
    } catch (e) {
      failToast(e);
    }
  };
}

/** 新筆記草稿的第一次 create 正在飛：之後的 saveNote 等它落地再 update，不重複建 */
let draftCreating: Promise<string> | null = null;
/** confirmPreview 不可重入（Ctrl+Enter 連按） */
let confirming = false;
/** saveDiaryDraft 不可重入（Ctrl+Enter 連按會建兩篇） */
let draftSaving = false;
/** 進過日記子畫面沒有（沒進過就不在同步重載時白查日記與足跡） */
let diaryTouched = false;
/** 手機版切分頁卸載後暫存於模組層的未存草稿 flush 鉤子（跨頁跳回其他日期前自動落庫防掉字） */
let stashedDiaryDraftFlush: (() => Promise<void>) | null = null;
export function registerStashedDiaryDraftFlush(fn: (() => Promise<void>) | null): void {
  stashedDiaryDraftFlush = fn;
}
/** 日記時間流載入世代與最新飛行中 Promise：並發重載時確保呼叫端等到最新狀態落地 */
let diaryLoadGen = 0;
let latestDiaryLoad: Promise<void> = Promise.resolve();
/** 手札目次與歷史 12 週視窗記號快取世代 */
let diaryTocGen = 0;
let weekRangeMarksGen = 0;
/** 側板筆記區快取的世代：快取被清（reloadLists／存檔／wiped）就加一；飛行中的 loadNodeNotes 回來發現世代變了就丟掉結果，免得舊資料回寫 */
let nodeNotesGen = 0;

const dayStartNow = (): number => useUiStore.getState().dayStartHour;

/** YYYY-MM → [月首, 月底] */
function monthRange(month: string): [string, string] {
  const days = monthDays(month);
  return [days[0], days[days.length - 1]];
}

export const useNotesStore = create<NotesStore>((set, get) => {
  /**
   * 收件匣車票的去處共用：動作 → 重載收件匣 → 判成敗。
   * nodeStore 的 reschedule 吞錯只寫 error，所以「票還在收件匣」也算沒成功。回 true＝成功。
   */
  async function ticketAction(
    id: string,
    run: () => Promise<{ ok: boolean; reason?: string } | void>,
  ): Promise<boolean> {
    let reason: string | undefined;
    try {
      const r = await run();
      if (r && !r.ok) reason = r.reason ?? "";
    } catch (e) {
      reason = message(e);
    }
    await get().loadInbox();
    if (reason === undefined && get().inboxTickets.some((t) => t.id === id)) {
      reason = useNodeStore.getState().error ?? "";
    }
    if (reason !== undefined) {
      failToast(new Error(reason));
      return false;
    }
    return true;
  }

  /** 清空側板筆記區快取並換世代（見 `nodeNotesGen`） */
  function clearNodeNotes(): void {
    nodeNotesGen++;
    set({ nodeNotes: {} });
  }

  /** 筆記的家的總數（書封／手機的「筆記 N」）；失敗＝留著舊值 */
  async function refreshNotesTotal(): Promise<void> {
    try {
      set({ notesTotal: await noteRepo.countNotes() });
    } catch (e) {
      console.warn("notesStore.countNotes 失敗", e);
    }
  }

  async function reloadLists(): Promise<void> {
    await Promise.all([get().loadInbox(), get().loadNotes()]);
    // 階段④：側板筆記區的快取跟著失效（本機刪筆記／改掛不會通知側板）；元件看到快取消失就重載
    clearNodeNotes();
  }

  function clearWeekRangeMarks(): void {
    weekRangeMarksGen++;
    if (Object.keys(get().weekRangeMarks).length > 0) {
      set({ weekRangeMarks: {} });
    }
  }

  /** 日記寫入後的重載：當天清單（含目次）＋月份記號＋近 12 週記號＋（有搜尋字時）搜尋結果 */
  async function reloadDiary(): Promise<void> {
    clearWeekRangeMarks();
    const q = get().diaryQuery;
    await Promise.all([
      get().loadDiary(),
      get().loadMarks(),
      get().loadWeekMarks(),
      q.trim() ? get().setDiaryQuery(q) : Promise.resolve(),
    ]);
    // 階段④ 0-14：日記寫入（含同步拉到）後，桌機日曆格內的日記記號請它重查一次（`calendarMarksTick`）
    useUiStore.getState().bumpCalendarMarks();
  }

  /**
   * 寫入／撤回一篇日記之後：月份記號與手札目次一律重載（側欄「日記 N」與書封目次要跟著變，契約 §3.6、§5.1）；
   * 進過日記子畫面才連當天清單與搜尋結果一起重載。沒進過日記時 marksMonth 先對齊今天的月。
   */
  async function refreshAfterDiaryWrite(): Promise<void> {
    if (diaryTouched) {
      await reloadDiary();
      return;
    }
    clearWeekRangeMarks();
    set({ marksMonth: monthKey(todayNow()) });
    await Promise.all([get().loadMarks(), get().loadWeekMarks(), get().loadDiaryToc()]);
    // 階段④ 0-14：桌機日曆格內的日記記號只在換月才重查 ⇒ 日記寫完請它重查一次
    useUiStore.getState().bumpCalendarMarks();
  }

  /**
   * 別線登記的票根存檔（D-筆-36）：找不到 spec（該線已不通車）或內容空白 ⇒ "empty"、框留著；
   * `save` throw ⇒ 框留著＋失敗 toast、回 "failed"；回 null ⇒ 當空內容；成功 ⇒ 關框＋spec 給的 toast（有 undo 就帶復原）。
   */
  async function saveToTarget(c: CaptureState, p: RoutePrefix | null): Promise<"empty" | "saved" | "failed"> {
    const spec = captureTargetOf(c.stub);
    if (!spec) return "empty";
    const text = c.text.replace(/\s+$/, "");
    const useRoute = spec.acceptsRoute && p !== null;
    const body = (useRoute ? p.body : text).replace(/\s+$/, "");
    if (!body.trim()) return "empty";
    let res: CaptureSaveResult | null;
    try {
      res = await spec.save({ text, body, routeId: useRoute ? p.route.id : null, dayKey: todayNow() });
    } catch (e) {
      failToast(e);
      return "failed";
    }
    if (!res) return "empty";
    set({ capture: null, capturePreset: null });
    toast(res.toast, res.undo ? safeUndo(res.undo) : undefined);
    return "saved";
  }

  async function resolveNotesFilterIds(tagKeys: readonly string[]): Promise<string[] | undefined> {
    const norm = normalizeTagFilterKeys(tagKeys);
    if (norm.length === 0) return undefined;
    if (!useTagStore.getState().index) {
      await useTagStore.getState().loadIndex();
    }
    const ents = useTagStore.getState().index?.ents ?? [];
    return [...matchingEntityIdsByTags(ents, ["note"], norm, { excludeKinds: ["diary"] })];
  }

  const day0 = todayNow();
  const savedNav = useUiStore.getState().readLastNav?.() ?? {};
  const initSection: NotesSection =
    savedNav.notesSection === "inbox" ||
    savedNav.notesSection === "notes" ||
    savedNav.notesSection === "diary" ||
    savedNav.notesSection === "tags"
      ? savedNav.notesSection
      : "inbox";

  return {
    section: initSection,
    diaryDay: day0,
    diaryEntries: [],
    diaryHasMore: false,
    diaryLoadingMore: false,
    diaryDraftDay: day0,
    diaryStreamOldestDay: null,
    diaryJumpTick: 0,
    diarySelectedId: null,
    diaryEditingId: null,
    diaryDraftOpen: false,
    diaryQuery: "",
    diaryHits: [],
    diaryLoading: false,
    fpDay: day0,
    footprint: null,
    marksMonth: monthKey(day0),
    diaryMarks: {},
    footprintDays: [],
    weekMarks: {},
    weekRangeMarks: {},
    diaryToc: [],
    inboxNotes: [],
    inboxTickets: [],
    inboxKind: "all",
    inboxSort: "created",
    inboxTagKeys: [],
    inboxSelected: null,
    notes: [],
    notesQuery: {},
    notesSort: "created",
    notesTagKeys: [],
    collapsedNoteIds: readCollapsedNoteIds(),
    selectedNoteId: savedNav.selectedNoteId ?? null,
    editing: false,
    draftNew: false,
    loading: false,
    error: null,
    capture: null,
    preview: null,
    freshNoteId: null,
    notesHasMore: false,
    nodeNotes: {},
    notesTotal: null,
    mobileOpenNoteId: null,
    capturePreset: null,

    /* ── 載入 ── */
    setInboxKind(k) {
      const sel = get().inboxSelected;
      set({ inboxKind: k, ...(sel && k !== "all" && sel.kind !== k ? { inboxSelected: null } : {}) });
    },
    setInboxSort(sort) {
      set({ inboxSort: sort });
    },
    toggleInboxTagKey(key) {
      const norm = normalizeTagFilterKeys([key])[0];
      if (!norm) return;
      const cur = get().inboxTagKeys;
      const next = cur.includes(norm) ? cur.filter((x) => x !== norm) : [...cur, norm];
      set({ inboxTagKeys: next });
    },
    setInboxTagKeys(keys) {
      set({ inboxTagKeys: normalizeTagFilterKeys(keys) });
    },
    clearInboxFilters() {
      set({ inboxKind: "all", inboxTagKeys: [] });
    },
    setSection(s) {
      set({ section: s });
      useUiStore.getState().writeLastNav?.({ notesSection: s });
      // 第一次進日記：以「當下」的日界線設定重算今天再載（store 建立時 loadSettings 可能還沒回來）
      if (s === "diary" && !diaryTouched) {
        diaryTouched = true;
        get().goDiaryToday();
        void get().loadMarks();
      }
      if (s === "diary") {
        void get().loadWeekMarks();
        void get().loadDiaryToc();
      }
      // 車次③：主人自己切子畫面＝「回到剛才」失效（0-16）；第一次進荷札載 index（補掛由頁根 effect 的 ensureBackfill 做）
      const tags = useTagStore.getState();
      if (s !== "tags" && tags.back) useTagStore.setState({ back: null });
      // 每次進荷札都重載（不只第一次）：本機刪車票／筆記不會通知 tagStore，數量要在進頁時對上（真機代驗 10-15）
      if (s === "tags") void tags.loadIndex();
    },
    async loadInbox() {
      set({ loading: true });
      try {
        const [inboxNotes, inboxTickets] = await Promise.all([noteRepo.listInbox(), noteRepo.listInboxTickets()]);
        const sel = get().inboxSelected;
        // 選中的那一則已離開收件匣（被整理走／別台改掉）⇒ 清掉選取，免得鍵盤動作落在不存在的列上
        const stillThere =
          !sel ||
          (sel.kind === "note" ? inboxNotes.some((n) => n.id === sel.id) : inboxTickets.some((t) => t.id === sel.id));
        set({ inboxNotes, inboxTickets, loading: false, error: null, ...(stillThere ? {} : { inboxSelected: null }) });
        // 收官磨光 A3：收件匣的票號讀全站票號表（同側板／大綱／今日列一把尺）；路線樹沒開過時表是空的，順手載一次
        if (inboxTickets.length) void useNodeStore.getState().refreshSerials();
      } catch (e) {
        console.warn("notesStore.loadInbox 失敗", e);
        set({ loading: false, error: message(e) });
      }
    },
    async loadNotes() {
      const q = get().notesQuery;
      const sort = get().notesSort;
      const tagKeys = get().notesTagKeys;
      const defaultLimit = (q.query ?? "").trim() ? NOTES_PAGE : NOTES_TREE_LIMIT;
      const limit = q.limit ?? defaultLimit;
      set({ loading: true });
      try {
        const noteIds = await resolveNotesFilterIds(tagKeys);
        const notes = await noteRepo.listNotes({ ...q, sort, noteIds, limit, offset: 0 });
        if (get().notesQuery !== q || get().notesSort !== sort || get().notesTagKeys !== tagKeys) return; // 途中換了篩選／搜尋／排序：以後到的那一趟為準
        const curSel = get().selectedNoteId ?? useUiStore.getState().readLastNav?.().selectedNoteId ?? null;
        const firstVisible = buildNoteTree(notes, sort).roots[0]?.id ?? notes[0]?.id ?? null;
        const nextSel = get().draftNew
          ? null
          : curSel && notes.some((n) => n.id === curSel)
            ? curSel
            : firstVisible;
        if (nextSel !== get().selectedNoteId) {
          useUiStore.getState().writeLastNav?.({ selectedNoteId: nextSel });
        }
        set({ notes, selectedNoteId: nextSel, notesHasMore: notes.length >= limit, loading: false, error: null });
      } catch (e) {
        console.warn("notesStore.loadNotes 失敗", e);
        set({ loading: false, error: message(e) });
        return;
      }
      await refreshNotesTotal();
    },
    async setNotesQuery(q) {
      // P5：routeId 與 underNode 互斥——兩個都有時，與目前篩選不同的（剛設的）勝出
      q = exclusiveNodeFilter(get().notesQuery, q);
      set({ notesQuery: q });
      await get().loadNotes();
    },
    async setNotesSort(sort) {
      if (get().notesSort === sort) return;
      set({ notesSort: sort });
      await get().loadNotes();
    },
    async toggleNotesTagKey(key) {
      const norm = normalizeTagFilterKeys([key])[0];
      if (!norm) return;
      const cur = get().notesTagKeys;
      const next = cur.includes(norm) ? cur.filter((x) => x !== norm) : [...cur, norm];
      set({ notesTagKeys: next });
      await get().loadNotes();
    },
    async setNotesTagKeys(keys) {
      set({ notesTagKeys: normalizeTagFilterKeys(keys) });
      await get().loadNotes();
    },
    async clearNotesFilters() {
      const q = get().notesQuery;
      set({
        notesTagKeys: [],
        notesQuery: { ...q, routeId: undefined, underNode: undefined },
      });
      await get().loadNotes();
    },
    async loadMoreNotes() {
      const { notesQuery: q, notesSort: sort, notesTagKeys: tagKeys, notes, notesHasMore } = get();
      if (!notesHasMore) return;
      const defaultLimit = (q.query ?? "").trim() ? NOTES_PAGE : NOTES_TREE_LIMIT;
      const limit = q.limit ?? defaultLimit;
      try {
        const noteIds = await resolveNotesFilterIds(tagKeys);
        const more = await noteRepo.listNotes({ ...q, sort, noteIds, limit, offset: notes.length });
        if (get().notesQuery !== q || get().notesSort !== sort || get().notesTagKeys !== tagKeys) return; // 載的途中換了篩選／搜尋／排序：丟掉這一頁
        const cur = get().notes;
        const seen = new Set(cur.map((n) => n.id));
        set({ notes: [...cur, ...more.filter((n) => !seen.has(n.id))], notesHasMore: more.length >= limit });
      } catch (e) {
        console.warn("notesStore.loadMoreNotes 失敗", e);
        set({ error: message(e) });
      }
    },
    async reload(ctx) {
      const has = (t: string) => ctx.wiped || ctx.changed.includes(t);
      if (ctx.wiped) {
        const today = todayNow();
        nodeNotesGen++;
        diaryLoadGen++;
        diaryTocGen++;
        weekRangeMarksGen++;
        set({
          inboxKind: "all",
          inboxSort: "created",
          inboxTagKeys: [],
          inboxSelected: null,
          notesSort: "created",
          notesTagKeys: [],
          collapsedNoteIds: {},
          selectedNoteId: null,
          editing: false,
          draftNew: false,
          capture: null,
          preview: null,
          freshNoteId: null,
          nodeNotes: {},
          notesTotal: null,
          mobileOpenNoteId: null,
          capturePreset: null,
          diaryEntries: [],
          diaryHasMore: false,
          diaryLoadingMore: false,
          diaryDraftDay: today,
          diaryStreamOldestDay: null,
          diaryJumpTick: 0,
          diarySelectedId: null,
          diaryEditingId: null,
          diaryDraftOpen: false,
          diaryQuery: "",
          diaryHits: [],
          diaryDay: today,
          fpDay: today,
          marksMonth: monthKey(today),
          weekMarks: {},
          weekRangeMarks: {},
          diaryToc: [],
        });
      }
      // 車次③（契約 §3.6）：先更新荷札 index，確保後面 notesTagKeys 篩選讀到最新荷札連結
      await useTagStore.getState().reload(ctx);
      // 車票區與 JOIN 都依賴 nodes；足跡另看 work_logs／occurrences（車次② §3.6）與時間塊
      const lists = has("notes") || has("nodes") || (get().notesTagKeys.length > 0 && (has("tags") || has("tag_links")));
      const diary = diaryTouched && has("notes");
      const fp =
        diaryTouched &&
        (has("nodes") || has("work_logs") || has("occurrences") || has("time_blocks") || has("time_categories")); // 日記足跡班 D-筆-72：時間塊
      if (lists || diary || fp) {
        try {
          await Promise.all([
            lists ? reloadLists() : Promise.resolve(),
            diary ? reloadDiary() : Promise.resolve(),
            fp ? get().loadFootprint() : Promise.resolve(),
            fp && !diary ? get().loadMarks() : Promise.resolve(),
          ]);
        } catch (e) {
          console.warn("notesStore.reload 失敗", e);
        }
      }
      // 階段④ 0-14：同步拉到別台的筆記／日記 ⇒ 日曆格內的日記記號請它重查一次（`calendarMarksTick`）
      if (has("notes") && !diary) {
        clearWeekRangeMarks();
        if (get().section === "diary" || get().diaryToc.length > 0) {
          void get().loadDiaryToc();
        }
        useUiStore.getState().bumpCalendarMarks();
      }
    },

    async loadNodeNotes(nodeId, descendantIds) {
      const ids = [nodeId, ...descendantIds.filter((x) => x !== nodeId)];
      const gen = nodeNotesGen;
      try {
        const [items, total] = await Promise.all([noteRepo.listByNodes(ids, nodeId, 5), noteRepo.countByNodes(ids)]);
        if (gen !== nodeNotesGen) return; // 查的途中快取被清（有人寫了筆記）：丟掉這趟，元件看到快取消失會重載
        set({ nodeNotes: { ...get().nodeNotes, [nodeId]: { items, total } } });
      } catch (e) {
        console.warn("notesStore.loadNodeNotes 失敗", e);
      }
    },
    requestMobileOpenNote(id) {
      get().expandNoteAncestors(id);
      set({ mobileOpenNoteId: id });
    },

    /* ── 收件匣 ── */
    selectInbox: (ref) => set({ inboxSelected: ref }),
    async keepNote(id) {
      try {
        await noteRepo.update(id, { inbox: 0 });
      } catch (e) {
        failToast(e);
        return;
      }
      await reloadLists();
      toast(
        "已存成筆記",
        safeUndo(async () => {
          await noteRepo.update(id, { inbox: 1 });
          await reloadLists();
        }),
      );
    },
    async deleteNote(id) {
      // 收據要名字：先記下來（刪完清單就沒這一則了）；沒標題的筆記不拿內文頂替，一句「這一筆」就好
      const cached = get().notes.find((n) => n.id === id) ?? get().inboxNotes.find((n) => n.id === id);
      let kidSnapshots: { id: string; parent_id: string | null; sort_key: string | null }[] = [];
      let title = cached?.title?.trim();
      try {
        const target = cached ?? (await noteRepo.getNote(id));
        if (target && !title) title = target.title?.trim();
        // v1.42 防孤兒守門：單頁軟刪若底下有直接子頁面，先升層至 target.parent_id ?? null（復原時一併還原）
        if (target && target.kind === "note" && !target.inbox) {
          const allNotes = await noteRepo.listNotes({ limit: NOTES_TREE_LIMIT });
          const directKids = allNotes.filter((c) => c.parent_id === id && c.deleted_at === null);
          if (directKids.length > 0) {
            const nextParentId = target.parent_id ?? null;
            kidSnapshots = directKids.map((c) => ({
              id: c.id,
              parent_id: c.parent_id,
              sort_key: c.sort_key,
            }));
            for (const kid of directKids) {
              await noteRepo.update(kid.id, { parent_id: nextParentId, sort_key: null });
            }
          }
        }
        await noteRepo.softDelete(id);
      } catch (e) {
        failToast(e);
        return;
      }
      if (get().selectedNoteId === id) set({ selectedNoteId: null, editing: false });
      await reloadLists();
      const suffix = kidSnapshots.length > 0 ? "（子頁面已升至上層）" : "";
      toast(
        (title ? `已刪除「${title}」` : "已刪除這一筆") + suffix,
        safeUndo(async () => {
          await noteRepo.restore([id]);
          for (const snap of kidSnapshots) {
            await noteRepo.update(snap.id, { parent_id: snap.parent_id, sort_key: snap.sort_key });
          }
          await reloadLists();
        }),
      );
    },
    openPreviewFromNote(id) {
      const s = get();
      if (s.capture) return; // 捕捉框開著時不疊第二層
      const n = s.inboxNotes.find((x) => x.id === id) ?? s.notes.find((x) => x.id === id);
      if (!n) return;
      const text = (n.body.trim() ? n.body : (n.title ?? "")).replace(/\s+$/, "");
      // 預設掛筆記所屬的路線；路線本身已不在（原節點已刪除的情形）就不掛
      const routeId = n.route_id && routesNow().some((r) => r.id === n.route_id) ? n.route_id : null;
      set({
        preview: {
          source: "note",
          noteId: n.id,
          text,
          lines: splitTodoLines(text),
          single: lineCount(text) <= 1,
          attach: { routeId, nodeId: null, nodeKind: routeId ? "route" : null },
          scheduledOn: todayNow(),
        },
      });
    },
    async scheduleTicket(id, date) {
      const ok = await ticketAction(id, () => useNodeStore.getState().reschedule(id, date));
      if (!ok) return;
      toast(
        date === todayNow() ? "已排進今日" : `已排到 ${fmtMonthDay(date)}`,
        safeUndo(async () => {
          await useNodeStore.getState().reschedule(id, null);
          await get().loadInbox();
        }),
      );
    },
    async attachTicket(id, parentId) {
      const before = get().inboxTickets.find((t) => t.id === id);
      // 復原用：原本那份清單裡的上下鄰居（收件匣不排序，鄰居只是形式；掛了路線標籤的票＝那條路線最上層的鄰居）
      const anchor = anchorAround(await nodeRepo.listSiblingIds(id), id);
      let parentName = "";
      const ok = await ticketAction(id, async () => {
        const parent = await nodeRepo.getNode(parentId);
        if (!parent || parent.deleted_at) return { ok: false, reason: "那班列車已經不在了" };
        parentName = parent.name;
        // 放到那班列車的最後一格（index ≥ 子節點數＝尾端；回饋乙起 index 是顯示清單的格位，不是 position）
        const routeId = parent.kind === "route" ? parent.id : parent.route_id;
        const siblings = routeId
          ? (await nodeRepo.listRouteTree(routeId)).filter((n) => n.parent_id === parentId)
          : [];
        return useNodeStore.getState().moveNode(id, parentId, siblings.length);
      });
      if (!ok) return;
      toast(
        `已放進 ${parentName}`,
        safeUndo(async () => {
          // 一筆寫入搬回根層：收件匣的票（沒標籤）傳 null＝清掉 move 留下的路線標籤；有標籤的傳回那條路線（moveToAnchor 的慣例）
          await useNodeStore.getState().moveToAnchor([id], before?.route_id ?? null, anchor);
          await get().loadInbox();
        }),
      );
    },
    async tagTicket(id, routeId) {
      const ok = await ticketAction(id, () => useNodeStore.getState().setRouteTag(id, routeId));
      if (!ok) return;
      toast(
        `已加上 ${routeName(routeId)}`,
        safeUndo(async () => {
          await useNodeStore.getState().setRouteTag(id, null);
          await get().loadInbox();
        }),
      );
    },
    async deleteTicket(id, around) {
      // 確認與 toast 在共用流程（失物招領 §5-6）；收件匣自己的事：刪完、復原完都重讀清單
      await confirmAndDeleteNode(id, {
        around: (del) => {
          const go = async (): Promise<boolean> => {
            const ok = await del();
            await get().loadInbox();
            if (!ok) failToast(new Error(useNodeStore.getState().error ?? ""));
            return ok;
          };
          return around ? around(go) : go();
        },
        onRestored: () => get().loadInbox(),
      });
    },

    async batchScheduleInbox(refs, date) {
      const ticketIds = refs.filter((r) => r.kind === "ticket").map((r) => r.id);
      const skippedNotes = refs.length - ticketIds.length;
      if (!ticketIds.length) {
        toast("只有臨時車票能排乘車日");
        return;
      }
      const today = todayNow();
      const done: string[] = [];
      for (const id of ticketIds) {
        try {
          await nodeRepo.reschedule(id, date, today);
          done.push(id);
        } catch (e) {
          console.warn("notesStore.batchScheduleInbox 失敗", e);
        }
      }
      await Promise.all([useNodeStore.getState().refresh(), get().loadInbox()]);
      if (!done.length) {
        failToast(new Error("排程失敗——請再試一次"));
        return;
      }
      const label = date === today ? "已排進今日" : `已排到 ${fmtMonthDay(date)}`;
      useUiStore.getState().showToast({
        message: done.length === 1 && !skippedNotes ? label : `${label}・${done.length} 張`,
        sub: skippedNotes > 0 ? `${skippedNotes} 則筆記維持留在收件匣` : undefined,
        actionLabel: "復原",
        onAction: () =>
          void safeUndo(async () => {
            for (const id of done) await nodeRepo.reschedule(id, null, todayNow()).catch(() => undefined);
            await Promise.all([useNodeStore.getState().refresh(), get().loadInbox()]);
          })(),
      });
    },

    async batchAttachInboxToTarget(refs, target) {
      const destId = target.nodeId ?? target.routeId;
      if (!refs.length || !destId) return;
      const parent = await nodeRepo.getNode(destId);
      if (!parent || parent.deleted_at) {
        failToast(new Error("要掛上去的地方已經不在了"));
        return;
      }
      const ticketIds = refs.filter((r) => r.kind === "ticket").map((r) => r.id);
      const noteIds = refs.filter((r) => r.kind === "note").map((r) => r.id);
      const appendAnchor = { after: "\u0000end", before: null } as const;
      let movedTickets: string[] = [];
      if (ticketIds.length) {
        const res = await useNodeStore.getState().moveToAnchor(ticketIds, destId, appendAnchor);
        if (res.ok) movedTickets = ticketIds;
        else if (!noteIds.length) {
          failToast(new Error(res.reason ?? "沒有掛成功——請再試一次"));
          return;
        }
      }
      // 筆記的 node_id 支援路線／支線／列車／車廂；若目標為車票則退回其上層或路線
      const noteDestId = parent.kind === "ticket" ? (parent.parent_id ?? parent.route_id ?? destId) : destId;
      const movedNotes: { id: string; prevNodeId: string | null }[] = [];
      for (const id of noteIds) {
        const prevNodeId = get().inboxNotes.find((n) => n.id === id)?.node_id ?? null;
        try {
          await noteRepo.update(id, { node_id: noteDestId, inbox: 0 });
          movedNotes.push({ id, prevNodeId });
        } catch (e) {
          console.warn("notesStore.batchAttachInboxToTarget 筆記失敗", e);
        }
      }
      await reloadLists();
      const doneCount = movedTickets.length + movedNotes.length;
      if (!doneCount) {
        failToast(new Error("沒有掛成功——請再試一次"));
        return;
      }
      toast(
        doneCount === 1 ? `已掛到「${parent.name}」` : `已掛到「${parent.name}」・${doneCount} 則`,
        safeUndo(async () => {
          if (movedTickets.length) {
            await useNodeStore.getState().moveToAnchor(movedTickets, null, appendAnchor);
          }
          for (const m of movedNotes) {
            await noteRepo.update(m.id, { node_id: m.prevNodeId, inbox: 1 }).catch(() => undefined);
          }
          await reloadLists();
        }),
      );
    },

    async batchAttachInboxTag(refs, rawName) {
      if (!refs.length) return;
      const norm = normalizeName(rawName);
      if (!norm.ok) {
        toast(norm.reason);
        return;
      }
      if (!useTagStore.getState().index) await useTagStore.getState().loadIndex();
      const canonName = useTagStore.getState().index?.byKey[norm.key]?.name ?? norm.name;
      const nodeReceipts: Parameters<typeof tagRepo.undo>[0][] = [];
      const noteRewrites: { id: string; before: string; after: string }[] = [];
      for (const r of refs) {
        try {
          if (r.kind === "ticket") {
            const res = await tagRepo.attach("node", r.id, canonName);
            if (!res.already) nodeReceipts.push(res.receipt);
          } else {
            const n = await noteRepo.getNote(r.id);
            if (!n || parseTags(n.body).some((o) => o.key === norm.key)) continue;
            const beforeBody = n.body;
            const after = bodyWithTag(beforeBody, norm.key, canonName);
            await tagRepo.writeBodyAndSyncTags(r.id, beforeBody, after);
            noteRewrites.push({ id: r.id, before: beforeBody, after });
          }
        } catch (e) {
          console.warn("notesStore.batchAttachInboxTag 失敗", e);
        }
      }
      await Promise.all([useTagStore.getState().loadIndex(), reloadLists()]);
      const doneCount = nodeReceipts.length + noteRewrites.length;
      if (!doneCount) {
        toast(`選到的項目都已經掛著 #${canonName} 了`);
        return;
      }
      toast(
        `已掛上 #${canonName}・${doneCount} 則`,
        safeUndo(async () => {
          for (const w of [...noteRewrites].reverse()) {
            await tagRepo.writeBodyAndSyncTags(w.id, w.after, w.before).catch(() => undefined);
          }
          for (const rec of [...nodeReceipts].reverse()) {
            await tagRepo.undo(rec).catch(() => undefined);
          }
          await Promise.all([useTagStore.getState().loadIndex(), reloadLists()]);
        }),
      );
    },

    async batchDetachInboxTag(refs, key) {
      if (!refs.length || !key) return;
      const tagName = useTagStore.getState().nameOf(key);
      const nodeReceipts: Parameters<typeof tagRepo.undo>[0][] = [];
      const noteRewrites: { id: string; before: string; after: string }[] = [];
      for (const r of refs) {
        try {
          if (r.kind === "ticket") {
            nodeReceipts.push(await tagRepo.detach("node", r.id, key));
          } else {
            const n = await noteRepo.getNote(r.id);
            if (!n || !parseTags(n.body).some((o) => o.key === key)) continue;
            const beforeBody = n.body;
            const after = removeTagText(beforeBody, [key]);
            await tagRepo.writeBodyAndSyncTags(r.id, beforeBody, after);
            noteRewrites.push({ id: r.id, before: beforeBody, after });
          }
        } catch (e) {
          console.warn("notesStore.batchDetachInboxTag 失敗", e);
        }
      }
      await Promise.all([useTagStore.getState().loadIndex(), reloadLists()]);
      const doneCount = nodeReceipts.length + noteRewrites.length;
      if (!doneCount) return;
      toast(
        `已摘下 #${tagName}・${doneCount} 則`,
        safeUndo(async () => {
          for (const w of [...noteRewrites].reverse()) {
            await tagRepo.writeBodyAndSyncTags(w.id, w.after, w.before).catch(() => undefined);
          }
          for (const rec of [...nodeReceipts].reverse()) {
            await tagRepo.undo(rec).catch(() => undefined);
          }
          await Promise.all([useTagStore.getState().loadIndex(), reloadLists()]);
        }),
      );
    },

    async batchDeleteInbox(refs) {
      if (!refs.length) return;
      const deletedNoteIds: string[] = [];
      const removedNodeIds: string[] = [];
      for (const r of refs) {
        try {
          if (r.kind === "note") {
            await noteRepo.softDelete(r.id);
            deletedNoteIds.push(r.id);
          } else {
            removedNodeIds.push(...(await nodeRepo.softDelete(r.id)));
          }
        } catch (e) {
          console.warn("notesStore.batchDeleteInbox 失敗", e);
        }
      }
      await Promise.all([
        removedNodeIds.length ? useNodeStore.getState().refresh() : Promise.resolve(),
        reloadLists(),
      ]);
      const doneCount = deletedNoteIds.length + refs.filter((r) => r.kind === "ticket").length;
      if (!deletedNoteIds.length && !removedNodeIds.length) return;
      toast(
        `已刪除 ${doneCount} 則`,
        safeUndo(async () => {
          if (deletedNoteIds.length) await noteRepo.restore(deletedNoteIds).catch(() => undefined);
          if (removedNodeIds.length) await nodeRepo.restore(removedNodeIds).catch(() => undefined);
          await Promise.all([
            removedNodeIds.length ? useNodeStore.getState().refresh() : Promise.resolve(),
            reloadLists(),
          ]);
        }),
      );
    },

    /* ── 筆記頁 ── */
    selectNote(id) {
      // draftNew 還沒落庫（空筆記不建）：換選取＝丟棄草稿；選中子頁時自動展開其祖先節點
      if (id) get().expandNoteAncestors(id);
      set({ selectedNoteId: id, editing: false, draftNew: false });
      useUiStore.getState().writeLastNav?.({ selectedNoteId: id });
    },
    startNewNote() {
      const hadTagFilter = get().notesTagKeys.length > 0;
      set({
        draftNew: true,
        selectedNoteId: null,
        editing: true,
        ...(hadTagFilter ? { notesTagKeys: [] } : {}),
      });
      if (hadTagFilter) void get().loadNotes();
    },
    setEditing: (on) => set({ editing: on }),
    async materializeDraftNote(initial) {
      const curId = get().selectedNoteId;
      if (curId) return curId;
      if (draftCreating) return draftCreating;
      const s = get();
      const body = (initial?.body ?? "").replace(/\s+$/, "");
      const title = initial?.title ?? null;
      const filter = s.notesQuery.routeId;
      const nodeId = filter && filter !== "none" ? filter : null;
      draftCreating = noteRepo
        .create({
          kind: "note",
          body,
          title,
          nodeId,
          inbox: false,
          parent_id: initial?.parentId ?? null,
        })
        .then((row) => row.id);
      try {
        const createdId = await draftCreating;
        if (get().draftNew && !get().selectedNoteId) {
          set({ selectedNoteId: createdId, draftNew: false });
          useUiStore.getState().writeLastNav?.({ selectedNoteId: createdId });
        }
        await get().loadNotes();
        return createdId;
      } catch (e) {
        failToast(e);
        return null;
      } finally {
        draftCreating = null;
      }
    },
    async saveNote(patch) {
      const s = get();
      try {
        if (s.draftNew && !s.selectedNoteId) {
          // 正在 create 的途中又來一筆（去抖存檔＋blur 連發）⇒ 等它落地後當成 update，不重複建
          if (draftCreating) {
            const createdId = await draftCreating;
            await noteRepo.update(createdId, patch);
            await get().loadNotes();
            return true;
          }
          const body = (patch.body ?? "").replace(/\s+$/, "");
          const title = patch.title ?? null;
          if (!body.trim() && !(title ?? "").trim()) return true; // 空筆記不建、不吐 toast（沒有字，不算失敗）
          // 正在依路線篩選時新建＝掛那條路線（不然一建好就從目前的列表消失；照原型 newNote）
          const filter = s.notesQuery.routeId;
          const nodeId = patch.node_id ?? (filter && filter !== "none" ? filter : null);
          draftCreating = noteRepo
            .create({
              kind: "note",
              body,
              title,
              nodeId,
              inbox: false,
              notedAt: patch.noted_at,
              parent_id: patch.parent_id ?? null,
              sort_key: patch.sort_key ?? null,
            })
            .then((row) => row.id);
          try {
            const createdId = await draftCreating;
            // 還停在這份草稿上才接手選取（途中換了選取＝主人已經離開，筆記照樣留著）
            if (get().draftNew && !get().selectedNoteId) set({ selectedNoteId: createdId, draftNew: false });
          } finally {
            draftCreating = null;
          }
          await get().loadNotes();
          return true;
        }
        const id = s.selectedNoteId;
        if (!id) return true; // 沒有選取（頁面已離開）：沒有地方可寫，維持原樣不當成失敗
        await noteRepo.update(id, patch);
        if (
          patch.noted_at !== undefined ||
          patch.node_id !== undefined ||
          patch.inbox !== undefined ||
          patch.parent_id !== undefined ||
          patch.sort_key !== undefined
        ) {
          await reloadLists(); // 排序／JOIN／歸屬／子頁面階層會變：整份重載
          return true;
        }
        // 只改標題／內文：就地補進列表（不重載——去抖存檔每 500ms 一次，整份換掉會閃）
        const now = new Date().toISOString();
        const merge = (n: NoteListItem): NoteListItem =>
          n.id !== id
            ? n
            : {
                ...n,
                ...(patch.body !== undefined ? { body: patch.body } : {}),
                ...(patch.title !== undefined ? { title: patch.title && patch.title.trim() ? patch.title : null } : {}),
                updated_at: now,
              };
        const merged = get().notes.map(merge);
        set({
          notes: get().notesSort === "updated" ? sortNoteItems(merged, "updated") : merged,
          inboxNotes: get().inboxNotes.map(merge),
        });
        return true;
      } catch (e) {
        failToast(e);
        return false;
      }
    },
    async setNoteDate(id, notedAt) {
      try {
        await noteRepo.update(id, { noted_at: notedAt });
      } catch (e) {
        failToast(e);
        return;
      }
      await reloadLists();
    },
    async setNoteAttach(id, nodeId) {
      try {
        await noteRepo.update(id, { node_id: nodeId });
      } catch (e) {
        failToast(e);
        return;
      }
      await reloadLists();
      // 0-16：換掛到別處後，那則不在目前的路線／節點篩選裡 ⇒ 清掉篩選（選取保留——主人剛搬它，要看得到它；內容欄才不會殘留舊字）
      const q = get().notesQuery;
      if ((q.routeId || q.underNode) && get().selectedNoteId === id && !get().notes.some((n) => n.id === id)) {
        await get().setNotesQuery({ ...q, routeId: undefined, underNode: undefined });
      }
    },
    openPreviewFromNotePage(id) {
      get().openPreviewFromNote(id);
    },

    /* ── v1.42 3A：筆記多層子頁面樹動作 ── */
    toggleNoteCollapsed(id) {
      if (!id) return;
      const cur = get().collapsedNoteIds;
      const next = { ...cur };
      if (next[id]) delete next[id];
      else next[id] = true;
      writeCollapsedNoteIds(next);
      set({ collapsedNoteIds: next });
    },
    setNoteCollapsed(id, collapsed) {
      if (!id) return;
      const cur = get().collapsedNoteIds;
      if (!!cur[id] === collapsed) return;
      const next = { ...cur };
      if (collapsed) next[id] = true;
      else delete next[id];
      writeCollapsedNoteIds(next);
      set({ collapsedNoteIds: next });
    },
    expandNoteAncestors(id) {
      if (!id) return;
      const byId = new Map(get().notes.map((n) => [n.id, n]));
      if (!byId.has(id)) return;
      const crumbs = noteBreadcrumbs(byId, id);
      if (!crumbs.length) return;
      const cur = get().collapsedNoteIds;
      let changed = false;
      const next = { ...cur };
      for (const anc of crumbs) {
        if (next[anc.id]) {
          delete next[anc.id];
          changed = true;
        }
      }
      if (changed) {
        writeCollapsedNoteIds(next);
        set({ collapsedNoteIds: next });
      }
    },
    async createSubpage(parentId) {
      if (!parentId) return null;
      try {
        const allNotes = await noteRepo.listNotes({ sort: get().notesSort, limit: NOTES_TREE_LIMIT });
        const parent = allNotes.find((n) => n.id === parentId) ?? (await noteRepo.getNote(parentId));
        if (!parent || parent.kind !== "note" || parent.inbox !== 0 || parent.deleted_at !== null) {
          toast("找不到可掛載的母筆記");
          return null;
        }
        const tree = buildNoteTree(allNotes, get().notesSort);
        const siblings = tree.childrenByParent.get(parentId) ?? [];
        const newId = uuid();
        const order = siblings.map((s) => ({
          id: s.id,
          key: s.sort_key && isValidKey(s.sort_key) ? s.sort_key : null,
        }));
        const slotAssigned = keyForSlot(order, newId, order.length);
        const newSortKey = slotAssigned.find((x) => x.id === newId)?.key ?? null;

        // 若既有兄弟原本 sort_key 為 null，補寫分數鍵以確保新子頁排在最末
        for (const entry of slotAssigned) {
          if (entry.id === newId) continue;
          const prev = tree.byId.get(entry.id);
          if (prev && prev.sort_key !== entry.key) {
            await noteRepo.update(entry.id, { sort_key: entry.key });
          }
        }

        const created = await noteRepo.create({
          id: newId,
          kind: "note",
          body: "",
          title: null,
          nodeId: parent.node_id,
          inbox: false,
          parent_id: parentId,
          sort_key: newSortKey,
        });

        // 自動展開母筆記與其祖先，並解除可能隱藏新空白子頁的荷札／關鍵字篩選
        const nextCollapsed = { ...get().collapsedNoteIds };
        delete nextCollapsed[parentId];
        for (const anc of noteBreadcrumbs(tree.byId, parentId)) {
          delete nextCollapsed[anc.id];
        }
        writeCollapsedNoteIds(nextCollapsed);

        const q = get().notesQuery;
        const hadQuery = !!(q.query ?? "").trim();
        const hadTags = get().notesTagKeys.length > 0;
        set({
          collapsedNoteIds: nextCollapsed,
          draftNew: false,
          selectedNoteId: created.id,
          editing: true,
          ...(hadTags ? { notesTagKeys: [] } : {}),
          ...(hadQuery ? { notesQuery: { ...q, query: "" } } : {}),
        });
        useUiStore.getState().writeLastNav?.({ selectedNoteId: created.id });
        await reloadLists();
        set({ selectedNoteId: created.id, draftNew: false, editing: true });
        return created.id;
      } catch (e) {
        failToast(e);
        return null;
      }
    },
    async moveNoteInTree(noteId, targetParentId, targetIndex) {
      try {
        const sort = get().notesSort;
        const allNotes = await noteRepo.listNotes({ sort, limit: NOTES_TREE_LIMIT });
        const tree = buildNoteTree(allNotes, sort);
        if (!canSetNoteParent(tree.byId, noteId, targetParentId)) {
          toast("無法搬移至自己的子頁面底下");
          return false;
        }
        const siblings = tree.childrenByParent.get(targetParentId) ?? [];
        const restLen = siblings.filter((s) => s.id !== noteId).length;
        const idx = targetIndex === undefined ? restLen : Math.max(0, Math.min(targetIndex, restLen));
        const patches = computeNoteMovePatch(allNotes, sort, noteId, targetParentId, idx);
        if (!patches.length) return true;

        const prevParentId = tree.effectiveParentById.get(noteId) ?? null;
        const snapshots = patches.map((p) => {
          const cur = tree.byId.get(p.id);
          return {
            id: p.id,
            parent_id: cur?.parent_id ?? null,
            sort_key: cur?.sort_key ?? null,
          };
        });

        for (const p of patches) {
          await noteRepo.update(p.id, { parent_id: p.parent_id, sort_key: p.sort_key });
        }

        if (targetParentId) {
          const nextCollapsed = { ...get().collapsedNoteIds };
          delete nextCollapsed[targetParentId];
          for (const anc of noteBreadcrumbs(tree.byId, targetParentId)) {
            delete nextCollapsed[anc.id];
          }
          writeCollapsedNoteIds(nextCollapsed);
          set({ collapsedNoteIds: nextCollapsed });
        }

        await reloadLists();

        const targetParent = targetParentId ? tree.byId.get(targetParentId) : null;
        const msg =
          prevParentId === targetParentId
            ? "已調整筆記順序"
            : targetParent
              ? `已移入「${noteTitle(targetParent)}」底下`
              : "已移回頂層筆記";

        toast(
          msg,
          safeUndo(async () => {
            for (const snap of snapshots) {
              await noteRepo.update(snap.id, { parent_id: snap.parent_id, sort_key: snap.sort_key });
            }
            await reloadLists();
          }),
        );
        return true;
      } catch (e) {
        failToast(e);
        return false;
      }
    },
    async deleteNoteSubtree(rootId) {
      if (!rootId) return;
      try {
        const allNotes = await noteRepo.listNotes({ limit: NOTES_TREE_LIMIT });
        const root =
          allNotes.find((n) => n.id === rootId) ??
          get().inboxNotes.find((n) => n.id === rootId) ??
          (await noteRepo.getNote(rootId));
        if (!root) return;

        const tree = buildNoteTree(allNotes, get().notesSort);
        const subIds = collectNoteSubtreeIds(tree.childrenByParent, rootId);
        const allIds = Array.from(new Set([rootId, ...subIds]));
        const title = root.title?.trim();

        if (noteRepo.softDeleteMany) {
          await noteRepo.softDeleteMany(allIds);
        } else {
          for (const id of allIds) await noteRepo.softDelete(id);
        }

        const curSel = get().selectedNoteId;
        if (curSel && allIds.includes(curSel)) {
          set({ selectedNoteId: null, editing: false });
          useUiStore.getState().writeLastNav?.({ selectedNoteId: null });
        }
        await reloadLists();

        const label =
          subIds.length > 0
            ? title
              ? `已刪除「${title}」及 ${subIds.length} 則子頁面`
              : `已刪除筆記及 ${subIds.length} 則子頁面`
            : title
              ? `已刪除「${title}」`
              : "已刪除這一筆";

        toast(
          label,
          safeUndo(async () => {
            await noteRepo.restore(allIds);
            await reloadLists();
          }),
        );
      } catch (e) {
        failToast(e);
      }
    },
    async promoteChildrenAndDeleteNote(id) {
      if (!id) return;
      try {
        const allNotes = await noteRepo.listNotes({ limit: NOTES_TREE_LIMIT });
        const target =
          allNotes.find((n) => n.id === id) ??
          get().inboxNotes.find((n) => n.id === id) ??
          (await noteRepo.getNote(id));
        if (!target) return;

        const title = target.title?.trim();
        const directKids = allNotes.filter((n) => n.parent_id === id && n.deleted_at === null);
        const nextParentId = target.parent_id ?? null;
        const kidSnapshots = directKids.map((k) => ({
          id: k.id,
          parent_id: k.parent_id,
          sort_key: k.sort_key,
        }));

        for (const kid of directKids) {
          await noteRepo.update(kid.id, { parent_id: nextParentId, sort_key: null });
        }
        await noteRepo.softDelete(id);

        if (get().selectedNoteId === id) {
          set({ selectedNoteId: null, editing: false });
          useUiStore.getState().writeLastNav?.({ selectedNoteId: null });
        }
        await reloadLists();

        toast(
          title ? `已刪除「${title}」（子頁面已升至上層）` : "已刪除這一筆（子頁面已升至上層）",
          safeUndo(async () => {
            await noteRepo.restore([id]);
            for (const snap of kidSnapshots) {
              await noteRepo.update(snap.id, { parent_id: snap.parent_id, sort_key: snap.sort_key });
            }
            await reloadLists();
          }),
        );
      } catch (e) {
        failToast(e);
      }
    },

    /* ── 捕捉 ── */
    openCapture(stub, preset) {
      const s = get();
      if (s.preview) return;
      if (s.capture) {
        if (stub) set({ capture: { ...s.capture, stub } });
        if (preset) set({ capturePreset: preset });
        return;
      }
      // 互斥（契約 §5.2）：有輸入或決定的卡片開著就不開（Esc 會打架）；指引疊層與快速跳轉先關再開。
      // 手機完成卡不算（D-主-73：它不擋操作，返回鍵與 Esc 由返回堆疊分層處理，不會打架）
      const ui = useUiStore.getState();
      if (ui.confirm || ui.routeDialog || (ui.completeCardFor && !isMobileShell()) || ui.settingsOpen) return;
      if (ui.quickJumpOpen) ui.setQuickJumpOpen(false);
      if (ui.hotkeyGuideOpen) ui.setHotkeyGuideOpen(false);
      set({
        capture: { text: "", stub: stub ?? (preset ? "note" : "inbox"), dismissedPrefix: null, confirmEsc: false },
        capturePreset: preset ?? null,
      });
    },
    closeCapture: () => set({ capture: null, capturePreset: null }),
    setCaptureText(text) {
      const c = get().capture;
      if (!c) return;
      let dismissedPrefix = c.dismissedPrefix;
      if (dismissedPrefix !== null && parseRoutePrefix(text, routesNow())?.matched !== dismissedPrefix) {
        dismissedPrefix = null;
      }
      set({ capture: { ...c, text, dismissedPrefix, confirmEsc: false } });
    },
    setCaptureStub(stub) {
      const c = get().capture;
      if (c) set({ capture: { ...c, stub } });
    },
    cycleStub(dir) {
      const c = get().capture;
      // 只有桌機有 Tab；手機直接點票根（setCaptureStub）
      if (c) set({ capture: { ...c, stub: nextStub(c.stub, dir, captureStubList("desktop")) } });
    },
    dismissRoute() {
      const c = get().capture;
      if (!c) return;
      set({ capture: { ...c, dismissedPrefix: parseRoutePrefix(c.text, routesNow())?.matched ?? null } });
    },
    escapeCapture() {
      const c = get().capture;
      if (!c) return;
      if (c.text.trim() && !c.confirmEsc) set({ capture: { ...c, confirmEsc: true } });
      else set({ capture: null, capturePreset: null });
    },
    async saveCapture() {
      const c = get().capture;
      if (!c) return "empty";
      const rawPrefix = captureRouteOf(c, routesNow());
      // 階段④ 0-2：有預掛節點時以它為準——前綴認到的路線與預掛節點的路線不同＝前綴當一般文字；
      // 只對「筆記」與「收件匣」票根生效（收件匣票根＋預掛節點＝直接存進筆記）；待辦／日記／別線票根照舊
      // 預掛節點（側板「＋ 在這裡記一則」）：筆記／收件匣票根掛在它身上；待辦票根不建進樹，只拿它的路線當路線標籤（§5.1）
      const preset = get().capturePreset;
      const { prefix: p, nodeId: presetNodeId } = applyCapturePreset(c.stub, rawPrefix, c.text, preset, routesNow());
      if (!isBuiltinStub(c.stub)) return saveToTarget(c, p);
      const dest: Destination =
        presetNodeId !== null
          ? { target: "note", withRoute: !!p, consumePrefix: !!p }
          : resolveDestination(c.stub, !!p);
      const body = (dest.consumePrefix && p ? p.body : c.text).replace(/\s+$/, "");
      if (!body.trim()) return "empty";
      if (needsPreview(c.stub, body)) {
        set({
          capture: null,
          capturePreset: null,
          preview: {
            source: "capture",
            noteId: null,
            text: body,
            lines: splitTodoLines(body),
            single: false,
            attach: { routeId: p ? p.route.id : null, nodeId: null, nodeKind: p ? "route" : null },
            scheduledOn: todayNow(),
          },
        });
        return "preview";
      }
      const route = dest.withRoute && p ? p.route : null;
      const text =
        presetNodeId !== null && preset
          ? "已存進筆記 · " + preset.label
          : captureToast(c.stub, dest, route?.name ?? "").text;
      try {
        if (dest.target === "diary") {
          // 車次② §3.6：存檔當下才算今天（不是開框時）；原文照留（consumePrefix=false，前綴也進內文）、不掛路線
          const day = todayNow();
          const row = await noteRepo.create({ kind: "diary", body, inbox: false, entryDate: day });
          set({ capture: null, capturePreset: null });
          await Promise.all([refreshAfterDiaryWrite(), useTagStore.getState().syncNoteTags(row.id, body)]);
          toast(
            diaryToast("capture", day, day),
            safeUndo(async () => {
              await noteRepo.softDelete(row.id);
              await refreshAfterDiaryWrite();
            }),
          );
          return "saved";
        }
        if (dest.target === "today") {
          const row = await nodeRepo.create({
            kind: "ticket",
            name: body,
            parentId: null,
            routeTagId: route?.id ?? null,
            scheduledOn: todayNow(),
          });
          set({ capture: null, capturePreset: null });
          await useNodeStore.getState().refresh();
          toast(
            text,
            safeUndo(async () => {
              await nodeRepo.softDelete(row.id);
              await useNodeStore.getState().refresh();
            }),
          );
          return "saved";
        }
        const inbox = dest.target === "inbox";
        const row = await noteRepo.create({
          kind: "note",
          body,
          inbox,
          nodeId: presetNodeId ?? route?.id ?? null,
        });
        nodeNotesGen++;
        set({ capture: null, capturePreset: null, nodeNotes: {}, ...(inbox ? { freshNoteId: row.id } : {}) });
        await Promise.all([inbox ? get().loadInbox() : get().loadNotes(), useTagStore.getState().syncNoteTags(row.id, body)]);
        toast(
          text,
          safeUndo(async () => {
            await noteRepo.softDelete(row.id);
            await reloadLists();
          }),
        );
        return "saved";
      } catch (e) {
        failToast(e); // capture 留著（內容沒丟），主人可以再按一次
        return "failed";
      }
    },

    /* ── 變待辦預覽 ── */
    setPreviewLine(i, checked) {
      const pv = get().preview;
      if (!pv || !pv.lines[i]) return;
      const lines = pv.lines.map((l, k) => (k === i ? { ...l, checked } : l));
      set({ preview: { ...pv, lines } });
    },
    setPreviewAttach(t) {
      const pv = get().preview;
      if (pv) set({ preview: { ...pv, attach: t } });
    },
    setPreviewDate(d) {
      const pv = get().preview;
      if (pv) set({ preview: { ...pv, scheduledOn: d } });
    },
    cancelPreview: () => set({ preview: null }),
    async confirmPreview() {
      const pv = get().preview;
      if (!pv || confirming) return;
      const items = (
        pv.single ? [pv.lines[0]?.text ?? pv.text.trim()] : pv.lines.filter((l) => l.checked).map((l) => l.text)
      ).filter((t) => t.trim());
      if (!items.length) return;
      const { attach, scheduledOn } = pv;
      // 支線／列車／車廂／車票＝掛進樹（車票由 nodeRepo.create 自動升格為列車或車廂）；只選路線＝根層臨時車票帶路線標籤
      const parentId =
        attach.nodeKind && attach.nodeKind !== "route" && attach.nodeId ? attach.nodeId : null;
      const routeTagId = parentId ? undefined : attach.routeId;
      const noteId = pv.source === "note" ? pv.noteId : null;
      confirming = true;
      const created: string[] = [];
      try {
        const parentBefore = parentId ? await nodeRepo.getNode(parentId) : null;
        const parentName = parentBefore?.name ?? "";
        const wasTicketParent = parentBefore?.kind === "ticket";
        for (let k = 0; k < items.length; k++) {
          try {
            const row = await nodeRepo.create({ kind: "ticket", name: items[k], parentId, routeTagId, scheduledOn });
            created.push(row.id);
          } catch (e) {
            console.warn("notesStore.confirmPreview 建票失敗", e);
            if (!created.length) {
              failToast(e); // 一張都沒建：預覽留著，主人可以直接再按一次
              return;
            }
            // 契約 0-9／toast 16：已建的留著、筆記不刪；預覽收起（留著再按會重複建）
            set({ preview: null });
            await useNodeStore.getState().refresh();
            await reloadLists();
            const done = [...created];
            toast(
              `建到第 ${k + 1} 張時失敗，前 ${k} 張已保留`,
              safeUndo(async () => {
                for (const x of done) await nodeRepo.softDelete(x);
                if (wasTicketParent && parentId) await nodeRepo.setKind(parentId, "ticket").catch(() => undefined);
                await useNodeStore.getState().refresh();
                await get().loadInbox();
              }),
            );
            return;
          }
        }
        let kidSnapshots: { id: string; parent_id: string | null; sort_key: string | null }[] = [];
        if (noteId) {
          try {
            const origNote =
              get().inboxNotes.find((x) => x.id === noteId) ??
              get().notes.find((x) => x.id === noteId) ??
              (await noteRepo.getNote(noteId));
            // v1.42 防孤兒守門：母筆記「變待辦」軟刪前，先將直接子頁面升層至 origNote.parent_id ?? null
            if (origNote && origNote.kind === "note" && !origNote.inbox) {
              const allNotes = await noteRepo.listNotes({ limit: NOTES_TREE_LIMIT });
              const directKids = allNotes.filter((c) => c.parent_id === noteId && c.deleted_at === null);
              if (directKids.length > 0) {
                const nextParentId = origNote.parent_id ?? null;
                kidSnapshots = directKids.map((c) => ({
                  id: c.id,
                  parent_id: c.parent_id,
                  sort_key: c.sort_key,
                }));
                for (const kid of directKids) {
                  await noteRepo.update(kid.id, { parent_id: nextParentId, sort_key: null });
                }
              }
            }
            await noteRepo.softDelete(noteId);
          } catch (e) {
            failToast(e); // 票都建好了、筆記沒刪掉：留著讓主人自己刪（不回滾）
          }
        }
        set({
          preview: null,
          ...(noteId && get().selectedNoteId === noteId ? { selectedNoteId: null, editing: false } : {}),
        });
        await useNodeStore.getState().refresh();
        await reloadLists();
        const where = previewDestination(
          { routeId: routeTagId ?? null, parentId, scheduledOn },
          todayNow(),
          { route: routeName(routeTagId), parent: parentName },
        );
        toast(
          `已建立 ${created.length} 張車票 → ${where}`,
          safeUndo(async () => {
            for (const x of created) await nodeRepo.softDelete(x);
            if (wasTicketParent && parentId) await nodeRepo.setKind(parentId, "ticket").catch(() => undefined);
            if (noteId) {
              await noteRepo.restore([noteId]);
              for (const snap of kidSnapshots) {
                await noteRepo.update(snap.id, { parent_id: snap.parent_id, sort_key: snap.sort_key });
              }
            }
            await useNodeStore.getState().refresh();
            await reloadLists();
          }),
        );
      } finally {
        confirming = false;
      }
    },

    /* ── 車次②・日記（v1.49 連續時間流手札） ── */
    async setDiaryDay(day, opts) {
      diaryTouched = true;
      if (stashedDiaryDraftFlush) {
        await stashedDiaryDraftFlush();
      }
      const today = todayNow();
      const d = clampDay(day, today);
      const cur = get();
      const monthChanged = monthKey(d) !== cur.marksMonth;
      const nextOldest =
        cur.diaryStreamOldestDay !== null
          ? d < cur.diaryStreamOldestDay
            ? d
            : cur.diaryStreamOldestDay
          : null;
      set({
        diaryDay: d,
        fpDay: d,
        diaryEditingId: null,
        diaryDraftOpen: false,
        diarySelectedId: null,
        marksMonth: monthKey(d),
        ...(nextOldest !== cur.diaryStreamOldestDay ? { diaryStreamOldestDay: nextOldest } : {}),
        diaryJumpTick: cur.diaryJumpTick + 1,
      });
      void get().loadFootprint();
      if (monthChanged) void get().loadMarks();
      await get().loadDiary({ throughDay: d });
      if (get().diaryDay !== d) return;
      if (
        opts?.openBackfillIfEmpty &&
        d < todayNow() &&
        !get().diaryEditingId &&
        !get().diaryEntries.some((n) => n.entry_date === d)
      ) {
        set({
          diaryDraftOpen: true,
          diaryDraftDay: d,
          diaryJumpTick: get().diaryJumpTick + 1,
        });
      } else {
        set({ diaryJumpTick: get().diaryJumpTick + 1 });
      }
    },
    focusDiaryDayQuiet(day) {
      if (!day) return;
      const d = clampDay(day, todayNow());
      const cur = get();
      const monthChanged = monthKey(d) !== cur.marksMonth;
      if (cur.diaryDay === d && !monthChanged) return;
      set({
        diaryDay: d,
        fpDay: d,
        ...(monthChanged ? { marksMonth: monthKey(d) } : {}),
      });
      if (monthChanged) void get().loadMarks();
    },
    stepDiaryDay(dir) {
      const { diaryDay } = get();
      if (dir === 1 && diaryDay >= todayNow()) return;
      void get().setDiaryDay(addDays(diaryDay, dir));
    },
    goDiaryToday() {
      void get().setDiaryDay(todayNow());
    },
    async loadDiary(opts) {
      diaryTouched = true;
      const cur = get();
      const candidates = [opts?.throughDay, cur.diaryStreamOldestDay, cur.diaryDay].filter(
        (x): x is string => typeof x === "string" && x.length > 0,
      );
      const throughDay = candidates.length > 0 ? candidates.reduce((a, b) => (a < b ? a : b)) : undefined;
      const gen = ++diaryLoadGen;
      const tocGen = ++diaryTocGen;
      set({ diaryLoading: true });
      const run = (async () => {
        try {
          const [page, toc] = await Promise.all([
            noteRepo.listDiaryStream({ throughDay }),
            typeof noteRepo.listDiaryToc === "function" ? noteRepo.listDiaryToc() : Promise.resolve(null),
          ]);
          if (gen !== diaryLoadGen) return;
          const fresh = page.items;
          const sel = get().diarySelectedId;
          const editing = get().diaryEditingId;
          // 正在打字的那篇被別台刪掉或搬走：先留在畫面上（契約 7.4-8「沒在打字時才跟上」），
          // 離開編輯時 setDiaryEditing(null) 會重載一次，那時才消失
          const orphan =
            editing && !fresh.some((n) => n.id === editing)
              ? get().diaryEntries.find((n) => n.id === editing)
              : undefined;
          const diaryEntries = orphan ? [...fresh, orphan].sort(compareDiaryStreamEntries) : fresh;
          const oldestInFresh = fresh.length > 0 ? (fresh[fresh.length - 1]?.entry_date ?? null) : null;
          const nextOldest =
            oldestInFresh !== null
              ? throughDay && throughDay < oldestInFresh
                ? throughDay
                : oldestInFresh
              : null;
          set({
            diaryEntries,
            ...(toc !== null && tocGen === diaryTocGen ? { diaryToc: toc } : {}),
            diaryHasMore: page.hasMore,
            diaryStreamOldestDay: nextOldest,
            diaryLoading: false,
            error: null,
            // 選中的那篇已不在時間流裡（被刪、別台改掉）⇒ 清掉，免得鍵盤動作落在不存在的列上
            ...(sel && sel !== editing && !diaryEntries.some((n) => n.id === sel) ? { diarySelectedId: null } : {}),
            ...(editing && !diaryEntries.some((n) => n.id === editing) ? { diaryEditingId: null } : {}),
          });
        } catch (e) {
          if (gen !== diaryLoadGen) return;
          console.warn("notesStore.loadDiary 失敗", e);
          set({ diaryLoading: false, error: message(e) });
        }
      })();
      latestDiaryLoad = run;
      await run;
      if (gen !== diaryLoadGen) {
        await latestDiaryLoad;
      }
    },
    async loadMoreDiary() {
      const { diaryHasMore, diaryLoadingMore, diaryEntries, diaryStreamOldestDay } = get();
      if (!diaryHasMore || diaryLoadingMore) return;
      const lastEntryDay = diaryEntries.length > 0 ? (diaryEntries[diaryEntries.length - 1]?.entry_date ?? null) : null;
      const beforeDay =
        diaryStreamOldestDay && lastEntryDay
          ? diaryStreamOldestDay < lastEntryDay
            ? diaryStreamOldestDay
            : lastEntryDay
          : (diaryStreamOldestDay ?? lastEntryDay);
      if (!beforeDay) {
        set({ diaryHasMore: false });
        return;
      }
      const gen = diaryLoadGen;
      set({ diaryLoadingMore: true });
      try {
        const page = await noteRepo.listDiaryStream({ beforeDay });
        if (gen !== diaryLoadGen) {
          set({ diaryLoadingMore: false });
          return;
        }
        const cur = get().diaryEntries;
        const seen = new Set(cur.map((n) => n.id));
        const appended = [...cur, ...page.items.filter((n) => !seen.has(n.id))].sort(compareDiaryStreamEntries);
        const oldestAfter =
          appended.length > 0 ? (appended[appended.length - 1]?.entry_date ?? beforeDay) : beforeDay;
        set({
          diaryEntries: appended,
          diaryHasMore: page.hasMore,
          diaryLoadingMore: false,
          diaryStreamOldestDay: oldestAfter < beforeDay ? oldestAfter : beforeDay,
          error: null,
        });
      } catch (e) {
        console.warn("notesStore.loadMoreDiary 失敗", e);
        set({ diaryLoadingMore: false, error: message(e) });
      }
    },
    selectDiaryEntry: (id) => set({ diarySelectedId: id }),
    setDiaryEditing(id) {
      const prev = get().diaryEditingId;
      set({ diaryEditingId: id });
      // 離開編輯：若那篇在打字期間被別台刪掉／搬走，loadDiary 曾把它留著，這裡重載讓它照實消失
      if (prev && prev !== id && !id) void get().loadDiary();
    },
    openDiaryDraft(forDay) {
      const today = todayNow();
      const targetDay = clampDay(forDay ?? get().diaryDay, today);
      const monthChanged = monthKey(targetDay) !== get().marksMonth;
      set({
        diaryDraftDay: targetDay,
        diaryDay: targetDay,
        fpDay: targetDay,
        diaryDraftOpen: true,
        diaryEditingId: null,
        ...(monthChanged ? { marksMonth: monthKey(targetDay) } : {}),
      });
      if (monthChanged) void get().loadMarks();
    },
    cancelDiaryDraft: () => set({ diaryDraftOpen: false }),
    async saveDiaryDraft(draft) {
      const body = (draft?.body ?? "").replace(/\s+$/, "");
      const title = draft?.title ?? "";
      const silent = !!draft?.silent;
      const customId = draft?.id?.trim() || undefined;
      if (!silent && !body.trim() && !title.trim()) {
        set({ diaryDraftOpen: false }); // 空草稿＝丟棄，不建不 toast（原型施工決定 14）
        return null;
      }
      if (draftSaving) return null;
      draftSaving = true;
      const day = clampDay(draft?.day ?? get().diaryDraftDay ?? get().diaryDay, todayNow());
      try {
        const row = await noteRepo.create({
          id: customId,
          kind: "diary",
          body,
          title,
          inbox: false,
          entryDate: day,
        });
        const curOldest = get().diaryStreamOldestDay;
        set({
          diaryDraftOpen: false,
          diaryDay: day,
          diarySelectedId: row.id,
          ...(curOldest && day < curOldest ? { diaryStreamOldestDay: day } : {}),
        });
        await Promise.all([reloadDiary(), useTagStore.getState().syncNoteTags(row.id, body)]);
        if (!silent) {
          toast(
            diaryToast("draft", day, todayNow()),
            safeUndo(async () => {
              await noteRepo.softDelete(row.id);
              await reloadDiary();
            }),
          );
        }
        return row.id;
      } catch (e) {
        failToast(e); // 草稿留著（內容在 UI 本地），主人可以再按一次
        return null;
      } finally {
        draftSaving = false;
      }
    },
    async saveDiaryEntry(id, patch) {
      try {
        await noteRepo.update(id, patch);
      } catch (e) {
        failToast(e);
        return false;
      }
      // 只改標題／內文：就地合併（去抖存檔每 500ms 一次，整份換掉會閃；與 saveNote 同法，並即時更新書封 diaryToc）
      const now = new Date().toISOString();
      const nextTitle =
        patch.title !== undefined ? (patch.title && patch.title.trim() ? patch.title : null) : undefined;
      const nextExcerpt =
        patch.body !== undefined ? diaryTocExcerpt(diaryTocBodyHead(patch.body, 240)) : undefined;
      const merge = (n: NoteListItem): NoteListItem =>
        n.id !== id
          ? n
          : {
              ...n,
              ...(patch.body !== undefined ? { body: patch.body } : {}),
              ...(nextTitle !== undefined ? { title: nextTitle } : {}),
              updated_at: now,
            };
      const mergeToc = (t: DiaryTocItem): DiaryTocItem =>
        t.id !== id
          ? t
          : {
              ...t,
              ...(nextTitle !== undefined ? { title: nextTitle } : {}),
              ...(nextExcerpt !== undefined ? { excerpt: nextExcerpt } : {}),
            };
      set({
        diaryEntries: get().diaryEntries.map(merge),
        diaryHits: get().diaryHits.map(merge),
        diaryToc: get().diaryToc.map(mergeToc),
      });
      return true;
    },
    async setDiaryEntryDate(id, day) {
      const d = clampDay(day, todayNow());
      const orig =
        get().diaryEntries.find((n) => n.id === id)?.entry_date ?? (await noteRepo.getNote(id))?.entry_date ?? null;
      if (!orig || orig === d) return;
      // 自己改日期＝那篇本來就該從原日期移到新日期，不走「編輯中先留著」
      if (get().diaryEditingId === id) set({ diaryEditingId: null });
      try {
        await noteRepo.update(id, { entry_date: d });
      } catch (e) {
        failToast(e);
        return;
      }
      const curOldest = get().diaryStreamOldestDay;
      if (curOldest && d < curOldest) {
        set({ diaryStreamOldestDay: d });
      }
      await reloadDiary();
      toast(
        `已改到 ${fmtMonthDay(d)}`,
        safeUndo(async () => {
          await noteRepo.update(id, { entry_date: orig });
          await reloadDiary();
        }),
      );
    },
    async deleteDiaryEntry(id) {
      try {
        await noteRepo.softDelete(id);
      } catch (e) {
        failToast(e);
        return;
      }
      const s = get();
      if (s.diarySelectedId === id || s.diaryEditingId === id) {
        set({
          ...(s.diarySelectedId === id ? { diarySelectedId: null } : {}),
          ...(s.diaryEditingId === id ? { diaryEditingId: null } : {}),
        });
      }
      await reloadDiary();
      toast(
        "已刪除這一筆",
        safeUndo(async () => {
          await noteRepo.restore([id]);
          await reloadDiary();
        }),
      );
    },
    async setDiaryQuery(q) {
      set({ diaryQuery: q });
      if (!q.trim()) {
        set({ diaryHits: [] });
        return;
      }
      try {
        const hits = await noteRepo.searchDiary({ query: q });
        if (get().diaryQuery !== q) return; // 打字途中又變了：以後到的那一趟為準
        set({ diaryHits: hits });
      } catch (e) {
        console.warn("notesStore.setDiaryQuery 失敗", e);
        set({ error: message(e) });
      }
    },
    async openDiaryHit(id, day) {
      diaryTouched = true;
      if (stashedDiaryDraftFlush) {
        await stashedDiaryDraftFlush();
      }
      const d = clampDay(day, todayNow());
      const cur = get();
      const monthChanged = monthKey(d) !== cur.marksMonth;
      const nextOldest =
        cur.diaryStreamOldestDay !== null
          ? d < cur.diaryStreamOldestDay
            ? d
            : cur.diaryStreamOldestDay
          : null;
      set({
        diaryDay: d,
        fpDay: d,
        diaryEditingId: null,
        diaryDraftOpen: false,
        diarySelectedId: id,
        marksMonth: monthKey(d),
        ...(nextOldest !== cur.diaryStreamOldestDay ? { diaryStreamOldestDay: nextOldest } : {}),
        diaryJumpTick: cur.diaryJumpTick + 1,
      });
      await Promise.all([
        get().loadDiary({ throughDay: d }),
        get().loadFootprint(),
        monthChanged ? get().loadMarks() : Promise.resolve(),
      ]);
      if (get().diaryDay === d) {
        set({
          ...(get().diaryEntries.some((n) => n.id === id) ? { diarySelectedId: id } : {}),
          diaryJumpTick: get().diaryJumpTick + 1,
        });
      }
    },
    async noteToDiary(id) {
      const s = get();
      const n =
        s.inboxNotes.find((x) => x.id === id) ?? s.notes.find((x) => x.id === id) ?? (await noteRepo.getNote(id));
      if (!n || n.kind !== "note") return;
      const day = dayKeyOf(n.noted_at, dayStartNow());
      const orig = {
        inbox: n.inbox,
        node_id: n.node_id,
        parent_id: n.parent_id ?? null,
        sort_key: n.sort_key ?? null,
      };
      let kidSnapshots: { id: string; parent_id: string | null; sort_key: string | null }[] = [];
      try {
        // v1.42 3A 守門：若該筆記底下有直接子頁面，轉日記前先將子頁面升層至 orig.parent_id ?? null，防止孤兒化
        if (!n.inbox) {
          const allNotes = await noteRepo.listNotes({ limit: NOTES_TREE_LIMIT });
          const directKids = allNotes.filter((c) => c.parent_id === id && c.deleted_at === null);
          kidSnapshots = directKids.map((c) => ({
            id: c.id,
            parent_id: c.parent_id,
            sort_key: c.sort_key,
          }));
          for (const kid of directKids) {
            await noteRepo.update(kid.id, { parent_id: orig.parent_id, sort_key: null });
          }
        }
        // 0-10：就地改 kind（id 不變、歷史不變，附件 notes:note 免搬移）；日記不掛節點（D-筆-22）、不在收件匣、不掛子頁樹
        await noteRepo.update(id, {
          kind: "diary",
          entry_date: day,
          inbox: 0,
          node_id: null,
          parent_id: null,
          sort_key: null,
        });
      } catch (e) {
        failToast(e);
        return;
      }
      if (get().selectedNoteId === id) set({ selectedNoteId: null, editing: false });
      if (get().inboxSelected?.id === id) set({ inboxSelected: null });
      await Promise.all([reloadLists(), refreshAfterDiaryWrite()]);
      toast(
        diaryToast("convert", day, todayNow()),
        safeUndo(async () => {
          await noteRepo.update(id, {
            kind: "note",
            entry_date: null,
            inbox: orig.inbox,
            node_id: orig.node_id,
            parent_id: orig.parent_id,
            sort_key: orig.sort_key,
          });
          for (const snap of kidSnapshots) {
            await noteRepo.update(snap.id, { parent_id: snap.parent_id, sort_key: snap.sort_key });
          }
          await Promise.all([reloadLists(), refreshAfterDiaryWrite()]);
        }),
      );
    },
    async openDiaryAt(day, entryId) {
      diaryTouched = true;
      const today = todayNow();
      const d = clampDay(day, today);
      set({ section: "diary" });
      useUiStore.getState().writeLastNav?.({ notesSection: "diary" });
      void get().loadMarks();
      void get().loadWeekMarks();
      if (entryId) {
        await get().openDiaryHit(entryId, d);
        return;
      }
      await get().setDiaryDay(d, { openBackfillIfEmpty: d < today });
    },

    /* ── 車次②・足跡 ── */
    setFpDay(day) {
      set({ fpDay: clampDay(day, todayNow()) });
      void get().loadFootprint();
    },
    stepFpDay(dir) {
      const { fpDay } = get();
      if (dir === 1 && fpDay >= todayNow()) return;
      get().setFpDay(addDays(fpDay, dir));
    },
    fpBackToDiaryDay() {
      get().setFpDay(get().diaryDay);
    },
    async loadFootprint() {
      const day = get().fpDay;
      const h = dayStartNow();
      try {
        const f = await noteRepo.listFootprints(day, h);
        // 時間塊是別線的資料：讀失敗只少那一塊，済章與手記照畫（日記足跡班契約 §2.1）
        const blocks = dayBlocksProvider
          ? await dayBlocksProvider(day, h).catch((e: unknown) => {
              console.warn("足跡的時間塊讀取失敗", e);
              return null;
            })
          : null;
        if (get().fpDay !== day) return;
        set({ footprint: { ...f, blocks } });
      } catch (e) {
        console.warn("notesStore.loadFootprint 失敗", e);
        set({ error: message(e) });
      }
    },

    /* ── 車次②・記號 ── */
    async setMarksMonth(month) {
      const cap = monthKey(todayNow());
      set({ marksMonth: month > cap ? cap : month });
      await get().loadMarks();
    },
    async loadMarks() {
      const month = get().marksMonth;
      const [from, to] = monthRange(month);
      try {
        const [diaryMarks, footprintDays] = await Promise.all([
          noteRepo.listDiaryMarks(from, to),
          noteRepo.listFootprintDays(from, to, dayStartNow()),
        ]);
        if (get().marksMonth !== month) return;
        set({ diaryMarks, footprintDays });
      } catch (e) {
        console.warn("notesStore.loadMarks 失敗", e);
        set({ error: message(e) });
      }
    },

    /* ── 車次③・近 12 週方格 ＋ v1.49（3A-6）書封手札目次 ── */
    async loadWeekMarks() {
      const [from, to] = diaryWeekGridRange(todayNow(), useUiStore.getState().weekStart);
      try {
        const weekMarks = await noteRepo.listDiaryMarks(from, to);
        set({ weekMarks });
      } catch (e) {
        console.warn("notesStore.loadWeekMarks 失敗", e);
      }
    },
    async loadWeekRangeMarks(from, to) {
      const key = `${from}..${to}`;
      const gen = weekRangeMarksGen;
      try {
        const marks = await noteRepo.listDiaryMarks(from, to);
        if (gen === weekRangeMarksGen) {
          set({ weekRangeMarks: { ...get().weekRangeMarks, [key]: marks } });
        }
        return marks;
      } catch (e) {
        console.warn("notesStore.loadWeekRangeMarks 失敗", e);
        return {};
      }
    },
    async loadDiaryToc() {
      if (typeof noteRepo.listDiaryToc !== "function") return;
      const gen = ++diaryTocGen;
      try {
        const diaryToc = await noteRepo.listDiaryToc();
        if (gen !== diaryTocGen) return;
        set({ diaryToc });
      } catch (e) {
        console.warn("notesStore.loadDiaryToc 失敗", e);
      }
    },
    async diaryDaysOf(month) {
      const [from, to] = monthRange(month);
      try {
        return await noteRepo.listDiaryDays(from, to);
      } catch (e) {
        console.warn("notesStore.diaryDaysOf 失敗", e);
        return [];
      }
    },
  };
});

