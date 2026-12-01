/**
 * 售票口線的資料層介面（車次①契約 §3.4；甲席 Stage 0 介面先行）。
 *
 * 兩個實作：`SqliteTicketRepository`（真機；前端直連 SQL）與
 * `MemoryTicketRepository`（`?mock=1`）。兩者對本檔**只用 `import type`**，執行期不循環；
 * `./index` 不 import 本線任何檔（地基契約 10-3：不經 barrel）。
 *
 * **只有 store（與 memory／sqlite 實作）能 import 本檔**；UI 只讀 store、只叫 store 的動作（契約 §2.5-2、§8 牙齒）。
 * 錯誤慣例：輸入不合法一律 `throw new RangeError("<人話>")`（全文契約 §4.3），store 接住後 toast `e.message`。
 * 寫入慣例：驗證與欄值推導**都呼叫 domain**（`buildEntryRow`／`applyEntryPatch`／…）；每支公開寫入＝一個 WriteBatch（定期帳實體化分批，0-21）。
 */
import type {
  AccountGroup,
  AccountRow,
  CategoryKind,
  CategoryRow,
  CurrencyRow,
  EntryRow,
  EntryPatch,
  NewEntryInput,
  UsageSince,
} from "../domain/ticket";
import type { EntryQuery } from "../domain/ticketView";
import type { BudgetRow, BudgetScope, NewRepeatInput, RepeatPatch, RepeatRow } from "../domain/ticketPlan";
import type {
  NewTemplateInput,
  NewWishInput,
  NewWishKindInput,
  NoteUse,
  TemplatePatch,
  TemplateRow,
  WishKindPatch,
  WishKindRow,
  WishPatch,
  WishRow,
  WishTargetInfo,
  WishTargetKind,
} from "../domain/ticketAids";
import type {
  ContractPatch,
  ContractRow,
  ContractSettleExecution,
  ContractSettleReceipt,
  NewContractInput,
} from "../domain/ticketContract";
import { MOCK_MODE, WIPED_MODE } from "./index";
import { SqliteTicketRepository } from "./sqliteTicketRepository";
import { MemoryTicketRepository } from "./memoryTicketRepository";

export type { NewEntryInput, EntryPatch } from "../domain/ticket";
/** 型別定義在 domain（`filterToQuery` 產生它；domain 不能反過來 import data 層） */
export type { EntryQuery } from "../domain/ticketView";
/** 第③階段（③契約 §3.4）：規則的輸入定義在 domain（draftToRepeatInput 產生它），這裡 re-export */
export type { NewRepeatInput, RepeatPatch, BudgetScope } from "../domain/ticketPlan";
/** 售票口④：願望、常用票種、備註歷史的輸入與列定義在 domain（ticketAids.ts），這裡 re-export */
export type {
  NewWishInput,
  WishPatch,
  WishRow,
  NewWishKindInput,
  WishKindPatch,
  WishKindRow,
  WishTargetInfo,
  WishTargetKind,
  NewTemplateInput,
  TemplatePatch,
  TemplateRow,
  NoteUse,
} from "../domain/ticketAids";
export type {
  ContractKind,
  ContractStatus,
  AmortizationKind,
  DepositRenewalMode,
  ContractRow,
  NewContractInput,
  ContractPatch,
  ContractSettlePlan,
  ContractSettleInput,
  ContractSettleExecution,
  ContractSettleReceipt,
} from "../domain/ticketContract";

/** 實體化記出來的一筆（售票口④：store 拿它把規則的荷札帶到這筆上） */
export interface MaterializedRow {
  id: string;
  repeat_id: string;
}

