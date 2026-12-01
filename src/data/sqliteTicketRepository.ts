/**
 * 售票口線的 SQLite 實作（車次①契約 §3.5；甲席）。
 *
 * 寫法照 `sqliteTimetableRepository.ts`（`newWriteBatch → b.stmts.push → addOp → runWriteBatch`）：每支公開寫入＝
 * 讀現況 → domain 純函式推導（`buildEntryRow`／`applyEntryPatch`／`adjustRow`，與 mock 同一套）→
 * 一個 `WriteBatch` 落。資料語句與 op 同批、軟刪除、時間一律 `nowUtcIso()`（24 字元 ISO）。
 *
 * - op 的 cols（§3.5-1）：新列＝§3.2 白名單**完整列**（`deleted_at: null`）；改列＝真的改到的欄＋`updated_at`
 *   （值相同的欄不寫、不送 op；全部相同整筆跳過——逐欄 LWW，重新戳沒改的欄會蓋掉另一台的改動）；
 *   軟刪＝`delete` op `{ deleted_at, updated_at }`；復原＝`upsert` op `{ deleted_at: null, updated_at }`。
 * - 外鍵父先子後（0-15）：同一批內帳戶先於帳、主分類先於子分類；定期帳實體化的帳每 `IMPORT_CHUNK` 筆一批（0-21）。
 * - 起手三列（0-17）：依 id 查（含墓碑），缺幾列補幾列，幣別在前。
 * - 對 `./ticketRepository` 只用 `import type`（執行期不循環）。
 * - 第③階段（③契約 §3.5；甲席 Stage 1）：預算 upsert（`BUDGET_UPSERT`）、定期規則的寫入、實體化（reconcile → 查既有含墓碑 →
 *   只插沒有的 → 推游標）、`softDeleteEntry`／`restoreEntry` 同一批連動 `skipped_days`——推導全走 `ticketPlan.ts` 的純函式，與 mock 同義。
 * - 售票口④（Stage 0 資料席）：願望（tk_wishes）與常用票種（tk_templates）的讀寫、帳戶／分類／願望／常用票種的「搬到第 k 個」
 *   （`planMoveTo`，與 planSwap 同一個整組寫骨架）、備註歷史 `listNoteUses`；實體化多回記出來的那幾筆（store 帶規則的荷札）。
 *   推導走 `ticketAids.ts`（`buildWishRow`／`applyWishPatch`／`buildTemplateRow`／`applyTemplatePatch`），與 mock 同義。
 * - 售票口④ 第二輪（D-票-78）：分類不限層數（createCategory 不再擋第三層）；「移到…」`moveCategoryUnder` 與封存連帶整棵的推導
 *   走 domain（`planMoveUnder`／`categorySubtreeIds`），與 mock 同義。0 migration。
 */
import type Database from "@tauri-apps/plugin-sql";
import { getDb, nowUtcIso, uuid } from "../lib/db";
import { newWriteBatch, runWriteBatch, type SyncTable, type WriteBatch } from "./syncRepository";
import {
  CURRENCY_NAMES,
  IMPORT_CHUNK,
  DEFAULT_CATEGORIES,
  STARTER_CATEGORIES,
  STARTER_CURRENCY,
  UNCAT_EXPENSE_ID,
  UNCAT_INCOME_ID,
  adjustRow,
  applyEntryPatch,
  buildEntryRow,
  currencyCode,
  categoryArchivedUp,
  categorySubtreeIds,
  effectiveParentId,
  orderAccounts,
  parseRate,
  planAdjust,
  planMoveTo,
  planMoveUnder,
  planSetMainCurrency,
  shiftOccurredAt,
  ticketId,
  type AccountRow,
  type CategoryKind,
  type CategoryRow,
  type CurrencyRow,
  type EntryCtx,
  type EntryPatch,
  type EntryRow,
  type NewEntryInput,
  type UsageSince,
} from "../domain/ticket";
import {
  applyRepeatPatch,
  assertBudgetScope,
  budgetId,
  budgetRow,
  buildRepeatRow,
  materializeId,
  liveFixedRule,
  parseFixedRule,
  parseSkipped,
  planMaterialize,
  pickUpRepeatCols,
  planSkipNext,
  planUnskip,
  resumeNextOn,
  skippedEntryIds,
  scanFrom,
  scopeKey,
  scopeOf,
  shiftDayOf,
  withSkipped,
  type BudgetRow,
  type BudgetScope,
  type NewRepeatInput,
  type RepeatPatch,
  type RepeatRow,
} from "../domain/ticketPlan";
import { projectFixed } from "../domain/repeat";
import {
  AIDS_TEXT,
  applyTemplatePatch,
  applyWishKindPatch,
  applyWishPatch,
  buildTemplateRow,
  buildWishKindRow,
  buildWishRow,
  byPosition,
  WR_KIND_SEEDS,
  type NewTemplateInput,
  type NewWishInput,
  type NewWishKindInput,
  type NoteUse,
  type TemplatePatch,
  type TemplateRow,
  type WishKindPatch,
  type WishKindRow,
  type WishPatch,
  type WishRow,
  type WishTargetInfo,
  type WishTargetKind,
} from "../domain/ticketAids";
import { todayKey } from "../lib/date";
import { matchesQuery } from "../domain/ticketView";
import { planInstallmentSlices } from "../domain/ticketInstallment";
import { clampCardDay } from "../domain/ticketCardCycle";
import {
  applyContractPatch,
  buildContractRow,
  contractOrder,
  diffContractCols,
  planContractSettle,
  planReorderContracts,
  type AmortizationKind,
  type ContractKind,
  type ContractPatch,
  type ContractRow,
  type ContractSettleExecution,
  type ContractSettleReceipt,
  type ContractStatus,
  type DepositRenewalMode,
  type NewContractInput,
} from "../domain/ticketContract";
import type {
  AccountPatch,
  CurrencyPatch,
  EntryQuery,
  MaterializedRow,
  NewAccountInput,
  NewCategoryInput,
  NewCurrencyInput,
  TicketRepository,
} from "./ticketRepository";

const ALIVE = "deleted_at IS NULL";
/** `queryEntries` 的 `category_id IN (…)` 最多拼幾個參數（SQLite 預設上限 999，留餘裕給其他條件）；超過就改在 TS 補篩 */
const IN_LIMIT = 500;

/** §3.2 白名單（同步的「主人資料」欄；device_id／synced_at 不同步）。新列的 op 送這些欄的完整值。 */
const CUR_COLS = ["code", "name", "decimals", "rate_to_main", "is_main", "position", "created_at", "updated_at", "deleted_at"] as const;
const ACC_COLS = [
  "name",
  "group_key",
  "currency",
  "position",
  "archived_at",
  "statement_day",
  "payment_due_day",
  "auto_pay_account_id",
  "created_at",
  "updated_at",
  "deleted_at",
] as const;
const CAT_COLS = ["kind", "name", "parent_id", "position", "archived_at", "created_at", "updated_at", "deleted_at"] as const;
const ENT_COLS = [
  "kind",
  "occurred_on",
  "occurred_at",
  "account_id",
  "to_account_id",
  "category_id",
  "amount_minor",
  "currency",
  "main_minor",
  "account_minor",
  "to_amount_minor",
  "item",
  "note",
  "fee_minor",
  "fee_main_minor",
  "installment_group_id",
  "installment_index",
  "installment_total",
  "route_id",
  "repeat_id", // 第③階段（③契約 0-3）
  "import_id",
  "import_source",
  "import_utime",
  "created_at",
  "updated_at",
  "deleted_at",
] as const;
/** 第③階段（③契約 §3.2）：與 ticket.rs 的 TK_BUDGETS_COLS／TK_REPEATS_COLS 逐字相同 */
const BUD_COLS = [
  "kind",
  "category_id",
  "month",
  "amount_minor",
  "position",
  "import_id",
  "import_source",
  "import_utime",
  "created_at",
  "updated_at",
  "deleted_at",
] as const;
const REP_COLS = [
  "kind",
  "account_id",
  "to_account_id",
  "category_id",
  "amount_minor",
  "currency",
  "item",
  "note",
  "fee_minor",
  "route_id",
  "rule",
  "hhmm",
  "next_on",
  "paused_at",
  "skipped_days",
  "position",
  "import_id",
  "import_source",
  "import_utime",
  "created_at",
  "updated_at",
  "deleted_at",
] as const;

/** 售票口④（0016）＋壬 候車室（0019 加 kind_id／target_kind／target_id）：與 ticket.rs 的 TK_WISHES_COLS／TK_TEMPLATES_COLS／WR_KINDS_COLS 逐字相同 */
const WISH_COLS = ["name", "amount_minor", "note", "category_id", "position", "entry_id", "bought_at", "kind_id", "target_kind", "target_id", "created_at", "updated_at", "deleted_at"] as const;
const WR_KIND_COLS = ["name", "action", "position", "created_at", "updated_at", "deleted_at"] as const;
const TPL_COLS = [
  "name",
  "kind",
  "amount_minor",
  "currency",
  "account_id",
  "to_account_id",
  "category_id",
  "item",
  "note",
  "fee_minor",
  "route_id",
  "position",
  "created_at",
  "updated_at",
  "deleted_at",
] as const;

const CON_COLS = [
  "kind",
  "name",
  "status",
  "currency",
  "contract_account_id",
  "linked_account_id",
  "category_id",
  "route_id",
  "principal_minor",
  "remaining_principal_minor",
  "payment_minor",
  "rate_text",
  "cycle_months",
  "amortization_kind",
  "renewal_mode",
  "start_on",
  "maturity_on",
  "next_on",
  "payment_day",
  "total_periods",
  "paid_periods",
  "last_settled_on",
  "note",
  "position",
  "created_at",
  "updated_at",
  "deleted_at",
] as const;

type TkTable =
  | "tk_currencies"
  | "tk_accounts"
  | "tk_categories"
  | "tk_entries"
  | "tk_budgets"
  | "tk_repeats"
  | "tk_wishes"
  | "tk_templates"
  | "wr_kinds"
  | "tk_contracts";

const COLS_OF: Record<TkTable, readonly string[]> = {
  tk_currencies: CUR_COLS,
  tk_accounts: ACC_COLS,
  tk_categories: CAT_COLS,
  tk_entries: ENT_COLS,
  tk_budgets: BUD_COLS,
  tk_repeats: REP_COLS,
  tk_wishes: WISH_COLS,
  tk_templates: TPL_COLS,
  wr_kinds: WR_KIND_COLS,
  tk_contracts: CON_COLS,
};
/** 預算的 upsert（③契約 §3.5-2）：重設同一個預算＝同一列、復活墓碑 */
const BUDGET_UPSERT = "DO UPDATE SET amount_minor = excluded.amount_minor, deleted_at = NULL, updated_at = excluded.updated_at";
const REPEAT_GONE = "這筆定期帳已經刪除了";
const WISH_GONE = AIDS_TEXT.wishGone;
const TEMPLATE_GONE = AIDS_TEXT.templateGone;
const CONTRACT_GONE = "這份金融合約已經刪除了";

/** 陣列切段（`IN (…)` 不超過 `IN_LIMIT` 個參數、寫入每 `IMPORT_CHUNK` 筆一批） */
function chunks<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

const isUncat = (id: string): boolean => id === UNCAT_INCOME_ID || id === UNCAT_EXPENSE_ID;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** 往批次裡加一筆 op（＝sync_outbox 一列＋每個 col 一筆 sync_cells 戳記） */
function addOp(b: WriteBatch, tbl: SyncTable, rowId: string, op: "upsert" | "delete", cols: Record<string, unknown>): void {
  b.ops.push({ tbl, row_id: rowId, op, cols });
}

/** 白名單欄的完整值（新列的 op 用） */
function fullCols(tbl: TkTable, row: object): Record<string, unknown> {
  const r = row as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const c of COLS_OF[tbl]) out[c] = r[c] === undefined ? null : r[c];
  return out;
}

/**
 * 新列：`INSERT (id, 白名單欄) … ON CONFLICT(id) <onConflict>`＋完整列 upsert op。
 * `onConflict` 預設 `DO NOTHING`（確定性 id 的列兩台各建只留一列；起手三列、定期帳實體化）。
 */
