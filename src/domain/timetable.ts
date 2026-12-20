/**
 * 時刻表線・純函式層（車次①a 契約 §4；甲席 Stage 0 介面先行）。
 *
 * 鐵則：**零 import**、只用可剝除語法（不用 enum／namespace／參數屬性）——
 * `scripts/tests/timetable-logic.test.ts` 以 node 直接載入本檔跑單元測試。
 * 時間一律**毫秒數**；ISO 只在 repository 邊界轉換（`msOf`／`isoOf`）。
 * lib 目標 ES2020：不用 ES2022＋ 的陣列／字串／物件新方法（契約 §1-12 列的四個）。
 *
 * 內容：
 *   §4.1 型別與常數（含起手分類 `STARTER_CATEGORIES`，id 為 uuid v5 字面值）
 *   §4.2 小工具（格式化、顏色槽、分類整理、寫入摘要）
 *   §4.3 寫入計畫 `plan*`（每支都不改輸入、回新的 `WritePlan`；`now` 一律由呼叫端給）
 *   §4.4 `planReconcile`（兩台同步後的整理；決定性、冪等）
 *   §4.5 顯示用（軸的分段、合計、列高）
 *
 * 車次①b（①b①c 契約 §3.1、§4；只加不改）：門檻 `thresholdOf`／記號 `runMarker`、`planSetEstimate`、
 * `planSplitMulti`、`planMerge`、①c 預留的 `planDepartPending`／`planArriveBefore`、`latestGap`／`defaultCuts`／`addCut`。
 *
 * 車次②（② 契約 §3.1、§4.2；只加不改）：連結 `BlockLink`／`NO_LINK`、`SpanPatch.link`、`SpanInsert.link`／`keepLink`、
 * `planSetLink`；`planDepart`／`planFill`／`planEdit` 收連結；切開沿用連結；`thresholdOf` 第四參數（任務的預計時間）。
 * 連結相關的讀取與合計在 `timetableLink.ts`。
 *
 * 車次⑦（⑦ 契約 §5；只加不改）：塊的備註 `TimeBlockRow.note`／`SpanPatch.note`／`SpanInsert.note`、`normalizeNote`、`insertNoteOf`；
 * `planFill`／`planEdit`／`planEditRunning` 收備註；切開、蓋掉切出的尾段、整理片段照 fromId 抄（`noTagCarry` 的不抄）；合併見 `planMerge`。
 * 作息範本與預定在 `timetableRoutine.ts`。
 */

export const MIN = 60_000;

/* ───────────────────────── §4.1 型別與常數 ───────────────────────── */

export interface TimeCategoryRow {
  id: string;
  parent_id: string | null;
  name: string;
  glyph: string | null;
  color_idx: number;
  position: number;
  default_min: number | null;
  archived_at: string | null;
  account_id: string | null;
  device_id: string | null;
  created_at: string;
  updated_at: string;
  synced_at: string | null;
  deleted_at: string | null;
}

export interface TimeBlockRow {
  id: string;
  category_id: string;
  started_at: string;
  ended_at: string | null;
  estimate_min: number | null;
  node_id: string | null;
  route_id: string | null;
  /** 0|1（SQLite 回整數） */
  long_run_ack: number;
  /** ⑦（D-時-163）：一句備註；NULL＝沒寫。0014 之前的庫沒有這欄——讀到 undefined 一律當 null（`noteOf`） */
  note: string | null;
  /** v1.39（4A / 0028）：地點（選填，如咖啡館、教室、圖書館）；NULL＝沒寫。0028 之前的庫或舊測資讀到 undefined 一律當 null（`locationOf`） */
  location?: string | null;
  account_id: string | null;
  device_id: string | null;
  created_at: string;
  updated_at: string;
  synced_at: string | null;
  deleted_at: string | null;
}

/** ③ 效能（沙盒回報 F1②）：統計／週視圖／目標只要的 8 欄（`listBlocksSlim` 回這個；`toStatsSpan` 吃它，`TimeBlockRow` 也相容） */
export type TimeBlockSlim = Pick<
  TimeBlockRow,
  "id" | "category_id" | "started_at" | "ended_at" | "estimate_min" | "node_id" | "route_id" | "long_run_ack"
>;

/** ③：時數目標（`time_goals` 一列；欄位語義見 ③ 契約 0-5） */
export interface TimeGoalRow {
  id: string;
  name: string;
  /** JSON：`{"categories":["<id>",…]}` */
  scope: string;
  /** 'day' | 'week' | 'month'（週期重複）| 'since' | 'until' | 'range' */
  period: string;
  target_min: number;
  /** 'atLeast' | 'atMost' */
  direction: string;
  /** 'YYYY-MM-DD'（日界線日）；since／until／range 的起點（含），週期重複＝NULL */
  start_on: string | null;
  /** 'YYYY-MM-DD'（日界線日）；until／range 的終點（含當天整天），其餘 NULL */
  end_on: string | null;
  position: number;
  archived_at: string | null;
  account_id: string | null;
  device_id: string | null;
  created_at: string;
  updated_at: string;
  synced_at: string | null;
  deleted_at: string | null;
}

/** v1.33（功能 2 / G1）：釘選自訂統計專題（`time_stat_topics` 一列） */
export interface TimeStatTopicRow {
  id: string;
  name: string;
  /** JSON：存分類／路線／節點／荷札等篩選條件，預設 `'{"v":1}'` */
  scope: string;
  /** NULL＝跟隨全域日界線；0–23＝專題獨立切日小時（例 18 代表 18:00 切日） */
  day_start_hour: number | null;
  position: number;
  archived_at: string | null;
  account_id: string | null;
  device_id: string | null;
  created_at: string;
  updated_at: string;
  synced_at: string | null;
  deleted_at: string | null;
}

export interface StatTopicInput {
  name: string;
  /** JSON 字串（預設 `'{"v":1}'`）；須為合法 JSON 物件 */
  scope?: string;
  /** null／undefined＝跟隨全域日界線；0–23 整數＝專題獨立切日小時 */
  dayStartHour?: number | null;
}

export interface StatTopicPatch {
  name?: string;
  scope?: string;
  dayStartHour?: number | null;
  archived?: boolean;
}

export interface UpsertStatTopicInput extends StatTopicInput {
  id?: string;
  position?: number;
  archivedAt?: string | null;
}

export function normalizeStatTopicName(raw: string): string {
  const s = raw.trim();
  if (!s) throw new RangeError("專題名稱不能是空的");
  return s;
}

export function normalizeStatTopicScope(raw: string | undefined): string {
  if (raw === undefined) return '{"v":1}';
  const s = raw.trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(s);
  } catch {
    throw new RangeError("專題篩選格式不對");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new RangeError("專題篩選格式不對");
  }
  return s;
}

export function normalizeStatTopicDayStartHour(raw: number | null | undefined): number | null {
  if (raw === undefined || raw === null) return null;
  if (!Number.isInteger(raw) || raw < 0 || raw > 23) {
    throw new RangeError("切日時間要在 0 到 23 點之間");
  }
  return raw;
}

/** 純函式用的時間塊 */
export interface Span {
  id: string;
  categoryId: string;
  start: number;
  end: number | null;
  ack: boolean;
}

/** 整理用：多一個寫入鍵（`reconcileWriteKey` 組；＝`<started_at 那一格的寫入時刻>|<updated_at>`，D-時-26） */
export interface KeyedSpan extends Span {
  writeKey: string;
}

/** ②：一塊的連結（② 契約 0-2）：兩欄至多一欄非 null；兩欄都 null＝沒連 */
export interface BlockLink {
  nodeId: string | null;
  routeId: string | null;
}
/** 沒連（共用物件，**不准改它**） */
export const NO_LINK: BlockLink = { nodeId: null, routeId: null };

const sameLink = (a: BlockLink, b: BlockLink): boolean => a.nodeId === b.nodeId && a.routeId === b.routeId;

export interface SpanPatch {
  id: string;
  start?: number;
  end?: number | null;
  categoryId?: string;
  ack?: boolean;
  /** ①b：這一班的預估（分）；null＝清掉；undefined＝不動 */
  estimateMin?: number | null;
  /** ②：改連結；undefined＝不動。applyPlan 寫的時候兩欄成對（② 契約 0-2） */
  link?: BlockLink;
  /** ⑦（D-時-163）：改備註；null＝清掉；undefined＝不動 */
  note?: string | null;
  /** v1.39（4A）：改地點；null＝清掉；undefined＝不動 */
  location?: string | null;
}

export interface SpanInsert {
  /** null＝repository 給隨機 uuid；非 null＝確定性 id 的種子（整理切出來的片段：`${原 id}|${片段開始 ISO}`） */
  key: string | null;
  /** 從哪一塊切出來的（inherit 時抄它的 estimate_min／node_id／route_id） */
  fromId: string | null;
  inherit: boolean;
  categoryId: string;
  start: number;
  end: number | null;
  ack: boolean;
  /** ①b：明寫預估；給了就**蓋過** inherit 抄來的 estimate_min（undefined＝照 inherit 規則） */
  estimateMin?: number | null;
  /** ①c 預留：確定性 id（佇列発車，①b①c 契約 0-6）；給了就優先於 key／uuid */
  fixedId?: string;
  /**
   * ②：明寫連結；給了就蓋過抄來的。insert 的連結規則（sqlite 與 memory 同，② 契約 §3.1）：
   * `link !== undefined ? link : ((inherit || keepLink) && fromId ? fromId 那一列的 (node_id, route_id) : NO_LINK)`
   */
  link?: BlockLink;
  /** ②：照 fromId 那一列抄連結（不管 inherit）；切開用（② 契約 0-3） */
  keepLink?: boolean;
  /** ⑥（D-時-132）：不搬 fromId 那一塊的手動荷札（`carryPairsOfPlan` 略過）；「其實在做別的」切出的那段用。⑦：備註與地點也不抄（D-時-164） */
  noTagCarry?: boolean;
  /**
   * ⑦（D-時-164）：明寫備註；給了就蓋過抄來的。insert 的備註規則（sqlite 與 memory 同，`insertNoteOf`）：
   * `note !== undefined ? note : (fromId && !noTagCarry && fromId 那一列在 ? 它的 note : null)`——切開、多切點、被蓋掉切出的尾段、
   * 整理切出的片段都帶（不管 inherit：分類換了也是同一件事的一段）
   */
  note?: string | null;
  /** v1.39（4A）：明寫地點；規則同 `note`（見 `insertLocationOf`） */
  location?: string | null;
}

/** ⑦：讀列上的備註（0014 之前的庫、舊測資沒有這欄 ⇒ undefined 當 null） */
export function noteOf(r: { note?: string | null } | undefined): string | null {
  return r?.note ?? null;
}

/**
 * ⑦（D-時-163）：輸入框的字 → 存的值：去前後空白、換行與 tab 換成一個空白（單行）；空字串＝null（沒寫）。
 * undefined 照傳（＝不動）。
 */
export function normalizeNote(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const s = raw.replace(/[\r\n\t]+/g, " ").trim();
  return s === "" ? null : s;
}

/** ⑦（D-時-164）：insert 這一列最後寫進去的備註（sqlite 與 memory 的 applyPlan 共用）；規則見 `SpanInsert.note` */
export function insertNoteOf(i: Pick<SpanInsert, "note" | "fromId" | "noTagCarry">, src: { note?: string | null } | undefined): string | null {
  if (i.note !== undefined) return i.note;
  if (i.fromId && !i.noTagCarry && src) return noteOf(src);
  return null;
}

