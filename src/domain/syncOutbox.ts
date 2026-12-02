/**
 * syncOutbox——人話版「待送出修改（離線佇列 sync_outbox）」歸併與轉譯純函式
 *           ＋雙機同篇筆記／日記在線外部更新差異比對與零掉字合併純函式（第九本第二梯 v1.41 · 2B）。
 *
 * 純領域層鐵律（《程式庫索引》§1）：
 *   - 零 React／零 Zustand／零 Tauri／零 UI／零 Store 執行期依賴。
 *   - 相對匯入一律帶 `.ts` 副檔名，可直接以 `node --test` 毫秒級測試。
 */
import type { OutboxRow } from "../data/syncRepository.ts";
import { clipLabel, nounOf } from "./syncMerge.ts";
import { removeTagText, tagKeysIn } from "./tags.ts";

/* ═══════════════════════════════════════════════════════════════════════
   一、待送出修改（sync_outbox）歸併與人話轉譯
   ═══════════════════════════════════════════════════════════════════════ */

export type OutboxActionKind = "created" | "updated" | "deleted";

export interface GroupedOutboxItem {
  /** 實體唯一鍵：`${tbl}\0${row_id}` */
  key: string;
  tbl: string;
  row_id: string;
  /** 歸併後最新一筆 seq（決定新到舊排序） */
  latestSeq: number;
  /** 歸併後最新一筆時間戳（UTC ISO） */
  latestAt: string;
  /** 合併的原始 op 總數 */
  opCount: number;
  /** 綜合動作判別：新增 / 修改 / 已刪除 */
  action: OutboxActionKind;
  /** 是否為軟刪後復原（deleted_at 改回 null 且無新建） */
  restored: boolean;
  /** 合併後的修改欄位（已排除系統時間戳等內部欄位，保持出現順序且去重） */
  changedCols: string[];
  /** 從各次 payload 兜底擷取的人類可讀名稱（當項目已刪或本機查不到時使用） */
  fallbackName: string | null;
  /** 從 payload 推斷的細項前綴（例如「車票」「列車」「收件匣便簽」「日記」「筆記」） */
  fallbackPrefix: string | null;
}

/** 不列入「修改了○○」清單的系統欄位 */
const SYSTEM_META_COLS = new Set<string>([
  "id",
  "created_at",
  "updated_at",
  "deleted_at",
  "synced_at",
  "device_id",
  "import_id",
  "import_source",
  "import_utime",
]);

const NODE_KIND_WORD: Readonly<Record<string, string>> = {
  line: "幹線",
  route: "路線",
  branch: "支線",
  train: "列車",
  car: "車廂",
  ticket: "車票",
  station: "車站",
};

const SETTINGS_ROW_LABEL: Readonly<Record<string, string>> = {
  day_start_hour: "一天從幾點開始",
  week_start: "每週從星期幾開始",
  saved_filters: "常用篩選",
  timetable_long_run_max_min: "計時超時確認門檻",
  timetable_notice_pins: "通知欄釘選分類",
  ticket_month_start_day: "帳務月起算日",
};

/**
 * 跨模組欄位白話兜底字典（私鐵手帳語彙）：
 * 當項目已刪除或該線插槽未附 `cols` 時，確保永遠輸出自然中文、不洩漏底層英文欄名。
 */