export interface NewAccountInput {
  name: string; // trim 後非空，否則 RangeError（§4.3）
  group: AccountGroup;
  currency: string; // 已存在的幣別 code
  openingMinor: number | null; // 期初餘額；非 null 且非 0 ⇒ 同一批多一筆 adjust（品項「期初餘額」）
  occurredOn: string; // 期初那筆的日（store 給 todayKey）
  statementDay?: number | null; // 信用卡結帳日 1..28（非 card 群組自動清為 null）
  paymentDueDay?: number | null; // 信用卡繳款日 1..28（非 card 群組自動清為 null）
  autoPayAccountId?: string | null; // 信用卡預設扣款帳戶 id（非 card 群組自動清為 null）
}
export interface AccountPatch {
  name?: string;
  group?: AccountGroup;
  currency?: string; // 有帳 ⇒ RangeError
  statementDay?: number | null;
  paymentDueDay?: number | null;
  autoPayAccountId?: string | null;
}
export interface NewCategoryInput {
  kind: CategoryKind;
  name: string;
  parentId: string | null; // parent 必須是同 kind、還在、沒封存（含上層）的分類；不限層數（售票口④ 第二輪 D-票-78）
}
export interface NewCurrencyInput {
  code: string;
  name: string;
  decimals: number;
  rate: string; // parseRate 過的字串
}
export interface CurrencyPatch {
  name?: string;
  rate?: string; // 主幣別改 rate ⇒ RangeError
}

export interface TicketRepository {
  /* ── 起手 ── */
  /** 依 id 查起手三列（含墓碑），缺幾列補幾列＋各一筆完整 upsert op（父先：幣別、再分類）；回這次種了幾列（冪等；0-17） */
  ensureStarterRows(): Promise<number>;
  /** 兩個「未分類」以外的分類有幾列（含墓碑）：0 才種預設分類 */
  countCustomCategoriesIncludingDeleted(): Promise<number>;
  /** 兩個「未分類」以外一列都沒有（含墓碑）才種預設分類＋各一筆完整 upsert op；回這次種了幾列 */
  ensureDefaultCategories(): Promise<number>;

  /* ── 讀（一律未刪除；含封存） ── */
  /** position、code */
  listCurrencies(): Promise<CurrencyRow[]>;
  /** orderAccounts（§4.5）的順序 */
  listAccounts(): Promise<AccountRow[]>;
  /** kind、(parent_id IS NOT NULL)、position、created_at */
  listCategories(): Promise<CategoryRow[]>;
  /** 每個未刪帳戶（含封存）的餘額，帳戶幣別最小單位；SQL 聚合（§3.5-3）。沒有帳的帳戶＝0 */
  balances(): Promise<Record<string, number>>;
  /** occurred_on ∈ [fromDay, toDayExcl)；accountId 非 null ⇒ account_id 或 to_account_id 等於它；新到舊（§3.5-4） */
  listEntries(fromDay: string, toDayExcl: string, accountId: string | null): Promise<EntryRow[]>;
  getEntry(id: string): Promise<EntryRow | null>;
  /** 有沒有任何一筆未刪的帳（空帳本文案用） */
  hasAnyEntry(): Promise<boolean>;
  /** 最近建立的一筆非 adjust 未刪帳的 account_id；沒有＝null（0-29） */
  lastUsedAccountId(): Promise<string | null>;
  /** 該 kind 最近用過的分類 id（依該分類最近一筆的 created_at 遞減；排除未分類與已封存／已刪的分類） */
  recentCategoryIds(kind: CategoryKind, limit: number): Promise<string[]>;
  /**
   * 只讀・用量（磨光⑥ §2-3；記一筆的「常用」）：未刪、`occurred_on ≥ sinceDay` 的帳，各分類與各帳戶用了幾次。
   * 分類＝收支帳（kind income／expense）依 category_id 分組，排除未分類與已封存／已刪的分類，`last`＝最近一筆的 `occurred_on + " " + occurred_at`；
   * 帳戶＝非 adjust 的帳依 account_id 分組，轉帳另把 to_account_id 也算一次（兩邊都是它用過的帳戶）。沒用過的不出現。
   */
  usageSince(sinceDay: string): Promise<UsageSince>;