function pushInsert<T extends { id: string }>(b: WriteBatch, tbl: TkTable, row: T, onConflict = "DO NOTHING"): void {
  const cols = fullCols(tbl, row);
  const names = Object.keys(cols);
  const ph = names.map((_, i) => `$${i + 2}`).join(", ");
  b.stmts.push({
    sql: `INSERT INTO ${tbl} (id, ${names.join(", ")}) VALUES ($1, ${ph}) ON CONFLICT(id) ${onConflict}`,
    args: [row.id, ...names.map((n) => cols[n])],
  });
  addOp(b, tbl as SyncTable, row.id, "upsert", cols);
}

/** 改列：`UPDATE … SET <cols>`＋upsert op（cols 已含 updated_at；空 ⇒ 不寫） */
function pushUpdate(b: WriteBatch, tbl: TkTable, id: string, cols: Record<string, unknown>, where = ""): void {
  const names = Object.keys(cols);
  if (!names.length) return;
  const sets = names.map((n, i) => `${n} = $${i + 1}`).join(", ");
  b.stmts.push({
    sql: `UPDATE ${tbl} SET ${sets} WHERE id = $${names.length + 1}${where}`,
    args: [...names.map((n) => cols[n]), id],
  });
  addOp(b, tbl as SyncTable, id, "upsert", cols);
}

/**
 * 鄰居互換（先把整組 position 攤成 0..n-1，再換；與 mock 的 swapIn 同義）⇒ 回「整組」每列的 { id, position }。
 * 值沒變的列也要回：逐欄 LWW 下只送變了的 2 列，兩台各排同一組時各拿走自己動過的列，合出來不是任何一台的版本（#101）；
 * 整組每列同批同 hlc 都送，hlc 較大那台就在每一列都贏。順手把歷史撞號／間隙正規化成 0..n-1。
 */
function planSwap<T extends { id: string; position: number }>(list: T[], id: string, delta: 1 | -1): { id: string; position: number }[] {
  const i = list.findIndex((x) => x.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= list.length) return [];
  const next = list.map((_x, k) => k);
  next[i] = j;
  next[j] = i;
  return list.map((x, k) => ({ id: x.id, position: next[k] }));
}

/** plugin-sql 對 INTEGER 回 number；EXISTS 回 0/1 */
const truthy = (v: unknown): boolean => v === 1 || v === true || v === "1";

const normEntry = (r: EntryRow): EntryRow => (r.item === null || r.item === undefined ? { ...r, item: "" } : r);
const normRepeat = (r: RepeatRow): RepeatRow => (r.item === null || r.item === undefined ? { ...r, item: "" } : r);
const normTemplate = (r: TemplateRow): TemplateRow => (r.item === null || r.item === undefined ? { ...r, item: "" } : r);
const normContract = (r: ContractRow): ContractRow => ({
  ...r,
  kind: (r.kind as ContractKind) ?? "deposit",
  status: (r.status as ContractStatus) ?? "active",
  contract_account_id: r.contract_account_id ?? null,
  linked_account_id: r.linked_account_id ?? null,
  category_id: r.category_id ?? null,
  route_id: r.route_id ?? null,
  principal_minor: Number(r.principal_minor ?? 0),
  remaining_principal_minor: Number(r.remaining_principal_minor ?? 0),
  payment_minor: Number(r.payment_minor ?? 0),
  rate_text: r.rate_text ?? "",
  cycle_months: Number(r.cycle_months ?? 12),
  amortization_kind: (r.amortization_kind as AmortizationKind) ?? "equal_payment",
  renewal_mode: (r.renewal_mode as DepositRenewalMode) ?? "return",
  maturity_on: r.maturity_on ?? null,
  next_on: r.next_on ?? null,
  payment_day: r.payment_day === null || r.payment_day === undefined ? null : Number(r.payment_day),
  total_periods: r.total_periods === null || r.total_periods === undefined ? null : Number(r.total_periods),
  paid_periods: Number(r.paid_periods ?? 0),
  last_settled_on: r.last_settled_on ?? null,
  note: r.note ?? "",
  position: Number(r.position ?? 0),
  device_id: r.device_id ?? null,
  synced_at: r.synced_at ?? null,
  deleted_at: r.deleted_at ?? null,
});

export class SqliteTicketRepository implements TicketRepository {
  private itemBackfilled = false;
  private itemBackfillPromise: Promise<void> | null = null;

  /** 同步 pull 後重置 3A 存量無損搬移守門 */
  resetItemBackfill(): void {
    this.itemBackfilled = false;
    this.itemBackfillPromise = null;
  }

  /**
   * 3A 存量無損搬移（多機同步 LWW 安全）：純本機 SQL 將尚未搬移的 `item IS NULL` 舊版列補寫 `item = note, note = ''`，
   * **不寫 sync_outbox、不改 updated_at**。冪等懶執行。
   */
  private async ensureItemBackfill(db: Database): Promise<void> {
    if (this.itemBackfilled) return;
    if (!this.itemBackfillPromise) {
      this.itemBackfillPromise = (async () => {
        const [eHit, rHit, tHit] = await Promise.all([
          db.select<{ x: number }[]>(`SELECT 1 AS x FROM tk_entries WHERE item IS NULL LIMIT 1`),
          db.select<{ x: number }[]>(`SELECT 1 AS x FROM tk_repeats WHERE item IS NULL LIMIT 1`),
          db.select<{ x: number }[]>(`SELECT 1 AS x FROM tk_templates WHERE item IS NULL LIMIT 1`),
        ]);
        if (eHit.length) await db.execute(`UPDATE tk_entries SET item = note, note = '' WHERE item IS NULL`);
        if (rHit.length) await db.execute(`UPDATE tk_repeats SET item = note, note = '' WHERE item IS NULL`);
        if (tHit.length) await db.execute(`UPDATE tk_templates SET item = note, note = '' WHERE item IS NULL`);
        this.itemBackfilled = true;
      })().finally(() => {
        this.itemBackfillPromise = null;
      });
    }
    await this.itemBackfillPromise;
  }

  /* ───────── 內部 ───────── */

  private async commit(db: Database, b: WriteBatch): Promise<void> {
    if (!b.stmts.length && !b.ops.length) return;
    await runWriteBatch(db, b.stmts, b.ops);
  }

  /** 情境（§3.5-6）：未刪的帳戶、分類、幣別 */
  private async ctx(db: Database): Promise<EntryCtx> {
    const [accs, cats, curs] = await Promise.all([
      db.select<AccountRow[]>(`SELECT * FROM tk_accounts WHERE ${ALIVE}`),
      db.select<CategoryRow[]>(`SELECT * FROM tk_categories WHERE ${ALIVE}`),
      db.select<CurrencyRow[]>(`SELECT * FROM tk_currencies WHERE ${ALIVE}`),
    ]);
    const accById: Record<string, AccountRow> = {};
    const catById: Record<string, CategoryRow> = {};
    const curByCode: Record<string, CurrencyRow> = {};
    for (const a of accs) accById[a.id] = a;
    for (const c of cats) catById[c.id] = c;
    for (const c of curs) curByCode[c.code] = c;
    return { accById, catById, curByCode };
  }

  /** 含墓碑 */
  private async entryRow(db: Database, id: string): Promise<EntryRow | null> {
    const rows = await db.select<EntryRow[]>(`SELECT * FROM tk_entries WHERE id = $1`, [id]);
    return rows[0] ? normEntry(rows[0]) : null;
  }

  private async accountOrThrow(db: Database, id: string): Promise<AccountRow> {
    const rows = await db.select<AccountRow[]>(`SELECT * FROM tk_accounts WHERE id = $1 AND ${ALIVE}`, [id]);
    if (!rows[0]) throw new RangeError("這個帳戶已經不在了");
    return rows[0];
  }

  private async categoryOrThrow(db: Database, id: string): Promise<CategoryRow> {
    const rows = await db.select<CategoryRow[]>(`SELECT * FROM tk_categories WHERE id = $1 AND ${ALIVE}`, [id]);
    if (!rows[0]) throw new RangeError("這個分類已經不在了");
    return rows[0];
  }

  /** 同群組（未刪）的下一個 position */
  private async nextAccountPosition(db: Database, group: string): Promise<number> {
    const rows = await db.select<{ m: number | null }[]>(
      `SELECT MAX(position) AS m FROM tk_accounts WHERE group_key = $1 AND ${ALIVE}`,
      [group],
    );
    return (rows[0]?.m ?? -1) + 1;
  }

  /** §3.5-3 的單帳戶版（含手續費） */
  private async balanceOf(db: Database, accountId: string): Promise<number> {
    const rows = await db.select<{ balance: number | null }[]>(
      `SELECT
         COALESCE((SELECT SUM(CASE
           WHEN e.kind IN ('expense','transfer') THEN -(e.account_minor + COALESCE(e.fee_minor, 0))
           WHEN e.kind = 'income' THEN (e.account_minor - COALESCE(e.fee_minor, 0))
           ELSE e.account_minor
         END)
                   FROM tk_entries e WHERE e.account_id = $1 AND e.deleted_at IS NULL), 0)
       + COALESCE((SELECT SUM(e.to_amount_minor)
                   FROM tk_entries e WHERE e.to_account_id = $1 AND e.kind = 'transfer' AND e.deleted_at IS NULL), 0) AS balance`,
      [accountId],
    );
    return Number(rows[0]?.balance ?? 0);
  }

  /* ───────── 起手 ───────── */

  async ensureStarterRows(): Promise<number> {
    const db = await getDb();
    // 不加 deleted_at 條件：墓碑也算「在」（0-17；幣別分類三列本來不能刪，候車室種類可刪＝刪了不回來）
    const curHit = await db.select<{ id: string }[]>(`SELECT id FROM tk_currencies WHERE id = $1`, [STARTER_CURRENCY.id]);
    const catHit = await db.select<{ id: string }[]>(`SELECT id FROM tk_categories WHERE id IN ($1, $2)`, [
      STARTER_CATEGORIES[0].id,
      STARTER_CATEGORIES[1].id,
    ]);
    const kindHit = await db.select<{ id: string }[]>(
      `SELECT id FROM wr_kinds WHERE id IN (${WR_KIND_SEEDS.map((_, i) => `$${i + 1}`).join(", ")})`,
      WR_KIND_SEEDS.map((k) => k.id),
    );
    const have = new Set<string>([...curHit, ...catHit, ...kindHit].map((r) => r.id));
    const now = nowUtcIso();
    const stamp = { created_at: now, updated_at: now, deleted_at: null };
    const b = newWriteBatch();
    let n = 0;
    if (!have.has(STARTER_CURRENCY.id)) {
      pushInsert(b, "tk_currencies", { ...STARTER_CURRENCY, ...stamp });
      n++;
    }
    for (const c of STARTER_CATEGORIES) {
      if (have.has(c.id)) continue;
      pushInsert(b, "tk_categories", { ...c, archived_at: null, ...stamp });
      n++;
    }
    for (const k of WR_KIND_SEEDS) {
      if (have.has(k.id)) continue;
      pushInsert(b, "wr_kinds", { ...k, ...stamp });
      n++;
    }
    await this.commit(db, b);
    return n;
  }

  async countCustomCategoriesIncludingDeleted(): Promise<number> {
    const db = await getDb();
    const rows = await db.select<{ n: number }[]>(`SELECT COUNT(*) AS n FROM tk_categories WHERE id NOT IN ($1, $2)`, [
      STARTER_CATEGORIES[0].id,
      STARTER_CATEGORIES[1].id,
    ]);
    return rows[0]?.n ?? 0;
  }

  async ensureDefaultCategories(): Promise<number> {
    if ((await this.countCustomCategoriesIncludingDeleted()) > 0) return 0;
    const db = await getDb();
    const now = nowUtcIso();
    const b = newWriteBatch();
    for (const c of DEFAULT_CATEGORIES) {
      pushInsert(b, "tk_categories", { ...c, archived_at: null, created_at: now, updated_at: now, deleted_at: null });
    }
    await this.commit(db, b);
    return DEFAULT_CATEGORIES.length;
  }

  /* ───────── 讀 ───────── */

  async listCurrencies(): Promise<CurrencyRow[]> {
    const db = await getDb();
    return db.select<CurrencyRow[]>(`SELECT * FROM tk_currencies WHERE ${ALIVE} ORDER BY position, code`);
  }

  async listAccounts(): Promise<AccountRow[]> {
    const db = await getDb();
    return orderAccounts(await db.select<AccountRow[]>(`SELECT * FROM tk_accounts WHERE ${ALIVE}`));
  }