/** v1.39（4A）：地點長度上限（字元數） */
export const MAX_BLOCK_LOCATION_CHARS = 80;

/** v1.39（4A）：讀列上的地點（0028 之前的庫、舊測資沒有這欄 ⇒ undefined 當 null） */
export function locationOf(r: { location?: string | null } | undefined): string | null {
  return r?.location ?? null;
}

/** v1.39（4A）：地點正規化：去前後空白、換行與 tab 換成單空白、截斷至 80 字；空字串＝null；undefined 照傳 */
export function normalizeLocation(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const s = raw.replace(/[\r\n\t]+/g, " ").trim();
  if (s === "") return null;
  const chars = Array.from(s);
  return chars.length > MAX_BLOCK_LOCATION_CHARS ? chars.slice(0, MAX_BLOCK_LOCATION_CHARS).join("") : s;
}

/** v1.39（4A）：insert 這一列最後寫進去的地點（sqlite 與 memory 的 applyPlan 共用）；規則同 `insertNoteOf` */
export function insertLocationOf(
  i: Pick<SpanInsert, "location" | "fromId" | "noTagCarry">,
  src: { location?: string | null } | undefined,
): string | null {
  if (i.location !== undefined) return i.location;
  if (i.fromId && !i.noTagCarry && src) return locationOf(src);
  return null;
}

/**
 * ②：insert 這一列最後寫進去的連結（② 契約 §3.1；sqlite 與 memory 的 applyPlan 共用，不各寫一份）：
 * 明寫 `link` 優先；否則 `inherit` 或 `keepLink`、而且 `src`（fromId 那一列）在 ⇒ 照抄它的兩欄；其餘 NO_LINK。
 * 回傳的物件不會是 `src` 本身（抄成新物件）；沒連時回共用的 NO_LINK（呼叫端不准改它）。
 */
export function insertLinkOf(
  i: Pick<SpanInsert, "link" | "inherit" | "keepLink">,
  src: { node_id: string | null; route_id: string | null } | undefined,
): BlockLink {
  if (i.link !== undefined) return i.link;
  if ((i.inherit || i.keepLink) && src) return { nodeId: src.node_id, routeId: src.route_id };
  return NO_LINK;
}

export interface WritePlan {
  patches: SpanPatch[];
  inserts: SpanInsert[];
  deletes: string[];
  /**
   * ⑥（⑥ 契約 0-8、§3.2；只加）：合併時被吞掉的那一塊 → 留下的那一塊（`planMerge` 併進鄰居才標）。
   * repository 照它把被吞那塊的手動荷札補掛到留下的那塊（`timetableTagCarry.ts`）；不影響時間資料的寫法。
   */
  absorbedInto?: { from: string; to: string; /** 磨光⑦：也搬排除（併進運行中那列＝內容換成被吞那塊的） */ off?: boolean }[];
}

export interface CoverSummary {
  removed: number;
  shortened: number;
  splitCount: number;
}

export type LongRunChoice = "gap" | "cat" | "keep";

export interface StarterCategory {
  key: string;
  id: string;
  parentId: string | null;
  name: string;
  glyph: string | null;
  colorIdx: number;
  position: number;
  defaultMin: number | null;
}

/** uuid v5(DNS, "timetable.nextstop.shitetsu.app")；起手分類與整理片段的 id 都從它算（契約 §3.3） */
export const TIMETABLE_ID_NAMESPACE = "b419dddf-aeed-5780-b7bf-a8b2c9ed0ad9";

const G_DUTY = "da1b233b-ba91-5269-b263-65101d1bdf43";
const G_LIFE = "f6a85065-28d7-5beb-8d12-65ee9d87b2c4";
const G_LEISURE = "fc3692f1-857d-51b4-8c99-b0018333bc60";

/** 契約 §3.3 表格逐列（順序：三個組，再依組的子分類）；id＝uuid v5(TIMETABLE_ID_NAMESPACE, "timetable:<key>") 的字面值 */
export const STARTER_CATEGORIES: readonly StarterCategory[] = [
  { key: "duty", id: G_DUTY, parentId: null, name: "本務", glyph: null, colorIdx: 1, position: 0, defaultMin: null },
  { key: "life", id: G_LIFE, parentId: null, name: "生活", glyph: null, colorIdx: 1, position: 1, defaultMin: null },
  { key: "leisure", id: G_LEISURE, parentId: null, name: "休閒", glyph: null, colorIdx: 1, position: 2, defaultMin: null },
  { key: "class", id: "593bcf09-ee64-5819-9af5-e069c89b3841", parentId: G_DUTY, name: "上課", glyph: "課", colorIdx: 1, position: 0, defaultMin: 180 },
  { key: "create", id: "66a4fdf6-bc28-5cd4-8455-3faffd56f118", parentId: G_DUTY, name: "創作", glyph: "創", colorIdx: 5, position: 1, defaultMin: 240 },
  { key: "study", id: "95280e69-3759-5d75-ac4f-b86547b913aa", parentId: G_DUTY, name: "學習", glyph: "讀", colorIdx: 6, position: 2, defaultMin: 180 },
  { key: "hobby", id: "172c6c54-a53d-5988-bdbc-02d474b33088", parentId: G_DUTY, name: "興趣", glyph: "趣", colorIdx: 1, position: 3, defaultMin: 180 },
  { key: "work", id: "9ab43381-2ee9-50fd-95dc-43239ad5cfbf", parentId: G_DUTY, name: "工作", glyph: "務", colorIdx: 5, position: 4, defaultMin: 240 },
  { key: "sleep", id: "0f593f92-af5b-5d81-82ba-9363a9941dab", parentId: G_LIFE, name: "睡覺", glyph: "眠", colorIdx: 8, position: 0, defaultMin: 600 },
  { key: "meal", id: "163b6f28-5e42-5666-8f05-bd369e37e725", parentId: G_LIFE, name: "吃飯", glyph: "食", colorIdx: 4, position: 1, defaultMin: 120 },
  { key: "wash", id: "1f3bbc35-3ea7-56ed-9653-f62060742a28", parentId: G_LIFE, name: "洗漱", glyph: "浴", colorIdx: 3, position: 2, defaultMin: 60 },
  { key: "chore", id: "cb9607ec-fb52-5deb-bc9e-7e5c7cbd6980", parentId: G_LIFE, name: "家務", glyph: "家", colorIdx: 4, position: 3, defaultMin: 90 },
  { key: "move", id: "88f77916-cb67-5128-82a2-7b95a49332e6", parentId: G_LIFE, name: "路上", glyph: "移", colorIdx: 8, position: 4, defaultMin: 150 },
  { key: "sport", id: "556a9c6a-de21-5b7d-9a3e-cc6312e7eef8", parentId: G_LIFE, name: "運動", glyph: "動", colorIdx: 3, position: 5, defaultMin: 120 },
  { key: "shop", id: "7d05ebf7-a358-536f-b5e3-9d842d19658d", parentId: G_LIFE, name: "購物", glyph: "購", colorIdx: 4, position: 6, defaultMin: 90 },
  { key: "play", id: "98001bf4-348e-508e-99ea-6df76c781347", parentId: G_LEISURE, name: "娛樂", glyph: "娛", colorIdx: 2, position: 0, defaultMin: 240 },
  { key: "social", id: "ad20a08d-c66a-5999-89fc-4324701550ee", parentId: G_LEISURE, name: "社交", glyph: "交", colorIdx: 7, position: 1, defaultMin: 300 },
  { key: "travel", id: "6e22561a-d964-58eb-8747-e6aa9d684d64", parentId: G_LEISURE, name: "旅遊", glyph: "旅", colorIdx: 2, position: 2, defaultMin: 480 },
  { key: "rest", id: "88f7523b-61d2-5664-b039-8c32a86162c3", parentId: G_LEISURE, name: "休息", glyph: "休", colorIdx: 7, position: 3, defaultMin: 90 },
];

/** 軸的一項 */
export type AxisItem =
  | {
      kind: "block";
      span: Span;
      from: number;
      to: number;
      running: boolean;
      contFromPrev: boolean;
      contToNext: boolean;
      zero: boolean;
    }
  | { kind: "gap"; from: number; to: number };

/** 給旅客筆記線的唯讀查詢（契約 §6.3-1） */
export interface DayBlockSegment {
  blockId: string;
  categoryId: string;
  categoryName: string;
  glyph: string | null;
  colorIdx: number;
  nodeId: string | null;
  routeId: string | null;
  /** ISO，已夾在日界線日之內；運行中＝到現在 */
  from: string;
  to: string;
  running: boolean;
  contFromPrev: boolean;
  contToNext: boolean;
}

/* ───────────────────────── §4.2 小工具 ───────────────────────── */

const pad2 = (n: number): string => (n < 10 ? "0" + n : String(n));

export function msOf(iso: string): number {
  return Date.parse(iso);
}

export function isoOf(ms: number): string {
  return new Date(ms).toISOString();
}

export function toSpan(r: TimeBlockRow): Span {
  return {
    id: r.id,
    categoryId: r.category_id,
    start: msOf(r.started_at),
    end: r.ended_at === null ? null : msOf(r.ended_at),
    ack: r.long_run_ack === 1,
  };
}

/** 負時長當 0（Plan 技術底線 4） */
export function durOf(s: Span, now: number): number {
  return Math.max(0, (s.end ?? now) - s.start);
}

/** 運行中（end===null）之中 start 最大者；同 start 取 id 字典序較大者 */
export function currentRunning(spans: readonly Span[]): Span | null {
  let best: Span | null = null;
  for (const s of spans) {
    if (s.end !== null) continue;
    if (!best || s.start > best.start || (s.start === best.start && s.id > best.id)) best = s;
  }
  return best;
}

/** G7-1：分類預設色盤格數（1–8 原盤＋9–16 溫潤文具鋼筆墨水色票） */
export const CATEGORY_COLOR_COUNT = 16;

/**
 * G7-1：自訂 #RRGGBB 色碼編碼進 `time_categories.color_idx`（整數欄，零 DB 遷移且相容 Rust E2EE 整數同步）：
 * `0x100_0000 + 0xRRGGBB`（落在 `[16_777_216, 33_554_431]`，與預設槽 1–16 完全不重疊）。
 */
export const CUSTOM_CAT_COLOR_BASE = 0x100_0000;
export const CUSTOM_CAT_COLOR_MAX = 0x1ff_ffff;

/** 正規化 #RGB 或 #RRGGBB 為小寫 6 碼 `#rrggbb`；格式不合法回 null */
export function normalizeCategoryHex(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  const m3 = s.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/);
  if (m3) return `#${m3[1]}${m3[1]}${m3[2]}${m3[2]}${m3[3]}${m3[3]}`;
  return null;
}

/** 若 `color_idx` 為自訂色碼整數，解碼回 `#rrggbb`；否則回 null */
export function decodeCategoryCustomHex(idx: number): string | null {
  if (!Number.isFinite(idx)) return null;
  const n = Math.trunc(idx);
  if (n >= CUSTOM_CAT_COLOR_BASE && n <= CUSTOM_CAT_COLOR_MAX) {
    return "#" + (n - CUSTOM_CAT_COLOR_BASE).toString(16).padStart(6, "0");
  }
  return null;
}

/** 將預設索引（1–16）或自訂色碼（`#RRGGBB` / `#RGB`）編碼為 `time_categories.color_idx` 整數 */
export function encodeCategoryColor(input: number | string): number {
  if (typeof input === "string") {
    const hex = normalizeCategoryHex(input);
    if (!hex) throw new RangeError("色碼格式不正確（請輸入 #RRGGBB）");
    return CUSTOM_CAT_COLOR_BASE + parseInt(hex.slice(1), 16);
  }
  const custom = decodeCategoryCustomHex(input);
  if (custom !== null) return Math.trunc(input);
  return colorSlot(input);
}