  /* ── 讀・第②階段「看帳」（②契約 §3.2；純讀、不經 serial） ── */
  /**
   * 結構條件的查詢（0-14）；關鍵字不在這裡（純函式 `matchesKeyword`）。全部條件為空＝全部未刪的帳。
   * 新到舊（同 listEntries 的 ORDER BY）。`categoryIds` 呼叫端已用 `categoryIdsIncluding` 展開成含子分類。
   */
  queryEntries(q: EntryQuery): Promise<EntryRow[]>;
  /** 一條路線的支出淨額（0-11 口徑：未刪、expense、route_id 直掛；退款抵回）：期間 [from, toExcl) 內與全部期間。沒有帳＝{ inRange: 0, allTime: 0 } */
  routeSpend(routeId: string, from: string, toExcl: string): Promise<{ inRange: number; allTime: number }>;
  // listEntryDays：0-3 定案選 (a)（主線日曆不填 calendarDayMarks，D-票-29）⇒ 契約 §3.2「選 (a) 就不加這個方法」，不加。

  /* ── 寫（每支＝一個 WriteBatch；匯入除外） ── */
  createEntry(input: NewEntryInput): Promise<EntryRow>;
  /** 回寫入後的列；沒有任何欄真的變 ⇒ 不寫、回原列 */
  updateEntry(id: string, patch: EntryPatch): Promise<EntryRow>;
  /** 第③階段（0-7-2）：那筆 repeat_id 非空且規則還在 ⇒ 同一批把 occurred_on 加進規則的 skipped_days（withSkipped）＋ upsert op */
  softDeleteEntry(id: string): Promise<void>;
  /** undo：deleted_at 改回 NULL（第③階段：同一批從 skipped_days 拿掉那一天） */
  restoreEntry(id: string): Promise<void>;

  /* ── v1.38：3A 無損搬移與分流、3B 刷卡分期 ── */
  /** 同步 pull 後重置 3A 存量無損搬移守門，讓下一筆讀取自動補搬新增的舊版列 */
  resetItemBackfill?(): void;
  /** 以單一 WriteBatch 建立 N 期分期帳，決定性 ID = ticketId("inst:" + groupId + ":" + index) */
  createInstallmentEntries(input: NewEntryInput, periods: number): Promise<EntryRow[]>;
  /** 依分期群組查詢全部未刪列（installment_index ASC, occurred_on ASC） */
  listInstallmentGroup(groupId: string): Promise<EntryRow[]>;
  /** 在單一 WriteBatch 軟刪整個分期群組（或 >= fromIndex 之期數），回傳被刪 ID 清單供復原 */
  softDeleteInstallmentGroup(groupId: string, fromIndex?: number): Promise<string[]>;
  /** 單一 WriteBatch 還原多筆軟刪帳目 */
  restoreEntries(ids: readonly string[]): Promise<void>;
  /** 舊帳隨筆分流小幫手：批次更新多筆帳目的 item 與 note，回傳實際異動筆數 */
  batchUpdateEntryTexts(updates: readonly { id: string; item: string; note: string }[]): Promise<number>;
  /** 取得全部未刪帳目（新到舊，無過濾條件） */
  listAllAliveEntries(): Promise<EntryRow[]>;
  createAccount(input: NewAccountInput): Promise<AccountRow>;
  updateAccount(id: string, patch: AccountPatch): Promise<void>;
  setAccountArchived(id: string, archived: boolean): Promise<void>;
  /** v1.28：軟刪已封存的帳戶（進最近刪除 30 天） */
  deleteAccount(id: string): Promise<void>;
  restoreAccount(id: string): Promise<void>;
  /** 同群組、未封存的鄰居互換 position；到邊界＝不動 */
  moveAccount(id: string, delta: 1 | -1): Promise<void>;
  /** 目標 − 目前 ≠ 0 ⇒ 一筆 adjust 並回它；＝0 ⇒ 不寫、回 null */
  adjustBalance(accountId: string, targetMinor: number, occurredOn: string, note: string): Promise<EntryRow | null>;
  createCategory(input: NewCategoryInput): Promise<CategoryRow>;
  renameCategory(id: string, name: string): Promise<void>;
  /**
   * 封存 ⇒ 它底下所有子孫（實際的樹，`categorySubtreeIds`）中還沒封存的一起、同一個 archived_at；取消封存 ⇒ 它＋與它同一刻被連帶封存的子孫
   * 一起回來（先前各自封存的不動）；未分類 ⇒ RangeError。父列被同步刪掉的子孫當頂層（D-票-62）。
   */
  setCategoryArchived(id: string, archived: boolean): Promise<void>;
  /** v1.28：軟刪已封存的分類（未分類 ⇒ RangeError；進最近刪除 30 天） */
  deleteCategory(id: string): Promise<void>;
  restoreCategory(id: string): Promise<void>;
  /** 同 kind、同層、未封存的鄰居互換 position（未分類不參與）；父分類已不在的子分類當主分類那一層（`effectiveParentId`，D-票-62） */
  moveCategory(id: string, delta: 1 | -1): Promise<void>;
  createCurrency(input: NewCurrencyInput): Promise<CurrencyRow>;
  updateCurrency(id: string, patch: CurrencyPatch): Promise<void>;
  /** v1.33（G4）：原子切換主幣別——更新 tk_currencies（is_main 與反算 rate_to_main）並重算歷史 tk_entries.main_minor、tk_budgets／tk_wishes 主幣別金額 */
  setMainCurrency(currencyCode: string): Promise<void>;