  async listCategories(): Promise<CategoryRow[]> {
    const db = await getDb();
    return db.select<CategoryRow[]>(
      `SELECT * FROM tk_categories WHERE ${ALIVE} ORDER BY kind, (parent_id IS NOT NULL), position, created_at`,
    );
  }

  async balances(): Promise<Record<string, number>> {
    const db = await getDb();
    const rows = await db.select<{ id: string; balance: number | null }[]>(
      `SELECT a.id AS id,
         COALESCE((SELECT SUM(CASE
           WHEN e.kind IN ('expense','transfer') THEN -(e.account_minor + COALESCE(e.fee_minor, 0))
           WHEN e.kind = 'income' THEN (e.account_minor - COALESCE(e.fee_minor, 0))
           ELSE e.account_minor
         END)
                   FROM tk_entries e WHERE e.account_id = a.id AND e.deleted_at IS NULL), 0)
       + COALESCE((SELECT SUM(e.to_amount_minor)
                   FROM tk_entries e WHERE e.to_account_id = a.id AND e.kind = 'transfer' AND e.deleted_at IS NULL), 0) AS balance
       FROM tk_accounts a WHERE a.deleted_at IS NULL`,
    );
    const out: Record<string, number> = {};
    for (const r of rows) out[r.id] = Number(r.balance ?? 0);
    return out;
  }

  async listEntries(fromDay: string, toDayExcl: string, accountId: string | null): Promise<EntryRow[]> {
    const db = await getDb();
    await this.ensureItemBackfill(db);
    const acc = accountId === null ? "" : ` AND (account_id = $3 OR to_account_id = $3)`;
    const args: unknown[] = accountId === null ? [fromDay, toDayExcl] : [fromDay, toDayExcl, accountId];
    const rows = await db.select<EntryRow[]>(
      `SELECT * FROM tk_entries WHERE ${ALIVE} AND occurred_on >= $1 AND occurred_on < $2${acc}
       ORDER BY occurred_on DESC, occurred_at DESC, created_at DESC, id DESC`,
      args,
    );
    return rows.map(normEntry);
  }

  /* ── 第②階段「看帳」的讀（②契約 §3.2；純讀，不寫 op） ── */

  /**
   * 結構條件查詢（0-14）：條件為空的子句不拼；ORDER BY 同 `listEntries`（＝`newestFirst`）。
   * `IN (…)` 的參數個數隨陣列長度拼；`category_id` 超過 `IN_LIMIT` 個就不拼那一句、改在 TS 用 `matchesQuery`
   * 補篩（結果與 SQL 版同義，ticket-view-logic 測試 24 鎖兩條路同結果）。關鍵字不在這裡（`matchesKeyword`）。
   */
  async queryEntries(q: EntryQuery): Promise<EntryRow[]> {
    const db = await getDb();
    await this.ensureItemBackfill(db);
    const args: unknown[] = [];
    const arg = (v: unknown): string => {
      args.push(v);
      return `$${args.length}`;
    };
    const where: string[] = [ALIVE];
    if (q.from !== null) where.push(`occurred_on >= ${arg(q.from)}`);
    if (q.toExcl !== null) where.push(`occurred_on < ${arg(q.toExcl)}`);
    if (q.accountId !== null) {
      const p = arg(q.accountId);
      where.push(`(account_id = ${p} OR to_account_id = ${p})`);
    }
    const catInSql = q.categoryIds.length > 0 && q.categoryIds.length <= IN_LIMIT;
    if (catInSql) where.push(`category_id IN (${q.categoryIds.map(arg).join(", ")})`);
    if (q.kinds.length > 0) where.push(`kind IN (${q.kinds.map(arg).join(", ")})`);
    if (q.routeId === "none") where.push(`route_id IS NULL`);
    else if (q.routeId !== null) where.push(`route_id = ${arg(q.routeId)}`);
    const rows = (await db.select<EntryRow[]>(
      `SELECT * FROM tk_entries WHERE ${where.join(" AND ")}
       ORDER BY occurred_on DESC, occurred_at DESC, created_at DESC, id DESC`,
      args,
    )).map(normEntry);
    return q.categoryIds.length > IN_LIMIT ? rows.filter((e) => matchesQuery(e, q)) : rows;
  }

  /** 路線花費（0-11）：直掛該路線的 expense `main_minor + fee_main_minor` 淨額；期間內與全部。SQL 聚合，沒有帳＝ 0／0 */
  async routeSpend(routeId: string, from: string, toExcl: string): Promise<{ inRange: number; allTime: number }> {
    const db = await getDb();
    const rows = await db.select<{ in_range: number | null; all_time: number | null }[]>(
      `SELECT
         COALESCE(SUM(CASE WHEN occurred_on >= $2 AND occurred_on < $3 THEN (main_minor + COALESCE(fee_main_minor, 0)) END), 0) AS in_range,
         COALESCE(SUM(main_minor + COALESCE(fee_main_minor, 0)), 0) AS all_time
       FROM tk_entries
       WHERE ${ALIVE} AND kind = 'expense' AND route_id = $1`,
      [routeId, from, toExcl],
    );
    return { inRange: Number(rows[0]?.in_range ?? 0), allTime: Number(rows[0]?.all_time ?? 0) };
  }

  async getEntry(id: string): Promise<EntryRow | null> {
    const db = await getDb();
    await this.ensureItemBackfill(db);
    const rows = await db.select<EntryRow[]>(`SELECT * FROM tk_entries WHERE id = $1 AND ${ALIVE}`, [id]);
    return rows[0] ? normEntry(rows[0]) : null;
  }

  async hasAnyEntry(): Promise<boolean> {
    const db = await getDb();
    const rows = await db.select<{ x: number }[]>(`SELECT EXISTS(SELECT 1 FROM tk_entries WHERE ${ALIVE}) AS x`);
    return truthy(rows[0]?.x);
  }

  async lastUsedAccountId(): Promise<string | null> {
    const db = await getDb();
    const rows = await db.select<{ account_id: string }[]>(
      `SELECT account_id FROM tk_entries WHERE ${ALIVE} AND kind <> 'adjust'
       ORDER BY created_at DESC, occurred_on DESC, occurred_at DESC, id DESC LIMIT 1`,
    );
    return rows[0]?.account_id ?? null;
  }

  async recentCategoryIds(kind: CategoryKind, limit: number): Promise<string[]> {
    const db = await getDb();
    // 每個分類取「最新」那一筆（created_at → occurred_on → occurred_at → id；匯入列 created_at 全同，靠後三者破平手），再依同一順序排
    const rows = await db.select<{ id: string }[]>(
      `SELECT id FROM (
         SELECT e.category_id AS id, e.created_at AS ca, e.occurred_on AS oo, e.occurred_at AS oa, e.id AS eid,
                ROW_NUMBER() OVER (PARTITION BY e.category_id
                                   ORDER BY e.created_at DESC, e.occurred_on DESC, e.occurred_at DESC, e.id DESC) AS rn
         FROM tk_entries e JOIN tk_categories c ON c.id = e.category_id
         WHERE e.deleted_at IS NULL AND e.kind = $1 AND c.deleted_at IS NULL AND c.archived_at IS NULL
           AND c.id NOT IN ($2, $3)
       ) WHERE rn = 1
       ORDER BY ca DESC, oo DESC, oa DESC, eid DESC LIMIT $4`,
      [kind, UNCAT_INCOME_ID, UNCAT_EXPENSE_ID, limit],
    );
    return rows.map((r) => r.id);
  }

  async usageSince(sinceDay: string): Promise<UsageSince> {
    const db = await getDb();
    const [cats, accs] = await Promise.all([
      db.select<{ id: string; n: number; last: string }[]>(
        `SELECT e.category_id AS id, COUNT(*) AS n, MAX(e.occurred_on || ' ' || e.occurred_at) AS last
         FROM tk_entries e JOIN tk_categories c ON c.id = e.category_id
         WHERE e.deleted_at IS NULL AND e.kind IN ('income', 'expense') AND e.occurred_on >= $1
           AND c.deleted_at IS NULL AND c.archived_at IS NULL AND c.id NOT IN ($2, $3)
         GROUP BY e.category_id`,
        [sinceDay, UNCAT_INCOME_ID, UNCAT_EXPENSE_ID],
      ),
      // 轉帳的兩端各算一次；校正（adjust）不是「用」帳戶，不算
      db.select<{ id: string; n: number }[]>(
        `SELECT id, COUNT(*) AS n FROM (
           SELECT account_id AS id FROM tk_entries WHERE deleted_at IS NULL AND kind <> 'adjust' AND occurred_on >= $1
           UNION ALL
           SELECT to_account_id AS id FROM tk_entries
           WHERE deleted_at IS NULL AND kind = 'transfer' AND to_account_id IS NOT NULL AND occurred_on >= $1
         ) GROUP BY id`,
        [sinceDay],
      ),
    ]);
    return {
      categories: cats.map((r) => ({ id: r.id, n: Number(r.n), last: String(r.last) })),
      accounts: accs.map((r) => ({ id: r.id, n: Number(r.n) })),
    };
  }

  /* ───────── 寫：帳 ───────── */

  async createEntry(input: NewEntryInput): Promise<EntryRow> {
    const db = await getDb();
    await this.ensureItemBackfill(db);
    const row = buildEntryRow(input, await this.ctx(db), { id: uuid(), nowIso: nowUtcIso() });
    const b = newWriteBatch();
    pushInsert(b, "tk_entries", row, "DO NOTHING");
    await this.commit(db, b);
    return row;
  }

  async updateEntry(id: string, patch: EntryPatch): Promise<EntryRow> {
    const db = await getDb();
    await this.ensureItemBackfill(db);
    const row = await this.entryRow(db, id);
    if (!row || row.deleted_at !== null) throw new RangeError("這一筆已經刪除了");
    const res = applyEntryPatch(row, patch, await this.ctx(db), nowUtcIso());
    if (Object.keys(res.cols).length === 0) return row;
    const b = newWriteBatch();
    pushUpdate(b, "tk_entries", id, res.cols, ` AND ${ALIVE}`);
    await this.commit(db, b);
    return res.row;
  }

  async createInstallmentEntries(input: NewEntryInput, periods: number): Promise<EntryRow[]> {
    if (input.kind !== "expense") throw new RangeError("只有支出可以分期");
    const db = await getDb();
    await this.ensureItemBackfill(db);
    const ctx = await this.ctx(db);
    const groupId = input.installmentGroupId ?? uuid();
    const slices = planInstallmentSlices({
      totalAmountMinor: input.amountMinor,
      periods,
      firstOccurredOn: input.occurredOn,
      feeMinor: input.feeMinor ?? null,
    });
    const nowIso = nowUtcIso();
    const b = newWriteBatch();
    const rows: EntryRow[] = [];
    const { override: _omitOverride, ...baseInput } = input;
    void _omitOverride;
    for (const slice of slices) {
      const id = ticketId("inst:" + groupId + ":" + slice.index);
      const row = buildEntryRow(
        {
          ...baseInput,
          amountMinor: slice.amountMinor,
          feeMinor: slice.feeMinor,
          occurredOn: slice.occurredOn,
          occurredAt: shiftOccurredAt(input.occurredAt, input.occurredOn, slice.occurredOn),
          installmentGroupId: groupId,
          installmentIndex: slice.index,
          installmentTotal: slice.total,
        },
        ctx,
        { id, nowIso },
      );
      pushInsert(b, "tk_entries", row, "DO NOTHING");
      rows.push(row);
    }
    await this.commit(db, b);
    return rows;
  }

  async listInstallmentGroup(groupId: string): Promise<EntryRow[]> {
    const db = await getDb();
    await this.ensureItemBackfill(db);
    const rows = await db.select<EntryRow[]>(
      `SELECT * FROM tk_entries WHERE ${ALIVE} AND installment_group_id = $1
       ORDER BY COALESCE(installment_index, 0) ASC, occurred_on ASC, created_at ASC, id ASC`,
      [groupId],
    );
    return rows.map(normEntry);
  }