export const OUTBOX_FALLBACK_COLS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  nodes: {
    name: "名稱",
    description: "概要",
    status: "狀態",
    scheduled_on: "乘車日",
    scheduled_end: "乘車訖日",
    is_multi_day: "多日乘車日",
    is_placeholder: "預留席",
    scheduled_time: "預定時刻",
    time_overrides: "本班時刻",
    due_on: "締切日",
    priority: "優先度",
    estimate_min: "預計時長",
    progress: "進度",
    time_spent_min: "投入時數",
    mood: "心情",
    repeat_rule: "定期規則",
    completed_at: "蓋済狀態",
    expected_on: "預計到站日",
    arrived_on: "到站日",
    station_id: "車站",
    parent_id: "掛載位置",
    route_id: "路線",
    line_id: "幹線",
    color: "路線色",
    code: "路線代碼",
    position: "順序",
    sort_key: "順序",
    carried_from: "繰越來源",
  },
  node_time_overrides: {
    hhmm: "預定時刻",
    due_on: "班次日",
    node_id: "所屬車票",
    custom_title: "當班內容",
    seated_node_id: "入座車票",
  },
  work_logs: {
    body: "乘務記錄",
    logged_at: "記錄時刻",
    event: "事件",
  },
  occurrences: {
    status: "班次狀態",
    completed_at: "蓋済時刻",
    mood: "心情",
  },
  notes: {
    title: "標題",
    body: "內文",
    entry_date: "日期",
    noted_at: "記錄時刻",
    node_id: "掛載位置",
    inbox: "收件匣狀態",
    kind: "種類",
    parent_id: "上層筆記",
    sort_key: "順序",
  },
  tags: {
    name: "名稱",
    name_key: "名稱",
    renamed_to: "改名去向",
  },
  taggings: {
    entity_type: "掛載類型",
    entity_id: "掛載對象",
    tag_id: "荷札",
  },
  entity_tags: {
    entity_type: "掛載類型",
    entity_id: "掛載對象",
    tag_id: "荷札",
  },
  tk_entries: {
    kind: "收支種類",
    occurred_on: "日期",
    occurred_at: "記帳時刻",
    account_id: "帳戶",
    to_account_id: "轉入帳戶",
    category_id: "分類",
    amount_minor: "金額",
    currency: "幣別",
    main_minor: "金額",
    account_minor: "帳戶金額",
    to_amount_minor: "轉入金額",
    item: "品項／來源",
    note: "隨筆備註",
    fee_minor: "手續費",
    fee_main_minor: "手續費",
    installment_group_id: "分期設定",
    installment_index: "分期期數",
    installment_total: "分期期數",
    route_id: "路線",
  },
  tk_accounts: {
    name: "名稱",
    group_key: "群組",
    currency: "幣別",
    position: "順序",
    archived_at: "封存狀態",
    statement_day: "結帳日",
    payment_due_day: "繳款截止日",
    auto_pay_account_id: "預設扣款帳戶",
  },
  tk_categories: {
    name: "名稱",
    kind: "收支種類",
    parent_id: "上層分類",
    position: "順序",
    archived_at: "封存狀態",
  },
  tk_budgets: {
    amount_minor: "預算金額",
    currency: "幣別",
    period: "週期",
    category_id: "分類",
    route_id: "路線",
  },
  tk_repeats: {
    kind: "收支種類",
    account_id: "帳戶",
    to_account_id: "轉入帳戶",
    category_id: "分類",
    amount_minor: "金額",
    currency: "幣別",
    item: "品項／來源",
    note: "隨筆備註",
    fee_minor: "手續費",
    route_id: "路線",
    rule: "重複規則",
    hhmm: "記帳時刻",
    next_on: "下一班",
    paused_at: "暫停狀態",
    skipped_days: "跳過班次",
    position: "順序",
  },
  tk_wishes: {
    name: "名稱",
    amount_minor: "預估金額",
    note: "備註",
    category_id: "分類",
    position: "順序",
    entry_id: "購買紀錄",
    bought_at: "實現時刻",
    kind_id: "種類",
    target_kind: "發車目標",
    target_id: "發車目標",
  },
  tk_templates: {
    name: "名稱",
    kind: "收支種類",
    amount_minor: "金額",
    currency: "幣別",
    account_id: "帳戶",
    to_account_id: "轉入帳戶",
    category_id: "分類",
    item: "品項／來源",
    note: "隨筆備註",
    fee_minor: "手續費",
    route_id: "路線",
    position: "順序",
  },
  tk_contracts: {
    kind: "合約類型",
    name: "名稱",
    status: "狀態",
    currency: "幣別",
    contract_account_id: "合約帳戶",
    linked_account_id: "連動收付帳戶",
    category_id: "分類",
    route_id: "路線",
    principal_minor: "本金",
    remaining_principal_minor: "剩餘本金",
    payment_minor: "每期金額",
    rate_text: "年利率",
    cycle_months: "繳納／計息週期",
    amortization_kind: "攤還方式",
    renewal_mode: "續存方式",
    start_on: "起算日",
    maturity_on: "到期日",
    next_on: "下次到期／扣款日",
    payment_day: "每月扣款日",
    total_periods: "總期數",
    paid_periods: "已繳期數",
    last_settled_on: "上次入帳日",
    note: "備註",
    position: "順序",
  },
  wr_kinds: {
    name: "名稱",
    action: "發車動作",
    position: "番線順序",
  },
  time_blocks: {
    category_id: "分類",
    started_at: "發車時刻",
    ended_at: "到站時刻",
    note: "備註",
    location: "地點",
    node_id: "連結車票",
    route_id: "連結路線",
    estimate_min: "預計時長",
    long_run_ack: "確認狀態",
  },
  time_categories: {
    name: "名稱",
    glyph: "字印",
    color_idx: "顏色",
    parent_id: "上層分類",
    default_min: "預設時長",
    position: "順序",
    archived_at: "封存狀態",
  },
  time_goals: {
    name: "名稱",
    scope: "統計範圍",
    period: "期間",
    target_min: "目標時數",
    direction: "方向",
    start_on: "起始日",
    end_on: "結束日",
    position: "順序",
    archived_at: "封存狀態",
  },
  time_routines: {
    name: "名稱",
    weekdays: "適用星期",
    items: "時段內容",
    position: "順序",
    archived_at: "封存狀態",
    start_day: "生效起日",
    end_day: "生效訖日",
  },
  time_plans: {
    day: "日期",
    start_hm: "開始時刻",
    end_hm: "結束時刻",
    label: "名稱",
    category_id: "分類",
    node_id: "連結車票",
    route_id: "連結路線",
    routine_id: "作息範本",
    kind: "種類",
  },
  time_stat_topics: {
    name: "名稱",
    scope: "範圍",
    day_start_hour: "切日線",
    position: "順序",
    archived_at: "封存狀態",
  },
  time_chains: {
    name: "名稱",
    steps: "步驟",
    position: "順序",
    archived_at: "封存狀態",
  },
  week_aims: {
    text: "內容",
    node_id: "連結路線",
    done_at: "達成狀態",
    position: "順序",
    week_on: "所屬週",
    carried_from: "延續來源",
  },
  ideal_cards: {
    title: "標題",
    body: "內容",
    motto: "心之所向",
    theme: "主題",
    art_preset: "插畫",
    photo_data: "相片",
    pinned: "釘選",
    position: "順序",
  },
  ideal_reflections: {
    question: "題目",
    answer: "回答",
    answered_on: "日期",
    pinned: "釘選",
  },
  attachments: {
    caption: "圖說",
    photo_data: "相片",
    mime: "格式",
    width: "尺寸",
    height: "尺寸",
    byte_size: "大小",
    position: "順序",
    entity_type: "歸屬類型",
    entity_id: "歸屬項目",
  },
  stamps: {
    kind: "印章類型",
    subject_id: "蓋章對象",
    value: "里程數值",
    label: "印面字樣",
    stamped_on: "蓋章日期",
  },
  settings: {
    value: "設定值",
  },
};