  /* ── 讀・第③階段「管帳」（③契約 §3.4） ── */
  /** 未刪的預算（含預設與所有月的覆寫）；position、month */
  listBudgets(): Promise<BudgetRow[]>;
  /** 未刪的規則（含暫停）；(paused_at IS NOT NULL), COALESCE(next_on, 9999-99-99), created_at */
  listRepeats(): Promise<RepeatRow[]>;
  // overBudgetDays：0-2 定案選 (a)（主線日曆不標超支日，D-票-32）⇒ 契約 §3.4「答 (b) 才加」，不加。

  /* ── 寫・預算（每支一個 WriteBatch） ── */
  /** 依 (scope, month) 算 id ⇒ INSERT … ON CONFLICT(id) DO UPDATE SET amount_minor, deleted_at = NULL, updated_at；amount ≤ 0 ⇒ RangeError；未分類／非支出分類 ⇒ RangeError */
  setBudget(scope: BudgetScope, month: string | null, amountMinor: number): Promise<BudgetRow>;
  /** 軟刪那一列（預設或某月覆寫）；移除預設時連同該對象所有月的覆寫一起軟刪（同一批）；回被刪的 id（給復原） */
  removeBudget(scope: BudgetScope, month: string | null): Promise<string[]>;
  /** 復原那一刀（預設列與月覆寫；ids＝`removeBudget` 回的或清單的 `LostItem.ids`）；沒刪或不存在的略過；一批 */
  restoreBudget(ids: readonly string[]): Promise<void>;

  /* ── 寫・定期帳（0-6～0-8） ── */
  /** 驗證（§4.3 錯誤表）→ 新列（next_on = firstFixedDate(rule, rule.start)）；回列 */
  createRepeat(input: NewRepeatInput): Promise<RepeatRow>;
  /** 模板或規則變了 ⇒ 寫；規則變了 ⇒ next_on = nextOpenRun(新規則, skipped_days, today)（0-8；D-票-83）；沒變 ⇒ 不寫、回原列 */
  updateRepeat(id: string, patch: RepeatPatch, today: string): Promise<RepeatRow>;
  /**
   * 暫停：paused_at = now；開始：paused_at = NULL＋next_on＝resumeNextOn——手建的（或開始過的）＝nextOpenRun(rule, skipped_days, today)（明天起）、
   * 早期從財務管家匯入、從沒開始過的規則 next_on 不動（＝當時匯入帶進來的 NEXT_DATE，✎-8；匯入功能已拿掉，既有的列照舊）。「從沒開始過」＝neverStarted(repeat, entries)（含墓碑）
   */
  setRepeatPaused(id: string, paused: boolean, today: string): Promise<void>;
  /** 提前跳過下一班（D-票-82，planSkipNext）：那天寫進 skipped_days、游標往後推；已暫停、已結束 ⇒ RangeError。回被跳過的那天（給 toast 的「復原」） */
  skipNextRepeat(id: string): Promise<string>;
  /** 取消跳過（planUnskip）：從 skipped_days 拿掉那天、游標退回那天；那天本來就不在裡面 ⇒ 不寫 */
  unskipRepeat(id: string, day: string): Promise<void>;
  softDeleteRepeat(id: string): Promise<void>;
  /** toast 的 6 秒「復原」：只清 deleted_at（沒有間隔，班次不用動） */
  restoreRepeat(id: string): Promise<void>;
  /** 失物招領撿回定期帳：清 deleted_at＋`repeatPickUpCols`（刪除期間的班次不補、帳活著的班從 skipped_days 拿掉） */
  pickUpRepeat(id: string, today: string): Promise<void>;
  /** 撿回這條規則時 next_on、skipped_days 該是什麼（只讀；快照撿回把它併進整列） */
  repeatPickUpCols(r: RepeatRow, today: string): Promise<{ next_on: string | null; skipped_days: string }>;
  /** 把一筆既有的帳連到規則（「設成定期」後）：tk_entries.repeat_id = id */
  linkEntryToRepeat(entryId: string, repeatId: string): Promise<void>;
  /**
   * 實體化（契約 0-6-3）：reconcile（0-7-3）→ 算班次（planMaterialize）→ 查本機已有的 id（**含墓碑**）→ 插入＋推游標。
   * 一次呼叫＝一個或多個 WriteBatch（帳每 IMPORT_CHUNK 筆一批）；**只對本機不存在的 id 發 op**。
   * 回報數字給 toast／除錯；blocked＝規則 id → 人話原因。整支在 store 的 serial() 裡跑。
   */
  materializeRepeats(
    today: string,
    dayStartHour: number,
  ): Promise<{ inserted: number; reconciled: number; blocked: { id: string; reason: string }[]; rows: MaterializedRow[] }>;