  async softDeleteInstallmentGroup(groupId: string, fromIndex?: number): Promise<string[]> {
    const db = await getDb();
    await this.ensureItemBackfill(db);
    const rows = (
      fromIndex !== undefined
        ? await db.select<EntryRow[]>(
            `SELECT * FROM tk_entries WHERE ${ALIVE} AND installment_group_id = $1 AND COALESCE(installment_index, 0) >= $2`,
            [groupId, fromIndex],
          )
        : await db.select<EntryRow[]>(`SELECT * FROM tk_entries WHERE ${ALIVE} AND installment_group_id = $1`, [groupId])
    ).map(normEntry);
    if (!rows.length) return [];
    const now = nowUtcIso();
    const b = newWriteBatch();
    for (const row of rows) {
      b.stmts.push({ sql: `UPDATE tk_entries SET deleted_at = $1, updated_at = $1 WHERE id = $2`, args: [now, row.id] });
      addOp(b, "tk_entries", row.id, "delete", { deleted_at: now, updated_at: now });
      await this.touchSkipped(db, b, row, true, now);
    }
    await this.commit(db, b);
    return rows.map((r) => r.id);
  }

  async restoreEntries(ids: readonly string[]): Promise<void> {
    const unique = Array.from(new Set(ids));
    if (!unique.length) return;
    const db = await getDb();
    await this.ensureItemBackfill(db);
    const now = nowUtcIso();
    const b = newWriteBatch();
    for (const part of chunks(unique, IN_LIMIT)) {
      const ph = part.map((_, i) => `$${i + 1}`).join(", ");
      const rows = (
        await db.select<EntryRow[]>(`SELECT * FROM tk_entries WHERE deleted_at IS NOT NULL AND id IN (${ph})`, part as unknown[])
      ).map(normEntry);
      for (const row of rows) {
        pushUpdate(b, "tk_entries", row.id, { deleted_at: null, updated_at: now });
        await this.touchSkipped(db, b, row, false, now);
      }
    }
    await this.commit(db, b);
  }

  async batchUpdateEntryTexts(updates: readonly { id: string; item: string; note: string }[]): Promise<number> {
    if (!updates.length) return 0;
    const db = await getDb();
    await this.ensureItemBackfill(db);
    const existing = new Map<string, EntryRow>();
    for (const part of chunks(Array.from(new Set(updates.map((u) => u.id))), IN_LIMIT)) {
      const ph = part.map((_, i) => `$${i + 1}`).join(", ");
      const rows = await db.select<EntryRow[]>(`SELECT * FROM tk_entries WHERE ${ALIVE} AND id IN (${ph})`, part as unknown[]);
      for (const r of rows) existing.set(r.id, normEntry(r));
    }
    const now = nowUtcIso();
    const b = newWriteBatch();
    let changed = 0;
    for (const u of updates) {
      const cur = existing.get(u.id);
      if (!cur) continue;
      const cols: Record<string, unknown> = {};
      if (u.item !== cur.item) cols.item = u.item;
      if (u.note !== cur.note) cols.note = u.note;
      if (!Object.keys(cols).length) continue;
      cols.updated_at = now;
      pushUpdate(b, "tk_entries", u.id, cols, ` AND ${ALIVE}`);
      existing.set(u.id, { ...cur, item: u.item, note: u.note, updated_at: now });
      changed++;
    }
    await this.commit(db, b);
    return changed;
  }

  async listAllAliveEntries(): Promise<EntryRow[]> {
    return this.queryEntries({ from: null, toExcl: null, accountId: null, categoryIds: [], kinds: [], routeId: null });
  }

  async softDeleteEntry(id: string): Promise<void> {
    const db = await getDb();
    const row = await this.entryRow(db, id);
    if (!row || row.deleted_at !== null) return;
    const now = nowUtcIso();
    const b = newWriteBatch();
    b.stmts.push({ sql: `UPDATE tk_entries SET deleted_at = $1, updated_at = $1 WHERE id = $2`, args: [now, id] });
    addOp(b, "tk_entries", id, "delete", { deleted_at: now, updated_at: now });
    await this.touchSkipped(db, b, row, true, now); // 第③階段（③契約 0-7-2）：同一批記進規則的 skipped_days
    await this.commit(db, b);
  }

  async restoreEntry(id: string): Promise<void> {
    const db = await getDb();
    const row = await this.entryRow(db, id);
    if (!row || row.deleted_at === null) return;
    const now = nowUtcIso();
    const b = newWriteBatch();
    pushUpdate(b, "tk_entries", id, { deleted_at: null, updated_at: now });
    await this.touchSkipped(db, b, row, false, now);
    await this.commit(db, b);
  }

  /**
   * 那筆 repeat_id 非空且規則還在 ⇒ 同一批 skipped_days 加／減那一班＋upsert op（值沒變就不寫；與 mock 的 touchSkipped 同義）。
   * 記的是**班次日**（shiftDayOf；帳改過日期也找得回原本那班），對不上（「設成定期」連上的那筆）就不碰（修正-資料，評審 R13／R14）。
   * 規則是 tombstone 就不碰：改它的欄算一筆編輯，碰上另一台併發刪規則時會觸發「編輯勝刪除」把規則復活（沙盒 F-2）。
   * 活著的帳留在 skipped_days 的那一班，由撿回規則（`repeatPickUpCols`）一次拿掉。
   */
  private async touchSkipped(db: Database, b: WriteBatch, row: EntryRow, add: boolean, now: string): Promise<void> {
    if (!row.repeat_id) return;
    const rs = await db.select<RepeatRow[]>(`SELECT * FROM tk_repeats WHERE id = $1 AND ${ALIVE}`, [row.repeat_id]);
    const r = rs[0];
    if (!r) return;
    const day = shiftDayOf(r, row, todayKey(0));
    if (day === null) return;
    const next = withSkipped(r.skipped_days, day, add);
    if (next === r.skipped_days) return;
    pushUpdate(b, "tk_repeats", r.id, { skipped_days: next, updated_at: now }, ` AND ${ALIVE}`);
  }

  /* ───────── 寫：帳戶 ───────── */

  async createAccount(input: NewAccountInput): Promise<AccountRow> {
    const db = await getDb();
    const name = input.name.trim();
    if (!name) throw new RangeError("帳戶名稱不能是空的");
    const ctx = await this.ctx(db);
    if (!ctx.curByCode[input.currency]) throw new RangeError(`沒有這個幣別：${input.currency}`);
    const nowIso = nowUtcIso();
    const isCard = input.group === "card";
    const row: AccountRow = {
      id: uuid(),
      name,
      group_key: input.group,
      currency: input.currency,
      position: await this.nextAccountPosition(db, input.group),
      archived_at: null,
      statement_day: isCard ? clampCardDay(input.statementDay) : null,
      payment_due_day: isCard ? clampCardDay(input.paymentDueDay) : null,
      auto_pay_account_id: isCard && input.autoPayAccountId ? input.autoPayAccountId : null,
      device_id: null,
      created_at: nowIso,
      updated_at: nowIso,
      synced_at: null,
      deleted_at: null,
    };
    const b = newWriteBatch();
    pushInsert(b, "tk_accounts", row);
    if (input.openingMinor !== null && input.openingMinor !== 0) {
      await this.ensureItemBackfill(db);
      // 期初餘額：同一批、帳戶之後（外鍵父先子後）
      const opening = adjustRow({
        account: row,
        amountMinor: input.openingMinor,
        occurredOn: input.occurredOn,
        nowIso,
        note: "期初餘額",
        id: uuid(),
        curByCode: ctx.curByCode,
      });
      pushInsert(b, "tk_entries", opening);
    }
    await this.commit(db, b);
    return row;
  }

  async updateAccount(id: string, patch: AccountPatch): Promise<void> {
    const db = await getDb();
    const a = await this.accountOrThrow(db, id);
    const cols: Record<string, unknown> = {};
    if (patch.name !== undefined) {
      const name = patch.name.trim();
      if (!name) throw new RangeError("帳戶名稱不能是空的");
      if (name !== a.name) cols.name = name;
    }
    if (patch.currency !== undefined && patch.currency !== a.currency) {
      const ctx = await this.ctx(db);
      if (!ctx.curByCode[patch.currency]) throw new RangeError(`沒有這個幣別：${patch.currency}`);
      const used = await db.select<{ x: number }[]>(
        `SELECT EXISTS(SELECT 1 FROM tk_entries WHERE ${ALIVE} AND (account_id = $1 OR to_account_id = $1)) AS x`,
        [id],
      );
      if (truthy(used[0]?.x)) throw new RangeError("這個帳戶已經有帳，幣別不能改");
      cols.currency = patch.currency;
    }
    const nextGroup = patch.group ?? a.group_key;
    if (patch.group !== undefined && patch.group !== a.group_key) {
      cols.group_key = patch.group;
      cols.position = await this.nextAccountPosition(db, patch.group);
    }
    if (nextGroup === "card") {
      if (patch.statementDay !== undefined) {
        const v = clampCardDay(patch.statementDay);
        if (v !== a.statement_day) cols.statement_day = v;
      }
      if (patch.paymentDueDay !== undefined) {
        const v = clampCardDay(patch.paymentDueDay);
        if (v !== a.payment_due_day) cols.payment_due_day = v;
      }
      if (patch.autoPayAccountId !== undefined) {
        const v = patch.autoPayAccountId && patch.autoPayAccountId !== id ? patch.autoPayAccountId : null;
        if (v !== a.auto_pay_account_id) cols.auto_pay_account_id = v;
      }
    } else {
      if (a.statement_day !== null) cols.statement_day = null;
      if (a.payment_due_day !== null) cols.payment_due_day = null;
      if (a.auto_pay_account_id !== null) cols.auto_pay_account_id = null;
    }
    if (!Object.keys(cols).length) return;
    cols.updated_at = nowUtcIso();
    const b = newWriteBatch();
    pushUpdate(b, "tk_accounts", id, cols);
    await this.commit(db, b);
  }

  async setAccountArchived(id: string, archived: boolean): Promise<void> {
    const db = await getDb();
    const a = await this.accountOrThrow(db, id);
    if ((a.archived_at !== null) === archived) return;
    const now = nowUtcIso();
    const b = newWriteBatch();
    pushUpdate(b, "tk_accounts", id, { archived_at: archived ? now : null, updated_at: now });
    await this.commit(db, b);
  }

  async deleteAccount(id: string): Promise<void> {
    await this.softDeleteIn("tk_accounts", id);
  }

  async restoreAccount(id: string): Promise<void> {
    await this.restoreIn("tk_accounts", id);
  }

  /** 同群組、未封存的帳戶（顯示順序）——moveAccount／moveAccountTo 共用 */
  private async accountSibs(db: Database, id: string): Promise<AccountRow[]> {
    const a = await this.accountOrThrow(db, id);
    const sibs = await db.select<AccountRow[]>(
      `SELECT * FROM tk_accounts WHERE ${ALIVE} AND archived_at IS NULL AND group_key = $1`,
      [a.group_key],
    );
    return orderAccounts(sibs);
  }

  /** 整組寫 position（#101）：每列一個 upsert op、同一批；moves 空＝不寫 */
  private async writePositions(db: Database, tbl: TkTable, moves: readonly { id: string; position: number }[]): Promise<void> {
    if (!moves.length) return;
    const now = nowUtcIso();
    const b = newWriteBatch();
    for (const m of moves) pushUpdate(b, tbl, m.id, { position: m.position, updated_at: now });
    await this.commit(db, b);
  }

  async moveAccount(id: string, delta: 1 | -1): Promise<void> {
    const db = await getDb();
    await this.writePositions(db, "tk_accounts", planSwap(await this.accountSibs(db, id), id, delta));
  }

  async moveAccountTo(id: string, index: number): Promise<void> {
    const db = await getDb();
    await this.writePositions(db, "tk_accounts", planMoveTo(await this.accountSibs(db, id), id, index));
  }

  async adjustBalance(accountId: string, targetMinor: number, occurredOn: string, note: string): Promise<EntryRow | null> {
    const db = await getDb();
    const a = await this.accountOrThrow(db, accountId);
    const d = planAdjust(await this.balanceOf(db, accountId), targetMinor);
    if (d === null) return null;
    const ctx = await this.ctx(db);
    const row = adjustRow({ account: a, amountMinor: d, occurredOn, nowIso: nowUtcIso(), note, id: uuid(), curByCode: ctx.curByCode });
    const b = newWriteBatch();
    pushInsert(b, "tk_entries", row);
    await this.commit(db, b);
    return row;
  }