function parsePayload(raw: string): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    /* 壞 JSON 當空物件處理，不拋錯 */
  }
  return {};
}

function asNonEmptyStr(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t : null;
}

/** 擷取純文字首行（剝除前導 Markdown 標題與清單記號） */
function firstCleanLine(raw: string | null): string | null {
  if (!raw) return null;
  for (const line of raw.split(/\r?\n/)) {
    const cleaned = line
      .trim()
      .replace(/^#{1,6}\s+/, "")
      .replace(/^[-*+・•]\s+(?:\[[ xX]\]\s+)?/, "")
      .replace(/^>\s+/, "")
      .trim();
    if (cleaned) return cleaned;
  }
  return null;
}

function shortMd(ymd: string | null): string | null {
  if (!ymd) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd.trim());
  if (!m) return null;
  return `${Number(m[2])}/${Number(m[3])}`;
}

/** 從累積的 payload 欄位擷取人類可讀名稱與細項前綴 */
function extractFallbackMeta(
  tbl: string,
  rowId: string,
  mergedPayload: Record<string, unknown>,
): { name: string | null; prefix: string | null } {
  if (tbl === "settings") {
    return {
      name: SETTINGS_ROW_LABEL[rowId] ?? null,
      prefix: "設定",
    };
  }
  if (tbl === "nodes") {
    const kindRaw = asNonEmptyStr(mergedPayload.kind);
    const prefix = (kindRaw && NODE_KIND_WORD[kindRaw]) || "車票";
    const name = asNonEmptyStr(mergedPayload.name);
    return { name, prefix };
  }
  if (tbl === "notes") {
    const kind = asNonEmptyStr(mergedPayload.kind);
    const inbox = mergedPayload.inbox === 1 || mergedPayload.inbox === true;
    const title = asNonEmptyStr(mergedPayload.title) ?? firstCleanLine(asNonEmptyStr(mergedPayload.body));
    if (kind === "diary") {
      const md = shortMd(asNonEmptyStr(mergedPayload.entry_date));
      const combined = md && title ? `${md} ${title}` : md || title;
      return { name: combined, prefix: "日記" };
    }
    return {
      name: title,
      prefix: inbox ? "收件匣便簽" : "筆記",
    };
  }
  if (tbl === "tags") {
    const name = asNonEmptyStr(mergedPayload.name) ?? asNonEmptyStr(mergedPayload.name_key);
    return { name: name ? `#${name.replace(/^#+/, "")}` : null, prefix: null };
  }
  if (tbl === "tk_entries" || tbl === "tk_repeats") {
    const item = asNonEmptyStr(mergedPayload.item) ?? firstCleanLine(asNonEmptyStr(mergedPayload.note));
    return { name: item, prefix: tbl === "tk_entries" ? "帳目" : "定期帳" };
  }
  if (tbl === "tk_contracts") {
    const kind = asNonEmptyStr(mergedPayload.kind);
    const prefix =
      kind === "deposit"
        ? "定存"
        : kind === "insurance"
          ? "保單"
          : kind === "loan"
            ? "貸款"
            : "金融合約";
    return { name: asNonEmptyStr(mergedPayload.name), prefix };
  }
  if (tbl === "week_aims") {
    return { name: firstCleanLine(asNonEmptyStr(mergedPayload.text)), prefix: "方針" };
  }
  if (tbl === "ideal_cards") {
    return { name: asNonEmptyStr(mergedPayload.title), prefix: "手札" };
  }
  if (tbl === "ideal_reflections") {
    return { name: firstCleanLine(asNonEmptyStr(mergedPayload.question)), prefix: "車窓問答" };
  }
  if (tbl === "attachments") {
    return { name: asNonEmptyStr(mergedPayload.caption), prefix: "相片" };
  }
  if (tbl === "stamps") {
    return { name: asNonEmptyStr(mergedPayload.label), prefix: "駅スタンプ" };
  }
  if (tbl === "time_stat_topics") {
    return { name: asNonEmptyStr(mergedPayload.name), prefix: "統計專題" };
  }
  if (tbl === "time_chains") {
    return { name: asNonEmptyStr(mergedPayload.name), prefix: "行為鏈" };
  }
  if (tbl === "time_blocks" || tbl === "time_plans") {
    const label = asNonEmptyStr(mergedPayload.label) ?? firstCleanLine(asNonEmptyStr(mergedPayload.note));
    return { name: label, prefix: tbl === "time_blocks" ? "時間記錄" : "預定時段" };
  }
  const genericName =
    asNonEmptyStr(mergedPayload.name) ??
    asNonEmptyStr(mergedPayload.title) ??
    asNonEmptyStr(mergedPayload.item) ??
    firstCleanLine(asNonEmptyStr(mergedPayload.note));
  return { name: genericName, prefix: null };
}