/** 越界夾回 1–16（契約 0-9：DDL 不加 CHECK，顯示端夾） */
export function colorSlot(idx: number): number {
  const custom = decodeCategoryCustomHex(idx);
  if (custom !== null) {
    return (parseInt(custom.slice(1), 16) % CATEGORY_COLOR_COUNT) + 1;
  }
  const n = Math.round(Number.isFinite(idx) ? idx : 1);
  return ((((n - 1) % CATEGORY_COLOR_COUNT) + CATEGORY_COLOR_COUNT) % CATEGORY_COLOR_COUNT) + 1;
}

function srgbChannelToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearChannelToSrgb(c: number): number {
  const v = Math.min(1, Math.max(0, c));
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

function linearRgbToOklab(r: number, g: number, b: number): [number, number, number] {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToLinearRgb(L: number, a: number, b: number): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function isLinearRgbInGamut(rgb: [number, number, number]): boolean {
  return (
    rgb[0] >= -1e-6 &&
    rgb[0] <= 1 + 1e-6 &&
    rgb[1] >= -1e-6 &&
    rgb[1] <= 1 + 1e-6 &&
    rgb[2] >= -1e-6 &&
    rgb[2] <= 1 + 1e-6
  );
}

function oklchToGamutLinearRgb(L: number, C: number, cosH: number, sinH: number): [number, number, number] {
  if (C <= 1e-6) {
    const g = oklabToLinearRgb(L, 0, 0);
    return [Math.min(1, Math.max(0, g[0])), Math.min(1, Math.max(0, g[1])), Math.min(1, Math.max(0, g[2]))];
  }
  const full = oklabToLinearRgb(L, C * cosH, C * sinH);
  if (isLinearRgbInGamut(full)) {
    return [Math.min(1, Math.max(0, full[0])), Math.min(1, Math.max(0, full[1])), Math.min(1, Math.max(0, full[2]))];
  }
  let lo = 0;
  let hi = C;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) * 0.5;
    if (isLinearRgbInGamut(oklabToLinearRgb(L, mid * cosH, mid * sinH))) lo = mid;
    else hi = mid;
  }
  const clamped = oklabToLinearRgb(L, lo * cosH, lo * sinH);
  return [
    Math.min(1, Math.max(0, clamped[0])),
    Math.min(1, Math.max(0, clamped[1])),
    Math.min(1, Math.max(0, clamped[2])),
  ];
}

/**
 * G7-1：自訂 `#RRGGBB` 分類色在亮／暗雙底的可讀性守門純函式。
 * 在 OKLab 色彩空間保留原色相與適度彩度，將 WCAG 相對明度夾入與預設 16 色一致的可讀區間：
 * - `light`：`lum ∈ [0.075, 0.160]`（壓淺色票紙與白字 `--ns-tt-on-cat` 對比度皆 ≥ 4.5:1 AA）
 * - `dark` ：`lum ∈ [0.400, 0.600]`（壓深色票紙與深字 `--ns-tt-on-cat` 對比度皆 ≥ 5.5:1 AA）
 * 注意：`decodeCategoryCustomHex`／`categoryPickerValue`／CSV 匯出仍保留使用者輸入的無損原色碼。
 */
export function adaptCustomCategoryHex(rawHex: string, polarity: "light" | "dark"): string {
  const hex = normalizeCategoryHex(rawHex);
  if (!hex) return polarity === "dark" ? "#a3a9b8" : "#5c5b7d";
  const n = parseInt(hex.slice(1), 16);
  const rLin = srgbChannelToLinear(((n >> 16) & 255) / 255);
  const gLin = srgbChannelToLinear(((n >> 8) & 255) / 255);
  const bLin = srgbChannelToLinear((n & 255) / 255);
  const curY = 0.2126 * rLin + 0.7152 * gLin + 0.0722 * bLin;

  const passLo = polarity === "light" ? 0.077 : 0.405;
  const passHi = polarity === "light" ? 0.142 : 0.590;
  if (curY >= passLo && curY <= passHi) return hex;

  const targetY = polarity === "light" ? (curY < passLo ? 0.080 : 0.140) : curY < passLo ? 0.410 : 0.585;
  const capC = polarity === "light" ? 0.15 : 0.11;
  const lab = linearRgbToOklab(rLin, gLin, bLin);
  const c0 = Math.hypot(lab[1], lab[2]);
  const c = Math.min(c0, capC);
  const cosH = c0 > 1e-6 ? lab[1] / c0 : 1;
  const sinH = c0 > 1e-6 ? lab[2] / c0 : 0;

  let loL = 0;
  let hiL = 1;
  for (let i = 0; i < 24; i++) {
    const midL = (loL + hiL) * 0.5;
    const rgb = oklchToGamutLinearRgb(midL, c, cosH, sinH);
    const y = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
    if (y < targetY) loL = midL;
    else hiL = midL;
  }
  const outRgb = oklchToGamutLinearRgb((loL + hiL) * 0.5, c, cosH, sinH);
  const toHex2 = (v: number): string => Math.round(linearChannelToSrgb(v) * 255).toString(16).padStart(2, "0");
  return "#" + toHex2(outRgb[0]) + toHex2(outRgb[1]) + toHex2(outRgb[2]);
}

/**
 * 分類的 CSS 顏色表示式（圓牌／時間軸／方眼／統計／週視圖／日誌足跡／頂欄計時器一體共用）：
 * - 自訂色碼 ⇒ 回 `light-dark(<亮底調適色>, <暗底調適色>)`（隨 `:root`／`[data-theme]` 的 `color-scheme` 自動切換）
 * - 預設色盤 ⇒ 回 `var(--cat-N)`（1–16，隨亮暗主題切換）
 * - 空值 ⇒ 退回 `var(--cat-<fallbackSlot>)`
 */
export function categoryColorCss(
  catOrIdx: { color_idx: number } | number | null | undefined,
  fallbackSlot: number = 8,
): string {
  if (catOrIdx === null || catOrIdx === undefined) {
    return `var(--cat-${colorSlot(fallbackSlot)})`;
  }
  const idx = typeof catOrIdx === "number" ? catOrIdx : catOrIdx.color_idx;
  const hex = decodeCategoryCustomHex(idx);
  if (hex !== null) {
    return `light-dark(${adaptCustomCategoryHex(hex, "light")}, ${adaptCustomCategoryHex(hex, "dark")})`;
  }
  return `var(--cat-${colorSlot(idx)})`;
}

/** ColorPicker 綁定值轉換：自訂色回 `#rrggbb` 字串，預設色回 `1..16` 整數 */
export function categoryPickerValue(idx: number): number | string {
  return decodeCategoryCustomHex(idx) ?? colorSlot(idx);
}