  /* ───────── 寫：分類 ───────── */

  async createCategory(input: NewCategoryInput): Promise<CategoryRow> {
    const db = await getDb();
    const name = input.name.trim();
    if (!name) throw new RangeError("分類名稱不能是空的");
    if (input.parentId !== null) {
      if (isUncat(input.parentId)) throw new RangeError("「未分類」下面不能建子分類");
      const p = await this.categoryOrThrow(db, input.parentId);
      if (p.kind !== input.kind) throw new RangeError("這個分類不屬於目前的收支類型");
    }
    // 不限層數（售票口④ 第二輪 D-票-78）；排在那一層（實際的樹，含父已不在而升上來的）最後
    const all = await db.select<CategoryRow[]>(`SELECT * FROM tk_categories WHERE ${ALIVE} AND kind = $1`, [input.kind]);
    const byId: Record<string, CategoryRow> = {};
    for (const x of all) byId[x.id] = x;
    const pRow = input.parentId === null ? null : byId[input.parentId];
    if (pRow && categoryArchivedUp(pRow, byId)) throw new RangeError("封存的分類底下不能建子分類");
    let max = -1;
    for (const x of all) if (!isUncat(x.id) && effectiveParentId(x, byId) === input.parentId) max = Math.max(max, x.position);
    const nowIso = nowUtcIso();
    const row: CategoryRow = {
      id: uuid(),
      kind: input.kind,
      name,
      parent_id: input.parentId,
      position: max + 1,
      archived_at: null,
      device_id: null,
      created_at: nowIso,
      updated_at: nowIso,
      synced_at: null,
      deleted_at: null,
    };
    const b = newWriteBatch();
    pushInsert(b, "tk_categories", row);
    await this.commit(db, b);
    return row;
  }

  async renameCategory(id: string, name: string): Promise<void> {
    if (isUncat(id)) throw new RangeError("「未分類」不能改名或封存");
    const db = await getDb();
    const c = await this.categoryOrThrow(db, id);
    const n = name.trim();
    if (!n) throw new RangeError("分類名稱不能是空的");
    if (n === c.name) return;
    const b = newWriteBatch();
    pushUpdate(b, "tk_categories", id, { name: n, updated_at: nowUtcIso() });
    await this.commit(db, b);
  }

  async setCategoryArchived(id: string, archived: boolean): Promise<void> {
    if (isUncat(id)) throw new RangeError("「未分類」不能改名或封存");
    const db = await getDb();
    const c = await this.categoryOrThrow(db, id);
    // 底下整棵（不限層數，D-票-78）：實際的樹（effectiveParentId），不含自己
    const all = await db.select<CategoryRow[]>(`SELECT * FROM tk_categories WHERE ${ALIVE} AND kind = $1`, [c.kind]);
    const byId: Record<string, CategoryRow> = {};
    for (const x of all) byId[x.id] = x;
    const kids = categorySubtreeIds(id, all).slice(1).map((k) => byId[k]).filter((k): k is CategoryRow => !!k);
    const now = nowUtcIso();
    const b = newWriteBatch();
    if (archived) {
      if (c.archived_at !== null) return;
      // 它與它未封存的子孫同一個 archived_at（取消封存時靠這個值認出「連帶封存」的那些）
      pushUpdate(b, "tk_categories", id, { archived_at: now, updated_at: now });
      for (const k of kids) if (k.archived_at === null) pushUpdate(b, "tk_categories", k.id, { archived_at: now, updated_at: now });
    } else {
      if (c.archived_at === null) return;
      const was = c.archived_at;
      pushUpdate(b, "tk_categories", id, { archived_at: null, updated_at: now });
      for (const k of kids) if (k.archived_at === was) pushUpdate(b, "tk_categories", k.id, { archived_at: null, updated_at: now });
    }
    await this.commit(db, b);
  }

  async deleteCategory(id: string): Promise<void> {
    if (isUncat(id)) throw new RangeError("「未分類」不能刪除");
    await this.softDeleteIn("tk_categories", id);
  }

  async restoreCategory(id: string): Promise<void> {
    await this.restoreIn("tk_categories", id);
  }

  async moveCategory(id: string, delta: 1 | -1): Promise<void> {
    if (isUncat(id)) return;
    const db = await getDb();
    await this.writePositions(db, "tk_categories", planSwap(await this.categorySibs(db, id), id, delta));
  }

  async moveCategoryTo(id: string, index: number): Promise<void> {
    if (isUncat(id)) return;
    const db = await getDb();
    await this.writePositions(db, "tk_categories", planMoveTo(await this.categorySibs(db, id), id, index));
  }

  async moveCategoryUnder(id: string, newParentId: string | null, index?: number): Promise<void> {
    const db = await getDb();
    const c = isUncat(id) ? null : await this.categoryOrThrow(db, id);
    // 各 kind 都讀：目標是別 kind 的要報「不屬於目前的收支類型」，不是「不在了」
    const all = c ? await db.select<CategoryRow[]>(`SELECT * FROM tk_categories WHERE ${ALIVE}`) : [];
    // 推導與檢查全在 domain（mock 同一支）；未分類 ⇒ planMoveUnder 丟「「未分類」不能移動」
    const plan = planMoveUnder(all, id, newParentId, index);
    const now = nowUtcIso();
    // 每一列併成一筆 update：搬的那個（parent）、斷環的那幾個（parent＝null，planMoveUnder 註解）、兩邊兄弟組的 position
    const rows = new Map<string, Record<string, unknown>>();
    const colsOf = (rid: string): Record<string, unknown> => {
      let cols = rows.get(rid);
      if (!cols) rows.set(rid, (cols = { updated_at: now }));
      return cols;
    };
    if (plan.parent !== undefined) colsOf(id).parent_id = plan.parent;
    for (const bid of plan.breaks) colsOf(bid).parent_id = null;
    for (const m of plan.moves) colsOf(m.id).position = m.position;
    const b = newWriteBatch();
    for (const [rid, cols] of rows) pushUpdate(b, "tk_categories", rid, cols);
    await this.commit(db, b);
  }

  /** 同 kind、同層（effectiveParentId）、未封存的分類（顯示順序）——moveCategory／moveCategoryTo 共用 */
  private async categorySibs(db: Database, id: string): Promise<CategoryRow[]> {
    const c = await this.categoryOrThrow(db, id);
    // 找兄弟看「實際掛在哪一層」（D-票-62）：父列已不在的子分類跟主分類同一層，與 categoryForest 的顯示一致
    const all = await db.select<CategoryRow[]>(
      `SELECT * FROM tk_categories WHERE ${ALIVE} AND kind = $1 AND id NOT IN ($2, $3)`,
      [c.kind, UNCAT_INCOME_ID, UNCAT_EXPENSE_ID],
    );
    const byId: Record<string, CategoryRow> = {};
    for (const x of all) byId[x.id] = x;
    const level = effectiveParentId(c, byId);
    const sibs = all.filter((x) => x.archived_at === null && effectiveParentId(x, byId) === level);
    sibs.sort((a, b) => a.position - b.position || cmp(a.created_at, b.created_at) || cmp(a.id, b.id));
    return sibs;
  }

  /* ───────── 寫：幣別 ───────── */

  async createCurrency(input: NewCurrencyInput): Promise<CurrencyRow> {
    const db = await getDb();
    const code = currencyCode(input.code);
    const id = ticketId("currency:" + code);
    const prevRows = await db.select<CurrencyRow[]>(`SELECT * FROM tk_currencies WHERE id = $1`, [id]);
    const prev = prevRows[0] ?? null;
    if (prev && prev.deleted_at === null) throw new RangeError(`已經有 ${code} 了`);
    const rate = parseRate(input.rate);
    const max = await db.select<{ m: number | null }[]>(`SELECT MAX(position) AS m FROM tk_currencies WHERE ${ALIVE}`);
    const nowIso = nowUtcIso();
    const row: CurrencyRow = {
      id,
      code,
      name: input.name.trim() || (CURRENCY_NAMES[code] ?? code),
      decimals: Number.isInteger(input.decimals) && input.decimals >= 0 ? input.decimals : 2,
      rate_to_main: rate,
      is_main: 0,
      position: (max[0]?.m ?? -1) + 1,
      device_id: null,
      created_at: prev ? prev.created_at : nowIso,
      updated_at: nowIso,
      synced_at: null,
      deleted_at: null,
    };
    const b = newWriteBatch();
    // 確定性 id：之前刪過的同幣別 ⇒ 覆寫整列、復活（created_at 保留原值）
    pushInsert(
      b,
      "tk_currencies",
      row,
      `DO UPDATE SET code = excluded.code, name = excluded.name, decimals = excluded.decimals,
         rate_to_main = excluded.rate_to_main, is_main = excluded.is_main, position = excluded.position,
         updated_at = excluded.updated_at, deleted_at = NULL`,
    );
    await this.commit(db, b);
    return row;
  }

  async updateCurrency(id: string, patch: CurrencyPatch): Promise<void> {
    const db = await getDb();
    const rows = await db.select<CurrencyRow[]>(`SELECT * FROM tk_currencies WHERE id = $1 AND ${ALIVE}`, [id]);
    const c = rows[0];
    if (!c) throw new RangeError(`沒有這個幣別：${id}`);
    const cols: Record<string, unknown> = {};
    if (patch.rate !== undefined) {
      if (c.is_main === 1) throw new RangeError("主幣別的匯率固定是 1");
      const rate = parseRate(patch.rate);
      if (rate !== c.rate_to_main) cols.rate_to_main = rate;
    }
    if (patch.name !== undefined && patch.name.trim() && patch.name.trim() !== c.name) cols.name = patch.name.trim();
    if (!Object.keys(cols).length) return;
    cols.updated_at = nowUtcIso();
    const b = newWriteBatch();
    pushUpdate(b, "tk_currencies", id, cols);
    await this.commit(db, b);
  }

  async setMainCurrency(codeInput: string): Promise<void> {
    const db = await getDb();
    await this.ensureItemBackfill(db);
    const [currencies, accounts, entries, budgets, wishes] = await Promise.all([
      db.select<CurrencyRow[]>(`SELECT * FROM tk_currencies WHERE ${ALIVE}`),
      db.select<AccountRow[]>(`SELECT * FROM tk_accounts WHERE ${ALIVE}`),
      db.select<EntryRow[]>(`SELECT * FROM tk_entries WHERE ${ALIVE}`),
      db.select<BudgetRow[]>(`SELECT * FROM tk_budgets WHERE ${ALIVE}`),
      db.select<WishRow[]>(`SELECT * FROM tk_wishes WHERE ${ALIVE} AND amount_minor IS NOT NULL`),
    ]);
    const nowIso = nowUtcIso();
    const plan = planSetMainCurrency({
      targetCode: codeInput,
      currencies,
      accounts,
      entries: entries.map(normEntry),
      budgets,
      wishes,
      nowIso,
    });
    const b = newWriteBatch();
    for (const c of plan.currencies) pushUpdate(b, "tk_currencies", c.id, c.cols);
    for (const e of plan.entries) {
      const cols: Record<string, unknown> = { main_minor: e.main_minor, updated_at: e.updated_at };
      if (e.fee_main_minor !== undefined) cols.fee_main_minor = e.fee_main_minor;
      pushUpdate(b, "tk_entries", e.id, cols);
    }
    for (const bd of plan.budgets) pushUpdate(b, "tk_budgets", bd.id, { amount_minor: bd.amount_minor, updated_at: bd.updated_at });
    for (const w of plan.wishes) pushUpdate(b, "tk_wishes", w.id, { amount_minor: w.amount_minor, updated_at: w.updated_at });
    await this.commit(db, b);
  }

  /* ───────── 第③階段「管帳」：預算（③契約 §3.4、§3.5-2） ───────── */

  async listBudgets(): Promise<BudgetRow[]> {
    const db = await getDb();
    // 與 mock 同序：position → month（預設 '' 在前）→ id
    return db.select<BudgetRow[]>(`SELECT * FROM tk_budgets WHERE ${ALIVE} ORDER BY position, COALESCE(month, ''), id`);
  }