/**
 * 將 `sync_outbox` 多筆原始列依 `(tbl, row_id)` 歸併：
 *   - 同一實體的連續或多次修改合併為單一列，保留最新 `seq` 與最新時間；
 *   - 依時間序推演最終狀態為 `created`（新增）、`updated`（修改）或 `deleted`（已刪除）；
 *   - 合併所有修改過的業務欄位，並從歷史 payload 兜底保留已刪除項目的名稱。
 */
export function groupOutboxRows(rows: readonly OutboxRow[]): GroupedOutboxItem[] {
  if (!rows.length) return [];

  // 先依 seq 由舊到新排好，確保狀態與 payload 欄位按真實發生順序疊加
  const asc = [...rows].sort((a, b) => {
    if (a.seq !== b.seq) return a.seq - b.seq;
    if (a.hlc !== b.hlc) return a.hlc < b.hlc ? -1 : 1;
    return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0;
  });

  interface Acc {
    tbl: string;
    row_id: string;
    latestSeq: number;
    latestAt: string;
    opCount: number;
    wasCreated: boolean;
    wasRestored: boolean;
    isDeleted: boolean;
    changedCols: Set<string>;
    mergedPayload: Record<string, unknown>;
  }

  const map = new Map<string, Acc>();

  for (const row of asc) {
    if (!row || !row.tbl || !row.row_id) continue;
    const normTbl = row.tbl === "entity_tags" ? "taggings" : row.tbl;
    const key = `${normTbl}\u0000${row.row_id}`;
    const cols = parsePayload(row.payload);
    const updatedAt = asNonEmptyStr(cols.updated_at) ?? row.created_at;

    let acc = map.get(key);
    if (!acc) {
      acc = {
        tbl: normTbl,
        row_id: row.row_id,
        latestSeq: row.seq,
        latestAt: row.created_at || updatedAt,
        opCount: 0,
        wasCreated: false,
        wasRestored: false,
        isDeleted: false,
        changedCols: new Set<string>(),
        mergedPayload: {},
      };
      map.set(key, acc);
    }

    acc.opCount += 1;
    if (row.seq >= acc.latestSeq) {
      acc.latestSeq = row.seq;
      acc.latestAt = row.created_at || updatedAt || acc.latestAt;
    }

    // 疊加非空值供兜底擷取名稱（即使最後一筆 delete 只帶 deleted_at，也能保住稍早寫入的標題／名稱）
    for (const [k, v] of Object.entries(cols)) {
      if (v !== undefined && v !== null && v !== "") {
        acc.mergedPayload[k] = v;
      } else if (!(k in acc.mergedPayload)) {
        acc.mergedPayload[k] = v;
      }
    }

    const hasCreatedAt = "created_at" in cols && cols.created_at !== null && cols.created_at !== undefined && cols.created_at !== "";
    const hasDeletedKey = "deleted_at" in cols;
    const deletedVal = cols.deleted_at;
    const softDeleted = hasDeletedKey && deletedVal !== null && deletedVal !== undefined && deletedVal !== "";

    if (row.op === "delete" || softDeleted) {
      acc.isDeleted = true;
    } else {
      if (hasCreatedAt && normTbl !== "settings") {
        acc.wasCreated = true;
      } else if (hasDeletedKey && deletedVal === null && acc.isDeleted) {
        acc.wasRestored = true;
      } else if (hasDeletedKey && deletedVal === null && Object.keys(cols).every((c) => c === "deleted_at" || c === "updated_at")) {
        acc.wasRestored = true;
      }
      acc.isDeleted = false;

      for (const col of Object.keys(cols)) {
        if (!SYSTEM_META_COLS.has(col)) {
          acc.changedCols.add(col);
        }
      }
    }
  }

  const out: GroupedOutboxItem[] = [];
  for (const [key, acc] of map.entries()) {
    const action: OutboxActionKind = acc.isDeleted ? "deleted" : acc.wasCreated ? "created" : "updated";
    const meta = extractFallbackMeta(acc.tbl, acc.row_id, acc.mergedPayload);
    out.push({
      key,
      tbl: acc.tbl,
      row_id: acc.row_id,
      latestSeq: acc.latestSeq,
      latestAt: acc.latestAt,
      opCount: acc.opCount,
      action,
      restored: acc.wasRestored && !acc.wasCreated && !acc.isDeleted,
      changedCols: [...acc.changedCols],
      fallbackName: meta.name,
      fallbackPrefix: meta.prefix,
    });
  }

  out.sort((a, b) => b.latestSeq - a.latestSeq);
  return out;
}