function byPositionThenCreated(a: TimeCategoryRow, b: TimeCategoryRow): number {
  return a.position - b.position || (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

const isLive = (c: TimeCategoryRow): boolean => c.deleted_at === null && c.archived_at === null;

/** 未封存、未刪除的子分類（依 parent 的 position，再依自己的 position） */
export function leafCategories(cats: readonly TimeCategoryRow[]): TimeCategoryRow[] {
  const out: TimeCategoryRow[] = [];
  for (const g of groupedCategories(cats)) out.push(...g.children);
  return out;
}

/** `[{ group, children }]` 依 position；頂層沒有子分類的組也列；已封存／已刪除的不列 */
export function groupedCategories(
  cats: readonly TimeCategoryRow[],
): { group: TimeCategoryRow; children: TimeCategoryRow[] }[] {
  const groups = cats.filter((c) => c.parent_id === null && isLive(c)).sort(byPositionThenCreated);
  return groups.map((group) => ({
    group,
    children: cats.filter((c) => c.parent_id === group.id && isLive(c)).sort(byPositionThenCreated),
  }));
}

/** 分鐘；null＝不問 */
export function longRunThreshold(
  cat: { default_min: number | null } | null,
  globalMaxMin: number,
): number | null {
  const own = cat?.default_min ?? null;
  if (own !== null && own > 0) return own;
  return globalMaxMin > 0 ? globalMaxMin : null;
}

/** 分鐘取整；`45m`／`2h`／`1h20m`（＝原型 fmtDur）；0＝`0m` */
export function fmtDur(ms: number): string {
  const min = Math.max(0, Math.round(ms / MIN));
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return m + "m";
  if (m === 0) return h + "h";
  return h + "h" + pad2(m) + "m";
}

/** `0:42:10`（＝原型 fmtHMS） */
export function fmtHMS(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(sec / 3600) + ":" + pad2(Math.floor((sec % 3600) / 60)) + ":" + pad2(sec % 60);
}

/** 本地 `HH:MM`（24 小時制、補零） */
export function fmtClock(ms: number): string {
  const d = new Date(ms);
  return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
}

function localDateKey(d: Date): string {
  return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
}

/**
 * 該日界線日所在週的第一天（`YYYY-MM-DD`；本地日期運算，不經 Date.parse）。
 * ③：`weekStart`＝全 App 的「每週從星期幾開始」（`uiStore.weekStart`，JS getDay() 的值：0＝週日、1＝週一）；預設 1＝週一＝①②行為。
 */
export function weekStartKey(dateKey: string, weekStart: 0 | 1 = 1): string {
  const parts = dateKey.split("-");
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  const date = new Date(y, m - 1, d);
  const back = weekStart === 0 ? date.getDay() : (date.getDay() + 6) % 7; // 週起點＝0 … 6
  return localDateKey(new Date(y, m - 1, d - back));
}

/**
 * removed＝deletes 數；shortened＝patches 中改了 start 或 end 的列數（不含動作的主角 `exceptId`）；
 * splitCount＝`inherit` 的 inserts 數
 */
export function summarizeCover(plan: WritePlan, exceptId: string | null = null): CoverSummary {
  let shortened = 0;
  for (const p of plan.patches) {
    if (p.id === exceptId) continue;
    if (p.start !== undefined || p.end !== undefined) shortened++;
  }
  return {
    removed: plan.deletes.length,
    shortened,
    splitCount: plan.inserts.filter((i) => i.inherit).length,
  };
}

/* ───────────────────────── §4.3 寫入計畫 ───────────────────────── */

const emptyPlan = (): WritePlan => ({ patches: [], inserts: [], deletes: [] });

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

const isZero = (s: Span): boolean => s.end !== null && s.end <= s.start;

function findSpan(spans: readonly Span[], id: string): Span {
  const s = spans.find((x) => x.id === id);
  if (!s) throw new RangeError("找不到這段紀錄");
  return s;
}

/** 同一個 id 的多筆 patch 合成一筆（後者覆蓋前者的同名欄）；inserts／deletes 依序串接 */
export function mergePlans(...plans: WritePlan[]): WritePlan {
  const order: string[] = [];
  const byId = new Map<string, SpanPatch>();
  const inserts: SpanInsert[] = [];
  const deletes: string[] = [];
  for (const p of plans) {
    for (const patch of p.patches) {
      const prev = byId.get(patch.id);
      if (prev) {
        byId.set(patch.id, { ...prev, ...patch });
      } else {
        order.push(patch.id);
        byId.set(patch.id, { ...patch });
      }
    }
    inserts.push(...p.inserts);
    for (const d of p.deletes) if (!deletes.includes(d)) deletes.push(d);
  }
  return { patches: order.map((id) => byId.get(id)!), inserts, deletes };
}

/**
 * 共通語義「後者蓋前者」：`iv` 蓋到的既有塊照規則切短、切開或收掉。
 * 跳過 `exceptId`、跳過零長度的塊。運行中（end=null）＝到 +∞。
 */
export function planCover(
  spans: readonly Span[],
  iv: { start: number; end: number | null },
  exceptId: string | null,
): WritePlan {
  const plan = emptyPlan();
  const ivEnd = iv.end ?? Infinity;
  for (const s of spans) {
    if (s.id === exceptId) continue;
    if (isZero(s)) continue;
    const sEnd = s.end ?? Infinity;
    if (sEnd <= iv.start || s.start >= ivEnd) continue;
    const left = s.start < iv.start;
    const right = sEnd > ivEnd;
    if (!left && !right) {
      plan.deletes.push(s.id);
    } else if (left && !right) {
      plan.patches.push({ id: s.id, end: iv.start });
    } else if (!left && right) {
      plan.patches.push({ id: s.id, start: ivEnd });
    } else {
      plan.patches.push({ id: s.id, end: iv.start });
      plan.inserts.push({
        key: null,
        fromId: s.id,
        inherit: true,
        categoryId: s.categoryId,
        start: ivEnd,
        end: s.end,
        ack: s.ack,
      });
    }
  }
  return plan;
}

/**
 * 發車／換車：`[at, 運行中)` 蓋掉既有紀錄；上一班自動到站＝被 planCover 切短（契約 0-11）。
 * ①b：新一班 insert 多帶 `estimateMin`（不給＝null）。新一班一定是 inserts 的**最後一筆**（planDepartPending 倚賴）。
 */
export function planDepart(
  spans: readonly Span[],
  input: { categoryId: string; at: number; now: number; estimateMin?: number | null; link?: BlockLink | null; location?: string | null },
): WritePlan {
  const at = Math.min(input.at, input.now);
  const plan = planCover(spans, { start: at, end: null }, null);
  plan.inserts.push({
    key: null,
    fromId: null,
    inherit: false,
    categoryId: input.categoryId,
    start: at,
    end: null,
    ack: false,
    estimateMin: input.estimateMin ?? null,
    link: input.link ?? NO_LINK, // ②：新一班的連結（不給＝沒連）
    location: normalizeLocation(input.location) ?? null, // v1.39 4A
  });
  return plan;
}

/** 到站：每個運行中的塊 `end = clamp(at ?? now, 自己的 start, now)` */
export function planArrive(spans: readonly Span[], input: { at?: number | null; now: number }): WritePlan {
  const plan = emptyPlan();
  const want = input.at ?? input.now;
  for (const s of spans) {
    if (s.end !== null) continue;
    plan.patches.push({ id: s.id, end: clamp(want, s.start, input.now) });
  }
  return plan;
}

/** 沒有任何運行中的塊，且沒有 `start >= 該塊 end` 的塊 */
export function canUndoArrive(spans: readonly Span[], id: string): boolean {
  const s = spans.find((x) => x.id === id);
  if (!s || s.end === null) return false;
  for (const o of spans) {
    if (o.id === id) continue;
    if (o.end === null) return false;
    if (o.start >= s.end) return false;
  }
  return true;
}

/** 改運行中那班的出發時間（往前挪會蓋掉前面的紀錄） */
export function planRestart(spans: readonly Span[], input: { id: string; at: number; now: number }): WritePlan {
  const s = findSpan(spans, input.id);
  if (s.end !== null) throw new RangeError("只能改運行中那一班的出發時間");
  const at = Math.min(input.at, input.now - MIN);
  const plan = planCover(spans, { start: at, end: null }, s.id);
  plan.patches.push({ id: s.id, start: at });
  return plan;
}

/**
 * 磨光⑦（D-時-152；使用者 10-21：「直接點正在跑的那班車彈出視窗編輯資料就好」）：改運行中那一班的分類、出發時間、連結。
 * 只接受運行中的塊（到站了 ⇒ RangeError，面板改走 planEdit）。出發時間沒動 ⇒ 不蓋任何東西；動了 ⇒ 同 planRestart
 * （夾到現在−1 分、往前挪蓋掉前面的紀錄）。換分類 ⇒ ack 歸 0（同 planEdit：門檻跟著分類換）。patch 只帶真的變了的欄（逐欄 LWW）。
 */
export function planEditRunning(
  spans: readonly Span[],
  input: {
    id: string;
    categoryId: string;
    start: number;
    now: number;
    link?: BlockLink | null;
    curLink?: BlockLink;
    /** D-1.36-1：true＝面板上按了「確定記這麼長」⇒ 寫入 ack: true（同 planEdit）；不給＝照舊（換分類歸 0） */
    ack?: boolean;
    /** ⑦：備註（undefined＝不動；null／空白＝清掉）；`curNote`＝現值（Span 不帶，由 repository 從列上給；沒給＝當作不同） */
    note?: string | null;
    curNote?: string | null;
    /** v1.39（4A）：地點（規則同 note） */
    location?: string | null;
    curLocation?: string | null;
  },
): WritePlan {
  const s = findSpan(spans, input.id);
  if (s.end !== null) throw new RangeError("這一班已經到站了");
  const at = input.start === s.start ? s.start : Math.min(input.start, input.now - MIN);
  const plan = at !== s.start ? planCover(spans, { start: at, end: null }, s.id) : emptyPlan();
  const patch: SpanPatch = { id: s.id };
  let changed = false;
  if (at !== s.start) {
    patch.start = at;
    changed = true;
  }
  if (input.categoryId !== s.categoryId) {
    patch.categoryId = input.categoryId;
    patch.ack = false;
    changed = true;
  }
  if (input.ack === true && (patch.ack === false || !s.ack)) {
    patch.ack = true;
    changed = true;
  }
  if (input.link !== undefined) {
    const want = input.link ?? NO_LINK;
    if (input.curLink === undefined || !sameLink(want, input.curLink)) {
      patch.link = { nodeId: want.nodeId, routeId: want.routeId };
      changed = true;
    }
  }
  if (notePatch(patch, input.note, input.curNote)) changed = true;
  if (locationPatch(patch, input.location, input.curLocation)) changed = true;
  if (changed) plan.patches.push(patch);
  return plan;
}

/** ⑦：備註要不要進 patch（undefined＝不動；跟 `cur` 一樣＝不寫；cur 沒給＝當作不同，applyPlan 會再比一次現值）。有寫回 true */
function notePatch(patch: SpanPatch, raw: string | null | undefined, cur: string | null | undefined): boolean {
  const want = normalizeNote(raw);
  if (want === undefined) return false;
  if (cur !== undefined && (cur ?? null) === want) return false;
  patch.note = want;
  return true;
}

/** v1.39（4A）：地點要不要進 patch（規則同 notePatch） */
function locationPatch(patch: SpanPatch, raw: string | null | undefined, cur: string | null | undefined): boolean {
  const want = normalizeLocation(raw);
  if (want === undefined) return false;
  if (cur !== undefined && (cur ?? null) === want) return false;
  patch.location = want;
  return true;
}

function assertRange(start: number, end: number, now: number): void {
  if (!(start < end)) throw new RangeError("結束時間要晚於開始時間");
  if (end > now) throw new RangeError("不能記未來的時間");
}

/**
 * 補記一塊（必須 start < end ≤ now）。
 * 磨光⑤ 收尾（沙盒 O1）：`ack` true＝使用者在面板上按了「確定記這麼長」，新塊直接記成已確認（long_run_ack＝1）——
 * 否則軸上照樣標「長時間運行・待確認」、待確認清單也會再問一次，同一件事要確認兩次。不給＝false（照舊）。
 */
export function planFill(
  spans: readonly Span[],
  input: {
    categoryId: string;
    start: number;
    end: number;
    now: number;
    link?: BlockLink | null;
    ack?: boolean;
    note?: string | null;
    location?: string | null;
  },
): WritePlan {
  assertRange(input.start, input.end, input.now);
  const plan = planCover(spans, { start: input.start, end: input.end }, null);
  plan.inserts.push({
    key: null,
    fromId: null,
    inherit: false,
    categoryId: input.categoryId,
    start: input.start,
    end: input.end,
    ack: input.ack === true,
    link: input.link ?? NO_LINK, // ②
    note: normalizeNote(input.note) ?? null, // ⑦：補記面板的備註（不給＝沒寫）
    location: normalizeLocation(input.location) ?? null, // v1.39 4A
  });
  return plan;
}

/**
 * 改一塊已結束的塊的分類與起訖；運行中的塊丟 RangeError。
 * patch **只帶真的變了的欄**（逐欄 LWW：沒改的欄不能重新戳成最新，否則會蓋掉另一台對同一塊別的欄的改動）；
 * 什麼都沒變就不出 patch（蓋到的仍照 planCover 處理）。
 *
 * ②：`link` undefined＝不動連結；給了而且跟 `curLink`（原塊的連結，Span 不帶，由 repository 從列上給）不同 ⇒ patch 帶 `link`。
 * `curLink` 沒給＝當作「不同」（寧可多寫一次相同的值，applyPlan 會再比一次現值；② 契約 §4.2-3）。
 */
export function planEdit(
  spans: readonly Span[],
  input: {
    id: string;
    categoryId: string;
    start: number;
    end: number;
    now: number;
    link?: BlockLink | null;
    curLink?: BlockLink;
    /** 磨光⑤ 收尾（沙盒 O1）：true＝面板上按了「確定記這麼長」⇒ 這一塊記成已確認（同 planFill 的 ack）；不給＝照舊 */
    ack?: boolean;
    /** ⑦：備註（undefined＝不動；null／空白＝清掉）；`curNote` 同 `curLink`（沒給＝當作不同） */
    note?: string | null;
    curNote?: string | null;
    /** v1.39（4A）：地點（規則同 note） */
    location?: string | null;
    curLocation?: string | null;
  },
): WritePlan {
  const s = findSpan(spans, input.id);
  if (s.end === null) throw new RangeError("運行中的班次，請直接點「換車」或「到着」");
  assertRange(input.start, input.end, input.now);
  const plan = planCover(spans, { start: input.start, end: input.end }, s.id);
  const patch: SpanPatch = { id: s.id };
  let changed = false;
  if (input.start !== s.start) {
    patch.start = input.start;
    changed = true;
  }
  if (input.end !== s.end) {
    patch.end = input.end;
    changed = true;
  }
  if (input.categoryId !== s.categoryId) {
    patch.categoryId = input.categoryId;
    patch.ack = false;
    changed = true;
  }
  // 磨光⑤ 收尾：確認過長度 ⇒ 已確認（換分類那條的 false 也蓋過去：確認的就是改完的這一塊）；本來就確認過的不重寫
  if (input.ack === true && (patch.ack === false || !s.ack)) {
    patch.ack = true;
    changed = true;
  }
  if (input.link !== undefined) {
    const want = input.link ?? NO_LINK;
    if (input.curLink === undefined || !sameLink(want, input.curLink)) {
      patch.link = { nodeId: want.nodeId, routeId: want.routeId };
      changed = true;
    }
  }
  if (notePatch(patch, input.note, input.curNote)) changed = true;
  if (locationPatch(patch, input.location, input.curLocation)) changed = true;
  if (changed) plan.patches.push(patch);
  return plan;
}

/**
 * ②：改一塊的連結（運行中、已結束都可以）。`link` null＝取消連結（當 NO_LINK）；跟 `curLink` 一樣 ⇒ 空 plan。
 * `curLink`＝這一塊目前的連結（Span 不帶，由 repository 從列上給；必填）。
 */
export function planSetLink(
  spans: readonly Span[],
  input: { id: string; link: BlockLink | null; curLink: BlockLink },
): WritePlan {
  const s = findSpan(spans, input.id);
  const want = input.link ?? NO_LINK;
  if (sameLink(want, input.curLink)) return emptyPlan();
  return { patches: [{ id: s.id, link: { nodeId: want.nodeId, routeId: want.routeId } }], inserts: [], deletes: [] };
}

/** 單點切開；at 不在 (開始, 結束或現在) 之內回 null。運行中的塊切開後**後段**仍運行中。②：新段沿用原塊的連結（keepLink） */
export function planSplit(
  spans: readonly Span[],
  input: { id: string; at: number; categoryId2: string; now: number },
): WritePlan | null {
  const s = findSpan(spans, input.id);
  const e = s.end ?? input.now;
  if (input.at <= s.start || input.at >= e) return null;
  const plan = emptyPlan();
  plan.patches.push({ id: s.id, end: input.at });
  plan.inserts.push({
    key: null,
    fromId: s.id,
    inherit: input.categoryId2 === s.categoryId,
    categoryId: input.categoryId2,
    start: input.at,
    end: s.end,
    ack: false,
    keepLink: true, // ②：不論分類換不換，新段沿用原塊的連結（② 契約 0-3）
  });
  return plan;
}

export function isLongRun(
  s: Span,
  thresholdMin: number | null,
  now: number,
  scheduledEndMs: number | null = null,
): boolean {
  if (s.ack || thresholdMin === null) return false;
  const endMs = s.end ?? now;
  const durDeadline = s.start + thresholdMin * MIN;
  const deadline =
    scheduledEndMs !== null && Number.isFinite(scheduledEndMs)
      ? Math.max(scheduledEndMs, durDeadline)
      : durDeadline;
  return endMs > deadline;
}

/* ── ①b：門檻與記號（①b①c 契約 §4.2） ── */

export type ThresholdSource = "estimate" | "task" | "category" | "global";
export interface Threshold {
  min: number;
  source: ThresholdSource;
}

/**
 * 2B-1（D-1.47-5）：計算防忘記停車提醒／待確認（pending）攔截門檻的牆鐘時刻（ms）。
 * - 無門檻 ⇒ null
 * - 門檻來自任務（`source === "task"`）且有表定牆鐘結束時刻 `scheduledEndMs` ⇒
 *   取 `Math.max(scheduledEndMs, start + th.min * MIN)`（早開始不提前擾、晚開始須做滿預計時長才觸發提醒與攔截）
 * - 其餘（單班自訂預估、分類預設、全域上限、無排定時刻）⇒ `start + th.min * MIN`
 */
export function pendingDeadlineMs(
  start: number,
  th: Threshold | null,
  scheduledEndMs: number | null = null,
): number | null {
  if (th === null) return null;
  const durDeadline = start + th.min * MIN;
  if (th.source === "task" && scheduledEndMs !== null && Number.isFinite(scheduledEndMs)) {
    return Math.max(scheduledEndMs, durDeadline);
  }
  return durDeadline;
}

/**
 * 〈開工決定〉二-4 的門檻順序：這一班的預估 → 分類預設長度 → 全域保險上限；都沒有（全域 0）回 null。
 * `longRunThreshold`（不看預估的 ①a 舊版）保留不動。
 * ②（② 契約 0-7）：第四參數＝這一塊連到的任務的預計時間（選填；不傳＝跟以前一樣），排在預估之後、分類之前。
 */
export function thresholdOf(
  estimateMin: number | null,
  cat: { default_min: number | null } | null,
  globalMaxMin: number,
  taskEstimateMin: number | null = null,
): Threshold | null {
  if (estimateMin !== null && estimateMin > 0) return { min: estimateMin, source: "estimate" };
  if (taskEstimateMin !== null && taskEstimateMin > 0) return { min: taskEstimateMin, source: "task" };
  const own = cat?.default_min ?? null;
  if (own !== null && own > 0) return { min: own, source: "category" };
  return globalMaxMin > 0 ? { min: globalMaxMin, source: "global" } : null;
}

/**
 * 磨光⑦（D-時-151；使用者 10-21「蠻多正常記錄的時間塊被判定成長時間運行」）：一塊的門檻，所有可能拿到已結束塊的地方都走這支。
 * 已結束的塊＝這一班的預估 → 全域上限（**不看分類預設長度**：那是「正在跑超過這麼久要提醒」用的通用值，拿來判已經記完的
 * 紀錄只會把正常的長塊標成待確認）；任務的預計時間也只給運行中那班（②評審 #4）。運行中那班照舊四層（`thresholdOf`）。
 */
export function blockThresholdOf(
  ended: boolean,
  estimateMin: number | null,
  cat: { default_min: number | null } | null,
  globalMaxMin: number,
  taskEstimateMin: number | null = null,
): Threshold | null {
  return ended ? thresholdOf(estimateMin, null, globalMaxMin) : thresholdOf(estimateMin, cat, globalMaxMin, taskEstimateMin);
}

export type RunMarker =
  | { kind: "none" }
  /** 門檻來自預估或任務的預計時間（②）：「誤點 +X」 */
  | { kind: "late"; overMs: number; pending: boolean }
  /** 門檻來自分類或全域：「長時間運行」 */
  | { kind: "long"; pending: boolean };

/**
 * F3：只在**真的還超過門檻**時畫記號；pending＝!ack（＝待確認）。
 * 「待確認」＝`kind !== "none" && pending`，與 `isLongRun(s, th.min, now)` 等價。
 */
export function runMarker(s: Span, th: Threshold | null, now: number): RunMarker {
  if (th === null) return { kind: "none" };
  const dur = durOf(s, now);
  if (dur <= th.min * MIN) return { kind: "none" };
  if (th.source === "estimate" || th.source === "task") return { kind: "late", overMs: dur - th.min * MIN, pending: !s.ack };
  return { kind: "long", pending: !s.ack };
}

/**
 * D-1.36-1（1A-1）＋ D-1.47-5（2B-1）表定到站制 × 待確認攔截門檻解耦：
 * - 若無單班手動 `estimateMin`，且連結的車票排有明確預定結束時刻 `scheduledEndMs`（同時 `taskEstimateMin > 0`）：
 *   - 唯讀誤點（`kind: "late"`）採「表定到站制」：一律拿 `endMs = s.end ?? now` 對照 `scheduledEndMs`，
 *     未過 `scheduledEndMs` 不標誤點（提早發車或晚發車追回進度皆準點），超過則 `overMs = endMs - scheduledEndMs`。
 *   - 運行中（`!ended`）的 `pending` 獨立取 `!s.ack && endMs > Math.max(scheduledEndMs, s.start + taskEstimateMin * MIN)`：
 *     晚發車過了表定結束時刻只安靜顯示唯讀 `late`（`pending: false`），做滿預計時長後才進入 `pending: true`。
 *   - 已結束（`ended`）比照 D-1.36-1 既有紀律：表定結束時刻只出唯讀 `late`（`pending: false`），僅 `!s.ack` 且超過 `globalMaxMin` 才 `pending: true`。
 * - 其餘（有單班手動 `estimateMin`、無排定時刻、跨日離群保護退回、無連結）維持既有 4 層經過時長邏輯。
 */
export function blockRunMarker(
  s: Span,
  ended: boolean,
  estimateMin: number | null,
  cat: { default_min: number | null } | null,
  globalMaxMin: number,
  taskEstimateMin: number | null = null,
  now: number = Date.now(),
  scheduledEndMs: number | null = null,
): RunMarker {
  const hasOwnEst = estimateMin !== null && estimateMin > 0;
  const effSchedEnd = !hasOwnEst && scheduledEndMs !== null && Number.isFinite(scheduledEndMs) ? scheduledEndMs : null;

  if (effSchedEnd !== null && taskEstimateMin !== null && taskEstimateMin > 0) {
    const endMs = s.end ?? now;
    const dur = durOf(s, now);
    if (!ended) {
      const pendDeadline = Math.max(effSchedEnd, s.start + taskEstimateMin * MIN);
      const pending = !s.ack && endMs > pendDeadline;
      if (endMs > effSchedEnd) {
        return { kind: "late", overMs: endMs - effSchedEnd, pending };
      }
      return { kind: "none" };
    }
    const pending = !s.ack && globalMaxMin > 0 && dur > globalMaxMin * MIN;
    if (endMs > effSchedEnd) {
      return { kind: "late", overMs: endMs - effSchedEnd, pending };
    }
    return pending ? { kind: "long", pending: true } : { kind: "none" };
  }

  if (!ended || s.ack) {
    return runMarker(s, thresholdOf(estimateMin, cat, globalMaxMin, taskEstimateMin), now);
  }
  const dur = durOf(s, now);
  const pendingTh = blockThresholdOf(true, estimateMin, cat, globalMaxMin, taskEstimateMin);
  const pending = pendingTh !== null && dur > pendingTh.min * MIN;
  if (estimateMin !== null && estimateMin > 0) {
    return dur > estimateMin * MIN ? { kind: "late", overMs: dur - estimateMin * MIN, pending } : { kind: "none" };
  }
  if (taskEstimateMin !== null && taskEstimateMin > 0 && dur > taskEstimateMin * MIN) {
    return { kind: "late", overMs: dur - taskEstimateMin * MIN, pending };
  }
  return pending ? { kind: "long", pending: true } : { kind: "none" };
}

/** 「確認到站時刻」的預設建議值：若有表定結束時刻取 max(scheduledEndMs, 開始＋門檻)，否則開始＋門檻；夾在 [開始+1 分, 上限−1 分] */
export function longRunDefaultEnd(
  s: Span,
  thresholdMin: number,
  now: number,
  scheduledEndMs: number | null = null,
): number {
  const cap = s.end ?? now;
  const durEnd = s.start + thresholdMin * MIN;
  const target =
    scheduledEndMs !== null && Number.isFinite(scheduledEndMs)
      ? Math.max(scheduledEndMs, durEnd)
      : durEnd;
  return clamp(target, s.start + MIN, cap - MIN);
}

/** 「其實到幾點」三選一 */
export function planResolveLongRun(
  spans: readonly Span[],
  input: { id: string; end: number; choice: LongRunChoice; categoryId2?: string | null; now: number },
): WritePlan {
  const s = findSpan(spans, input.id);
  const cap = s.end ?? input.now;
  const end = clamp(input.end, s.start + MIN, cap - MIN);
  const ackPlan: WritePlan = { patches: [{ id: s.id, ack: true }], inserts: [], deletes: [] };
  if (input.choice === "gap") {
    return { patches: [{ id: s.id, end, ack: true }], inserts: [], deletes: [] };
  }
  if (input.choice === "cat") {
    if (!input.categoryId2) throw new RangeError("請選分類");
    const split = planSplit(spans, { id: s.id, at: end, categoryId2: input.categoryId2, now: input.now });
    // ②：「其實在做別的」的那段時間不帶連結（② 契約 0-3）；⑥：同一個理由也不帶原塊的手動荷札（D-時-132）
    if (split) split.inserts = split.inserts.map((ins) => ({ ...ins, link: NO_LINK, noTagCarry: true }));
    return mergePlans(split ?? emptyPlan(), ackPlan);
  }
  return ackPlan;
}

/**
 * 1A-3（v1.47）：確認到站時刻完成後，決定是否仍要接續原動作 `then`。
 * - `choice === "cat"`：已在面板內單步完成原班切斷並啟動／填妥新分類，絕不再呼叫 `continueAfterLongRun`（根治換車 300ms 重複彈 DepartPanel，或到着誤停剛發新車）。
 * - `choice === "gap"`：原班已於 `end` 到站並留白（不再運行），若原動作為 `"arrive"` 亦不重複執行；僅 `"depart"` 或 `{ tile }` 才接續發新車。
 * - `choice === "keep"`：原班照實維持，照常接續原動作。
 */
export function nextActionAfterLongRun<T extends "depart" | "arrive" | { tile: string; link?: BlockLink } | null>(
  choice: LongRunChoice,
  then: T,
): T | null {
  if (then === null) return null;
  if (choice === "cat") return null;
  if (choice === "gap" && then === "arrive") return null;
  return then;
}

/* ── ①b：預估、多切點、合併（①b①c 契約 §4.3、§4.4） ── */

/** 改運行中那一班的預估：null＝清掉；整數 1–1440 分 */
export function planSetEstimate(spans: readonly Span[], input: { id: string; estimateMin: number | null }): WritePlan {
  const s = findSpan(spans, input.id);
  if (s.end !== null) throw new RangeError("只能改運行中班次的預估時間");
  const v = input.estimateMin;
  if (v !== null && !(Number.isInteger(v) && v >= 1 && v <= 1440)) throw new RangeError("預估時間不對");
  return { patches: [{ id: s.id, estimateMin: v }], inserts: [], deletes: [] };
}

/**
 * 多切點：`cuts` 嚴格遞增、都在 `(開始, 結束或現在)` 之內；`categoryIds` 每段一個（＝cuts.length + 1）；每段 ≥ 1 分。
 * 第一段留原 id（分類換了才帶 categoryId＋ack:false）；其餘各段 insert（同原分類 ⇒ inherit）。運行中的塊切開後**最後一段**仍運行中，
 * 而且**沿用原本那班的 ack**（「長時間運行・別問了」切完不會又被問）；已結束的塊切出來的新段一律 ack:false。
 *
 * 預估（契約 0-14）：已結束的塊 ⇒ 新段一律 `estimateMin: null`（預估留在原 id）；運行中的塊 ⇒ 預估搬到最後一段、
 * 其餘新段 null、第一段 patch 多帶 `estimateMin: null`（原值為 null 時不帶）。
 * `estimateMin`＝這一塊目前的預估（Span 不帶預估欄，由 repository 從列上給；不給＝當作 null）。
 */
export function planSplitMulti(
  spans: readonly Span[],
  input: { id: string; cuts: readonly number[]; categoryIds: readonly string[]; now: number; estimateMin?: number | null },
): WritePlan {
  const s = findSpan(spans, input.id);
  const e = s.end ?? input.now;
  const cuts = input.cuts;
  if (!cuts.length) throw new RangeError("切開的位置要在這段時間之內");
  for (let i = 0; i < cuts.length; i++) {
    const c = cuts[i];
    if (!Number.isFinite(c) || c <= s.start || c >= e || (i > 0 && c <= cuts[i - 1])) {
      throw new RangeError("切開的位置要在這段時間之內");
    }
  }
  if (input.categoryIds.length !== cuts.length + 1) throw new RangeError("每段都要選分類");
  const bounds = [s.start, ...cuts, e];
  for (let i = 0; i + 1 < bounds.length; i++) {
    if (bounds[i + 1] - bounds[i] < MIN) throw new RangeError("每段至少 1 分鐘");
  }
  const running = s.end === null;
  const est = input.estimateMin ?? null;
  const plan = emptyPlan();
  const first: SpanPatch = { id: s.id, end: cuts[0] };
  if (input.categoryIds[0] !== s.categoryId) {
    first.categoryId = input.categoryIds[0];
    first.ack = false;
  }
  if (running && est !== null) first.estimateMin = null;
  plan.patches.push(first);
  for (let k = 1; k <= cuts.length; k++) {
    const last = k === cuts.length;
    plan.inserts.push({
      key: null,
      fromId: s.id,
      inherit: input.categoryIds[k] === s.categoryId,
      categoryId: input.categoryIds[k],
      start: cuts[k - 1],
      end: last ? s.end : cuts[k],
      // 運行中的塊：仍在跑的最後一段沿用原本那班的 ack（主人已選「別問了」的，切完不再被問）；其餘新段 false
      ack: running && last ? s.ack : false,
      estimateMin: running && last ? est : null,
      keepLink: true, // ②：每一段都沿用原塊的連結（② 契約 0-3）
    });
  }
  return plan;
}

export interface MergePreview {
  /**
   * 合併後留下的那一列。磨光⑦（D-時-149）起一律是當前塊；只有「下一塊正在跑」時是運行中那一列的 id
   * （它接著跑、內容換成當前塊的，D-時-150）。
   */
  keepId: string;
  /** 合併後的分類（一律是當前塊的） */
  categoryId: string;
  start: number;
  /** null＝運行中（下一塊正在跑，合併後接著跑） */
  end: number | null;
  /** 鄰居是未記錄時＝蓋掉的空白長度（毫秒）；鄰居是塊＝0 */
  gapMs: number;
  /** 磨光⑦：會被刪掉的那一塊（鄰居緊貼＝鄰居；下一塊正在跑＝當前塊；鄰居是未記錄＝null） */
  absorbId: string | null;
  /** 磨光⑦：下一塊正在跑（合併後由當前塊的分類接著跑） */
  intoRunning: boolean;
}

export interface MergeOutcome {
  plan: WritePlan;
  preview: MergePreview;
}

/** planMerge 的 `infoOf` 回的（Span 不帶的欄；repository 從列上給）。`note` 是 ⑦ 加的、`location` 是 v1.39 4A 加的 */
export interface MergeInfo {
  estimateMin: number | null;
  link: BlockLink;
  note?: string | null;
  location?: string | null;
}

/** ⑦：併進鄰居（鄰居被吞、s 留下）時 s 的備註——s 有寫就留 s 的；s 沒寫、被吞的那塊有寫 ⇒ 抄過來 */
function absorbNotePatch(keepId: string, absorbId: string, infoOf: ((id: string) => MergeInfo | undefined) | undefined): SpanPatch | null {
  const mine = infoOf?.(keepId)?.note ?? null;
  const theirs = infoOf?.(absorbId)?.note ?? null;
  return mine === null && theirs !== null ? { id: keepId, note: theirs } : null;
}

/** v1.39（4A）：併進鄰居時 s 的地點——規則同 absorbNotePatch */
function absorbLocationPatch(keepId: string, absorbId: string, infoOf: ((id: string) => MergeInfo | undefined) | undefined): SpanPatch | null {
  const mine = infoOf?.(keepId)?.location ?? null;
  const theirs = infoOf?.(absorbId)?.location ?? null;
  return mine === null && theirs !== null ? { id: keepId, location: theirs } : null;
}

/**
 * 合併（〈開工決定〉二-2；①b①c 契約 §4.4）。`s` 必須已結束（零長度的也可以）。
 * 鄰居只看非零長度、不是 s 的塊：prev＝`end <= s.start` 之中 end 最大（同值取 start 大、再 id 大）；
 * next＝`start >= s.end` 之中 start 最小（含運行中；同值取 id 小）。
 *
 * 磨光⑦（使用者 10-21：「合併應該要保留當前選擇的時間塊，不是上/下一塊」；D-時-149、150）——結果一律是當前塊：
 *   - 鄰居與 s 之間的空白 < 1 分（畫面上沒有「未記錄」那一列）⇒ s 延伸到鄰居那一端、鄰居刪除；分類、ack、預估、連結
 *     都留 s 的；鄰居的手動荷札併進 s（`absorbedInto: 鄰居 → s`）。
 *   - 下一塊緊貼、而且正在跑 ⇒ **保留運行中那一列**（通知、系統匣、提醒、別台的運行列認的是它）：`start ← s.start`，
 *     分類抄 s 的、預估與連結抄 s 的（`infoOf` 給；沒給就只抄分類），ack 歸 0（長度還沒定，抄成已確認會讓保險上限
 *     不再問）；s 刪除，s 的手動荷札併到運行中那列。從使用者看＝s 接著跑；同步上只是逐欄改值、不刪運行中那列。
 *   - 否則鄰居是「未記錄」⇒ s 自己延長到空白的另一端（不變）。空白的另一端＝鄰居那一端與 `bound`（畫面上那一側的界線）
 *     取較近者；next 側再夾 now。界線上已經沒有 ≥ 1 分的空白 ⇒ null。
 */
export function planMerge(
  spans: readonly Span[],
  input: {
    id: string;
    dir: "prev" | "next";
    bound: number;
    now: number;
    /**
     * 磨光⑦：塊的預估與連結（Span 不帶；repository 從列上給）。預估、連結只有「下一塊正在跑」用得到。
     * ⑦（D-時-164）：多帶備註——合併留當前塊的備註、當前塊沒寫才拿被吞那塊的；併進運行中那班＝抄當前塊的（當前沒寫就留運行中的）
     */
    infoOf?: (id: string) => MergeInfo | undefined;
  },
): MergeOutcome | null {
  const s = findSpan(spans, input.id);
  if (s.end === null) throw new RangeError("運行中的班次，請直接點「換車」或「到着」");
  const sEnd = s.end;
  const others = spans.filter((x) => x.id !== s.id && !isZero(x));

  if (input.dir === "prev") {
    let P: Span | null = null;
    for (const x of others) {
      if (x.end === null || x.end > s.start) continue;
      if (!P || x.end > P.end! || (x.end === P.end && (x.start > P.start || (x.start === P.start && x.id > P.id)))) P = x;
    }
    if (P && s.start - P.end! < MIN) {
      // P 整塊落在 [P.start, s.start) 裡 ⇒ planCover 把它收掉（連同中間 < 1 分的碎屑）
      const notePatchP = absorbNotePatch(s.id, P.id, input.infoOf); // ⑦ D-時-164
      const locPatchP = absorbLocationPatch(s.id, P.id, input.infoOf); // v1.39 4A
      const plan = mergePlans(planCover(spans, { start: P.start, end: s.start }, s.id), {
        patches: [
          {
            id: s.id,
            start: P.start,
            ...(notePatchP ? { note: notePatchP.note } : {}),
            ...(locPatchP ? { location: locPatchP.location } : {}),
          },
        ],
        inserts: [],
        deletes: [P.id],
      });
      plan.absorbedInto = [{ from: P.id, to: s.id }]; // ⑥ 0-8：被吞那塊的手動荷札併到留下的
      return {
        plan,
        preview: { keepId: s.id, categoryId: s.categoryId, start: P.start, end: sEnd, gapMs: 0, absorbId: P.id, intoRunning: false },
      };
    }
    const gapStart = P ? Math.max(P.end!, input.bound) : input.bound;
    if (s.start - gapStart < MIN) return null;
    return {
      plan: { patches: [{ id: s.id, start: gapStart }], inserts: [], deletes: [] },
      preview: { keepId: s.id, categoryId: s.categoryId, start: gapStart, end: sEnd, gapMs: s.start - gapStart, absorbId: null, intoRunning: false },
    };
  }

  let N: Span | null = null;
  for (const x of others) {
    if (x.start < sEnd) continue;
    if (!N || x.start < N.start || (x.start === N.start && x.id < N.id)) N = x;
  }
  if (N && N.start - sEnd < MIN) {
    if (N.end === null) {
      // 下一塊正在跑：保留運行中那一列，內容換成 s 的（D-時-150）
      const patch: SpanPatch = { id: N.id, start: s.start, ack: false };
      if (N.categoryId !== s.categoryId) patch.categoryId = s.categoryId;
      const info = input.infoOf?.(s.id);
      if (info) {
        const nInfo = input.infoOf?.(N.id);
        if (!nInfo || nInfo.estimateMin !== info.estimateMin) patch.estimateMin = info.estimateMin;
        if (!nInfo || !sameLink(nInfo.link, info.link)) patch.link = { nodeId: info.link.nodeId, routeId: info.link.routeId };
        // ⑦ D-時-164：抄當前塊的備註；當前塊沒寫 ⇒ 留運行中那班的
        const sNote = info.note ?? null;
        if (sNote !== null && sNote !== (nInfo?.note ?? null)) patch.note = sNote;
        // v1.39 4A：地點同備註規則
        const sLoc = info.location ?? null;
        if (sLoc !== null && sLoc !== (nInfo?.location ?? null)) patch.location = sLoc;
      }
      const plan = mergePlans(planCover(spans, { start: sEnd, end: N.start }, N.id), { patches: [patch], inserts: [], deletes: [s.id] });
      plan.absorbedInto = [{ from: s.id, to: N.id, off: true }]; // 評審 #4：排除也跟著當前塊走（N 自己的排除照留＝D-時-135「改分類不裁」）
      return {
        plan,
        preview: { keepId: N.id, categoryId: s.categoryId, start: s.start, end: null, gapMs: 0, absorbId: s.id, intoRunning: true },
      };
    }
    const notePatchN = absorbNotePatch(s.id, N.id, input.infoOf); // ⑦ D-時-164
    const locPatchN = absorbLocationPatch(s.id, N.id, input.infoOf); // v1.39 4A
    const plan = mergePlans(planCover(spans, { start: sEnd, end: N.end }, s.id), {
      patches: [
        {
          id: s.id,
          end: N.end,
          ...(notePatchN ? { note: notePatchN.note } : {}),
          ...(locPatchN ? { location: locPatchN.location } : {}),
        },
      ],
      inserts: [],
      deletes: [N.id],
    });
    plan.absorbedInto = [{ from: N.id, to: s.id }]; // ⑥ 0-8
    return {
      plan,
      preview: { keepId: s.id, categoryId: s.categoryId, start: s.start, end: N.end, gapMs: 0, absorbId: N.id, intoRunning: false },
    };
  }
  const gapEnd = Math.min(N ? N.start : Infinity, input.bound, input.now);
  if (gapEnd - sEnd < MIN) return null;
  return {
    plan: { patches: [{ id: s.id, end: gapEnd }], inserts: [], deletes: [] },
    preview: { keepId: s.id, categoryId: s.categoryId, start: s.start, end: gapEnd, gapMs: gapEnd - sEnd, absorbId: null, intoRunning: false },
  };
}

/* ── ①c 預留（甲寫、丙用；①b①c 契約 §4.5） ── */

/**
 * 佇列発車。`untilNext=false` ⇒ 等同 planDepart（新一班帶 fixedId）；
 * `true`（契約 0-5 乙案「蓋到下一班為止」）⇒ 落庫當下若有非零長度的塊開始於 at 之後：新塊只寫成 `[at, 下一班的開始)`
 * （已結束、不運行）；下一班開始距 at 不足 1 分 ⇒ null（被後來的紀錄整段蓋住、不寫）。沒有更晚的塊就照 planDepart。
 */
export function planDepartPending(
  spans: readonly Span[],
  input: { categoryId: string; at: number; now: number; fixedId: string; untilNext: boolean },
): WritePlan | null {
  const at = Math.min(input.at, input.now);
  if (input.untilNext) {
    let nx = Infinity;
    for (const x of spans) {
      if (isZero(x)) continue;
      if (x.start > at && x.start < nx) nx = x.start;
    }
    if (nx !== Infinity) {
      if (nx - at < MIN) return null;
      const plan = planCover(spans, { start: at, end: nx }, null);
      plan.inserts.push({
        key: null,
        fromId: null,
        inherit: false,
        categoryId: input.categoryId,
        start: at,
        end: nx,
        ack: false,
        estimateMin: null,
        fixedId: input.fixedId,
      });
      return plan;
    }
  }
  const plan = planDepart(spans, { categoryId: input.categoryId, at, now: input.now });
  plan.inserts[plan.inserts.length - 1].fixedId = input.fixedId;
  return plan;
}

/** 佇列到着：只結束 `start < at` 的運行中塊（end＝at 夾在 [自己的開始, now]）；其餘運行中不動 */
export function planArriveBefore(spans: readonly Span[], input: { at: number; now: number }): WritePlan {
  const plan = emptyPlan();
  for (const s of spans) {
    if (s.end !== null || !(s.start < input.at)) continue;
    plan.patches.push({ id: s.id, end: clamp(input.at, s.start, input.now) });
  }
  return plan;
}

/* ───────────────────────── §4.4 整理 ───────────────────────── */

interface Iv {
  start: number;
  end: number; // Infinity＝運行中
}

/** 把 `[a.start, a.end)` 減掉聯集 `U`（U 內部彼此不相交、依 start 排好） */
function subtract(a: Iv, U: readonly Iv[]): Iv[] {
  const out: Iv[] = [];
  let cur = a.start;
  for (const u of U) {
    if (u.end <= cur) continue;
    if (u.start >= a.end) break;
    if (u.start > cur) out.push({ start: cur, end: Math.min(u.start, a.end) });
    cur = Math.max(cur, u.end);
    if (cur >= a.end) break;
  }
  if (cur < a.end) out.push({ start: cur, end: a.end });
  return out;
}

/** 併入一段，維持不相交且有序 */
function unionAdd(U: Iv[], iv: Iv): Iv[] {
  const out: Iv[] = [];
  let cur = { ...iv };
  let placed = false;
  for (const u of U) {
    if (u.end < cur.start) {
      out.push(u);
    } else if (u.start > cur.end) {
      if (!placed) {
        out.push(cur);
        placed = true;
      }
      out.push(u);
    } else {
      cur = { start: Math.min(cur.start, u.start), end: Math.max(cur.end, u.end) };
    }
  }
  if (!placed) out.push(cur);
  return out;
}

/**
 * 整理只掃最近幾天（契約 §9-6 的預定退路）：沙盒以 10,012 筆在 debug 真 SQLite 實測全表整理 1.6 秒，
 * 超過 200ms 門檻（沙盒回報 F2）。兩台同步造成的衝突只會出現在最近寫的塊上，62 天＝兩個月的離線餘裕。
 * 兩個 repository 共用這個常數與 `inReconcileWindow`，不各寫字面值。
 */
export const RECONCILE_WINDOW_DAYS = 62;

/** 整理窗口的下緣（毫秒）：`now − RECONCILE_WINDOW_DAYS 天` */
export function reconcileWindowStart(now: number): number {
  return now - RECONCILE_WINDOW_DAYS * 24 * 60 * MIN;
}

/**
 * 這一塊要不要進整理：運行中、或開始／結束落在窗口下緣之後（含）。
 * 跨越下緣的塊（開始在窗外、結束在窗內）靠「結束在窗內」被納入；
 * 開始在窗內、結束被改到窗外（end < start 的髒資料）靠「開始在窗內」被納入，才夾得到零。
 * SQL 版（`sqliteTimetableRepository.reconcile`）與本式同語義：ISO 24 字元字串比較＝時刻比較。
 */
export function inReconcileWindow(s: Span, floor: number): boolean {
  return s.end === null || s.end >= floor || s.start >= floor;
}

/**
 * 整理的寫入鍵（契約 0-8 的 2026-10-11 改訂、D-時-26）：`<started_at 那一格的寫入時刻>|<updated_at>`。
 *
 * 為什麼只看 `started_at` 那一格、不取整列最後寫入：一班從 14:00 一直開著、17:30 換車才寫下結束，整列取 MAX
 * 會讓它變成「最晚」，把另一台離線期間認真記的幾段整段吃掉（沙盒 F3）。看「誰比較晚發車／補記／改開始」才符合
 * 計時語義；改分類、改結束都不再讓整列變晚。
 *
 * `startedAtStamp`：sqlite＝`sync_cells` 裡 `col='started_at'` 那一格的 hlc（`<13 位 ms><4 位 hex>-<device 前 8 碼>`，
 * 字典序即時序）；mock＝記憶體裡記的 started_at 最後被寫的 ISO。沒有（null／undefined／空字串）⇒ 放一個空白 `" "`：
 * 0x20 小於 hlc／ISO 會出現的任何字元，所以沒有格子的列永遠排最早——不能放空字串，`"" + "|"` 以 `|`（0x7C）開頭，
 * 字典序反而大於任何真戳記。
 */
export function reconcileWriteKey(startedAtStamp: string | null | undefined, updatedAt: string): string {
  return (startedAtStamp || " ") + "|" + updatedAt;
}

/**
 * 兩台同步後的整理（決定性、冪等）。輸入＝未刪除的塊（含寫入鍵；repository 只餵 `inReconcileWindow` 內的）。
 *   1. 夾零：end < start ⇒ end = start、ack = false（契約 0-7）
 *   2. 排序：writeKey 遞減、同值 id 遞減（＝誰比較晚發車：started_at 那一格寫得較晚，`reconcileWriteKey`／D-時-26）
 *   3. 多筆運行中：第一筆存活；其餘 end = max(自己的 start, 存活者的 start)
 *   4. 重疊：依序處理，`pieces = s − U`；全在 ⇒ 不動；空 ⇒ delete；否則第一片回原 id、其餘 insert（確定性 key）
 *   5. 合併同 id 的 patch、去掉與輸入相同的欄
 */
export function planReconcile(spans: readonly KeyedSpan[]): WritePlan {
  const sorted = spans
    .map((s) => ({ ...s }))
    .sort((a, b) => (a.writeKey < b.writeKey ? 1 : a.writeKey > b.writeKey ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  const input = new Map<string, KeyedSpan>();
  for (const s of spans) input.set(s.id, s);

  const patches = new Map<string, SpanPatch>();
  const patchOrder: string[] = [];
  const touch = (id: string, fields: Partial<SpanPatch>): void => {
    const prev = patches.get(id);
    if (prev) {
      Object.assign(prev, fields);
    } else {
      patchOrder.push(id);
      patches.set(id, { id, ...fields });
    }
  };

  // 1. 夾零（用排序後的順序走訪，輸出才與輸入順序無關）
  for (const s of sorted) {
    if (s.end !== null && s.end < s.start) {
      s.end = s.start;
      s.ack = false;
      touch(s.id, { end: s.end, ack: false });
    }
  }

  // 3. 多筆運行中
  let survivor: KeyedSpan | null = null;
  for (const s of sorted) {
    if (s.end !== null) continue;
    if (!survivor) {
      survivor = s;
      continue;
    }
    s.end = Math.max(s.start, survivor.start);
    touch(s.id, { end: s.end });
  }

  // 4. 重疊
  const inserts: SpanInsert[] = [];
  const deletes: string[] = [];
  let U: Iv[] = [];
  for (const s of sorted) {
    if (isZero(s)) continue;
    const me: Iv = { start: s.start, end: s.end ?? Infinity };
    const pieces = subtract(me, U);
    if (pieces.length === 1 && pieces[0].start === me.start && pieces[0].end === me.end) {
      U = unionAdd(U, me);
      continue;
    }
    if (pieces.length === 0) {
      deletes.push(s.id);
      continue;
    }
    const first = pieces[0];
    const firstEnd = first.end === Infinity ? null : first.end;
    if (first.start !== s.start || firstEnd !== s.end) {
      touch(s.id, { start: first.start, end: firstEnd });
    }
    for (let i = 1; i < pieces.length; i++) {
      const p = pieces[i];
      inserts.push({
        key: `${s.id}|${isoOf(p.start)}`,
        fromId: s.id,
        inherit: true,
        categoryId: s.categoryId,
        start: p.start,
        end: p.end === Infinity ? null : p.end,
        ack: s.ack,
      });
    }
    for (const p of pieces) U = unionAdd(U, p);
  }

  // 5. 去掉與輸入相同的欄
  const out: SpanPatch[] = [];
  for (const id of patchOrder) {
    if (deletes.includes(id)) continue;
    const p = patches.get(id)!;
    const orig = input.get(id)!;
    const clean: SpanPatch = { id };
    let any = false;
    if (p.start !== undefined && p.start !== orig.start) {
      clean.start = p.start;
      any = true;
    }
    if (p.end !== undefined && p.end !== orig.end) {
      clean.end = p.end;
      any = true;
    }
    if (p.categoryId !== undefined && p.categoryId !== orig.categoryId) {
      clean.categoryId = p.categoryId;
      any = true;
    }
    if (p.ack !== undefined && p.ack !== orig.ack) {
      clean.ack = p.ack;
      any = true;
    }
    if (any) out.push(clean);
  }
  return { patches: out, inserts, deletes };
}

/* ───────────────────────── §4.5 顯示用 ───────────────────────── */

/**
 * 取與 `[w.start, min(w.end, now))` 相交的塊（加上落在窗內的零長度塊）；相鄰覆蓋之間 ≥ 1 分鐘的空白產生 gap。
 * 髒資料重疊時游標取 max，不產生負長度 gap。
 */
export function segmentsOfDay(spans: readonly Span[], w: { start: number; end: number }, now: number): AxisItem[] {
  const effEnd = Math.min(w.end, now);
  const blocks: Extract<AxisItem, { kind: "block" }>[] = [];
  for (const s of spans) {
    if (isZero(s)) {
      if (s.start >= w.start && s.start < w.end && s.start <= now) {
        blocks.push({ kind: "block", span: s, from: s.start, to: s.start, running: false, contFromPrev: false, contToNext: false, zero: true });
      }
      continue;
    }
    const sEnd = s.end ?? now;
    if (s.start >= effEnd || sEnd <= w.start) continue;
    blocks.push({
      kind: "block",
      span: s,
      from: Math.max(s.start, w.start),
      to: Math.min(sEnd, w.end, now),
      running: s.end === null,
      contFromPrev: s.start < w.start,
      contToNext: sEnd > w.end,
      zero: false,
    });
  }
  blocks.sort((a, b) => a.from - b.from || (a.span.id < b.span.id ? -1 : a.span.id > b.span.id ? 1 : 0));

  const items: AxisItem[] = [];
  let cursor = w.start;
  for (const b of blocks) {
    // 零長度塊也要先補它前面的空白、並把游標推到它的時刻：否則空白要等下一個非零塊才補，
    // 會排在零長度塊之後、還把零長度塊所在的時刻蓋進去（沙盒回報 D1）。零長度塊 from＝to，兩條分支結果相同，合寫。
    if (b.from - cursor >= MIN) items.push({ kind: "gap", from: cursor, to: b.from });
    cursor = Math.max(cursor, b.to);
    items.push(b);
  }
  if (effEnd - cursor >= MIN) items.push({ kind: "gap", from: cursor, to: effEnd });
  return items;
}

/**
 * ③：把塊切進窗 `[w.start, min(w.end, now))`，重疊不重複計——每一小段時間只記給開始較晚的那一塊（同開始取 id 較大）。
 * 回每塊一筆 `{ id, categoryId, ms }`（只出 ms > 0 的；同一塊被重疊切成幾段也併成一筆；順序＝依開始時間）。
 * `totalsByCategory` 與統計（`timetableStats.ts`）共用這一條規則，只寫這一次。
 * 掃描線：切點由小到大，活動中的塊依（開始, id）排好，擁有者＝最後一個；乾淨資料（不重疊）下是 O(n log n)。
 */
export function sliceSpans(
  spans: readonly Span[],
  w: { start: number; end: number },
  now: number,
): { id: string; categoryId: string; ms: number }[] {
  const effEnd = Math.min(w.end, now);
  interface Clip {
    id: string;
    categoryId: string;
    start: number;
    end: number;
  }
  const clipped: Clip[] = [];
  for (const s of spans) {
    const from = Math.max(s.start, w.start);
    const to = Math.min(s.end ?? now, effEnd);
    if (to <= from) continue;
    clipped.push({ id: s.id, categoryId: s.categoryId, start: from, end: to });
  }
  if (!clipped.length) return [];
  clipped.sort((x, y) => x.start - y.start || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  const boundSet = new Set<number>();
  for (const c of clipped) {
    boundSet.add(c.start);
    boundSet.add(c.end);
  }
  const ts = Array.from(boundSet).sort((x, y) => x - y);
  const msById = new Map<string, number>();
  const order: Clip[] = [];
  let active: Clip[] = [];
  let p = 0;
  for (let i = 0; i + 1 < ts.length; i++) {
    const a = ts[i];
    const b = ts[i + 1];
    while (p < clipped.length && clipped[p].start <= a) active.push(clipped[p++]);
    if (active.length && active.some((c) => c.end <= a)) active = active.filter((c) => c.end > a);
    if (!active.length) continue;
    const owner = active[active.length - 1];
    const prev = msById.get(owner.id);
    if (prev === undefined) order.push(owner);
    msById.set(owner.id, (prev ?? 0) + (b - a));
  }
  return order.map((c) => ({ id: c.id, categoryId: c.categoryId, ms: msById.get(c.id)! }));
}

/** 毫秒；先夾進窗；重疊不重複計——每一小段時間只記給開始較晚的那一塊（同開始取 id 較大）。切片規則在 `sliceSpans` */
export function totalsByCategory(
  spans: readonly Span[],
  w: { start: number; end: number },
  now: number,
): Record<string, number> {
  const totals: Record<string, number> = {};
  for (const sl of sliceSpans(spans, w, now)) totals[sl.categoryId] = (totals[sl.categoryId] ?? 0) + sl.ms;
  return totals;
}

/** 子分類合計加到它的頂層組（找不到父的，記在自己名下） */
export function totalsByGroup(
  totals: Record<string, number>,
  cats: readonly TimeCategoryRow[],
): Record<string, number> {
  const parentOf = new Map<string, string | null>();
  for (const c of cats) parentOf.set(c.id, c.parent_id);
  const out: Record<string, number> = {};
  for (const id of Object.keys(totals)) {
    const parent = parentOf.get(id);
    const key = parent === null || parent === undefined ? id : parent;
    out[key] = (out[key] ?? 0) + totals[id];
  }
  return out;
}

export function gapTotal(items: readonly AxisItem[]): number {
  let t = 0;
  for (const i of items) if (i.kind === "gap") t += i.to - i.from;
  return t;
}

export function recordedTotal(items: readonly AxisItem[]): number {
  let t = 0;
  for (const i of items) if (i.kind === "block") t += i.to - i.from;
  return t;
}

/* ── ①b：顯示用增補（①b①c 契約 §4.6） ── */

/** F 鍵：最後一段未記錄（items 依時間排好，＝segmentsOfDay 的輸出）；沒有回 null */
export function latestGap(items: readonly AxisItem[]): { from: number; to: number } | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === "gap") return { from: it.from, to: it.to };
  }
  return null;
}

const roundToMin = (ms: number): number => Math.round(ms / MIN) * MIN;

/**
 * 切開面板的預設切點：n 刀等分、取整到分、夾在 `[start+1 分, end−1 分]`、去重（嚴格遞增）。
 * 「對半」＝n=1（中點）。整塊不到 2 分 ⇒ []。
 */
export function defaultCuts(start: number, end: number, n: number): number[] {
  const lo = start + MIN;
  const hi = end - MIN;
  if (n < 1 || hi < lo) return [];
  const out: number[] = [];
  for (let k = 1; k <= n; k++) {
    const c = clamp(roundToMin(start + ((end - start) * k) / (n + 1)), lo, hi);
    if (!out.length || c > out[out.length - 1]) out.push(c);
  }
  return out;
}

/**
 * 「＋ 加切點」：在**最長的一段**中點加一刀（取整到分、夾在那一段的 `[頭+1 分, 尾−1 分]`）；
 * 最長段 < 2 分 ⇒ 原樣回（新陣列）。cuts 須已嚴格遞增、在 (start, end) 之內。
 */
export function addCut(cuts: readonly number[], start: number, end: number): number[] {
  const bounds = [start, ...cuts, end];
  let best = -1;
  let bestLen = -1;
  for (let i = 0; i + 1 < bounds.length; i++) {
    const len = bounds[i + 1] - bounds[i];
    if (len > bestLen) {
      bestLen = len;
      best = i;
    }
  }
  if (best < 0 || bestLen < 2 * MIN) return cuts.slice();
  const a = bounds[best];
  const b = bounds[best + 1];
  const c = clamp(roundToMin((a + b) / 2), a + MIN, b - MIN);
  const out = cuts.slice();
  out.splice(best, 0, c);
  return out;
}

/** 列高＝時長的壓縮映射（＝原型 v-a.js） */
export function axisRowHeight(ms: number): number {
  const min = ms / MIN;
  return Math.round(Math.min(132, Math.max(46, 30 + min * 0.62)));
}

/** 只取 block 項，轉 ISO，帶分類資訊（契約 §6.3-1） */
export function toDayBlockSegments(
  items: readonly AxisItem[],
  catById: Readonly<Record<string, TimeCategoryRow | undefined>>,
  rowsById: Readonly<Record<string, TimeBlockRow | undefined>>,
): DayBlockSegment[] {
  const out: DayBlockSegment[] = [];
  for (const i of items) {
    if (i.kind !== "block") continue;
    const cat = catById[i.span.categoryId];
    const row = rowsById[i.span.id];
    out.push({
      blockId: i.span.id,
      categoryId: i.span.categoryId,
      categoryName: cat?.name ?? "？",
      glyph: cat?.glyph ?? null,
      colorIdx: cat ? (decodeCategoryCustomHex(cat.color_idx) !== null ? Math.trunc(cat.color_idx) : colorSlot(cat.color_idx)) : 1,
      nodeId: row?.node_id ?? null,
      routeId: row?.route_id ?? null,
      from: isoOf(i.from),
      to: isoOf(i.to),
      running: i.running,
      contFromPrev: i.contFromPrev,
      contToNext: i.contToNext,
    });
  }
  return out;
}

/* ───────── ③ 甲席修正：面板開的那一塊不一定在畫面的清單裡（評審 #1） ───────── */

/** 帶 blockId 的 sheet（longRun／edit／split／tags）→ 那一塊的 id；其餘（含 null）→ null */
export function sheetBlockIdOf(sheet: { kind: string } | null): string | null {
  if (sheet === null) return null;
  const id = (sheet as { blockId?: unknown }).blockId;
  return typeof id === "string" && id !== "" ? id : null;
}

/** 在「運行中、各段時間塊」裡依 id 找一塊（先找到的先贏；找不到 null） */
export function findBlockIn(id: string, running: TimeBlockRow | null, lists: readonly (readonly TimeBlockRow[])[]): TimeBlockRow | null {
  if (running !== null && running.id === id) return running;
  for (const rows of lists) {
    for (const b of rows) if (b.id === id) return b;
  }
  return null;
}