  /**
   * 依 (scope, month) 算 id（0-4）⇒ `INSERT … ON CONFLICT(id) DO UPDATE SET amount_minor, deleted_at = NULL, updated_at`。
   * 已有這一列（含墓碑）⇒ 用它的 position／created_at／import_* 組完整列：本機 DO UPDATE 只改三欄，op 的完整列與本機一致
   * （不然另一台會收到新的 position／created_at，兩台不同）。op＝完整列 upsert（復活另一台的墓碑＝「重設同一個預算」）。
   */
  async setBudget(scope: BudgetScope, month: string | null, amountMinor: number): Promise<BudgetRow> {
    if (!Number.isInteger(amountMinor) || amountMinor <= 0) throw new RangeError("預算要是大於 0 的金額");
    const db = await getDb();
    assertBudgetScope(scope, (await this.ctx(db)).catById);
    const id = budgetId(scope, month);
    const now = nowUtcIso();
    const prevRows = await db.select<BudgetRow[]>(`SELECT * FROM tk_budgets WHERE id = $1`, [id]);
    const prev = prevRows[0] ?? null;
    let row: BudgetRow;
    if (prev) row = { ...prev, amount_minor: amountMinor, deleted_at: null, updated_at: now };
    else {
      const max = await db.select<{ m: number | null }[]>(`SELECT MAX(position) AS m FROM tk_budgets WHERE ${ALIVE}`);
      row = budgetRow(scope, month, amountMinor, (max[0]?.m ?? -1) + 1, now);
    }
    const b = newWriteBatch();
    pushInsert(b, "tk_budgets", row, BUDGET_UPSERT);
    await this.commit(db, b);
    return row;
  }

  /** 軟刪那一列；移除預設（month null）⇒ 連同該對象所有月的覆寫一起軟刪（同一批，每列一個 delete op） */
  async restoreBudget(ids: readonly string[]): Promise<void> {
    if (!ids.length) return;
    const db = await getDb();
    const b = newWriteBatch();
    const now = nowUtcIso();
    for (const part of chunks(ids, IN_LIMIT)) {
      const marks = part.map((_, i) => `$${i + 1}`).join(",");
      const rows = await db.select<{ id: string }[]>(`SELECT id FROM tk_budgets WHERE deleted_at IS NOT NULL AND id IN (${marks})`, [...part]);
      for (const r of rows) pushUpdate(b, "tk_budgets", r.id, { deleted_at: null, updated_at: now });
    }
    await this.commit(db, b);
  }

  async removeBudget(scope: BudgetScope, month: string | null): Promise<string[]> {
    const db = await getDb();
    const key = scopeKey(scope);
    const alive = await db.select<BudgetRow[]>(`SELECT * FROM tk_budgets WHERE ${ALIVE}`);
    const hit = alive.filter((r) => scopeKey(scopeOf(r)) === key && (month === null || r.month === month));
    if (!hit.length) return [];
    const now = nowUtcIso();
    const b = newWriteBatch();
    for (const r of hit) {
      b.stmts.push({ sql: `UPDATE tk_budgets SET deleted_at = $1, updated_at = $1 WHERE id = $2`, args: [now, r.id] });
      addOp(b, "tk_budgets", r.id, "delete", { deleted_at: now, updated_at: now });
    }
    await this.commit(db, b);
    return hit.map((r) => r.id);
  }

  /* ───────── 第③階段「管帳」：定期帳（③契約 §3.4、§3.5-3～6、0-6～0-8） ───────── */

  /** 未刪的規則（含暫停）：進行中在前、依 next_on（沒有下一班在最後）、created_at、id（＝ ticketPlan.repeatOrder） */
  async listRepeats(): Promise<RepeatRow[]> {
    const db = await getDb();
    await this.ensureItemBackfill(db);
    const rows = await db.select<RepeatRow[]>(
      `SELECT * FROM tk_repeats WHERE ${ALIVE}
       ORDER BY (paused_at IS NOT NULL), COALESCE(next_on, '9999-99-99'), created_at, id`,
    );
    return rows.map(normRepeat);
  }

  private async repeatOrThrow(db: Database, id: string): Promise<RepeatRow> {
    await this.ensureItemBackfill(db);
    const rows = await db.select<RepeatRow[]>(`SELECT * FROM tk_repeats WHERE id = $1 AND ${ALIVE}`, [id]);
    if (!rows[0]) throw new RangeError(REPEAT_GONE);
    return normRepeat(rows[0]);
  }

  async createRepeat(input: NewRepeatInput): Promise<RepeatRow> {
    const db = await getDb();
    await this.ensureItemBackfill(db);
    const max = await db.select<{ m: number | null }[]>(`SELECT MAX(position) AS m FROM tk_repeats WHERE ${ALIVE}`);
    const row = buildRepeatRow(input, await this.ctx(db), { id: uuid(), position: (max[0]?.m ?? -1) + 1, nowIso: nowUtcIso() });
    const b = newWriteBatch();
    pushInsert(b, "tk_repeats", row);
    await this.commit(db, b);
    return row;
  }

  /** 模板或規則變了 ⇒ 寫有差的欄；rule 變了 ⇒ next_on＝nextOpenRun(新規則, skipped_days, today)（0-8，applyRepeatPatch）；沒變 ⇒ 不寫 */
  async updateRepeat(id: string, patch: RepeatPatch, today: string): Promise<RepeatRow> {
    const db = await getDb();
    const r = await this.repeatOrThrow(db, id);
    const res = applyRepeatPatch(r, patch, await this.ctx(db), today, nowUtcIso());
    if (Object.keys(res.cols).length === 0) return r;
    const b = newWriteBatch();
    pushUpdate(b, "tk_repeats", id, res.cols, ` AND ${ALIVE}`);
    await this.commit(db, b);
    return res.row;
  }

  /** 「從沒開始過」要看有沒有帳（含墓碑）的 repeat_id 指向它（neverStarted）；只撈 repeat_id 一欄 */
  private async repeatRefs(db: Database, ids: readonly string[]): Promise<{ repeat_id: string | null }[]> {
    const out: { repeat_id: string | null }[] = [];
    for (const part of chunks(ids, IN_LIMIT)) {
      const ph = part.map((_, i) => `$${i + 1}`).join(", ");
      const rows = await db.select<{ repeat_id: string | null }[]>(
        `SELECT DISTINCT repeat_id FROM tk_entries WHERE repeat_id IN (${ph})`,
        part as unknown[],
      );
      for (const x of rows) out.push(x);
    }
    return out;
  }

  /** 開始一條：手建的（或開始過的）明天起、早期匯入且從沒開始過的規則接著 next_on（resumeNextOn，✎-8）；next_on 沒變就不寫那欄 */
  private resumeCols(r: RepeatRow, refs: readonly { repeat_id: string | null }[], today: string, now: string): Record<string, unknown> {
    const next = resumeNextOn(r, refs, today); // 規則看不懂 ⇒ RangeError
    const cols: Record<string, unknown> = { paused_at: null };
    if (next !== r.next_on) cols.next_on = next;
    cols.updated_at = now;
    return cols;
  }

  async setRepeatPaused(id: string, paused: boolean, today: string): Promise<void> {
    const db = await getDb();
    const r = await this.repeatOrThrow(db, id);
    if ((r.paused_at !== null) === paused) return;
    const now = nowUtcIso();
    const cols = paused ? { paused_at: now, updated_at: now } : this.resumeCols(r, await this.repeatRefs(db, [id]), today, now);
    const b = newWriteBatch();
    pushUpdate(b, "tk_repeats", id, cols, ` AND ${ALIVE}`);
    await this.commit(db, b);
  }

  /** 提前跳過下一班（D-票-82）：skipped_days＋next_on 同一批、走同步欄位；推導在 planSkipNext，與 mock 同義 */
  async skipNextRepeat(id: string): Promise<string> {
    const db = await getDb();
    const r = await this.repeatOrThrow(db, id);
    const plan = planSkipNext(r, nowUtcIso());
    const b = newWriteBatch();
    pushUpdate(b, "tk_repeats", id, plan.cols, ` AND ${ALIVE}`);
    await this.commit(db, b);
    return plan.day;
  }

  async unskipRepeat(id: string, day: string): Promise<void> {
    const db = await getDb();
    const r = await this.repeatOrThrow(db, id);
    const cols = planUnskip(r, day, nowUtcIso());
    if (!cols) return;
    const b = newWriteBatch();
    pushUpdate(b, "tk_repeats", id, cols, ` AND ${ALIVE}`);
    await this.commit(db, b);
  }

  async softDeleteRepeat(id: string): Promise<void> {
    const db = await getDb();
    const rows = await db.select<RepeatRow[]>(`SELECT * FROM tk_repeats WHERE id = $1`, [id]);
    if (!rows[0] || rows[0].deleted_at !== null) return;
    const now = nowUtcIso();
    const b = newWriteBatch();
    b.stmts.push({ sql: `UPDATE tk_repeats SET deleted_at = $1, updated_at = $1 WHERE id = $2`, args: [now, id] });
    addOp(b, "tk_repeats", id, "delete", { deleted_at: now, updated_at: now });
    await this.commit(db, b);
  }

  async restoreRepeat(id: string): Promise<void> {
    const db = await getDb();
    const rows = await db.select<RepeatRow[]>(`SELECT * FROM tk_repeats WHERE id = $1`, [id]);
    if (!rows[0] || rows[0].deleted_at === null) return;
    const b = newWriteBatch();
    pushUpdate(b, "tk_repeats", id, { deleted_at: null, updated_at: nowUtcIso() });
    await this.commit(db, b);
  }

  async repeatPickUpCols(r: RepeatRow, today: string): Promise<{ next_on: string | null; skipped_days: string }> {
    const db = await getDb();
    const alive = new Set<string>();
    for (const part of chunks(skippedEntryIds(r), IN_LIMIT)) {
      const ph = part.map((_, i) => `$${i + 1}`).join(", ");
      const rows = await db.select<{ id: string }[]>(`SELECT id FROM tk_entries WHERE id IN (${ph}) AND ${ALIVE}`, part as unknown[]);
      for (const x of rows) alive.add(x.id);
    }
    return pickUpRepeatCols(r, await this.repeatRefs(db, [r.id]), alive, today);
  }

  async pickUpRepeat(id: string, today: string): Promise<void> {
    const db = await getDb();
    const rows = await db.select<RepeatRow[]>(`SELECT * FROM tk_repeats WHERE id = $1`, [id]);
    if (!rows[0] || rows[0].deleted_at === null) return;
    const cols = await this.repeatPickUpCols(rows[0], today);
    const b = newWriteBatch();
    pushUpdate(b, "tk_repeats", id, { deleted_at: null, ...cols, updated_at: nowUtcIso() });
    await this.commit(db, b);
  }

  /** 「設成定期」後把那筆帳連到規則：tk_entries.repeat_id＝id（已經是就不寫） */
  async linkEntryToRepeat(entryId: string, repeatId: string): Promise<void> {
    const db = await getDb();
    const e = await this.entryRow(db, entryId);
    if (!e || e.deleted_at !== null) throw new RangeError("這一筆已經刪除了");
    await this.repeatOrThrow(db, repeatId);
    if (e.repeat_id === repeatId) return;
    const b = newWriteBatch();
    pushUpdate(b, "tk_entries", entryId, { repeat_id: repeatId, updated_at: nowUtcIso() }, ` AND ${ALIVE}`);
    await this.commit(db, b);
  }