/** 組合單列主詞（優先使用 store 解出的白話名稱，若已刪除查不到則由 payload 兜底名稱補位） */
export function formatOutboxSubject(item: GroupedOutboxItem, resolvedLabel?: string | null): string {
  const cleanResolved = resolvedLabel?.trim();
  if (cleanResolved) return clipLabel(cleanResolved, 22);

  if (item.tbl === "tags" && item.fallbackName) {
    return clipLabel(item.fallbackName, 20);
  }
  if (item.tbl === "settings") {
    return item.fallbackName ?? "一項設定";
  }
  const prefix = item.fallbackPrefix ?? nounOf(item.tbl);
  if (item.fallbackName) {
    const cleanPrefix = prefix.replace(/^一[張則段筆個套件條枚句幀項]/, "");
    return clipLabel(`${cleanPrefix}「${item.fallbackName}」`, 20);
  }
  return prefix;
}

/** 組合單列動作說明（如「修改了乘車日、預定時刻」「新增」「已刪除」） */
export function formatOutboxActionText(
  item: GroupedOutboxItem,
  cols?: Readonly<Record<string, string>>,
): string {
  if (item.action === "deleted") return "已刪除";
  if (item.action === "created") {
    if (item.tbl === "taggings") return "掛上了荷札";
    return "新增";
  }
  if (item.tbl === "settings") return "修改了設定";
  if (item.tbl === "taggings") return item.restored ? "重新掛上了荷札" : "更新了荷札掛載";

  const builtIn = OUTBOX_FALLBACK_COLS[item.tbl];
  const labels: string[] = [];
  const seen = new Set<string>();
  let unknownCount = 0;

  for (const col of item.changedCols) {
    // nodes 優先用更精確的鐵道語彙（乘車日、預定時刻、締切日），其餘表優先用插槽提供的 cols 再退回內建字典
    const mapped =
      item.tbl === "nodes"
        ? (builtIn?.[col] ?? cols?.[col])
        : (cols?.[col] ?? builtIn?.[col]);
    if (!mapped) {
      unknownCount += 1;
      continue;
    }
    if (!seen.has(mapped)) {
      seen.add(mapped);
      labels.push(mapped);
    }
  }

  if (labels.length === 0) {
    if (item.restored) return "已復原";
    return "新增或修改";
  }
  // 整列全欄位覆寫（例如匯入或整筆重寫 >= 6 欄）時，用簡潔「新增或修改」避免塞滿整行
  if (labels.length >= 6 || (unknownCount > 0 && labels.length > 3)) {
    return "新增或修改";
  }
  if (labels.length <= 3) {
    return `修改了${labels.join("、")}`;
  }
  return `修改了${labels.slice(0, 3).join("、")}等 ${labels.length} 處`;
}