  /* ═══ 售票口④（契約 §5、§6、§8；Stage 0 資料席） ═══ */

  /* ── 排序：搬到第 index 個（拖曳用；上下移照舊 moveAccount／moveCategory）。整組寫（#101，同 planSwap 的骨架） ── */
  /** 同群組、未封存的帳戶裡搬到第 index 個（0 起算、夾到範圍內）；位置沒變＝不寫 */
  moveAccountTo(id: string, index: number): Promise<void>;
  /** 同 kind、同層、未封存的分類裡搬到第 index 個（層＝effectiveParentId，同 moveCategory）；未分類不動 */
  moveCategoryTo(id: string, index: number): Promise<void>;
  /**
   * 「移到…」換上層（售票口④ 第二輪 D-票-78；拖曳換歸屬也走這支）：newParentId null＝頂層；index＝在新的那一層排第幾（省略＝最後）。
   * 推導照 `planMoveUnder`（domain，兩份 repo 共用）：防環（不能移到自己或自己的子孫底下）、同 kind、未分類不能動也不能當上層、
   * 封存的不能動也不能當上層（含上層封存）——不合 ⇒ RangeError（`moveUnderError` 那句）。一個 WriteBatch：它的 parent_id＋
   * 兩邊兄弟組整組 position（#101）。上層沒變＝等於 moveCategoryTo(id, index)。
   */
  moveCategoryUnder(id: string, newParentId: string | null, index?: number): Promise<void>;

  /* ── 讀 ── */
  /** 還在的帳、備註非空（TRIM 後）、不是精算（系統寫的備註）：note、occurred_on、kind、category_id（備註記憶的來源；順序不保證） */
  listNoteUses(): Promise<NoteUse[]>;
  /** 依 id 讀還在的帳（願望「已買」要那筆的日期與金額）；不在的不回；順序不保證 */
  getEntries(ids: readonly string[]): Promise<EntryRow[]>;