  /**
   * 實體化（③契約 0-6-3、§3.5-3）：
   *   (a) reconcile：skipped_days 每一天算出的 id，本機還活著的再軟刪一次（新 hlc，0-7-3）——每筆一個 delete op
   *   (b) 候選 id 查既有（**含墓碑**，`SELECT id … IN (…)` 不加 deleted_at 條件；超過 IN_LIMIT 切段）
   *   (c) 插入：只對 (b) 沒回的 id（`ON CONFLICT(id) DO NOTHING`＋完整列 upsert op）——不對已存在的 id 發 op
   *   (d) 游標：next_on 值變了才寫（planMaterialize 只出有變的）
   * 候選＝每條進行中、規則看得懂、沒結束的規則 `projectFixed(rule, scanFrom(r, rule, today), today)` 的每一班（與 planMaterialize 掃的範圍逐字相同），
   * 所以 existingIds 只需要這些 id，不用把整張 tk_entries 的 id 撈出來。
   * 分批：帳每 IMPORT_CHUNK 筆一批；reconcile 在第一批、游標在最後一批（中途失敗＝游標沒推，下一輪靠確定性 id 補完、不重複）。
   * **`next_on` 是游標不是真相**（0-6-4）：兩台 LWW 可能回退，回退只會讓下一輪多掃幾天；確定性 id＋墓碑檢查保證不重複。
   * 「今天」已由呼叫端用日界線算好（0-6-6）；`dayStartHour` 傳給 planMaterialize 算帳的時刻：手建的規則套日界線、匯入的規則字面時刻（repeatDayStart，✎-7 改）。
   */
  async materializeRepeats(
    today: string,
    dayStartHour: number,
  ): Promise<{ inserted: number; reconciled: number; blocked: { id: string; reason: string }[]; rows: MaterializedRow[] }> {
    const db = await getDb();
    await this.ensureItemBackfill(db);
    const repeats = (await db.select<RepeatRow[]>(`SELECT * FROM tk_repeats WHERE ${ALIVE} ORDER BY position, created_at, id`)).map(normRepeat);
    if (!repeats.length) return { inserted: 0, reconciled: 0, blocked: [], rows: [] };

    // (b) 候選 id：reconcile 的日子＋每條進行中規則要掃的班次
    const cand = new Set<string>();
    for (const r of repeats) {
      for (const d of parseSkipped(r.skipped_days)) cand.add(materializeId(r.id, d));
      if (r.paused_at !== null) continue;
      const parsed = parseFixedRule(r.rule);
      if (!parsed) continue;
      const rule = liveFixedRule(parsed); // 記滿 N 筆換算成 until（D-票-81；與 planMaterialize 同一支）
      const from = scanFrom(r, rule, today); // null＝已結束：不掃（與 planMaterialize 同一支，評審 R15）
      if (from === null) continue;
      for (const d of projectFixed(rule, from, today)) cand.add(materializeId(r.id, d));
    }
    const existing = new Set<string>();
    const alive = new Set<string>();
    for (const part of chunks(Array.from(cand), IN_LIMIT)) {
      const ph = part.map((_, i) => `$${i + 1}`).join(", ");
      const rows = await db.select<{ id: string; deleted_at: string | null }[]>(
        `SELECT id, deleted_at FROM tk_entries WHERE id IN (${ph})`,
        part as unknown[],
      );
      for (const x of rows) {
        existing.add(x.id);
        if (x.deleted_at === null) alive.add(x.id);
      }
    }

    const now = nowUtcIso();
    const plan = planMaterialize(repeats, existing, today, await this.ctx(db), now, dayStartHour);

    // (a) reconcile：本機還活著的才軟刪（墓碑不再發 op）
    const reconcile: string[] = [];
    for (const id of plan.reconcileIds) if (alive.has(id) && reconcile.indexOf(id) < 0) reconcile.push(id);

    const inserts = plan.inserts.filter((row) => !existing.has(row.id));
    const groups = inserts.length ? chunks(inserts, IMPORT_CHUNK) : [[]];
    for (let i = 0; i < groups.length; i++) {
      const b = newWriteBatch();
      if (i === 0) {
        for (const id of reconcile) {
          b.stmts.push({ sql: `UPDATE tk_entries SET deleted_at = $1, updated_at = $1 WHERE id = $2 AND ${ALIVE}`, args: [now, id] });
          addOp(b, "tk_entries", id, "delete", { deleted_at: now, updated_at: now });
        }
      }
      // (c) 帳戶／分類已在本機（buildEntryRow 只收未刪的），外鍵父已在
      for (const row of groups[i]) pushInsert(b, "tk_entries", row, "DO NOTHING");
      // (d) 游標在最後一批
      if (i === groups.length - 1) {
        for (const c of plan.cursors) pushUpdate(b, "tk_repeats", c.id, { next_on: c.next_on, updated_at: now }, ` AND ${ALIVE}`);
      }
      await this.commit(db, b);
    }
    return {
      inserted: inserts.length,
      reconciled: reconcile.length,
      blocked: plan.blocked,
      rows: inserts.map((row) => ({ id: row.id, repeat_id: row.repeat_id as string })),
    };
  }

  /* ═════════ 售票口④（契約 §5、§6、§8） ═════════ */

  /* ── 讀 ── */

  async listNoteUses(): Promise<NoteUse[]> {
    const db = await getDb();
    await this.ensureItemBackfill(db);
    // 精算（adjust）的品項是系統寫的「餘額調整」「期初餘額」，不是主人打的字，不列；隨筆備註完全不進記憶詞庫
    // 照時間排（同一天後記的在後）：lastCategoryForNote 靠順序分同一天的先後，兩份 repository 要一致
    return db.select<NoteUse[]>(
      `SELECT item AS note, item, occurred_on, kind, category_id FROM tk_entries WHERE ${ALIVE} AND kind <> 'adjust' AND TRIM(COALESCE(item, '')) <> '' ORDER BY occurred_on, occurred_at, id`,
    );
  }

  async getEntries(ids: readonly string[]): Promise<EntryRow[]> {
    const db = await getDb();
    await this.ensureItemBackfill(db);
    const out: EntryRow[] = [];
    for (const part of chunks(Array.from(new Set(ids)), IN_LIMIT)) {
      const ph = part.map((_, i) => `$${i + 1}`).join(", ");
      for (const r of await db.select<EntryRow[]>(`SELECT * FROM tk_entries WHERE ${ALIVE} AND id IN (${ph})`, part as unknown[])) out.push(normEntry(r));
    }
    return out;
  }

  /* ── 願望 ── */

  async listWishes(): Promise<WishRow[]> {
    const db = await getDb();
    return db.select<WishRow[]>(`SELECT * FROM tk_wishes WHERE ${ALIVE} ORDER BY position, created_at, id`);
  }

  private async wishOrThrow(db: Database, id: string): Promise<WishRow> {
    const rows = await db.select<WishRow[]>(`SELECT * FROM tk_wishes WHERE id = $1 AND ${ALIVE}`, [id]);
    if (!rows[0]) throw new RangeError(WISH_GONE);
    return rows[0];
  }

  async createWish(input: NewWishInput): Promise<WishRow> {
    const db = await getDb();
    if (input.categoryId !== null) await this.categoryOrThrow(db, input.categoryId); // 外鍵：分類要在
    // 新的排在最上面（頂端一列直接加，加完就看得到）：現有最小 − 1
    const min = await db.select<{ m: number | null }[]>(`SELECT MIN(position) AS m FROM tk_wishes WHERE ${ALIVE}`);
    const row = buildWishRow(input, { id: uuid(), position: (min[0]?.m ?? 1) - 1, nowIso: nowUtcIso() });
    const b = newWriteBatch();
    pushInsert(b, "tk_wishes", row);
    await this.commit(db, b);
    return row;
  }

  async updateWish(id: string, patch: WishPatch): Promise<WishRow> {
    const db = await getDb();
    const w = await this.wishOrThrow(db, id);
    if (patch.categoryId !== undefined && patch.categoryId !== null && patch.categoryId !== w.category_id) await this.categoryOrThrow(db, patch.categoryId);
    const res = applyWishPatch(w, patch, nowUtcIso());
    if (!Object.keys(res.cols).length) return w;
    const b = newWriteBatch();
    pushUpdate(b, "tk_wishes", id, res.cols, ` AND ${ALIVE}`);
    await this.commit(db, b);
    return res.row;
  }

  async setWishBought(id: string, entryId: string | null): Promise<void> {
    const db = await getDb();
    const w = await this.wishOrThrow(db, id);
    if (w.entry_id === entryId) return;
    const now = nowUtcIso();
    const b = newWriteBatch();
    pushUpdate(b, "tk_wishes", id, { entry_id: entryId, bought_at: entryId === null ? null : now, updated_at: now }, ` AND ${ALIVE}`);
    await this.commit(db, b);
  }

  async setWishTarget(id: string, target: { kind: WishTargetKind; id: string } | null): Promise<void> {
    const db = await getDb();
    const w = await this.wishOrThrow(db, id);
    if (w.target_id === (target?.id ?? null) && w.target_kind === (target?.kind ?? null)) return;
    const now = nowUtcIso();
    const b = newWriteBatch();
    pushUpdate(
      b,
      "tk_wishes",
      id,
      { target_kind: target?.kind ?? null, target_id: target?.id ?? null, bought_at: target === null ? null : now, updated_at: now },
      ` AND ${ALIVE}`,
    );
    await this.commit(db, b);
  }

  async getWishTargets(refs: readonly { target_kind: WishTargetKind; target_id: string }[]): Promise<Record<string, WishTargetInfo>> {
    const db = await getDb();
    const out: Record<string, WishTargetInfo> = {};
    const ids = (k: WishTargetKind) => refs.filter((r) => r.target_kind === k).map((r) => r.target_id);
    const ph = (n: number) => Array.from({ length: n }, (_, i) => `$${i + 1}`).join(", ");
    const nodeIds = ids("node");
    if (nodeIds.length) {
      const rows = await db.select<{ id: string; kind: string; name: string }[]>(
        `SELECT id, kind, name FROM nodes WHERE deleted_at IS NULL AND id IN (${ph(nodeIds.length)})`,
        nodeIds,
      );
      for (const r of rows) out[r.id] = { kind: r.kind, name: r.name };
    }
    const noteIds = ids("note");
    if (noteIds.length) {
      const rows = await db.select<{ id: string; entry_date: string | null }[]>(
        `SELECT id, entry_date FROM notes WHERE deleted_at IS NULL AND id IN (${ph(noteIds.length)})`,
        noteIds,
      );
      for (const r of rows) out[r.id] = { kind: "note", name: r.entry_date ?? "" };
    }
    const blockIds = ids("block");
    if (blockIds.length) {
      const rows = await db.select<{ id: string; started_at: string }[]>(
        `SELECT id, started_at FROM time_blocks WHERE deleted_at IS NULL AND id IN (${ph(blockIds.length)})`,
        blockIds,
      );
      for (const r of rows) out[r.id] = { kind: "block", name: r.started_at };
    }
    return out;
  }

  async softDeleteWish(id: string): Promise<void> {
    await this.softDeleteIn("tk_wishes", id);
  }

  async restoreWish(id: string): Promise<void> {
    await this.restoreIn("tk_wishes", id);
  }

  async moveWishTo(id: string, index: number): Promise<void> {
    const db = await getDb();
    await this.wishOrThrow(db, id);
    // 等候那一組＝entry_id 沒指到還在的帳、target_id 也沒指到還在的記錄（實現了的照實現日排、不參與）
    const want = await db.select<WishRow[]>(
      `SELECT w.* FROM tk_wishes w
       WHERE w.deleted_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM tk_entries e WHERE e.id = w.entry_id AND e.deleted_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM nodes n WHERE w.target_kind = 'node' AND n.id = w.target_id AND n.deleted_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM notes t WHERE w.target_kind = 'note' AND t.id = w.target_id AND t.deleted_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM time_blocks tb WHERE w.target_kind = 'block' AND tb.id = w.target_id AND tb.deleted_at IS NULL)
       ORDER BY w.position, w.created_at, w.id`,
    );
    await this.writePositions(db, "tk_wishes", planMoveTo(want, id, index));
  }

  /* ── 候車室種類（wr_kinds；0019、D-主-519） ── */

  async listWishKinds(): Promise<WishKindRow[]> {
    const db = await getDb();
    return db.select<WishKindRow[]>(`SELECT * FROM wr_kinds WHERE ${ALIVE} ORDER BY position, created_at, id`);
  }

  private async kindOrThrow(db: Database, id: string): Promise<WishKindRow> {
    const rows = await db.select<WishKindRow[]>(`SELECT * FROM wr_kinds WHERE id = $1 AND ${ALIVE}`, [id]);
    if (!rows[0]) throw new RangeError(AIDS_TEXT.kindGone);
    return rows[0];
  }

  async createWishKind(input: NewWishKindInput): Promise<WishKindRow> {
    const db = await getDb();
    // 新的排最後＝下一個番線：現有最大 ＋ 1
    const max = await db.select<{ m: number | null }[]>(`SELECT MAX(position) AS m FROM wr_kinds WHERE ${ALIVE}`);
    const row = buildWishKindRow(input, { id: uuid(), position: (max[0]?.m ?? -1) + 1, nowIso: nowUtcIso() });
    const b = newWriteBatch();
    pushInsert(b, "wr_kinds", row);
    await this.commit(db, b);
    return row;
  }