/** 一次輸出主詞、動作描述與完整白話字串（例：`車票「整理實驗數據」 · 修改了乘車日、預定時刻`） */
export function formatOutboxLine(
  item: GroupedOutboxItem,
  resolved?: { label?: string | null; cols?: Readonly<Record<string, string>> } | null,
): { subject: string; detail: string; full: string } {
  const subject = formatOutboxSubject(item, resolved?.label ?? null);
  const detail = formatOutboxActionText(item, resolved?.cols);
  return { subject, detail, full: `${subject} · ${detail}` };
}

/* ═══════════════════════════════════════════════════════════════════════
   二、雙機同篇筆記／日記在線編輯：差異比對與零掉字合併純函式
   ═══════════════════════════════════════════════════════════════════════ */

export function normalizeNoteTitle(title: string | null | undefined): string {
  return title && title.trim() ? title : "";
}

/** 判斷兩份筆記內容是否完全等價（空字串與 null 標題視為相同） */
export function sameNoteSnapshot(
  a: { title: string | null | undefined; body: string },
  b: { title: string | null | undefined; body: string },
): boolean {
  return normalizeNoteTitle(a.title) === normalizeNoteTitle(b.title) && a.body === b.body;
}

/** 判斷兩份筆記是否「僅有 #荷札 增減或改名，其餘正文與標題完全一致」 */
export function isTagOnlyNoteChange(
  a: { title: string | null | undefined; body: string },
  b: { title: string | null | undefined; body: string },
): boolean {
  if (normalizeNoteTitle(a.title) !== normalizeNoteTitle(b.title)) return false;
  if (a.body === b.body) return false;
  const plainA = removeTagText(a.body, tagKeysIn(a.body)).replace(/\s+/g, " ").trim();
  const plainB = removeTagText(b.body, tagKeysIn(b.body)).replace(/\s+/g, " ").trim();
  return plainA === plainB;
}

/**
 * 「合併兩邊」純函式：將另一台的新版溫和附加於本機內文下方（`---` 分隔），100% 零掉字。
 *   - 若本機無標題而遠端有標題，自動補上遠端標題；
 *   - 若兩邊標題不同且皆非空，保留本機標題並於分隔線下附註遠端標題，連標題也不遺失。
 */