  /* ── 願望（tk_wishes；每支一個 WriteBatch） ── */
  /** 未刪的願望（含已買）；position、created_at、id */
  listWishes(): Promise<WishRow[]>;
  /** 新的排在想買清單最上面（position＝現有最小 − 1）；名稱空 ⇒ RangeError */
  createWish(input: NewWishInput): Promise<WishRow>;
  /** 只寫真的變了的欄；沒變＝不寫、回原列 */
  updateWish(id: string, patch: WishPatch): Promise<WishRow>;
  /** 買了：entry_id＝那筆、bought_at＝現在；entryId null＝清掉（回到想買） */
  setWishBought(id: string, entryId: string | null): Promise<void>;
  /** 實現成車票／路線／日記／時間塊：target_kind＋target_id＝開出的記錄、bought_at＝現在；null＝清掉（回到等候） */
  setWishTarget(id: string, target: { kind: WishTargetKind; id: string } | null): Promise<void>;
  /** 實現去向的活性與標籤（只回還活著的；key＝target_id；node 的 kind＝route／ticket…、日記＝note、時間塊＝block） */
  getWishTargets(refs: readonly { target_kind: WishTargetKind; target_id: string }[]): Promise<Record<string, WishTargetInfo>>;
  softDeleteWish(id: string): Promise<void>;
  restoreWish(id: string): Promise<void>;
  /** 在「等候」那一組（entry_id／target_id 都沒指到還在的記錄）裡搬到第 index 個；整組寫 */
  moveWishTo(id: string, index: number): Promise<void>;

  /* ── 候車室種類（wr_kinds；0019、D-主-519。起手五列由 ensureStarterRows 依固定 id 補種、含墓碑判斷） ── */
  /** 未刪的種類；position（＝番線號）、created_at、id */
  listWishKinds(): Promise<WishKindRow[]>;
  /** 新的排最後（position＝現有最大 ＋ 1＝下一個番線）；名稱空、動作不認得 ⇒ RangeError */
  createWishKind(input: NewWishKindInput): Promise<WishKindRow>;
  /** 只寫真的變了的欄；沒變＝不寫、回原列 */
  updateWishKind(id: string, patch: WishKindPatch): Promise<WishKindRow>;
  /** 還有未刪的願望掛著（含實現過的）⇒ RangeError（kindInUse）；擋刪比把願望變孤兒安全 */
  softDeleteWishKind(id: string): Promise<void>;
  restoreWishKind(id: string): Promise<void>;
  /** 搬到第 index 個；整組寫 position */
  moveWishKindTo(id: string, index: number): Promise<void>;

  /* ── 常用票種（tk_templates；每支一個 WriteBatch） ── */
  /** 未刪的常用票種；position、created_at、id */
  listTemplates(): Promise<TemplateRow[]>;
  /** 排在最後（position＝現有最大 + 1）；名稱空、kind 不對 ⇒ RangeError */
  createTemplate(input: NewTemplateInput): Promise<TemplateRow>;
  /** 只寫真的變了的欄；沒變＝不寫、回原列 */
  updateTemplate(id: string, patch: TemplatePatch): Promise<TemplateRow>;
  softDeleteTemplate(id: string): Promise<void>;
  restoreTemplate(id: string): Promise<void>;
  /** 搬到第 index 個；整組寫 */
  moveTemplateTo(id: string, index: number): Promise<void>;

  /* ── 長線金融合約匣（tk_contracts；v1.43 · 4A，0030；每支一個 WriteBatch） ── */
  /** 未刪的金融合約；依 status（active → settled → archived）、position、created_at、id 排序 */
  listContracts(): Promise<ContractRow[]>;
  getContract(id: string): Promise<ContractRow | null>;
  createContract(input: NewContractInput): Promise<ContractRow>;
  updateContract(id: string, patch: ContractPatch): Promise<ContractRow>;
  /** 遵守 #101 整組重寫 position */
  reorderContracts(orderedIds: readonly string[]): Promise<void>;
  /** 同狀態群組內搬到第 index 個（0 起算），遵守 #101 整組重寫 position */
  moveContractTo(id: string, index: number): Promise<void>;
  softDeleteContract(id: string): Promise<void>;
  restoreContract(id: string): Promise<void>;
  /** 單一 WriteBatch 原子執行合約到期／扣款／本息攤還入帳，回傳收據供 6 秒復原 */
  settleContract(input: ContractSettleExecution): Promise<ContractSettleReceipt>;
  /** 單一 WriteBatch 原子復原剛執行的合約結算：軟刪產生的帳目並還原合約快照 */
  undoContractSettle(receipt: ContractSettleReceipt): Promise<void>;
}

export const ticketRepo: TicketRepository = MOCK_MODE
  ? new MemoryTicketRepository({ seedDemo: !WIPED_MODE })
  : new SqliteTicketRepository();