  async updateWishKind(id: string, patch: WishKindPatch): Promise<WishKindRow> {
    const db = await getDb();
    const k = await this.kindOrThrow(db, id);
    const res = applyWishKindPatch(k, patch, nowUtcIso());
    if (!Object.keys(res.cols).length) return k;
    const b = newWriteBatch();
    pushUpdate(b, "wr_kinds", id, res.cols, ` AND ${ALIVE}`);
    await this.commit(db, b);
    return res.row;
  }

  async softDeleteWishKind(id: string): Promise<void> {
    const db = await getDb();
    await this.kindOrThrow(db, id);
    // 擋刪：還有未刪的願望掛著（含實現過的）就不讓刪——比把願望變孤兒安全
    const used = await db.select<{ n: number }[]>(`SELECT COUNT(*) AS n FROM tk_wishes WHERE kind_id = $1 AND ${ALIVE}`, [id]);
    const n = used[0]?.n ?? 0;
    if (n > 0) throw new RangeError(AIDS_TEXT.kindInUse(n));
    await this.softDeleteIn("wr_kinds", id);
  }

  async restoreWishKind(id: string): Promise<void> {
    await this.restoreIn("wr_kinds", id);
  }

  async moveWishKindTo(id: string, index: number): Promise<void> {
    const db = await getDb();
    await this.kindOrThrow(db, id);
    const all = await db.select<WishKindRow[]>(`SELECT * FROM wr_kinds WHERE ${ALIVE} ORDER BY position, created_at, id`);
    await this.writePositions(db, "wr_kinds", planMoveTo(all, id, index));
  }

  /* ── 常用票種 ── */

  async listTemplates(): Promise<TemplateRow[]> {
    const db = await getDb();
    await this.ensureItemBackfill(db);
    const rows = await db.select<TemplateRow[]>(`SELECT * FROM tk_templates WHERE ${ALIVE} ORDER BY position, created_at, id`);
    return rows.map(normTemplate);
  }

  private async templateOrThrow(db: Database, id: string): Promise<TemplateRow> {
    await this.ensureItemBackfill(db);
    const rows = await db.select<TemplateRow[]>(`SELECT * FROM tk_templates WHERE id = $1 AND ${ALIVE}`, [id]);
    if (!rows[0]) throw new RangeError(TEMPLATE_GONE);
    return normTemplate(rows[0]);
  }

  /** 外鍵指的帳戶／分類要在（含封存；同 buildEntryRow「已刪就擋」） */
  private async checkTemplateRefs(db: Database, p: TemplatePatch): Promise<void> {
    if (p.accountId) await this.accountOrThrow(db, p.accountId);
    if (p.toAccountId) await this.accountOrThrow(db, p.toAccountId);
    if (p.categoryId) await this.categoryOrThrow(db, p.categoryId);
  }

  async createTemplate(input: NewTemplateInput): Promise<TemplateRow> {
    const db = await getDb();
    await this.ensureItemBackfill(db);
    await this.checkTemplateRefs(db, input);
    const max = await db.select<{ m: number | null }[]>(`SELECT MAX(position) AS m FROM tk_templates WHERE ${ALIVE}`);
    const row = buildTemplateRow(input, { id: uuid(), position: (max[0]?.m ?? -1) + 1, nowIso: nowUtcIso() });
    const b = newWriteBatch();
    pushInsert(b, "tk_templates", row);
    await this.commit(db, b);
    return row;
  }

  async updateTemplate(id: string, patch: TemplatePatch): Promise<TemplateRow> {
    const db = await getDb();
    const t = await this.templateOrThrow(db, id);
    await this.checkTemplateRefs(db, patch);
    const res = applyTemplatePatch(t, patch, nowUtcIso());
    if (!Object.keys(res.cols).length) return t;
    const b = newWriteBatch();
    pushUpdate(b, "tk_templates", id, res.cols, ` AND ${ALIVE}`);
    await this.commit(db, b);
    return res.row;
  }

  async softDeleteTemplate(id: string): Promise<void> {
    await this.softDeleteIn("tk_templates", id);
  }

  async restoreTemplate(id: string): Promise<void> {
    await this.restoreIn("tk_templates", id);
  }

  async moveTemplateTo(id: string, index: number): Promise<void> {
    const db = await getDb();
    await this.templateOrThrow(db, id);
    const all = (await db.select<TemplateRow[]>(`SELECT * FROM tk_templates WHERE ${ALIVE}`)).sort(byPosition);
    await this.writePositions(db, "tk_templates", planMoveTo(all, id, index));
  }

  /* ── 長線金融合約匣（tk_contracts；v1.43 · 4A，0030） ── */

  async listContracts(): Promise<ContractRow[]> {
    const db = await getDb();
    const rows = await db.select<ContractRow[]>(`SELECT * FROM tk_contracts WHERE ${ALIVE}`);
    return rows.map(normContract).sort(contractOrder);
  }

  async getContract(id: string): Promise<ContractRow | null> {
    const db = await getDb();
    const rows = await db.select<ContractRow[]>(`SELECT * FROM tk_contracts WHERE id = $1 AND ${ALIVE}`, [id]);
    return rows[0] ? normContract(rows[0]) : null;
  }

  private async contractOrThrow(db: Database, id: string): Promise<ContractRow> {
    const rows = await db.select<ContractRow[]>(`SELECT * FROM tk_contracts WHERE id = $1 AND ${ALIVE}`, [id]);
    if (!rows[0]) throw new RangeError(CONTRACT_GONE);
    return normContract(rows[0]);
  }

  private async checkContractRefs(db: Database, p: ContractPatch): Promise<void> {
    if (p.contractAccountId) await this.accountOrThrow(db, p.contractAccountId);
    if (p.linkedAccountId) await this.accountOrThrow(db, p.linkedAccountId);
    if (p.categoryId && !isUncat(p.categoryId)) await this.categoryOrThrow(db, p.categoryId);
    if (p.currency !== undefined) {
      const code = currencyCode(p.currency);
      const cur = await db.select<{ id: string }[]>(`SELECT id FROM tk_currencies WHERE code = $1 AND ${ALIVE}`, [code]);
      if (!cur[0]) throw new RangeError(`沒有這個幣別：${code}`);
    }
  }

  async createContract(input: NewContractInput): Promise<ContractRow> {
    const db = await getDb();
    await this.ensureItemBackfill(db);
    await this.checkContractRefs(db, input);
    const max = await db.select<{ m: number | null }[]>(`SELECT MAX(position) AS m FROM tk_contracts WHERE ${ALIVE}`);
    const row = buildContractRow(input, {
      id: uuid(),
      position: (max[0]?.m ?? -1) + 1,
      nowIso: nowUtcIso(),
    });
    const b = newWriteBatch();
    pushInsert(b, "tk_contracts", row);
    await this.commit(db, b);
    return row;
  }

  async updateContract(id: string, patch: ContractPatch): Promise<ContractRow> {
    const db = await getDb();
    const c = await this.contractOrThrow(db, id);
    await this.checkContractRefs(db, patch);
    const res = applyContractPatch(c, patch, nowUtcIso());
    if (!Object.keys(res.cols).length) return c;
    const b = newWriteBatch();
    pushUpdate(b, "tk_contracts", id, res.cols, ` AND ${ALIVE}`);
    await this.commit(db, b);
    return res.row;
  }

  async reorderContracts(orderedIds: readonly string[]): Promise<void> {
    const db = await getDb();
    const all = (await db.select<ContractRow[]>(`SELECT * FROM tk_contracts WHERE ${ALIVE}`)).map(normContract);
    const moves = planReorderContracts(all, orderedIds);
    await this.writePositions(db, "tk_contracts", moves);
  }

  async moveContractTo(id: string, index: number): Promise<void> {
    const db = await getDb();
    const target = await this.contractOrThrow(db, id);
    const sibs = (
      await db.select<ContractRow[]>(`SELECT * FROM tk_contracts WHERE ${ALIVE} AND status = $1`, [target.status])
    )
      .map(normContract)
      .sort(contractOrder);
    await this.writePositions(db, "tk_contracts", planMoveTo(sibs, id, index));
  }

  async softDeleteContract(id: string): Promise<void> {
    await this.softDeleteIn("tk_contracts", id);
  }

  async restoreContract(id: string): Promise<void> {
    await this.restoreIn("tk_contracts", id);
  }

  async settleContract(input: ContractSettleExecution): Promise<ContractSettleReceipt> {
    const db = await getDb();
    await this.ensureItemBackfill(db);
    const prev = await this.contractOrThrow(db, input.contractId);
    const ctx = await this.ctx(db);
    const nowIso = nowUtcIso();
    const res = planContractSettle(prev, input, ctx, { nextId: uuid, nowIso });
    const b = newWriteBatch();
    for (const entry of res.entries) {
      pushInsert(b, "tk_entries", entry, "DO NOTHING");
    }
    if (Object.keys(res.contractCols).length > 0) {
      pushUpdate(b, "tk_contracts", prev.id, res.contractCols, ` AND ${ALIVE}`);
    }
    await this.commit(db, b);
    return {
      contractId: prev.id,
      previousContract: prev,
      updatedContract: res.updatedContract,
      createdEntries: res.entries,
      createdEntryIds: res.entries.map((e) => e.id),
    };
  }

  async undoContractSettle(receipt: ContractSettleReceipt): Promise<void> {
    const db = await getDb();
    const now = nowUtcIso();
    const b = newWriteBatch();
    if (receipt.createdEntryIds.length > 0) {
      for (const part of chunks(receipt.createdEntryIds, IN_LIMIT)) {
        const ph = part.map((_, i) => `$${i + 1}`).join(", ");
        const aliveRows = await db.select<{ id: string }[]>(
          `SELECT id FROM tk_entries WHERE ${ALIVE} AND id IN (${ph})`,
          part as unknown[],
        );
        for (const r of aliveRows) {
          b.stmts.push({
            sql: `UPDATE tk_entries SET deleted_at = $1, updated_at = $1 WHERE id = $2 AND ${ALIVE}`,
            args: [now, r.id],
          });
          addOp(b, "tk_entries", r.id, "delete", { deleted_at: now, updated_at: now });
        }
      }
    }
    const curRows = await db.select<ContractRow[]>(`SELECT * FROM tk_contracts WHERE id = $1`, [receipt.contractId]);
    if (curRows[0]) {
      const cur = normContract(curRows[0]);
      const diff = diffContractCols(cur, receipt.previousContract, now);
      const restoreCols: Record<string, unknown> = { ...diff.cols };
      if (cur.deleted_at !== null) restoreCols.deleted_at = null;
      if (Object.keys(restoreCols).length > 0) {
        restoreCols.updated_at = now;
        pushUpdate(b, "tk_contracts", receipt.contractId, restoreCols);
      }
    }
    await this.commit(db, b);
  }

  /** 軟刪（delete op）；已刪或不存在＝不寫 */
  private async softDeleteIn(
    tbl: "tk_wishes" | "tk_templates" | "wr_kinds" | "tk_categories" | "tk_accounts" | "tk_contracts",
    id: string,
  ): Promise<void> {
    const db = await getDb();
    const rows = await db.select<{ deleted_at: string | null }[]>(`SELECT deleted_at FROM ${tbl} WHERE id = $1`, [id]);
    if (!rows[0] || rows[0].deleted_at !== null) return;
    const now = nowUtcIso();
    const b = newWriteBatch();
    b.stmts.push({ sql: `UPDATE ${tbl} SET deleted_at = $1, updated_at = $1 WHERE id = $2`, args: [now, id] });
    addOp(b, tbl, id, "delete", { deleted_at: now, updated_at: now });
    await this.commit(db, b);
  }

  /** 復原（upsert op { deleted_at: null, updated_at }）；沒刪或不存在＝不寫 */
  private async restoreIn(
    tbl: "tk_wishes" | "tk_templates" | "wr_kinds" | "tk_categories" | "tk_accounts" | "tk_contracts",
    id: string,
  ): Promise<void> {
    const db = await getDb();
    const rows = await db.select<{ deleted_at: string | null }[]>(`SELECT deleted_at FROM ${tbl} WHERE id = $1`, [id]);
    if (!rows[0] || rows[0].deleted_at === null) return;
    const b = newWriteBatch();
    pushUpdate(b, tbl, id, { deleted_at: null, updated_at: nowUtcIso() });
    await this.commit(db, b);
  }
}