export function mergeExternalNoteTexts(
  local: { title: string; body: string },
  remote: { title: string; body: string },
): { title: string; body: string } {
  const lTitle = local.title;
  const rTitle = remote.title;
  const lTitleTrim = lTitle.trim();
  const rTitleTrim = rTitle.trim();

  const mergedTitle = lTitleTrim ? lTitle : rTitle;
  const extraRemoteTitle = lTitleTrim && rTitleTrim && lTitleTrim !== rTitleTrim ? `### ${rTitleTrim}\n\n` : "";

  const lBodyTrimEnd = local.body.replace(/\s+$/, "");
  const rBodyTrimStart = remote.body.replace(/^\s+/, "").replace(/\s+$/, "");

  if (!lBodyTrimEnd && !rBodyTrimStart) {
    return { title: mergedTitle, body: extraRemoteTitle.replace(/\s+$/, "") };
  }
  if (!lBodyTrimEnd) {
    return { title: mergedTitle, body: `${extraRemoteTitle}${remote.body}` };
  }
  if (!rBodyTrimStart) {
    return { title: mergedTitle, body: extraRemoteTitle ? `${lBodyTrimEnd}\n\n---\n\n${extraRemoteTitle.trimEnd()}` : local.body };
  }
  if (lBodyTrimEnd === rBodyTrimStart && !extraRemoteTitle) {
    return { title: mergedTitle, body: local.body };
  }
  return {
    title: mergedTitle,
    body: `${lBodyTrimEnd}\n\n---\n\n${extraRemoteTitle}${rBodyTrimStart}`,
  };
}

export type NoteDiffChunk =
  | { kind: "same"; lines: string[] }
  | { kind: "local"; line: string }
  | { kind: "remote"; line: string };

/**
 * 計算本地草稿與遠端新版內文的逐行差異（供 `<NoteExternalUpdateBar />` 原位展開唯讀對照預覽）。
 * 長篇筆記超過 180 行時自動退回前後綴比對，確保 O(N) 瞬間完成不卡 UI。
 */
export function diffNoteBodyLines(localBody: string, remoteBody: string): NoteDiffChunk[] {
  const a = localBody.replace(/\r\n?/g, "\n").split("\n");
  const b = remoteBody.replace(/\r\n?/g, "\n").split("\n");
  if (a.length === 1 && a[0] === "" && b.length === 1 && b[0] === "") return [];

  // 共同前綴與共同後綴先剝離，縮小 LCS 矩陣
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;

  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);

  const raw: ({ kind: "same"; line: string } | { kind: "local"; line: string } | { kind: "remote"; line: string })[] = [];
  for (let i = 0; i < prefix; i++) raw.push({ kind: "same", line: a[i] });

  if (midA.length * midB.length <= 32_400) {
    const m = midA.length;
    const n = midB.length;
    const dp = new Uint16Array((m + 1) * (n + 1));
    const w = n + 1;
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i * w + j] =
          midA[i] === midB[j]
            ? dp[(i + 1) * w + (j + 1)] + 1
            : Math.max(dp[(i + 1) * w + j], dp[i * w + (j + 1)]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        raw.push({ kind: "same", line: midA[i] });
        i++;
        j++;
      } else if (dp[(i + 1) * w + j] >= dp[i * w + (j + 1)]) {
        raw.push({ kind: "local", line: midA[i] });
        i++;
      } else {
        raw.push({ kind: "remote", line: midB[j] });
        j++;
      }
    }
    while (i < m) raw.push({ kind: "local", line: midA[i++] });
    while (j < n) raw.push({ kind: "remote", line: midB[j++] });
  } else {
    for (const line of midA) raw.push({ kind: "local", line });
    for (const line of midB) raw.push({ kind: "remote", line });
  }

  for (let i = a.length - suffix; i < a.length; i++) raw.push({ kind: "same", line: a[i] });

  // 將連續相同行摺成同一段，方便 UI 收合長段無差異上下文
  const chunks: NoteDiffChunk[] = [];
  for (const item of raw) {
    if (item.kind === "same") {
      const last = chunks[chunks.length - 1];
      if (last && last.kind === "same") last.lines.push(item.line);
      else chunks.push({ kind: "same", lines: [item.line] });
    } else {
      chunks.push(item);
    }
  }
  return chunks;
}
