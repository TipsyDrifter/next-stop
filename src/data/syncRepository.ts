/**
 * syncRepository——同步的 TS 端契約層（契約席立；store／UI 只認這裡的型別）。
 *
 * 拍板依據：`docs/決策記錄.md`〈v1.1 Plan 草案拍板〉D-1.1-3（只搬主人資料）／D-1.1-5（欄位級 LWW＋HLC）
 *           ＋〈同步與備份規則重整拍板＝v1.1.3 開工〉（三條規則、密語可改）
 *           ＋《2026-09-21-v1.1.3-同步規則重整契約.md》§4（command）、§3.2（閘門鍵）。
 *
 * v1.1.3 改了什麼（契約 §4.1 對照表）：
 *   * `configure`／`applyPairingCode`／`beginNewEpoch` 退場 → `join`（單一入口）／`decodePairingCode`（只解碼填表）／
 *     `finishRestore`（讀標記檔的 choice：回到過去／接上現在）。
 *   * 新增 `changePassphrase`（兩層鑰匙：只重包雲端上的 KEY）、`restoreChoice`（還原對話框的選擇先落檔）。
 *   * `SyncStatus` 拿掉 `role`（正本／副本退場），多 `root／pending_span／restore_choice／pending_epoch_info／locked／
 *     key_sealed／last_export`；`SyncPhase` 多 `locked`（鍵違い）。
 *   * 閘門鍵 `role` → `joined`（`JOINED_GATE`）：Rust `status()` 會把舊 DB 的 `role` 一次性補成 `joined='1'`。
 *
 * v1.1.4 改了什麼（契約席 2026-09-22；《2026-09-22-v1.1.4-雲端備份與真撤銷契約.md》§4）：
 *   * `changePassphrase(current, next, rotate)`：`rotate=true`＝連資料鑰匙一起換（真撤銷；`current` 必填）；
 *     `PassphraseReport` 多 `rotated／reencrypted_snapshots／deleted_epochs`。
 *   * 雲端備份四支：`cloudSnapshotNow(kind)`／`cloudSnapshotAuto()`（今天拍過回 null）／`cloudSnapshotList()`／
 *     `cloudRestore(key, choice, label)`（成功不會回來：Rust `app.restart()`）。
 *   * `finishRotation()`：boot 看到 `status.rotation_stage` 就叫（換鑰匙續跑）。
 *   * `SyncStatus` 多 `locked_reason／skipped_missing_total／last_cloud_snapshot_at／rotation_stage`；`SyncPhase` 多 `rotating`；
 *     `PullReport` 多 `skipped_missing`。既有 invoke 名稱一個都不改。
 *
 * v1.1.6 改了什麼（WP-B；《2026-09-28-v1.1.6-重新開始契約.md》§4.1）：
 *   * `startOver(scope)`＝〈備份與還原〉危險區「重新開始」（`sync_start_over`）：`this_device`＝先拿掉同步再清這台／
 *     `all_devices`＝留底 → 清空 → 走既有還原標記（reason=reset）→ 重啟後 `finishRestore` 開空紀元。成功不會回來。
 *   * `RestoreReport.reason`（restore｜reset）：TS 用它挑 toast 與一次性事件；`EpochInfo.reason` 多一種 `reset`。
 *   * 為什麼不新增 `SyncStatus` 欄位：拍板「不新增第四種同步流程」——別台看到的仍是既有的改正待ち，
 *     只靠 `pending_epoch_info.reason === "reset"` 換字。
 *
 * 本檔三件事：
 *   ① 型別與 invoke 名稱（與 Rust `src-tauri/src/sync/{engine,commands}.rs` 的 serde 型別同名同形，snake_case）。
 *   ② `TauriSyncRepository`／`MemorySyncRepository`（`?mock=1`）——UI／store 一律經 `syncRepo`，不直接 invoke。
 *   ③ 寫入層的純函式：`nextHlc()`（HLC 字串）、`occurrenceId()`（uuid v5）、`syncSideStatements()`（一筆 op →
 *      outbox＋cells 兩句 INSERT）、`runWriteBatch()`（把「資料語句＋同步語句」包成 **一次 execute** 的
 *      `BEGIN IMMEDIATE … COMMIT`）。
 *
 * 為什麼「一次 execute」：tauri-plugin-sql 的 pool 預設 10 條連線，分開呼叫 `execute("BEGIN")`／`execute(...)`
 *   會落在不同連線上——交易根本不成立。sqlx-sqlite 允許一個 query 字串含多句、逐句執行在**同一條**連線
 *   （已讀原始碼確認：`connection/execute.rs` 的 `ExecuteIter` 逐句 `prepare_next`），且 `$N` 是**整批絕對編號**
 *   （`arguments.rs` 直接用 N 索引 values），所以本檔負責把各句的 `$1..$k` 重新編成全域號。
 *   代價（v1.1.1 契約 §2.6）：批次中途失敗時那條連線會留著未收的交易——`runWriteBatch` 失敗後執行
 *   `recoverOpenTransaction()`：連續 `ROLLBACK` 最多 10 次（pool 上限），idle 佇列是 FIFO、逐次輪到每一條，
 *   直到某次 ROLLBACK 成功（＝找到那條）為止。
 *
 * 閘門（`JOINED_GATE`）：outbox／cells 兩句都是 `INSERT … SELECT … WHERE EXISTS(...)`，SQL 層自己判斷、
 *   TS 不留狀態。**看的是 `sync_meta.joined`（＝這台加入過同步沒有），不是總開關 `enabled`**：
 *   總開關關著只該停網路，不該讓那段時間的變更永遠傳不過去。沒加入過同步的桌機＝一列都不會多寫，
 *   既有路徑除了多包一層交易之外行為不變。
 */

import type Database from "@tauri-apps/plugin-sql";
import { invoke } from "@tauri-apps/api/core";
import { getDb } from "../lib/db";
import { todayKey } from "../lib/date";
import { onIOS } from "../lib/platform";
import { SYNC_TABLE_NAMES, type SyncTable } from "./syncTables";
import { mergeCellKey, mergeObjectKey } from "../domain/syncMerge";
import type { CloudSnapshot } from "../domain/lostFound";

/* ═══════════════════════════════════════════════════════════════════════
   型別（與 Rust serde 同名同形）
   ═══════════════════════════════════════════════════════════════════════ */

/**
 * off＝從沒加入過／paused＝加入了但總開關關著／running＝運行中／
 * stopped＝停車中（憑證缺或上次失敗）／gated＝信号待ち（對方版本較新）／
 * epoch_changed＝改正待ち（另一台從備份「回到過去」開了新紀元，這台等主人確認「改用那份」）／
 * locked＝鍵違い（v1.1.3：雲端上有這台的密語打不開的東西——血統被別的密語重建；出路是重新加入）
 */
export type SyncPhase = "off" | "paused" | "running" | "stopped" | "gated" | "epoch_changed" | "locked" | "rotating";

/** v1.1.4：`locked` 是紀元號時的原因——rotated＝另一台換過鑰匙（有 `<root>/<E>/ROTATED` 旗標）／stale＝殘留或竄改 */
export type LockedReason = "rotated" | "stale";

/** v1.1.4：雲端快照的種類（鍵名最後一段） */
/**
 * v1.1.4 修正席（產品評審 S2）加 `safety`：還原前／改用另一台之前／換鑰匙之前那三份是程式自己拍的留底。
 * 全部寫成 `manual` 的話，主人還原完回來看列表會多一顆「這台・手動」卻認不出它是什麼——
 * 桌機本機備份清單早就有「保險」這個 chip，雲端只是補上同一個字。舊桶裡的 `manual` 鍵照樣解得開。
 */
export type SnapshotKind = "auto" | "manual" | "safety";

/** v1.1.4：雲端快照列表一列（從鍵名解析，不下載；契約 §4） */
export interface SnapshotEntry {
  /** 完整物件鍵 `<root>/snapshots/<UTC戳>_<device_id>_<auto|manual>.bin`（還原時原樣帶回） */
  key: string;
  /** UTC ISO */
  at: string;
  device_id: string;
  kind: SnapshotKind;
  /** 密文大小（bytes） */
  size: number;
}

/** v1.1.4：換鑰匙的續跑報告（`sync_finish_rotation`） */
export interface RotationReport {
  /** finished＝七步走完／rolled_back＝提交點之前斷掉、已回滾／none＝沒有在換 */
  outcome: "finished" | "rolled_back" | "none";
  epoch: string | null;
  reencrypted_snapshots: number;
  deleted_epochs: number;
  message: string;
  /**
   * v1.1.5（契約 §4.5；WP-A 在 Rust 加、整合席補 TS）：步驟 3.5 對 `<root>/RECOVERY` 做了什麼——
   * `rewrapped`＝這台是產碼那台、同一組碼照樣有效／`invalidated`＝已刪、要重新產生（`message` 尾巴也講）／
   * `none`＝桶裡沒有，或這一趟沒走到 3.5。UI 目前不讀它（作廢的提醒走 `message`），留給對帳與之後的畫面。
   */
  recovery: "rewrapped" | "invalidated" | "none";
}

/** 還原對話框的二選一（契約 §6；提案規則②） */
export type RestoreChoice = "past" | "present";

/** `<root>/<epoch>/EPOCH.bin` 的內容（契約 §2.2；v1 的 primary_device_id 由 Rust alias 成 opener） */
export interface EpochInfo {
  version: number;
  epoch: string;
  opener_device_id: string;
  created_at: string;
  /** first／restore／backfill／reset（v1.1.6：另一台按了「所有裝置一起重新開始」——改正待ち換 reset 版的字） */
  reason: string;
  /** 還原時的備份檔名；first／backfill 為 null */
  label: string | null;
}

export interface SyncStatus {
  enabled: boolean;
  /** credstore 為準的身分；沒鑰匙圈時給 sync_meta 的快取 */
  device_id: string;
  epoch: string | null;
  /** 鑰匙圈有資料鑰匙＝這台加入了（正本／副本退場後唯一的判準） */
  configured: boolean;
  /**
   * 這顆 DB 記得自己加入過（`sync_meta.joined='1'`）。v1.1.3 修正席（工程評審 B-1）：
   * `joined && !configured && last_error` ＝**憑證庫讀不到**（不是「沒加入」）——
   * UI 此時不准露出「加入同步」表單，露了主人一按就變成新的一台、整包資料再推一份。
   */
  joined: boolean;
  /** 桶內根前綴（沙盒對帳用） */
  root: string | null;
  phase: SyncPhase;
  busy: boolean;
  /** UTC ISO；null＝還沒成功過 */
  last_sync_at: string | null;
  last_error: string | null;
  /** outbox 待上傳筆數（兩端照實回報） */
  pending_ops: number;
  /** outbox 最早／最晚 op 的時刻（改正待ち文案：「這 N 筆是幾點到幾點之間改的」） */
  pending_span: { from: string; to: string } | null;
  schema: number;
  remote_schema: number | null;
  /** 還原剛完成、尚未收尾（標記檔在且這台有鑰匙圈）；boot 看到就 `finishRestore()` */
  restore_pending: boolean;
  /** 標記檔裡主人選的還原方式；restore_pending 為 true 時非 null */
  restore_choice: RestoreChoice | null;
  /** 偵測到的新紀元號；非 null ⇒ phase='epoch_changed' */
  pending_epoch: string | null;
  /** 那個紀元的 EPOCH.bin（誰開的、何時、哪份備份）——文案用 */
  pending_epoch_info: EpochInfo | null;
  /** 'salt'（桶裡的 SALT 與這台不同）或紀元號（更大的紀元、拆不開）；非 null ⇒ phase='locked' */
  locked: string | null;
  /** 桶裡有沒有 KEY（改密語頁提示用）；null＝還沒查過 */
  key_sealed: boolean | null;
  /** 上一次「改用那份」另存了幾筆未送出的修改、存在哪、什麼時候（同步頁常駐一行） */
  last_orphans: { count: number; path: string; at: string } | null;
  /** 手機「改用另一台的」之前匯出的全量 JSON（桌機是拍 manual 備份，這欄為 null） */
  last_export: { path: string; at: string } | null;
  /** v1.1.4：`locked` 是紀元號時的原因；`locked` 為 null 或 'salt' 時為 null */
  locked_reason: LockedReason | null;
  /** v1.1.4：累計「必填欄不齊而跳過的新列」；>0 才顯示一行 */
  skipped_missing_total: number;
  /** v1.1.4：上一次雲端快照上傳成功的時刻（UTC ISO）；null＝還沒拍過 */
  last_cloud_snapshot_at: string | null;
  /** v1.1.4：換鑰匙進行到哪一步（prepared｜locked｜committed｜switched｜reencrypted｜swept）；非 null ⇒ phase='rotating' */
  rotation_stage: string | null;
  /** v1.1.5（契約 §2.3）：連續失敗趟數（Rust `record_error` +1、成功歸零）；`≥ SYNC_STOPPED_ALERT_STREAK` 才把停車中當告警 */
  fail_streak: number;
  /** v1.1.5（契約 §4.7）：桶裡有沒有 `<root>/RECOVERY`；null＝還沒對過（設定頁顯示「復原碼：未設定／已設定」） */
  recovery_set: boolean | null;
  /** v1.1.5（契約 §4.6）：用復原碼加入的、還沒設新密語 ⇒ 橫幅 `needs_passphrase`；改密語成功即清 */
  needs_passphrase: boolean;
  /** v1.1.5（契約 §3.4）：通知權限問過了沒（加入成功後問一次；`markNotifAsked()` 寫入） */
  notif_asked: boolean;
  /**
   * 主線③（契約 §3.3）：`sync_meta.merge_notices`（新在前、≤20）；空陣列＝沒有東西、同步頁整區不出現。
   * 舊版 Rust 沒有這一欄（混用期）——讀的人一律寫 `status?.notices ?? []`。
   */
  notices: MergeNotice[];
  /** 是否為官方雲端帳號模式（`credstore.endpoint === "official://cloud-sync"`） */
  official_cloud?: boolean;
  /** 官方雲端帳號單一增量游標（`sync_meta.cloud_last_seq`） */
  cloud_last_seq?: number;
}

/**
 * 主線③（契約 §3.1／§3.3）：同步時「兩台撞到」的一筆通知——不是資料：不進 outbox、不同步、各台自己記。
 *   revived＝這台刪過、另一台改過 ⇒ 回來了；kept＝另一台刪過、這台改過 ⇒ 留著；
 *   overwritten＝同一格兩台都改、後改的贏（`winner` 說留下誰的）。
 */
export type MergeKind = "revived" | "kept" | "overwritten";
export interface MergeNotice {
  kind: MergeKind;
  tbl: string;
  row_id: string;
  /** overwritten 才有；revived／kept 為 null */
  col: string | null;
  /** 本機原本的值／對方帶來的值（字串超過 120 字 Rust 已截斷補「…」） */
  mine: unknown;
  theirs: unknown;
  winner: "mine" | "theirs";
  their_device: string;
  /** 本機那一格是這台寫的嗎；false＝第三台（句子不得指認「這台」，§4.9） */
  by_me: boolean;
  hlc: string;
  /** UTC ISO；清單排序鍵、toast 去重鍵 */
  at: string;
}

/**
 * 磨光② A4：overwritten 那一格**現在**的樣子（`currentCells` 回的）。
 *   gone＝那一列不見了或 `deleted_at` 有值（value 不給）；否則 value＝那一欄現在的值（SQLite 回什麼就是什麼）。
 */
export interface MergeCellNow {
  gone: boolean;
  value?: unknown;
}

/** mock 用的哨兵 row_id：seedState 第 1 筆的 nodes 列；resolveMergeLabel 遇到它改拿今日頁第一張 ticket（§0-1 第 15 條） */
export const MOCK_FIRST_TICKET = "mock:first-ticket";
/** mock 用的哨兵筆記 row_id：notes.mount 的 syncRowLabel 遇到它改拿第一則筆記，方便 `?mock=1` 預覽點擊直達 */
export const MOCK_FIRST_NOTE = "mock:first-note";

/** 唯讀查一列荷札掛載（供 `notes.mount` 的 `syncRowLabel` 將 `taggings` 轉譯為人話，含已軟刪列） */
export interface SyncTaggingRef {
  entity_type: string;
  entity_id: string;
  tag_id: string;
  deleted_at: string | null;
}

/** v1.1.5：`sync_recovery_generate` 的回傳——**碼只在這裡出現一次**（不存本機、不進 log、不進 zustand devtools） */
export interface RecoveryReport {
  /** 顯示形：`XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XX`（27 字＋連字號、全大寫） */
  code_display: string;
}

/** 兩邊都有資料時主人的選擇（契約 §4.2；按鈕字＝「兩邊都保留」／「改用另一台的」） */
export type JoinMode = "merge" | "adopt_remote";

export type JoinOutcome = "first" | "pulled" | "needs_choice" | "merged" | "adopted" | "reconnected";

/** `sync_join` 的參數（契約 §4.2） */
export interface JoinInput {
  endpoint: string;
  bucket: string;
  access_key_id: string;
  secret_access_key: string;
  /** 第一台＝設定它；其餘＝用它拆 KEY */
  passphrase: string;
  /** 省略＝"v1"；沙盒用 "v1-sb-<run>"（DEV 版表單才露出） */
  root?: string;
  /** 兩邊都有料且第一次呼叫沒帶 ⇒ 回 needs_choice；UI 問完再帶回來 */
  mode?: JoinMode;
  /**
   * v1.1.5（契約 §4.6）：「忘記密語？用復原碼」——與 `passphrase` **二選一**（帶碼時 `passphrase` 傳空字串）。
   * 任何寫法都行（連字號／空白／大小寫 Rust 會正規化）；校驗碼在 Rust 端、打網路之前就擋。
   */
  recovery_code?: string;
}

export interface JoinReport {
  outcome: JoinOutcome;
  /** 本機活節點數（needs_choice 文案） */
  local_alive: number;
  /** 雲端目前紀元（first＝新開的那個） */
  remote_epoch: string | null;
  /** 目前紀元底下的裝置目錄數（needs_choice 文案） */
  remote_devices: number;
  /** first／merged：進 outbox 的 op 數（呼叫端接著 push） */
  snapshot_ops: number;
  /** pulled／merged／adopted：join 內部已拉下來套用的報告（呼叫端據此 refreshAfterPull） */
  pull: PullReport | null;
  /** adopted 且手機：全量 JSON 落點；桌機＝null */
  export_path: string | null;
  message: string;
}

/** `sync_change_passphrase`（契約 §4.4；v1.1.4 加三欄） */
export interface PassphraseReport {
  /** 之前桶裡沒有 KEY（舊血統升級後第一次）⇒ 這次是「封存」不是「更改」 */
  sealed_first_time: boolean;
  /** v1.1.4：這次有沒有連資料鑰匙一起換 */
  rotated: boolean;
  /** v1.1.4：重加密了幾顆雲端快照（沒輪替＝0） */
  reencrypted_snapshots: number;
  /** v1.1.4：刪掉幾個舊紀元目錄（沒輪替＝0） */
  deleted_epochs: number;
  message: string;
}

/** `sync_finish_restore`（契約 §4.5）：renewed＝回到過去開了新紀元（接著 push）／resumed＝接上現在只清了游標／not_joined＝零動作 */
export interface RestoreReport {
  outcome: "renewed" | "resumed" | "not_joined";
  epoch: string | null;
  snapshot_ops: number;
  message: string;
  /**
   * v1.1.6（契約 §3.4）：這次收尾的是哪一種標記——`restore`＝一般還原／`reset`＝「所有裝置一起重新開始」。
   * 三種 outcome 都帶；TS 據此挑事件（`reset_done` vs `restore_done`）。舊標記檔（v1.1.3–v1.1.5）讀成 restore。
   */
  reason: "restore" | "reset";
}

/**
 * v1.1.6（契約 §2.1）：危險區「重新開始」的兩個選項。
 *   this_device＝只清這台（已加入就先拿掉同步身分與憑證，其他裝置與雲端不動）；
 *   all_devices＝所有裝置一起（雲端換上空的一份，別台下次同步走既有的改正待ち）。
 */
export type StartOverScope = "this_device" | "all_devices";

/** `sync_decode_pairing_code`（契約 §4.6）：只用來填表，不存、不 log */
export interface PairingFields {
  endpoint: string;
  bucket: string;
  access_key_id: string;
  secret_access_key: string;
  root: string;
  epoch: string | null;
}

export interface PushReport {
  pushed_ops: number;
  object_key: string | null;
  /** 另一趟 push／pull 正在飛、這趟什麼都沒做（UI 說「另一趟進行中」，不是「沒東西」） */
  busy: boolean;
}

export interface PullReport {
  objects: number;
  applied_ops: number;
  skipped_ops: number;
  gated: boolean;
  /** 有被改到的表：nodes／work_logs／occurrences／settings（UI 據此決定重載什麼） */
  changed_tables: string[];
  /** 另一趟正在飛、這趟什麼都沒做 */
  busy: boolean;
  /** 這趟記了幾筆 conflict 事件（乘務記錄） */
  conflicts: number;
  /** 這趟收到的最大 hlc（餵 `seedHlc`；null＝沒收到東西） */
  max_hlc: string | null;
  /** v1.1.4：這趟「必填欄不齊而跳過的新列」（已含在 skipped_ops 裡） */
  skipped_missing: number;
  /** 主線③：這趟落進 sync_meta 的通知（重播裝置的已濾掉）。TS 端不靠它出 toast（看 status.notices；syncStore maybeToastMerges） */
  notices: MergeNotice[];
}

/** `sync_adopt_epoch`（改正待ち→「改用那份」）：未推的 op 匯出到 `orphans_path`（0 筆＝null） */
export interface AdoptReport {
  orphan_ops: number;
  orphans_path: string | null;
  epoch: string;
  /** 手機換掉整顆庫之前匯出的全量 JSON（桌機是 TS 先拍 manual 備份，這欄為 null）——產品評審 S2 */
  export_path: string | null;
}

/** `sync_read_wizard_env`：精靈寫的四欄（只用來填表，不存、不 log） */
export interface WizardEnv {
  endpoint: string;
  bucket: string;
  access_key_id: string;
  secret_access_key: string;
}

/* ── 官方雲端帳號同步橋接型別（與 Rust `cloud_bridge.rs` 同名同形） ── */

export type CloudActivateMode = "seed_or_merge" | "adopt_remote";

export interface CloudInspectReport {
  local_alive: number;
  pending_ops: number;
  had_legacy_r2: boolean;
  current_epoch: string | null;
  cloud_last_seq: number;
}

export interface CloudActivateReport {
  epoch: string;
  device_id: string;
  local_alive: number;
  snapshot_ops: number;
  cloud_last_seq: number;
  export_path: string | null;
}

export interface CloudPreparedItem {
  client_key: string;
  hlc_from: string;
  hlc_to: string;
  schema_version: number;
  ciphertext_b64: string;
}

export interface CloudPreparedPush {
  epoch: string;
  items: CloudPreparedItem[];
  max_seq: number;
  total_ops: number;
  has_more: boolean;
}

export interface CloudPullItemInput {
  server_seq: number;
  epoch: string;
  device_id: string;
  client_key: string;
  hlc_from: string;
  hlc_to: string;
  schema_version: number;
  ciphertext_b64: string;
}

export interface CloudSealedSnapshot {
  key: string;
  at: string;
  device_id: string;
  kind: SnapshotKind;
  size: number;
  ciphertext_b64: string;
}

export interface OfficialSnapshotBridge {
  isActive(): boolean;
  snapshotNow(kind: SnapshotKind): Promise<SnapshotEntry>;
  snapshotAuto(): Promise<SnapshotEntry | null>;
  snapshotList(): Promise<SnapshotEntry[]>;
  snapshotRead(key: string): Promise<CloudSnapshot>;
  snapshotRestore(key: string, choice: RestoreChoice, label?: string): Promise<never>;
}

let officialSnapshotBridge: OfficialSnapshotBridge | null = null;

/** 由 `cloudAccountStore` 註冊官方雲端快照橋接，讓 `BackupTab`／`MobileSync`／`lostFoundRepo` 無縫讀寫 `/v1/blobs/snapshot/<key>` 且不觸犯分層引用 */
export function registerOfficialSnapshotBridge(bridge: OfficialSnapshotBridge | null): void {
  officialSnapshotBridge = bridge;
}

/** invoke 名稱（Rust `#[tauri::command]` 函式名）——store／UI 不得手抄字串（契約 §4.1） */
export const SYNC_COMMANDS = {
  status: "sync_status",
  join: "sync_join",
  rejoin: "sync_rejoin",
  changePassphrase: "sync_change_passphrase",
  restoreChoice: "sync_restore_choice",
  finishRestore: "sync_finish_restore",
  setEnabled: "sync_set_enabled",
  push: "sync_push",
  pull: "sync_pull",
  resetLocal: "sync_reset_local",
  makePairingCode: "sync_make_pairing_code",
  decodePairingCode: "sync_decode_pairing_code",
  adoptEpoch: "sync_adopt_epoch",
  readWizardEnv: "sync_read_wizard_env",
  // v1.1.4（契約 §4）
  cloudSnapshotNow: "sync_cloud_snapshot_now",
  cloudSnapshotAuto: "sync_cloud_snapshot_auto",
  cloudSnapshotList: "sync_cloud_snapshot_list",
  cloudSnapshotRead: "sync_cloud_snapshot_read",
  cloudRestore: "sync_cloud_restore",
  finishRotation: "sync_finish_rotation",
  // v1.1.5（契約 §5）
  recoveryGenerate: "sync_recovery_generate",
  recoveryClear: "sync_recovery_clear",
  // v1.1.6（契約 §3.1）
  startOver: "sync_start_over",
  // 主線③（契約 §3.2）
  ackMerges: "sync_ack_merges",
  // 官方雲端帳號同步橋接
  cloudInspectLocal: "sync_cloud_inspect_local",
  cloudActivate: "sync_cloud_activate",
  cloudPreparePush: "sync_cloud_prepare_push",
  cloudAckPush: "sync_cloud_ack_push",
  cloudApplyPull: "sync_cloud_apply_pull",
  cloudRecordError: "sync_cloud_record_error",
  cloudSealSnapshot: "sync_cloud_seal_snapshot",
  cloudMarkSnapshot: "sync_cloud_mark_snapshot",
  cloudOpenSnapshot: "sync_cloud_open_snapshot",
  cloudRestoreSnapshot: "sync_cloud_restore_snapshot",
} as const;

export interface SyncRepository {
  status(): Promise<SyncStatus>;
  /** 單一入口「加入同步」：回 needs_choice 時本機零改變，帶 mode 再叫一次 */
  join(input: JoinInput): Promise<JoinReport>;
  /**
   * v1.1.4 修正席（產品評審 B1）：**用新密語重新加入**——四欄沿用鑰匙圈現成那組，只帶密語。
   * 走的就是 `sync_join`（別台換過鑰匙之後，這條會落到「解 KEY 得新鑰匙 → 找到新紀元 → 兩邊有料」），
   * 所以一樣可能回 `needs_choice`，一樣要帶 `mode` 再叫一次。
   */
  rejoin(passphrase: string, mode?: JoinMode): Promise<JoinReport>;
  /** 改密語：只重包雲端上的 KEY，資料不重傳。v1.1.4：`rotate=true`＝連資料鑰匙一起換（七步輪替；`current` 必填） */
  changePassphrase(current: string, next: string, rotate?: boolean): Promise<PassphraseReport>;
  /** 還原對話框的選擇先落檔；null＝清掉。未加入 ⇒ 拒絕（人話） */
  restoreChoice(choice: RestoreChoice | null, label?: string): Promise<void>;
  /** 重啟後的還原收尾（past＝開新紀元，不 push；呼叫端接著 push） */
  finishRestore(): Promise<RestoreReport>;
  setEnabled(enabled: boolean): Promise<SyncStatus>;
  push(): Promise<PushReport>;
  pull(): Promise<PullReport>;
  /** 重設＝清鑰匙圈（含身分）、同步表；資料與雲端不動 */
  resetLocal(): Promise<SyncStatus>;
  /** 任何已加入裝置都能產（v2：憑證＋root＋epoch，不含鹽與身分） */
  makePairingCode(): Promise<string>;
  /** 解配對碼回四欄（無副作用） */
  decodePairingCode(code: string): Promise<PairingFields>;
  /** 改正待ち→「改用那份」（不 pull；呼叫端接著 pull） */
  adoptEpoch(): Promise<AdoptReport>;
  /** 桌機：讀精靈的 r2.env 填表 */
  readWizardEnv(): Promise<WizardEnv>;
  /* ── v1.1.4 雲端備份（契約 §4） ── */
  /** 立即拍一份快照上雲（省略＝manual）；上傳成功後 Rust 順手做階梯清理 */
  cloudSnapshotNow(kind?: SnapshotKind): Promise<SnapshotEntry>;
  /** 每日一份：今天拍過（或 phase 非 running）回 null；`runCycle` 成功後叫 */
  cloudSnapshotAuto(): Promise<SnapshotEntry | null>;
  /** 列出 `<root>/snapshots/`（新到舊；只 list 不下載） */
  cloudSnapshotList(): Promise<SnapshotEntry[]>;
  /** 失物招領 §3.1：讀一份快照的內容（下載、拆封、驗證；不碰資料庫、不留底、不重啟）。比 App 新 ⇒ reject「請先更新」 */
  cloudSnapshotRead(key: string): Promise<CloudSnapshot>;
  /** 從雲端快照還原：留底 → 匯入 → 寫還原標記 → 重啟。成功不會回來；只會 reject 或永遠 pending */
  cloudRestore(key: string, choice: RestoreChoice, label?: string): Promise<never>;
  /** 換鑰匙續跑（boot 看到 `status.rotation_stage` 就叫） */
  finishRotation(): Promise<RotationReport>;
  /* ── v1.1.5 復原碼＋通知（契約 §5） ── */
  /** 產生（或重新產生＝舊碼作廢）復原碼；**碼只回這一次** */
  recoveryGenerate(): Promise<RecoveryReport>;
  /** 作廢復原碼（桶裡沒有也算成功） */
  recoveryClear(): Promise<void>;
  /** 通知權限「問過了」落 `sync_meta.notif_asked='1'`（TS 端直接寫 sync_meta，不經 command） */
  markNotifAsked(): Promise<void>;
  /* ── v1.1.6 重新開始（契約 §4.1） ── */
  /**
   * 危險區「重新開始」：Rust 先留底（雲端 Safety 快照／手機未加入＝匯出 JSON）再清；成功 `app.restart()` **不會回來**。
   * 桌機的本機 manual 備份由 store 在呼叫前拍（這支不拍）。Err＝這台一個字都沒動（Rust 人話已含那句）。
   */
  startOver(scope: StartOverScope): Promise<never>;
  /* ── 主線③ 同步頁「最近兩台撞到的」（契約 §3.3） ── */
  /** 「知道了」：清掉 `sync_meta.merge_notices`、回最新 status（整張清光，D-主-19） */
  ackMerges(): Promise<SyncStatus>;
  /**
   * 主線④ #81：這幾樣東西（表＋列）裡，**現在**已經不在的那些（列不見了、或 `deleted_at` 有值）。
   * 給「刪了又回來／留著」的 toast 在整理之後說實話用。回 `mergeObjectKey` 的集合；
   * 不認得的表、丟錯 ⇒ 不放進集合（當作不知道＝照舊句）。**永不 throw**。
   */
  goneObjects(objs: readonly { tbl: string; row_id: string }[]): Promise<Set<string>>;
  /**
   * 磨光② A4：這幾格（表＋列＋欄）**現在**的樣子——給「兩邊都改了」的清單列與 toast 在整理之後說實話用
   * （整理在同一趟又把留下的值改掉、或把那一列刪掉）。回 `mergeCellKey` → `MergeCellNow` 的 Map；
   * 不認得的表、settings、欄名不合格、丟錯 ⇒ 不放進 Map（當作不知道＝照舊句）。**永不 throw**。
   */
  currentCells(objs: readonly { tbl: string; row_id: string; col: string | null }[]): Promise<Map<string, MergeCellNow>>;
  /**
   * 第九本 2B（B4）：唯讀列出本機尚未送出的修改佇列（`sync_outbox`，依 `seq DESC` 新到舊排序，預設上限 300）。
   * 缺表或讀取失敗回空陣列，**永不 throw**。
   */
  listOutbox(limit?: number): Promise<OutboxRow[]>;
  /** 第九本 2B（B4）：唯讀查一筆荷札掛載（含已軟刪列），查不到或讀取失敗回 null，**永不 throw**。 */
  getTaggingRow(id: string): Promise<SyncTaggingRef | null>;
  /* ── 官方雲端帳號同步橋接 ── */
  cloudInspectLocal(): Promise<CloudInspectReport>;
  cloudActivate(
    epoch: string,
    deviceId: string,
    dataKeyB64: string,
    mode: CloudActivateMode,
  ): Promise<CloudActivateReport>;
  cloudPreparePush(maxBatches?: number): Promise<CloudPreparedPush>;
  cloudAckPush(maxSeq: number, syncedAt?: string): Promise<void>;
  cloudApplyPull(items: CloudPullItemInput[], latestSeq: number, syncedAt?: string): Promise<PullReport>;
  cloudRecordError(message: string): Promise<void>;
  cloudSealSnapshot(kind?: SnapshotKind, autoOnly?: boolean): Promise<CloudSealedSnapshot | null>;
  cloudMarkSnapshot(atIso: string): Promise<void>;
  cloudOpenSnapshot(key: string, ciphertextB64: string): Promise<CloudSnapshot>;
  cloudRestoreSnapshot(key: string, ciphertextB64: string, choice: RestoreChoice, label?: string): Promise<never>;
}

/* ═══════════════════════════════════════════════════════════════════════
   實作一：真機（每支一次 invoke；參數名＝Rust 端同名參數）
   ═══════════════════════════════════════════════════════════════════════ */

export class TauriSyncRepository implements SyncRepository {
  status(): Promise<SyncStatus> {
    return invoke<SyncStatus>(SYNC_COMMANDS.status, {});
  }
  async join(input: JoinInput): Promise<JoinReport> {
    const report = await invoke<JoinReport>(SYNC_COMMANDS.join, { input });
    // join 內部若拉了東西（pulled／merged／adopted），遠端 hlc 已戳進 cells——同 `pull()` 的理由，這裡也要餵種子
    if (report.pull) seedHlc(report.pull.max_hlc);
    return report;
  }
  async rejoin(passphrase: string, mode?: JoinMode): Promise<JoinReport> {
    const report = await invoke<JoinReport>(SYNC_COMMANDS.rejoin, { passphrase, mode: mode ?? null });
    if (report.pull) seedHlc(report.pull.max_hlc);
    return report;
  }
  changePassphrase(current: string, next: string, rotate = false): Promise<PassphraseReport> {
    return invoke<PassphraseReport>(SYNC_COMMANDS.changePassphrase, { current, next, rotate });
  }
  restoreChoice(choice: RestoreChoice | null, label?: string): Promise<void> {
    return invoke<void>(SYNC_COMMANDS.restoreChoice, { choice, label: label ?? null });
  }
  finishRestore(): Promise<RestoreReport> {
    return invoke<RestoreReport>(SYNC_COMMANDS.finishRestore, {});
  }
  setEnabled(enabled: boolean): Promise<SyncStatus> {
    return invoke<SyncStatus>(SYNC_COMMANDS.setEnabled, { enabled });
  }
  push(): Promise<PushReport> {
    return invoke<PushReport>(SYNC_COMMANDS.push, {});
  }
  async pull(): Promise<PullReport> {
    const report = await invoke<PullReport>(SYNC_COMMANDS.pull, {});
    // v1.1.2 契約 §5：拉回來的 hlc 已戳進 sync_cells，但 TS 這邊的記憶體計數看不到它——
    // 不餵種子的話，下一次本機寫入會產出比遠端還小的 hlc，LWW 用「嚴格大於」判勝 ⇒ 剛改的東西
    // 被對方的舊值壓過去。餵在 repository 層（而不是各個呼叫端）：只要走 pull 就一定餵到。
    seedHlc(report.max_hlc);
    return report;
  }
  resetLocal(): Promise<SyncStatus> {
    return invoke<SyncStatus>(SYNC_COMMANDS.resetLocal, {});
  }
  makePairingCode(): Promise<string> {
    return invoke<string>(SYNC_COMMANDS.makePairingCode, {});
  }
  decodePairingCode(code: string): Promise<PairingFields> {
    return invoke<PairingFields>(SYNC_COMMANDS.decodePairingCode, { code });
  }
  adoptEpoch(): Promise<AdoptReport> {
    return invoke<AdoptReport>(SYNC_COMMANDS.adoptEpoch, {});
  }
  readWizardEnv(): Promise<WizardEnv> {
    return invoke<WizardEnv>(SYNC_COMMANDS.readWizardEnv, {});
  }
  /* ── v1.1.4 ── */
  async cloudSnapshotNow(kind: SnapshotKind = "manual"): Promise<SnapshotEntry> {
    if (officialSnapshotBridge?.isActive()) return officialSnapshotBridge.snapshotNow(kind);
    const st = await this.status().catch(() => null);
    if (!st?.official_cloud) throw new Error("請先登入私鐵手帳雲端帳號，再建立雲端備份。");
    throw new Error("雲端帳號登入狀態已過期，請到「同步」重新登入後再備份。");
  }
  async cloudSnapshotAuto(): Promise<SnapshotEntry | null> {
    if (officialSnapshotBridge?.isActive()) return officialSnapshotBridge.snapshotAuto();
    return null;
  }
  async cloudSnapshotList(): Promise<SnapshotEntry[]> {
    if (officialSnapshotBridge?.isActive()) return officialSnapshotBridge.snapshotList();
    const st = await this.status().catch(() => null);
    if (!st?.official_cloud) return [];
    throw new Error("雲端帳號登入狀態已過期，請到「同步」重新登入後再讀取雲端備份。");
  }
  async cloudSnapshotRead(key: string): Promise<CloudSnapshot> {
    if (officialSnapshotBridge?.isActive()) return officialSnapshotBridge.snapshotRead(key);
    throw new Error("請先登入私鐵手帳雲端帳號後再讀取這份雲端備份。");
  }
  /** 桌機／Android 不會回來；iOS 走主 WebView 軟重載後回 Ok，保持 pending 等頁面刷新 */
  async cloudRestore(key: string, choice: RestoreChoice, label?: string): Promise<never> {
    if (officialSnapshotBridge?.isActive()) {
      return officialSnapshotBridge.snapshotRestore(key, choice, label);
    }
    throw new Error("請先登入私鐵手帳雲端帳號後再執行雲端還原。");
  }
  finishRotation(): Promise<RotationReport> {
    return invoke<RotationReport>(SYNC_COMMANDS.finishRotation, {});
  }
  /* ── v1.1.5 ── */
  recoveryGenerate(): Promise<RecoveryReport> {
    return invoke<RecoveryReport>(SYNC_COMMANDS.recoveryGenerate, {});
  }
  recoveryClear(): Promise<void> {
    return invoke<void>(SYNC_COMMANDS.recoveryClear, {});
  }
  async markNotifAsked(): Promise<void> {
    // 不另開 command：`sync_meta` 的讀寫 TS 端本來就有（`writeSyncMeta`），Rust `status()` 只讀它回 `notif_asked`。
    // `sync_reset_local` 清整張 sync_meta 時它跟著消失＝重新加入後再問一次（對：那是「新的一台」）。
    await writeSyncMeta(await getDb(), "notif_asked", "1");
  }
  /* ── v1.1.6 ── */
  /** 桌機／Android 不會回來；iOS 走主 WebView 軟重載後回 Ok，保持 pending 等頁面刷新 */
  async startOver(scope: StartOverScope): Promise<never> {
    await invoke<void>(SYNC_COMMANDS.startOver, { scope });
    if (onIOS()) return new Promise<never>(() => undefined);
    throw new Error("重新開始的指令回來了但 App 沒有重新啟動，請手動重開私鐵手帳確認資料。");
  }
  /* ── 主線③ ── */
  ackMerges(): Promise<SyncStatus> {
    return invoke<SyncStatus>(SYNC_COMMANDS.ackMerges, {});
  }
  /* ── 主線④ ── */
  async goneObjects(objs: readonly { tbl: string; row_id: string }[]): Promise<Set<string>> {
    const out = new Set<string>();
    // 刪改相撞的意思就是 `deleted_at` 被救回來（引擎層的通用語義）——會出 revived／kept 的同步表都有 id 與 deleted_at。
    // 表名只收同步登記表上的（settings 是鍵值表、沒有刪除，排除）；拼進 SQL 前再驗一次只有小寫與底線
    const known = new Set(SYNC_TABLE_NAMES.filter((t) => t !== "settings"));
    let db: Database;
    try {
      db = await getDb();
    } catch {
      return out;
    }
    for (const o of objs) {
      if (!known.has(o.tbl) || !/^[a-z_]+$/.test(o.tbl)) continue;
      try {
        const rows = await db.select<{ deleted_at: string | null }[]>(`SELECT deleted_at FROM "${o.tbl}" WHERE id = $1`, [o.row_id]);
        if (rows.length === 0 || rows[0].deleted_at) out.add(mergeObjectKey(o));
      } catch {
        /* 不知道就不說 */
      }
    }
    return out;
  }
  /* ── 磨光② ── */
  async currentCells(objs: readonly { tbl: string; row_id: string; col: string | null }[]): Promise<Map<string, MergeCellNow>> {
    const out = new Map<string, MergeCellNow>();
    // 同 goneObjects：表名只收同步登記表上的（settings 是鍵值表、沒有 id／deleted_at，排除）；
    // 表名與欄名都要拼進 SQL，拼之前各驗一次只有小寫與底線（欄名來自 Rust 通知，不是使用者輸入，但不賭）
    const known = new Set(SYNC_TABLE_NAMES.filter((t) => t !== "settings"));
    let db: Database;
    try {
      db = await getDb();
    } catch {
      return out;
    }
    for (const o of objs) {
      const col = o.col ?? "";
      if (!known.has(o.tbl) || !/^[a-z_]+$/.test(o.tbl) || !/^[a-z_]+$/.test(col)) continue;
      try {
        const rows = await db.select<{ v: unknown; deleted_at: string | null }[]>(
          `SELECT "${col}" AS v, deleted_at FROM "${o.tbl}" WHERE id = $1`,
          [o.row_id],
        );
        if (rows.length === 0 || rows[0].deleted_at) out.set(mergeCellKey(o), { gone: true });
        else out.set(mergeCellKey(o), { gone: false, value: rows[0].v });
      } catch {
        /* 不知道就不說（欄不存在之類） */
      }
    }
    return out;
  }
  /* ── 第九本 2B：待送出修改檢視器 ── */
  async listOutbox(limit = 300): Promise<OutboxRow[]> {
    const cap = Math.max(1, Math.min(2000, Math.floor(limit) || 300));
    try {
      const db = await getDb();
      if (!(await ensureSyncTables(db))) return [];
      return await db.select<OutboxRow[]>(
        `SELECT seq, hlc, tbl, row_id, op, payload, created_at FROM sync_outbox ORDER BY seq DESC LIMIT $1`,
        [cap],
      );
    } catch {
      return [];
    }
  }
  async getTaggingRow(id: string): Promise<SyncTaggingRef | null> {
    try {
      const db = await getDb();
      const rows = await db.select<SyncTaggingRef[]>(
        `SELECT entity_type, entity_id, tag_id, deleted_at FROM taggings WHERE id = $1`,
        [id],
      );
      return rows[0] ?? null;
    } catch {
      return null;
    }
  }
  /* ── 官方雲端帳號同步橋接 ── */
  cloudInspectLocal(): Promise<CloudInspectReport> {
    return invoke<CloudInspectReport>(SYNC_COMMANDS.cloudInspectLocal, {});
  }
  cloudActivate(
    epoch: string,
    deviceId: string,
    dataKeyB64: string,
    mode: CloudActivateMode,
  ): Promise<CloudActivateReport> {
    return invoke<CloudActivateReport>(SYNC_COMMANDS.cloudActivate, {
      epoch,
      device_id: deviceId,
      data_key_b64: dataKeyB64,
      mode,
    });
  }
  cloudPreparePush(maxBatches = 25): Promise<CloudPreparedPush> {
    return invoke<CloudPreparedPush>(SYNC_COMMANDS.cloudPreparePush, { max_batches: maxBatches });
  }
  cloudAckPush(maxSeq: number, syncedAt?: string): Promise<void> {
    return invoke<void>(SYNC_COMMANDS.cloudAckPush, {
      max_seq: maxSeq,
      synced_at: syncedAt ?? null,
    });
  }
  async cloudApplyPull(items: CloudPullItemInput[], latestSeq: number, syncedAt?: string): Promise<PullReport> {
    const report = await invoke<PullReport>(SYNC_COMMANDS.cloudApplyPull, {
      items,
      latest_seq: latestSeq,
      synced_at: syncedAt ?? null,
    });
    seedHlc(report.max_hlc);
    return report;
  }
  cloudRecordError(message: string): Promise<void> {
    return invoke<void>(SYNC_COMMANDS.cloudRecordError, { message });
  }
  cloudSealSnapshot(kind: SnapshotKind = "manual", autoOnly = false): Promise<CloudSealedSnapshot | null> {
    return invoke<CloudSealedSnapshot | null>(SYNC_COMMANDS.cloudSealSnapshot, {
      kind,
      auto_only: autoOnly,
    });
  }
  cloudMarkSnapshot(atIso: string): Promise<void> {
    return invoke<void>(SYNC_COMMANDS.cloudMarkSnapshot, { at: atIso });
  }
  cloudOpenSnapshot(key: string, ciphertextB64: string): Promise<CloudSnapshot> {
    return invoke<CloudSnapshot>(SYNC_COMMANDS.cloudOpenSnapshot, {
      key,
      ciphertext_b64: ciphertextB64,
    });
  }
  async cloudRestoreSnapshot(
    key: string,
    ciphertextB64: string,
    choice: RestoreChoice,
    label?: string,
  ): Promise<never> {
    await invoke<void>(SYNC_COMMANDS.cloudRestoreSnapshot, {
      key,
      ciphertext_b64: ciphertextB64,
      choice,
      label: label ?? null,
    });
    if (onIOS()) return new Promise<never>(() => undefined);
    throw new Error("還原指令回來了但 App 沒有重新啟動，請手動重開私鐵手帳確認資料。");
  }
}

/* ═══════════════════════════════════════════════════════════════════════
   實作二：記憶體（`?mock=1`；WP-C 靠這個跑 UI 與截圖——狀態機在記憶體裡走一遍，不碰網路）
   ═══════════════════════════════════════════════════════════════════════ */

const MOCK_DEVICE_ID = "3f9c2b1e-0000-4000-8000-000000000000";

/**
 * `?mock=1&sync=joined|gated|stopped|paused|epoch_changed|locked|needs_choice|restore_past|restore_present`
 * ——示範狀態端點，只給評審／截圖用。
 * 不帶參數＝未加入（`off`），也就是主人第一次打開「同步」分頁看到的樣子。
 *   joined          → 已加入（運行中，有待上傳筆數）
 *   gated           → 信号待ち（對方版本較新）
 *   stopped         → 停車中＋一句人話的錯誤
 *   paused          → 已加入、總開關關著（待上傳筆數會繼續長，那是正確回饋）
 *   epoch_changed   → 改正待ち：另一台「回到過去」開了新紀元，等主人按「改用那份」
 *   locked          → 鍵違い：雲端血統被別的密語重建
 *   needs_choice    → 未加入，但按「加入同步」會回「兩邊都有資料」讓頁面問一次
 *   restore_past    → 剛從備份還原（選「回到過去」）重啟：boot 會叫 `finishRestore()` ⇒ renewed ⇒ 重新上傳
 *   restore_present → 剛從備份還原（選「接上現在」）重啟：boot 會叫 `finishRestore()` ⇒ resumed ⇒ 只清游標
 *   locked_rotated  → v1.1.4：鍵違い、但原因是「另一台換過鑰匙」（文案改「用新密語重新加入」）
 *   rotating        → v1.1.4：這台換鑰匙到一半重啟（stage=switched）：boot 會叫 `finishRotation()` ⇒ finished
 *   skipped_missing → v1.1.4：運行中、累計 3 筆欄位不齊的列被略過（同步頁多一行）
 *   stopped_streak  → v1.1.5：停車中且 `fail_streak=3`＝剛踩到告警門檻（橫幅「停車中」＋一則通知）；`stopped` 仍是 streak 1、不告警
 *   needs_passphrase→ v1.1.5：剛用復原碼加入、還沒設新密語（橫幅「請設一個新密語」；改密語成功後消失）
 *   recovery_set    → v1.1.5：運行中、復原碼已設定（設定頁顯示「已設定・重新產生」）
 *   failing         → v1.1.5（WP-B）：運行中、但之後每一趟 push 都失敗——`fail_streak` 每趟 +1、phase 轉停車中，
 *                     第 3 趟才出「停車中」橫幅＋一則通知（沙盒 甲3 的 mock 版；按「立即同步」三次就走得到）
 *   reset_pending   → v1.1.6：改正待ち、但那個新紀元是另一台按「所有裝置一起重新開始」開的（`pending_epoch_info.reason="reset"`）
 *                     ——同步頁標題「另一台重新開始了」、鈕「一起清空」
 *   restore_reset   → v1.1.6：這台剛按完「所有裝置一起重新開始」重啟（標記 choice=past、reason=reset）：
 *                     boot 叫 `finishRestore()` ⇒ renewed（空紀元、0 op）＋ reset 版 toast＋`reset_done` 通知。
 *                     mock 的 `startOver("all_devices")` 就是 reload 到這一態。
 *   merges          → 主線③：運行中、同步頁「最近兩台撞到的」有 4 筆示範通知（開頁 toast「同步時有 4 處…」）；
 *                     第一趟 pull 再補 1 筆（第二顆 toast 只講那一筆）；「知道了」清空。
 * v1.1.6 另一個端點（`data/index.ts` 讀）：`&wiped=1`＝示範資料不種（＝清空後的樣子）；mock 的 `startOver` 兩條都帶它 reload。
 * （舊端點 primary／replica／running 仍接受＝joined，免得書籤失效；`running` 是 v1.1.5 對帳單上的寫法。）
 *
 * 為什麼要有 restore_* 兩個端點：還原的收尾發生在**重啟後的第一趟 boot**，真機要備份＋重啟才走得到；
 * 把它做成 mock 端點，WP-B／WP-C／評審不必動真 DB 就能把兩條路各走一遍（契約 §6 步驟 4–5）。
 */
type SyncMockMode =
  | "joined"
  | "gated"
  | "stopped"
  | "paused"
  | "epoch_changed"
  | "locked"
  | "needs_choice"
  | "restore_past"
  | "restore_present"
  /** v1.1.3 修正席（工程評審 B-1）：加入過、卻讀不到鑰匙圈——UI 此時不准露出加入表單 */
  | "cred_unreadable"
  /** v1.1.3 修正席（產品評審 S1）：複製整個資料夾（DB 的 enabled 跟來、鑰匙圈沒跟）＝未加入，不是停車中 */
  | "copied_folder"
  /** v1.1.4 */
  | "locked_rotated"
  | "rotating"
  | "skipped_missing"
  /** v1.1.5 */
  | "stopped_streak"
  | "needs_passphrase"
  | "recovery_set"
  | "failing"
  /** v1.1.6 */
  | "reset_pending"
  | "restore_reset"
  /** 主線③：已加入、清單有 4 筆示範通知；第一次 pull 再補 1 筆（驗「toast 只講新批」） */
  | "merges"
  | null;

const SYNC_MOCK_MODES = [
  "joined",
  "gated",
  "stopped",
  "paused",
  "epoch_changed",
  "locked",
  "needs_choice",
  "restore_past",
  "restore_present",
  "cred_unreadable",
  "copied_folder",
  "locked_rotated",
  "rotating",
  "skipped_missing",
  "stopped_streak",
  "needs_passphrase",
  "recovery_set",
  "failing",
  "reset_pending",
  "restore_reset",
  "merges",
] as const;

function detectSyncMock(): SyncMockMode {
  if (typeof window === "undefined") return null;
  try {
    const v = new URLSearchParams(window.location.search).get("sync");
    if (v === "primary" || v === "replica" || v === "running") return "joined";
    return (SYNC_MOCK_MODES as readonly string[]).includes(v ?? "") ? (v as SyncMockMode) : null;
  } catch {
    return null;
  }
}

const OFF_STATE: SyncStatus = {
  enabled: false,
  device_id: MOCK_DEVICE_ID,
  epoch: null,
  configured: false,
  joined: false,
  root: null,
  phase: "off",
  busy: false,
  last_sync_at: null,
  last_error: null,
  pending_ops: 0,
  pending_span: null,
  schema: 4,
  remote_schema: null,
  restore_pending: false,
  restore_choice: null,
  pending_epoch: null,
  pending_epoch_info: null,
  locked: null,
  key_sealed: null,
  last_orphans: null,
  last_export: null,
  locked_reason: null,
  skipped_missing_total: 0,
  last_cloud_snapshot_at: null,
  rotation_stage: null,
  fail_streak: 0,
  recovery_set: null,
  needs_passphrase: false,
  notif_asked: false,
  notices: [],
  official_cloud: false,
  cloud_last_seq: 0,
};

/** 主線③ mock：一筆示範通知（`minutesAgo` 決定 at；hlc 跟著 at 走，與真機同形） */
function mockNotice(minutesAgo: number, n: Omit<MergeNotice, "at" | "hlc" | "their_device">): MergeNotice {
  const at = new Date(Date.now() - minutesAgo * 60_000);
  return { ...n, their_device: "edcf0000-0000-4000-8000-000000000000", hlc: `${at.getTime()}0000-edcf0000`, at: at.toISOString() };
}

/**
 * `?sync=merges` 的 4 筆種子（契約 §6.4；新在前，同 Rust 端清單）：①核心車票的內容競合（哨兵 id＝今日頁第一張票）
 * ②筆記回來了 ③一張已經不存在的票（「車票（現在找不到了）」）④帳目留著（第三台句）。
 * 接縫 #79：「刪了又回來」組畫面上是 revived 在前、kept 在後（groupMerges），所以 kept 那筆放最舊——
 * 種子本身新到舊、畫面上那一組也是新到舊（原本 kept 9 分鐘前夾在兩筆 revived 中間，畫面印成 5→12→9 分鐘前）。
 */
function mockMergeSeed(): MergeNotice[] {
  return [
    mockNotice(3, { kind: "overwritten", tbl: "nodes", row_id: MOCK_FIRST_TICKET, col: "scheduled_time", mine: "15:00", theirs: "16:00", winner: "theirs", by_me: true }),
    mockNotice(5, { kind: "revived", tbl: "notes", row_id: "mock-note-0000a1b2", col: null, mine: new Date(Date.now() - 6 * 60_000).toISOString(), theirs: null, winner: "theirs", by_me: true }),
    mockNotice(9, { kind: "revived", tbl: "nodes", row_id: "gone-0000zzzz", col: null, mine: new Date(Date.now() - 10 * 60_000).toISOString(), theirs: null, winner: "theirs", by_me: true }),
    mockNotice(12, { kind: "kept", tbl: "tk_entries", row_id: "mock-entry-0000e5f6", col: null, mine: null, theirs: new Date(Date.now() - 13 * 60_000).toISOString(), winner: "mine", by_me: false }),
  ];
}

/** 示範狀態（同一顆 SyncStatus 的幾個切片；真機的 phase 一律由 Rust 算） */
function seedState(mode: SyncMockMode): SyncStatus {
  if (!mode || mode === "needs_choice") return { ...OFF_STATE };
  const base: SyncStatus = {
    ...OFF_STATE,
    enabled: true,
    configured: true,
    joined: true,
    root: "v1",
    epoch: "1758153600000",
    phase: "running",
    last_sync_at: new Date(Date.now() - 7 * 60_000).toISOString(),
    pending_ops: 3,
    pending_span: { from: new Date(Date.now() - 50 * 60_000).toISOString(), to: new Date(Date.now() - 7 * 60_000).toISOString() },
    key_sealed: true,
    last_cloud_snapshot_at: new Date(Date.now() - 2 * 3_600_000).toISOString(),
    // v1.1.5（契約 §9-9）：已加入的示範狀態都「問過通知權限了」——mock 本來就不碰外掛，這只是讓狀態與真機同形
    notif_asked: true,
    official_cloud: true,
    cloud_last_seq: 1,
  };
  // v1.1.4
  if (mode === "locked_rotated") {
    return { ...base, phase: "locked", locked: "1758300000000", locked_reason: "rotated", pending_ops: 1 };
  }
  if (mode === "rotating") return { ...base, phase: "rotating", rotation_stage: "switched", pending_ops: 0, pending_span: null };
  if (mode === "skipped_missing") return { ...base, skipped_missing_total: 3 };
  // v1.1.5
  if (mode === "stopped_streak") {
    return { ...base, phase: "stopped", last_error: "連不上雲端同步空間（請檢查網路連線或確認憑證是否過期）", pending_ops: 8, fail_streak: 3, notif_asked: true };
  }
  if (mode === "needs_passphrase") return { ...base, needs_passphrase: true, recovery_set: true, key_sealed: true, notif_asked: true };
  if (mode === "recovery_set") return { ...base, recovery_set: true, key_sealed: true, notif_asked: true };
  if (mode === "gated") return { ...base, phase: "gated", remote_schema: 5 };
  if (mode === "epoch_changed") {
    return {
      ...base,
      phase: "epoch_changed",
      pending_epoch: "1758240000000",
      pending_epoch_info: {
        version: 2,
        epoch: "1758240000000",
        opener_device_id: "edcf0000-0000-4000-8000-000000000000",
        created_at: new Date(Date.now() - 20 * 60_000).toISOString(),
        reason: "restore",
        label: "next-stop-v2_2026-09-20_0312_manual.db",
      },
      pending_ops: 2,
    };
  }
  if (mode === "locked") return { ...base, phase: "locked", locked: "salt", locked_reason: null, pending_ops: 0, pending_span: null };
  // v1.1.6：另一台「所有裝置一起重新開始」——同一個改正待ち，只換 EPOCH.bin 的 reason（沒有 label：沒有「哪份備份」）
  if (mode === "reset_pending") {
    return {
      ...base,
      phase: "epoch_changed",
      pending_epoch: "1759050000000",
      pending_epoch_info: {
        version: 2,
        epoch: "1759050000000",
        opener_device_id: "edcf0000-0000-4000-8000-000000000000",
        created_at: new Date(Date.now() - 12 * 60_000).toISOString(),
        reason: "reset",
        label: "重新開始",
      },
      pending_ops: 2,
    };
  }
  // v1.1.6：這台剛「所有裝置一起重新開始」重啟：標記在（past）、資料已清（outbox 0）
  if (mode === "restore_reset") {
    return { ...base, restore_pending: true, restore_choice: "past", pending_ops: 0, pending_span: null };
  }
  if (mode === "restore_past" || mode === "restore_present") {
    // 還原剛完成、標記檔還在：phase 照常（Rust 不因標記改 phase），由 boot 的 `finishRestore()` 收尾
    return {
      ...base,
      restore_pending: true,
      restore_choice: mode === "restore_past" ? "past" : "present",
      pending_ops: mode === "restore_past" ? 0 : 2,
      pending_span: mode === "restore_past" ? null : base.pending_span,
    };
  }
  if (mode === "paused") return { ...base, enabled: false, phase: "paused", pending_ops: 12 };
  if (mode === "stopped") {
    // v1.1.5：streak 1＝只在狀態列講，**不**出橫幅、不發通知（門檻 3；`stopped_streak` 才踩到）
    return { ...base, phase: "stopped", last_error: "連不上雲端同步空間（請檢查網路連線或確認憑證是否過期）", pending_ops: 8, fail_streak: 1 };
  }
  // 工程評審 B-1：讀不到鑰匙圈。`configured=false` 但 `joined=true`＋有原因 ⇒ 顯示人話、不給加入表單
  if (mode === "cred_unreadable") {
    return { ...base, configured: false, phase: "stopped", last_error: "暫時讀不到系統保存的同步憑證，請試著重開私鐵手帳。", root: null, key_sealed: null };
  }
  // 產品評審 S1：複製資料夾＝沒鑰匙圈也沒有錯誤 ⇒ `off`（朱點與「停車中」都不該出現）
  if (mode === "copied_folder") {
    return { ...base, configured: false, phase: "off", root: null, key_sealed: null, pending_ops: 2 };
  }
  // 主線③：清單有 4 筆示範通知（同步頁「最近兩台撞到的」、開頁第一份 status 就出 toast）
  if (mode === "merges") return { ...base, notices: mockMergeSeed() };
  // joined：舊血統升級後 KEY 尚未封存，改密語頁會多一行提示
  return { ...base, key_sealed: false };
}

const EMPTY_PULL: PullReport = {
  objects: 0,
  applied_ops: 0,
  skipped_ops: 0,
  gated: false,
  changed_tables: [],
  busy: false,
  conflicts: 0,
  max_hlc: null,
  skipped_missing: 0,
  notices: [],
};

/** v1.1.4 mock：假的雲端快照三顆（今天這台自動、昨天另一台手動、三天前這台自動），大小照真機量級（zstd 後幾十 KB） */
const MOCK_OTHER_DEVICE_ID = "edcf0000-0000-4000-8000-000000000000";
function mockSnapshot(hoursAgo: number, device: string, kind: SnapshotKind, size: number): SnapshotEntry {
  const at = new Date(Date.now() - hoursAgo * 3_600_000);
  const stamp = at.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  return { key: `v1/snapshots/${stamp}_${device}_${kind}.bin`, at: at.toISOString(), device_id: device, kind, size };
}

export class MemorySyncRepository implements SyncRepository {
  private mode: SyncMockMode = detectSyncMock();
  private state: SyncStatus = seedState(this.mode);
  /** 主線③ `?sync=merges`：第一趟 pull 補過那一筆了沒 */
  private mergePullDone = false;
  /**
   * v1.1.4 修正席：多兩顆才看得到新東西——一顆 `safety`（產品評審 S2 的「保險」chip），
   * 一顆落在 14 天之外（產品評審 S3 的「更早的…」摺疊；14 天內 3 顆、之外 2 顆）。
   */
  private snapshots: SnapshotEntry[] = [
    mockSnapshot(2, MOCK_DEVICE_ID, "auto", 38_912),
    mockSnapshot(5, MOCK_DEVICE_ID, "safety", 38_880),
    mockSnapshot(27, MOCK_OTHER_DEVICE_ID, "manual", 37_400),
    mockSnapshot(24 * 20, MOCK_OTHER_DEVICE_ID, "auto", 36_900),
    mockSnapshot(24 * 74, MOCK_DEVICE_ID, "auto", 36_100),
  ];

  async status(): Promise<SyncStatus> {
    return { ...this.state };
  }
  async join(input: JoinInput): Promise<JoinReport> {
    if (!input.endpoint.trim() || !input.bucket.trim()) throw new Error("請把雲端連線的四個欄位都填齊。");
    // v1.1.5（契約 §4.6）：用復原碼＝密語留白；mock 只驗長度與字集（真機的校驗碼在 Rust `recovery::normalize`）
    const code = input.recovery_code?.replace(/[\s\-_]/g, "").toUpperCase() ?? "";
    if (code) {
      if (input.passphrase.trim()) throw new Error("密語與復原碼只能填一種。");
      if (code.length !== 27) throw new Error(`復原碼要 27 個字（不含連字號），現在是 ${code.length} 個。`);
      if (!/^[A-Z2-7]+$/.test(code)) throw new Error("復原碼只會有英文字母與 2～7 的數字（沒有 0、1、8、9）。");
      if (this.state.configured) throw new Error("這台已經加入過，不需要復原碼——到〈密語〉頁把現密語留白就能設新密語。");
      if (code.endsWith("Z")) throw new Error("復原碼好像抄錯了一個字（校驗碼對不上），請再對一次。"); // 假的校驗失敗端點（字＝Rust `recovery::TYPO`）
      if (code.startsWith("NONE")) throw new Error("這份資料還沒設定復原碼——請用密語加入，或先在已加入的裝置產生一組。"); // ＝Rust `recovery::NOT_SET`
      if (code.startsWith("OLD")) throw new Error("復原碼不對——可能抄錯了一個字，或這組已作廢（重新產生過或換過鑰匙）。請再對一次，或用最新的那一組。"); // ＝Rust `recovery::REVOKED`
    } else if (input.passphrase.trim().length < 8) throw new Error("密語至少 8 個字。");
    const root = input.root?.trim() || "v1";
    // 已加入且同一份資料 ⇒ 只更新憑證（換 token／重填四欄）
    if (this.state.configured) {
      this.state = { ...this.state, root };
      return { outcome: "reconnected", local_alive: 12, remote_epoch: this.state.epoch, remote_devices: 2, snapshot_ops: 0, pull: null, export_path: null, message: "憑證已更新，資料照舊" };
    }
    // `?sync=needs_choice`：兩邊都有料 ⇒ 第一次問、帶 mode 才做
    if (this.mode === "needs_choice" && !input.mode) {
      return { outcome: "needs_choice", local_alive: 12, remote_epoch: "1758153600000", remote_devices: 2, snapshot_ops: 0, pull: null, export_path: null, message: "" };
    }
    const epoch = this.mode === "needs_choice" ? "1758153600000" : String(Date.now());
    this.state = { ...seedState("joined"), enabled: true, configured: true, joined: true, root, epoch, key_sealed: true, pending_ops: input.mode === "adopt_remote" ? 0 : 12 };
    // 用碼加入：桶裡必然有 RECOVERY（`recovery_set=true`）、這台還沒有密語 ⇒ `needs_passphrase`（設好即清，見 changePassphrase）
    if (code) this.state = { ...this.state, needs_passphrase: true, recovery_set: true, pending_ops: 0 };
    if (input.mode === "merge") {
      return { outcome: "merged", local_alive: 12, remote_epoch: epoch, remote_devices: 2, snapshot_ops: 12, pull: { ...EMPTY_PULL, objects: 3, applied_ops: 40, changed_tables: ["nodes"] }, export_path: null, message: "已加入——兩邊的資料已合併，較晚改的為準" };
    }
    if (input.mode === "adopt_remote") {
      const path = "<download>/NextStop/nextstop-export-mock.json";
      this.state = { ...this.state, last_export: { path, at: new Date().toISOString() } };
      return { outcome: "adopted", local_alive: 12, remote_epoch: epoch, remote_devices: 2, snapshot_ops: 0, pull: { ...EMPTY_PULL, objects: 3, applied_ops: 40, changed_tables: ["nodes"] }, export_path: path, message: "已改用另一台的資料" };
    }
    return { outcome: "first", local_alive: 12, remote_epoch: epoch, remote_devices: 1, snapshot_ops: 12, pull: null, export_path: null, message: "已加入——這台是第一台，資料正在上傳" };
  }
  /**
   * mock 的「用新密語重新加入」（產品評審 B1）：`?sync=locked_rotated` 下第一次回 `needs_choice`
   *（畫面才看得到那組二選一），帶 mode 回來就落成 merged／adopted。
   */
  async rejoin(passphrase: string, mode?: JoinMode): Promise<JoinReport> {
    if (!this.state.configured) throw new Error("這台還沒加入同步——請用下面的「加入同步」填四欄。");
    if (!passphrase.trim()) throw new Error("密語不能是空的。");
    if (!mode) {
      return { outcome: "needs_choice", local_alive: 12, remote_epoch: "1758300000000", remote_devices: 1, snapshot_ops: 0, pull: null, export_path: null, message: "雲端上已經有一份資料，這台也有資料——請選一種做法。" };
    }
    const epoch = "1758300000000";
    this.state = { ...this.state, phase: "running", locked: null, locked_reason: null, epoch, pending_ops: mode === "merge" ? 12 : 0 };
    return mode === "merge"
      ? { outcome: "merged", local_alive: 12, remote_epoch: epoch, remote_devices: 1, snapshot_ops: 12, pull: { ...EMPTY_PULL, objects: 3, applied_ops: 40, changed_tables: ["nodes"] }, export_path: null, message: "已加入——兩邊的資料已合併，較晚改的為準" }
      : { outcome: "adopted", local_alive: 12, remote_epoch: epoch, remote_devices: 1, snapshot_ops: 0, pull: { ...EMPTY_PULL, objects: 3, applied_ops: 40, changed_tables: ["nodes"] }, export_path: null, message: "已改用另一台的資料" };
  }
  async changePassphrase(current: string, next: string, rotate = false): Promise<PassphraseReport> {
    if (!this.state.configured) throw new Error("這台還沒加入同步。");
    // 產品評審 B4：現密語可留白（鑰匙圈裡就有資料鑰匙，重包 KEY 用不到舊密語）
    if (next.trim().length < 8) throw new Error("新密語至少 8 個字。");
    // v1.1.4 自決 4：換鑰匙必填現密語（忘密語走「重新加入」不走輪替）
    if (rotate && !current.trim()) throw new Error("要換鑰匙得先打現在的密語。忘了？先把這格勾掉、現密語留白設一個新密語，再用新密語回來勾「換鑰匙」。");
    if (rotate && this.state.phase !== "running") throw new Error("先同步完再換鑰匙（現在不是運行中）。");
    if (rotate && this.state.pending_ops > 0) throw new Error("還有沒送出的修改，先同步完再換鑰匙。");
    const first = this.state.key_sealed === false;
    // v1.1.5：改密語成功即清 `needs_passphrase`（契約 §4.6）；換鑰匙在「產生碼的這一台」＝RECOVERY 重包、碼照舊
    this.state = { ...this.state, key_sealed: true, needs_passphrase: false, ...(rotate ? { epoch: String(Date.now()) } : {}) };
    if (rotate) {
      return {
        sealed_first_time: false,
        rotated: true,
        reencrypted_snapshots: this.snapshots.length,
        deleted_epochs: 1,
        message: `密語已更改，資料鑰匙也換新了——其他裝置請用新密語重新加入。已順手更新 ${this.snapshots.length} 份雲端備份並清理 1 份舊紀錄。`,
      };
    }
    return { sealed_first_time: first, rotated: false, reencrypted_snapshots: 0, deleted_epochs: 0, message: first ? "密語已封存到雲端" : "密語已更改" };
  }
  async restoreChoice(choice: RestoreChoice | null, _label?: string): Promise<void> {
    if (!this.state.configured) throw new Error("這台還沒加入同步——還原不會影響其他裝置。");
    this.state = { ...this.state, restore_choice: choice };
  }
  async finishRestore(): Promise<RestoreReport> {
    // v1.1.6：`reason` 三種 outcome 都帶（Rust 契約 §3.4）；mock 只有 `?sync=restore_reset` 是 reset
    const reason: RestoreReport["reason"] = this.mode === "restore_reset" ? "reset" : "restore";
    if (!this.state.configured) return { outcome: "not_joined", epoch: null, snapshot_ops: 0, message: "這台還沒加入同步，還原不影響其他裝置。", reason };
    if (this.state.restore_choice === "present") {
      this.state = { ...this.state, restore_pending: false, restore_choice: null };
      return { outcome: "resumed", epoch: this.state.epoch, snapshot_ops: 0, message: "已接上現在——雲端比備份新的修改會在下一趟蓋回來", reason };
    }
    const epoch = String(Date.now());
    if (reason === "reset") {
      // 空庫開新紀元：snapshot_ops=0（字＝Rust `finish_restore(Past)` reason=reset 那句，契約 §3.4）
      this.state = { ...this.state, epoch, restore_pending: false, restore_choice: null, pending_ops: 0, pending_span: null };
      return { outcome: "renewed", epoch, snapshot_ops: 0, message: "已重新開始——雲端換上了空的一份；其他裝置下次同步會被問要不要一起清空。", reason };
    }
    this.state = { ...this.state, epoch, restore_pending: false, restore_choice: null, pending_ops: 12 };
    return { outcome: "renewed", epoch, snapshot_ops: 12, message: "已回到過去——這台正把整份資料重新上傳，其他裝置下次同步會被要求改用這份", reason };
  }
  async setEnabled(enabled: boolean): Promise<SyncStatus> {
    // 關掉＝paused（設定還在），不是 off（從沒加入）
    this.state = { ...this.state, enabled, phase: enabled ? "running" : "paused" };
    return this.status();
  }
  async push(): Promise<PushReport> {
    // v1.1.5 `?sync=failing`：模擬 Rust `record_error`——每趟 +1、轉停車中，錯誤照常往上拋（runCycle 走 catch）
    if (this.mode === "failing") {
      this.state = { ...this.state, phase: "stopped", fail_streak: this.state.fail_streak + 1, last_error: "連不上雲端同步空間（請檢查網路連線或確認憑證是否過期）" };
      throw new Error("連不上雲端同步空間（請檢查網路連線或確認憑證是否過期）");
    }
    const n = this.state.pending_ops;
    this.state = { ...this.state, pending_ops: 0, pending_span: null, last_sync_at: new Date().toISOString() };
    return { pushed_ops: n, object_key: n ? `${this.state.root ?? "v1"}/${this.state.epoch}/${MOCK_DEVICE_ID}/mock.bin` : null, busy: false };
  }
  async pull(): Promise<PullReport> {
    this.state = { ...this.state, last_sync_at: new Date().toISOString() };
    const report: PullReport = { ...EMPTY_PULL };
    // 主線③ `?sync=merges`：第一趟 pull 補一筆「兩邊都改了、這台後改的」（之後不再加）——
    // 走與真機同一條路：通知落在 status.notices，toast 由 syncStore 的 status 驅動、只講這一筆新的
    if (this.mode === "merges" && !this.mergePullDone) {
      this.mergePullDone = true;
      const fresh = mockNotice(0, { kind: "overwritten", tbl: "notes", row_id: "mock-note-0000c3d4", col: "body", mine: "買牛奶和雞蛋", theirs: "買豆漿", winner: "mine", by_me: true });
      this.state = { ...this.state, notices: [fresh, ...this.state.notices] };
      report.notices = [fresh];
    }
    seedHlc(report.max_hlc); // 與真機同一條路徑（mock 也不該有第二種行為）
    return report;
  }
  async resetLocal(): Promise<SyncStatus> {
    this.mockDataKey = null;
    this.mockOutboxQueue = [];
    this.state = { ...OFF_STATE };
    return this.status();
  }
  async makePairingCode(): Promise<string> {
    const payload = {
      v: 2, endpoint: "https://example.r2.cloudflarestorage.com", bucket: "mock", ak: "AK", sk: "SK",
      root: this.state.root ?? "v1", epoch: this.state.epoch,
    };
    return base64UrlEncode(new TextEncoder().encode(JSON.stringify(payload)));
  }
  async decodePairingCode(code: string): Promise<PairingFields> {
    try {
      const raw = JSON.parse(new TextDecoder().decode(base64UrlDecode(code.trim()))) as Record<string, unknown>;
      const s = (k: string) => (typeof raw[k] === "string" ? (raw[k] as string) : "");
      if (!s("endpoint") || !s("bucket") || !s("ak") || !s("sk")) throw new Error("bad");
      return { endpoint: s("endpoint"), bucket: s("bucket"), access_key_id: s("ak"), secret_access_key: s("sk"), root: s("root") || "v1", epoch: s("epoch") || null };
    } catch {
      throw new Error("配對碼看起來不完整，請重新複製一次。");
    }
  }
  async adoptEpoch(): Promise<AdoptReport> {
    const epoch = this.state.pending_epoch;
    if (!epoch) throw new Error("沒有待換的紀元");
    const orphans = this.state.pending_ops;
    const path = orphans ? "<app-data>/sync-orphans-mock.json" : null;
    this.state = {
      ...this.state,
      epoch,
      pending_epoch: null,
      pending_epoch_info: null,
      phase: "running",
      pending_ops: 0,
      pending_span: null,
      last_orphans: orphans && path ? { count: orphans, path, at: new Date().toISOString() } : null,
    };
    // 產品評審 S2：真機在手機上會先匯出全量 JSON；mock 兩殼共用，這裡照樣給路徑（桌機殼不讀它）
    return { orphan_ops: orphans, orphans_path: path, epoch, export_path: null };
  }
  async readWizardEnv(): Promise<WizardEnv> {
    return { endpoint: "https://example.r2.cloudflarestorage.com", bucket: "mock-bucket", access_key_id: "AK-mock", secret_access_key: "SK-mock" };
  }
  /* ── v1.1.4 雲端備份（記憶體：拍一份＝陣列多一列；還原＝同備份 mock，瀏覽器做不到重啟） ── */
  async cloudSnapshotNow(kind: SnapshotKind = "manual"): Promise<SnapshotEntry> {
    if (officialSnapshotBridge?.isActive()) return officialSnapshotBridge.snapshotNow(kind);
    if (!this.state.configured) throw new Error("這台還沒加入同步。");
    const entry = mockSnapshot(0, MOCK_DEVICE_ID, kind, 38_912 + Math.floor(Math.random() * 500));
    this.snapshots = [entry, ...this.snapshots];
    this.state = { ...this.state, last_cloud_snapshot_at: entry.at };
    return entry;
  }
  async cloudSnapshotAuto(): Promise<SnapshotEntry | null> {
    if (officialSnapshotBridge?.isActive()) return officialSnapshotBridge.snapshotAuto();
    if (!this.state.configured || this.state.phase !== "running") return null;
    const today = new Date().toDateString();
    const done = this.snapshots.some((s) => s.device_id === MOCK_DEVICE_ID && s.kind === "auto" && new Date(s.at).toDateString() === today);
    return done ? null : this.cloudSnapshotNow("auto");
  }
  async cloudSnapshotList(): Promise<SnapshotEntry[]> {
    if (officialSnapshotBridge?.isActive()) return officialSnapshotBridge.snapshotList();
    if (!this.state.configured) throw new Error("這台還沒加入同步。");
    return [...this.snapshots].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  }
  async cloudSnapshotRead(key: string): Promise<CloudSnapshot> {
    if (officialSnapshotBridge?.isActive()) return officialSnapshotBridge.snapshotRead(key);
    // 記憶體版沒有雲端；假資料模式的撿回畫面走 MemoryLostFoundRepository 自己的假快照，不經這支
    if (!this.state.configured) throw new Error("這台還沒加入同步。");
    return { exported_at: new Date().toISOString(), schema: 0, tables: {}, columns: {} };
  }
  async cloudRestore(key: string, choice: RestoreChoice, label?: string): Promise<never> {
    if (officialSnapshotBridge?.isActive()) {
      return officialSnapshotBridge.snapshotRestore(key, choice, label);
    }
    throw new Error("（預覽模式）雲端還原需要覆蓋本機資料庫並重新啟動 App，請在實體 App 中操作。");
  }
  async finishRotation(): Promise<RotationReport> {
    if (!this.state.rotation_stage) return { outcome: "none", epoch: null, reencrypted_snapshots: 0, deleted_epochs: 0, message: "", recovery: "none" };
    const epoch = String(Date.now());
    this.state = { ...this.state, rotation_stage: null, phase: "running", epoch };
    return { outcome: "finished", epoch, reencrypted_snapshots: this.snapshots.length, deleted_epochs: 1, message: "換鑰匙完成——其他裝置要用新密語重新加入。", recovery: this.state.recovery_set ? "rewrapped" : "none" };
  }
  /* ── v1.1.5 復原碼（記憶體：假碼固定一組，格式與真機同形；不做校驗碼） ── */
  async recoveryGenerate(): Promise<RecoveryReport> {
    if (!this.state.configured) throw new Error("這台還沒加入同步。");
    if (this.state.phase === "rotating") throw new Error("換鑰匙還沒做完——請先讓它接著做完（打開 App 稍等一下就好）。");
    if (this.state.phase === "locked" && this.state.locked_reason === "rotated") {
      throw new Error("這份資料已在另一台換過鑰匙——這台的鑰匙已經不算數了，現在產生的復原碼會是廢的。請先用新密語「重新加入同步」，再產生復原碼。"); // ＝Rust `recovery::ROTATED_ELSEWHERE`
    }
    this.state = { ...this.state, recovery_set: true };
    return { code_display: "MOCK7-ABCDE-FGHIJ-KLMNO-PQRST-UV" };
  }
  async recoveryClear(): Promise<void> {
    if (!this.state.configured) throw new Error("這台還沒加入同步。");
    this.state = { ...this.state, recovery_set: false };
  }
  async markNotifAsked(): Promise<void> {
    this.state = { ...this.state, notif_asked: true };
  }
  /**
   * v1.1.6 mock 的「重新開始」：前置條件照 Rust 的人話擋（契約 §2.2，逐字），通過就**換網址 reload**——
   * 真機是 `app.restart()`，記憶體 repository 撐不過 reload，所以把「重啟後的樣子」寫進 URL：
   *   this_device → 拿掉 `sync`（＝未加入）＋`wiped=1`（示範資料不種）；
   *   all_devices → `sync=restore_reset`＋`wiped=1`（boot 走 `finishRestore` ⇒ reset 版 toast＋`reset_done`）。
   * 本機 manual 備份（桌機）由 store 在呼叫前拍——mock 的 backupRepo 也會多一列，reload 後才一起消失。
   */
  async startOver(scope: StartOverScope): Promise<never> {
    const s = this.state;
    const stuck = !!s.locked || !!s.pending_epoch || s.phase === "rotating";
    if (scope === "all_devices") {
      if (!s.configured) throw new Error("這台還沒加入同步——只能清這台。");
      if (stuck) throw new Error("這台的同步狀態還沒處理完（改正待ち／鍵違い／換鑰匙中）——先到同步頁處理，再重新開始。");
    } else if (s.configured && stuck) {
      throw new Error(
        "這台的同步狀態還沒處理完（改正待ち／鍵違い／換鑰匙中）——先到同步頁處理，或先「重新加入同步」拿掉這台的同步，再重新開始。",
      );
    }
    if (s.restore_pending) throw new Error("先讓上一次的還原收尾完成（重新啟動 App 就會自動做）。");
    const url = new URL(window.location.href);
    url.searchParams.set("wiped", "1");
    if (scope === "all_devices") url.searchParams.set("sync", "restore_reset");
    else url.searchParams.delete("sync");
    // 讓確認窗先關、toast 有一拍時間（真機的 restart 也不是瞬間）
    await new Promise((r) => setTimeout(r, 400));
    window.location.replace(url.toString());
    return new Promise<never>(() => undefined); // 永遠 pending＝跟真機「不會回來」同形
  }
  /* ── 主線③ ── */
  async ackMerges(): Promise<SyncStatus> {
    this.state = { ...this.state, notices: [] };
    return this.status();
  }
  /* ── 主線④ ── */
  async goneObjects(): Promise<Set<string>> {
    return new Set(); // 記憶體版沒有「整理」會再刪；示範通知照舊句
  }
  /* ── 磨光② ── */
  async currentCells(): Promise<Map<string, MergeCellNow>> {
    return new Map(); // 同 goneObjects：記憶體版沒有「整理」會再改；示範通知照舊句
  }
  /* ── 第九本 2B：待送出修改檢視器（?mock=1 擬真範例） ── */
  async listOutbox(limit = 300): Promise<OutboxRow[]> {
    const total = Math.max(0, Math.min(this.state.pending_ops, Math.floor(limit) || 300));
    if (total === 0) return [];
    const now = Date.now();
    const mk = (
      seq: number,
      minsAgo: number,
      tbl: string,
      rowId: string,
      op: "upsert" | "delete",
      cols: Record<string, unknown>,
    ): OutboxRow => {
      const ms = now - minsAgo * 60_000;
      const iso = new Date(ms).toISOString();
      const hlc = `${String(ms).padStart(13, "0")}${seq.toString(16).padStart(4, "0")}-${MOCK_DEVICE_ID.slice(0, 8)}`;
      return { seq, hlc, tbl, row_id: rowId, op, payload: JSON.stringify(cols), created_at: iso };
    };
    const templates: ((seq: number) => OutboxRow)[] = [
      // 連續兩筆對同一張車票的修改（展示 groupOutboxRows 自動合併欄位為「修改了乘車日、預定時刻」）
      (seq) => mk(seq, 2, "nodes", MOCK_FIRST_TICKET, "upsert", { scheduled_time: "14:30", updated_at: new Date(now - 2 * 60_000).toISOString() }),
      (seq) => mk(seq, 3, "nodes", MOCK_FIRST_TICKET, "upsert", { scheduled_on: todayKey(0), updated_at: new Date(now - 3 * 60_000).toISOString() }),
      // 存活筆記修改（點擊可直達該則筆記）
      (seq) => mk(seq, 6, "notes", MOCK_FIRST_NOTE, "upsert", { body: "整理實驗架構與系統流程 #靈感", updated_at: new Date(now - 6 * 60_000).toISOString() }),
      // 新增帳目
      (seq) =>
        mk(seq, 11, "tk_entries", "mock-entry-lunch", "upsert", {
          kind: "expense",
          item: "午餐",
          amount_minor: 12000,
          currency: "TWD",
          occurred_on: todayKey(0),
          created_at: new Date(now - 11 * 60_000).toISOString(),
          updated_at: new Date(now - 11 * 60_000).toISOString(),
          deleted_at: null,
        }),
      // 已刪除車票（展示 payload 兜底擷取名稱「買舊版參考書 · 已刪除」）
      (seq) => mk(seq, 15, "nodes", "mock-gone-book", "upsert", { deleted_at: new Date(now - 15 * 60_000).toISOString(), updated_at: new Date(now - 15 * 60_000).toISOString() }),
      (seq) =>
        mk(seq, 18, "nodes", "mock-gone-book", "upsert", {
          kind: "ticket",
          name: "買舊版參考書",
          created_at: new Date(now - 18 * 60_000).toISOString(),
          updated_at: new Date(now - 18 * 60_000).toISOString(),
          deleted_at: null,
        }),
      // 荷札新增
      (seq) =>
        mk(seq, 24, "tags", "mock-tag-study", "upsert", {
          name: "讀書/專題",
          name_key: "讀書/專題",
          created_at: new Date(now - 24 * 60_000).toISOString(),
          updated_at: new Date(now - 24 * 60_000).toISOString(),
          deleted_at: null,
        }),
      // 時刻表時間塊修改
      (seq) =>
        mk(seq, 32, "time_blocks", "mock-block-01", "upsert", {
          note: "整理文獻筆記",
          ended_at: new Date(now - 32 * 60_000).toISOString(),
          updated_at: new Date(now - 32 * 60_000).toISOString(),
        }),
    ];
    const out: OutboxRow[] = [];
    for (let i = 0; i < total; i++) {
      const seq = total - i;
      const fn = templates[i] ?? ((s: number) => mk(s, 35 + i * 3, "notes", `mock-extra-${i}`, "upsert", { title: `離線隨手筆記 ${i - templates.length + 1}`, body: "待同步內容", updated_at: new Date(now - (35 + i * 3) * 60_000).toISOString() }));
      out.push(fn(seq));
    }
    return out;
  }
  async getTaggingRow(): Promise<SyncTaggingRef | null> {
    return null;
  }

  /* ── 官方雲端帳號同步橋接（記憶體真實 AES-GCM 加解密＋欄位級 LWW 模擬，供 `?mock=1` 與整合測試共用） ── */

  private mockDataKey: Uint8Array | null = null;
  private mockNextSeq = 1;
  private mockRecords = new Map<
    string,
    { tbl: string; row_id: string; cols: Record<string, unknown>; cellHlcs: Record<string, string> }
  >();
  private mockOutboxQueue: Array<{
    seq: number;
    hlc: string;
    tbl: string;
    row_id: string;
    op: "upsert" | "delete";
    cols: Record<string, unknown>;
  }> = [];

  /** 測試或示範注入本機現有資料列（模擬舊資料庫已有歷史路線／車票／筆記／帳目） */
  seedLocalRecord(tbl: string, rowId: string, cols: Record<string, unknown>, hlc?: string): void {
    const key = `${tbl}:${rowId}`;
    const stamp = hlc ?? `${nextHlc()}-${(this.state.device_id || MOCK_DEVICE_ID).slice(0, 8)}`;
    const prev = this.mockRecords.get(key) ?? { tbl, row_id: rowId, cols: {}, cellHlcs: {} };
    for (const [k, v] of Object.entries(cols)) {
      prev.cols[k] = v;
      prev.cellHlcs[k] = stamp;
    }
    this.mockRecords.set(key, prev);
    if (this.state.joined) {
      const seq = this.mockNextSeq++;
      this.mockOutboxQueue.push({ seq, hlc: stamp, tbl, row_id: rowId, op: "upsert", cols: { ...cols } });
      this.state = { ...this.state, pending_ops: this.mockOutboxQueue.length };
    }
  }

  getLocalRecordsSnapshot(): Array<{ tbl: string; row_id: string; cols: Record<string, unknown> }> {
    return Array.from(this.mockRecords.values()).map((r) => ({
      tbl: r.tbl,
      row_id: r.row_id,
      cols: { ...r.cols },
    }));
  }

  async cloudInspectLocal(): Promise<CloudInspectReport> {
    return {
      local_alive: this.mockRecords.size,
      pending_ops: this.mockOutboxQueue.length,
      had_legacy_r2: Boolean(this.state.configured && !this.state.official_cloud),
      current_epoch: this.state.epoch,
      cloud_last_seq: this.state.cloud_last_seq ?? 0,
    };
  }

  async cloudActivate(
    epoch: string,
    deviceId: string,
    dataKeyB64: string,
    mode: CloudActivateMode,
  ): Promise<CloudActivateReport> {
    const rawKey = base64UrlDecode(dataKeyB64.trim());
    if (rawKey.byteLength !== 32) {
      throw new Error("雲端資料加密金鑰長度不正確。");
    }
    this.mockDataKey = rawKey;
    const localAlive = this.mockRecords.size;
    const wasSameOfficialEpoch =
      Boolean(this.state.official_cloud) && this.state.joined && this.state.epoch === epoch;

    if (mode === "adopt_remote") {
      this.mockRecords.clear();
      this.mockOutboxQueue = [];
      this.state = {
        ...this.state,
        enabled: true,
        configured: true,
        joined: true,
        official_cloud: true,
        phase: "running",
        root: "v1",
        epoch,
        device_id: deviceId,
        cloud_last_seq: 0,
        pending_ops: 0,
        pending_span: null,
        last_error: null,
        fail_streak: 0,
      };
      return {
        epoch,
        device_id: deviceId,
        local_alive: localAlive,
        snapshot_ops: 0,
        cloud_last_seq: 0,
        export_path: null,
      };
    }

    let snapshotOps = 0;
    if (!wasSameOfficialEpoch) {
      this.mockOutboxQueue = [];
      for (const rec of this.mockRecords.values()) {
        const stamp = `${nextHlc()}-${deviceId.slice(0, 8)}`;
        for (const col of Object.keys(rec.cols)) {
          if (!rec.cellHlcs[col]) rec.cellHlcs[col] = stamp;
        }
        const maxColHlc = Object.values(rec.cellHlcs).sort().pop() ?? stamp;
        this.mockOutboxQueue.push({
          seq: this.mockNextSeq++,
          hlc: maxColHlc,
          tbl: rec.tbl,
          row_id: rec.row_id,
          op: "upsert",
          cols: { ...rec.cols },
        });
        snapshotOps += 1;
      }
    }

    const nextSeq = wasSameOfficialEpoch ? (this.state.cloud_last_seq ?? 0) : 0;
    this.state = {
      ...this.state,
      enabled: true,
      configured: true,
      joined: true,
      official_cloud: true,
      phase: "running",
      root: "v1",
      epoch,
      device_id: deviceId,
      cloud_last_seq: nextSeq,
      pending_ops: this.mockOutboxQueue.length,
      last_error: null,
      fail_streak: 0,
    };
    return {
      epoch,
      device_id: deviceId,
      local_alive: localAlive,
      snapshot_ops: snapshotOps,
      cloud_last_seq: nextSeq,
      export_path: null,
    };
  }

  async cloudPreparePush(maxBatches = 25): Promise<CloudPreparedPush> {
    if (!this.mockDataKey || !this.state.epoch) {
      throw new Error("尚未登入私鐵手帳雲端帳號。");
    }
    const cap = Math.max(1, maxBatches) * 200;
    const slice = this.mockOutboxQueue.slice(0, cap);
    if (slice.length === 0) {
      return { epoch: this.state.epoch, items: [], max_seq: 0, total_ops: 0, has_more: false };
    }
    const minSeq = slice[0].seq;
    const maxSeq = slice[slice.length - 1].seq;
    const hlcs = slice.map((o) => o.hlc).sort();
    const hlcFrom = hlcs[0] ?? "";
    const hlcTo = hlcs[hlcs.length - 1] ?? "";
    const clientKey = `v1/${this.state.epoch}/${this.state.device_id}/seq-${minSeq}-${maxSeq}.bin`;
    const plain = new TextEncoder().encode(
      JSON.stringify({
        version: 1,
        epoch: this.state.epoch,
        device_id: this.state.device_id,
        hlc_from: hlcFrom,
        hlc_to: hlcTo,
        schema: this.state.schema,
        ops: slice.map((o) => ({ hlc: o.hlc, tbl: o.tbl, row_id: o.row_id, op: o.op, cols: o.cols })),
      }),
    );
    const ciphertextB64 = await mockSealBytes(this.mockDataKey, clientKey, plain);
    return {
      epoch: this.state.epoch,
      items: [
        {
          client_key: clientKey,
          hlc_from: hlcFrom,
          hlc_to: hlcTo,
          schema_version: this.state.schema,
          ciphertext_b64: ciphertextB64,
        },
      ],
      max_seq: maxSeq,
      total_ops: slice.length,
      has_more: this.mockOutboxQueue.length > slice.length,
    };
  }

  async cloudAckPush(maxSeq: number, syncedAt?: string): Promise<void> {
    this.mockOutboxQueue = this.mockOutboxQueue.filter((o) => o.seq > maxSeq);
    this.state = {
      ...this.state,
      pending_ops: this.mockOutboxQueue.length,
      pending_span: this.mockOutboxQueue.length ? this.state.pending_span : null,
      last_sync_at: syncedAt ?? new Date().toISOString(),
      last_error: null,
      fail_streak: 0,
      phase: this.state.enabled ? "running" : "paused",
    };
  }

  async cloudApplyPull(items: CloudPullItemInput[], latestSeq: number, syncedAt?: string): Promise<PullReport> {
    if (!this.mockDataKey) throw new Error("尚未登入私鐵手帳雲端帳號。");
    const sorted = [...items].sort((a, b) => a.server_seq - b.server_seq);
    const changed = new Set<string>();
    let objects = 0;
    let appliedOps = 0;
    let skippedOps = 0;
    let maxHlc: string | null = null;
    let safeSeq = this.state.cloud_last_seq ?? 0;

    for (const item of sorted) {
      if (item.device_id === this.state.device_id) {
        safeSeq = Math.max(safeSeq, item.server_seq);
        continue;
      }
      const plain = await mockOpenBytes(this.mockDataKey, item.client_key, item.ciphertext_b64);
      const parsed = JSON.parse(new TextDecoder().decode(plain)) as {
        hlc_to?: string;
        ops?: Array<{ hlc: string; tbl: string; row_id: string; op: "upsert" | "delete"; cols: Record<string, unknown> }>;
      };
      objects += 1;
      for (const op of parsed.ops ?? []) {
        const key = `${op.tbl}:${op.row_id}`;
        if (op.op === "delete") {
          this.mockRecords.delete(key);
          changed.add(op.tbl);
          appliedOps += 1;
          continue;
        }
        const cur = this.mockRecords.get(key) ?? { tbl: op.tbl, row_id: op.row_id, cols: {}, cellHlcs: {} };
        let touched = false;
        for (const [col, val] of Object.entries(op.cols)) {
          const prevHlc = cur.cellHlcs[col] ?? "";
          if (op.hlc > prevHlc) {
            cur.cols[col] = val;
            cur.cellHlcs[col] = op.hlc;
            touched = true;
          }
        }
        this.mockRecords.set(key, cur);
        if (touched) {
          changed.add(op.tbl);
          appliedOps += 1;
        } else {
          skippedOps += 1;
        }
      }
      if (parsed.hlc_to && (!maxHlc || parsed.hlc_to > maxHlc)) {
        maxHlc = parsed.hlc_to;
      }
      safeSeq = Math.max(safeSeq, item.server_seq);
    }

    safeSeq = Math.max(safeSeq, latestSeq);
    seedHlc(maxHlc);
    this.state = {
      ...this.state,
      cloud_last_seq: safeSeq,
      last_sync_at: syncedAt ?? new Date().toISOString(),
      last_error: null,
      fail_streak: 0,
      phase: this.state.enabled ? "running" : "paused",
    };
    return {
      ...EMPTY_PULL,
      objects,
      applied_ops: appliedOps,
      skipped_ops: skippedOps,
      changed_tables: Array.from(changed),
      max_hlc: maxHlc,
    };
  }

  async cloudRecordError(message: string): Promise<void> {
    this.state = {
      ...this.state,
      phase: "stopped",
      last_error: message,
      fail_streak: this.state.fail_streak + 1,
    };
  }

  async cloudSealSnapshot(kind: SnapshotKind = "manual", autoOnly = false): Promise<CloudSealedSnapshot | null> {
    if (!this.mockDataKey) throw new Error("尚未登入私鐵手帳雲端帳號。");
    if (autoOnly && this.state.last_cloud_snapshot_at) {
      const lastDay = todayKey(0, new Date(this.state.last_cloud_snapshot_at));
      if (lastDay === todayKey(0)) return null;
    }
    const at = new Date();
    const stamp = at.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
    const safeDev = (this.state.device_id || MOCK_DEVICE_ID).replace(/[^A-Za-z0-9._-]/g, "").slice(0, 64) || "dev";
    const key = `${stamp}_${safeDev}_${kind}.bin`;
    const tables: CloudSnapshot["tables"] = {};
    for (const rec of this.mockRecords.values()) {
      (tables[rec.tbl] ??= []).push({ ...rec.cols, id: rec.row_id });
    }
    const snapJson: CloudSnapshot = {
      exported_at: at.toISOString(),
      schema: this.state.schema,
      tables,
      columns: {},
    };
    const plain = new TextEncoder().encode(JSON.stringify(snapJson));
    const ciphertextB64 = await mockSealBytes(this.mockDataKey, key, plain);
    return {
      key,
      at: at.toISOString(),
      device_id: this.state.device_id,
      kind,
      size: ciphertextB64.length,
      ciphertext_b64: ciphertextB64,
    };
  }

  async cloudMarkSnapshot(atIso: string): Promise<void> {
    this.state = { ...this.state, last_cloud_snapshot_at: atIso };
  }

  async cloudOpenSnapshot(key: string, ciphertextB64: string): Promise<CloudSnapshot> {
    if (!this.mockDataKey) throw new Error("尚未登入私鐵手帳雲端帳號。");
    const cleanKey = key.split("/").pop() ?? key;
    const plain = await mockOpenBytes(this.mockDataKey, cleanKey, ciphertextB64);
    return JSON.parse(new TextDecoder().decode(plain)) as CloudSnapshot;
  }

  async cloudRestoreSnapshot(): Promise<never> {
    throw new Error("（預覽模式）雲端還原需要覆蓋本機資料庫並重新啟動 App，請在實體 App 中操作。");
  }
}

async function mockSealBytes(keyBytes: Uint8Array, aad: string, plain: Uint8Array): Promise<string> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const key = await crypto.subtle.importKey("raw", keyBytes as BufferSource, "AES-GCM", false, ["encrypt"]);
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(aad) },
      key,
      plain as BufferSource,
    ),
  );
  const out = new Uint8Array(iv.byteLength + cipher.byteLength);
  out.set(iv, 0);
  out.set(cipher, iv.byteLength);
  return base64UrlEncode(out);
}

async function mockOpenBytes(keyBytes: Uint8Array, aad: string, b64: string): Promise<Uint8Array> {
  const raw = base64UrlDecode(b64.trim());
  if (raw.byteLength <= 12) throw new Error("雲端加密資料格式不完整。");
  const iv = raw.slice(0, 12);
  const cipher = raw.slice(12);
  const key = await crypto.subtle.importKey("raw", keyBytes as BufferSource, "AES-GCM", false, ["decrypt"]);
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(aad) },
      key,
      cipher,
    );
    return new Uint8Array(plain);
  } catch {
    throw new Error("雲端加密資料無法用目前的帳號金鑰解開，請確認帳號密碼是否一致。");
  }
}

/* ═══════════════════════════════════════════════════════════════════════
   寫入層純函式（WP5 用）
   ═══════════════════════════════════════════════════════════════════════ */

/**
 * 會進 oplog 的表（settings 只有白名單 key）與 settings 白名單（D-1.1-3：核心只同步日界線）。
 * 並行地基起真相搬到 `./syncTables`（核心四張＋三線登記檔），這裡只轉出口，既有 import 路徑不必改。
 */
export type { SyncTable } from "./syncTables";
export { SYNC_SETTINGS_KEYS } from "./syncTables";

/**
 * 一筆待寫的 op（＝sync_outbox 一列）。cols 只放「主人資料」欄（契約 §7.4 白名單），
 * 快取（line_id／route_id 非根票）與推導（定期券的 scheduled_on、lazy today_position）**不放**。
 */
export interface OutboxOp {
  tbl: SyncTable;
  row_id: string;
  op: "upsert" | "delete";
  cols: Record<string, unknown>;
}

/** 一句 SQL＋它自己的 `$1..$k` 參數（局部編號；`runWriteBatch` 會重編成全域號） */
export interface WriteStmt {
  sql: string;
  args: unknown[];
}

/**
 * 一次公開 mutation 的累加器（WP5）：資料語句與 op 一路收集，最後 `runWriteBatch(db, b.stmts, b.ops)` 一次落。
 * 私有 helper（writeLog／stampOccurrence／dropOccurrence／…）收這個而不是自己 execute——
 * 「一次使用者手勢連動 3–4 張表」才有辦法落在同一個交易裡（寫入路徑盤點 §3(c)）。
 */
export interface WriteBatch {
  stmts: WriteStmt[];
  ops: OutboxOp[];
}

export function newWriteBatch(): WriteBatch {
  return { stmts: [], ops: [] };
}

/**
 * 寫入後通知（syncStore 去抖 2 秒跑一趟；Plan §6）。
 * `window.dispatchEvent(new CustomEvent(SYNC_WRITE_EVENT))`——資料層不知道 store 存在，只丟事件。
 */
export const SYNC_WRITE_EVENT = "ns:sync-write";

/* ── HLC ── */

let hlcLastMs = 0;
let hlcLastCount = 0;

/**
 * 產生 HLC 的**前 17 碼**（`<13位毫秒><4位hex計數>`）；device 尾碼由 SQL 端補
 * （`printf('%s-%s', $hlc, substr((SELECT value FROM sync_meta WHERE key='device_id'),1,8))`），
 * 這樣 TS 不必快取 device_id、加入同步的瞬間就對。程序內單調：同毫秒計數 +1；跨程序靠物理時鐘。
 * 啟動後第一次寫入前，WP5 應以 `seedHlc(MAX(hlc) FROM sync_outbox)` 餵一次種子（沒有列＝不餵）。
 */
export function nextHlc(nowMs: number = Date.now()): string {
  if (nowMs > hlcLastMs) {
    hlcLastMs = nowMs;
    hlcLastCount = 0;
  } else {
    hlcLastCount += 1;
    if (hlcLastCount > 0xffff) {
      hlcLastMs += 1;
      hlcLastCount = 0;
    }
  }
  return `${String(hlcLastMs).padStart(13, "0")}${hlcLastCount.toString(16).padStart(4, "0")}`;
}

/**
 * 種子能比本機時鐘超前多少（毫秒；同步引擎班 B2-6）。**與 Rust `src-tauri/src/sync/hlc.rs` 的 `MAX_DRIFT_MS` 同值**，改一邊要改兩邊。
 * 為什麼要上限：種子只升不降——一台時鐘飛到未來（或一顆壞物件帶了未來時戳），吃進去之後這台往後每筆寫入都跟著在
 * 「未來」，推上去又污染下一台，全家沒有出口。超過的照樣套用（不掉資料），只是不拿來當時鐘的種子。
 * 放寬到一天：本機時鐘落後時，正常的遠端時戳看起來也像未來，窄了會誤擋。
 */
export const HLC_MAX_DRIFT_MS = 24 * 60 * 60 * 1000;

/** hlc 的形狀：前 17 碼（13 位毫秒＋4 位小寫 hex）或完整 26 碼（再接 `-` 與 8 碼裝置尾碼）；同 Rust `hlc::is_valid` */
const HLC_SEED_SHAPE = /^\d{13}[0-9a-f]{4}(-.{8})?$/;

/**
 * 以本機已知最大 hlc（完整 26 碼或前 17 碼皆可）餵種子，保證之後產生的都比它大。
 * 形狀不對、或比 `nowMs + HLC_MAX_DRIFT_MS` 還遠的未來 ⇒ 不吃（B2-6；見 `HLC_MAX_DRIFT_MS`）。
 */
export function seedHlc(maxHlc: string | null | undefined, nowMs: number = Date.now()): void {
  if (!maxHlc || !HLC_SEED_SHAPE.test(maxHlc)) return;
  const ms = Number(maxHlc.slice(0, 13));
  const count = parseInt(maxHlc.slice(13, 17), 16);
  if (!Number.isFinite(ms) || !Number.isFinite(count)) return;
  if (ms > nowMs + HLC_MAX_DRIFT_MS) {
    console.warn(`[next-stop] 時戳超前本機時鐘一天以上，不拿來當時鐘種子：${maxHlc}`);
    return;
  }
  if (ms > hlcLastMs || (ms === hlcLastMs && count > hlcLastCount)) {
    hlcLastMs = ms;
    hlcLastCount = count;
  }
}

/** 完整 hlc 字串（含 device 尾碼）的比較：字典序即時序 */
export function compareHlc(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/* ── occurrences 確定性 id（uuid v5）── */

/** uuid v5 的 namespace（固定常數；兩台裝置對同一班算出同一個 id 的前提） */
export const OCCURRENCE_ID_NAMESPACE = "8d3a2b1e-6f4c-5a7b-9c8d-0e1f2a3b4c5d";

/**
 * `occurrences.id` ＝ uuid v5(namespace, `${nodeId}|${dueOn}`)。用 Web Crypto 的 SHA-1（Tauri WebView 是
 * secure context，`crypto.subtle` 可用；`?mock=1` 在 http://localhost 也可用）。
 */
export async function occurrenceId(nodeId: string, dueOn: string): Promise<string> {
  const ns = hexToBytes(OCCURRENCE_ID_NAMESPACE.replace(/-/g, ""));
  const name = new TextEncoder().encode(`${nodeId}|${dueOn}`);
  const buf = new Uint8Array(ns.length + name.length);
  buf.set(ns, 0);
  buf.set(name, ns.length);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-1", buf));
  const b = hash.slice(0, 16);
  b[6] = (b[6] & 0x0f) | 0x50; // version 5
  b[8] = (b[8] & 0x3f) | 0x80; // variant RFC 4122
  const h = bytesToHex(b);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/* ── 一筆 op → outbox＋cells 兩句 ── */

/**
 * 只在「這台已經加入過同步」時才真的插列（SQL 端判斷；TS 不留狀態）。
 *
 * 為什麼看 `joined` 而不是 `enabled`（v1.1.1 評審 B1 改判）：舊版看總開關，於是主人把開關關一下、
 * 改了十張票、再打開——那十張票在手機上永遠是舊的（狀態列卻寫「運行中」），而且副本會收到
 * 「父列從未建立」的子列 op，FK 在 COMMIT 時爆掉、游標卡死，之後什麼都拉不到。
 * 改看加入與否之後：關著＝只停網路，變更照記、開回來補送；`sync_reset_local` 清掉整張 sync_meta
 * 之後閘門自然關上，從沒加入過同步的桌機一列都不會多寫（鐵則「桌機既有行為零改變」照舊成立）。
 * v1.1.3：鍵名 `role` → `joined`（正本／副本退場；Rust `status()` 把舊 DB 的 `role` 一次性補成 `joined='1'`）。
 */
const JOINED_GATE = `EXISTS (SELECT 1 FROM sync_meta WHERE key = 'joined' AND value = '1')`;
const DEVICE_SUFFIX = `substr((SELECT value FROM sync_meta WHERE key = 'device_id'), 1, 8)`;

/**
 * 把一筆 op 展成兩句（局部編號 `$1..`）：
 *   ① `INSERT INTO sync_outbox(hlc, tbl, row_id, op, payload) SELECT … WHERE <gate>`
 *   ② `INSERT INTO sync_cells(tbl, row_id, col, hlc, device_id) SELECT … FROM (VALUES …) WHERE <gate>
 *       ON CONFLICT(tbl,row_id,col) DO UPDATE SET hlc=excluded.hlc, device_id=excluded.device_id WHERE excluded.hlc > sync_cells.hlc`
 * `hlc17`＝`nextHlc()` 的結果（同一批次裡多筆 op 可共用同一個 hlc17——同一次手勢＝同一時刻）。
 */
export function syncSideStatements(op: OutboxOp, hlc17: string): WriteStmt[] {
  const hlcExpr = (n: number) => `printf('%s-%s', $${n}, ${DEVICE_SUFFIX})`;
  const outbox: WriteStmt = {
    sql:
      `INSERT INTO sync_outbox (hlc, tbl, row_id, op, payload) ` +
      `SELECT ${hlcExpr(1)}, $2, $3, $4, $5 WHERE ${JOINED_GATE}`,
    args: [hlc17, op.tbl, op.row_id, op.op, JSON.stringify(op.cols)],
  };
  const cols = Object.keys(op.cols);
  if (!cols.length) return [outbox];
  // VALUES 每列：(tbl, row_id, col, hlc17)；device 尾碼由 SELECT 端一次補
  const rows = cols.map((_, i) => `($1, $2, $${i + 4}, $3)`).join(",");
  const cells: WriteStmt = {
    sql:
      `INSERT INTO sync_cells (tbl, row_id, col, hlc, device_id) ` +
      `SELECT column1, column2, column3, printf('%s-%s', column4, ${DEVICE_SUFFIX}), (SELECT value FROM sync_meta WHERE key = 'device_id') ` +
      `FROM (VALUES ${rows}) WHERE ${JOINED_GATE} ` +
      `ON CONFLICT(tbl, row_id, col) DO UPDATE SET hlc = excluded.hlc, device_id = excluded.device_id WHERE excluded.hlc > sync_cells.hlc`,
    args: [op.tbl, op.row_id, hlc17, ...cols],
  };
  return [outbox, cells];
}

/* ── 同步表的存在檢查＋HLC 種子（每個 session 一次）── */

/** 三張同步表的名字（0004 建；缺任一張＝這顆 DB 還沒升到 schema 4） */
const SYNC_TABLES = ["sync_meta", "sync_outbox", "sync_cells"] as const;

let syncTablesReady: Promise<boolean> | null = null;

/**
 * 第一次寫入前做兩件事，之後整個 session 快取結果：
 *   ① 確認 0004 的三張表都在。**缺表就一律不產同步語句**——否則整批（含資料語句）會一起失敗，
 *      等於「同步沒開卻把既有功能弄壞」。理論上 plugin-sql 載入時一定跑過 migration，
 *      但備份還原／手動換 DB 檔這類路徑不在我們手上，這一道是保命閥（任務書「或表不存在」）。
 *   ② `seedHlc(MAX(hlc))`（outbox 與 cells 各取一次最大值）——重開 App 後產生的 hlc 仍比上次大，
 *      即使系統時鐘被往回調（契約 §2.3）。
 */
async function probeSyncTables(db: Database): Promise<boolean> {
  try {
    const found = await db.select<{ n: number }[]>(
      `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ($1, $2, $3)`,
      [...SYNC_TABLES],
    );
    if ((found[0]?.n ?? 0) < SYNC_TABLES.length) return false;
    const max = await db.select<{ m: string | null }[]>(
      `SELECT MAX(h) AS m FROM (SELECT MAX(hlc) AS h FROM sync_outbox UNION ALL SELECT MAX(hlc) AS h FROM sync_cells)`,
    );
    seedHlc(max[0]?.m);
    return true;
  } catch {
    // 讀 sqlite_master 都失敗＝DB 本身有問題，讓資料語句自己去撞真正的錯誤，同步語句不添亂
    return false;
  }
}

/** 同步表在不在（快取；第一次呼叫順便餵 HLC 種子） */
export function ensureSyncTables(db: Database): Promise<boolean> {
  if (!syncTablesReady) syncTablesReady = probeSyncTables(db);
  return syncTablesReady;
}

/** 測試／probe 用：忘掉快取，下次寫入重新探一次 */
export function resetSyncTablesProbe(): void {
  syncTablesReady = null;
}

/* ── sync_meta／sync_outbox 的 TS 端讀寫（診斷與 probe 用）── */
/* 正式的 push 由 Rust 直接讀這兩張表（契約 §7.4）；這裡這幾支是給 scripts/probes 與未來
   UI 診斷用的同形介面，語義與 Rust 端逐點對齊，不是第二條生產路徑。 */

/** 讀一個 sync_meta 值；沒有列＝null */
export async function readSyncMeta(db: Database, key: string): Promise<string | null> {
  const rows = await db.select<{ value: string }[]>(`SELECT value FROM sync_meta WHERE key = $1`, [key]);
  return rows[0]?.value ?? null;
}

/** 寫一個 sync_meta 值（upsert） */
export async function writeSyncMeta(db: Database, key: string, value: string): Promise<void> {
  await db.execute(
    `INSERT INTO sync_meta (key, value) VALUES ($1, $2) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, value],
  );
}

/** 同步總開關（`enabled='1'` 才算開；無列＝關） */
export async function isSyncEnabled(db: Database): Promise<boolean> {
  return (await readSyncMeta(db, "enabled")) === "1";
}

/** sync_outbox 一列（payload 仍是 JSON 字串，與 Rust 端同形） */
export interface OutboxRow {
  seq: number;
  hlc: string;
  tbl: string;
  row_id: string;
  op: "upsert" | "delete";
  payload: string;
  created_at: string;
}

/** 取一批待上傳 op（seq 遞增；LIMIT 與 Rust push 同為 2000） */
export function takeOutbox(db: Database, limit = 2000): Promise<OutboxRow[]> {
  return db.select<OutboxRow[]>(
    `SELECT seq, hlc, tbl, row_id, op, payload, created_at FROM sync_outbox ORDER BY seq ASC LIMIT $1`,
    [limit],
  );
}

/** push 成功後清掉已上傳的部分（含 maxSeq） */
export async function clearOutboxThrough(db: Database, maxSeq: number): Promise<void> {
  await db.execute(`DELETE FROM sync_outbox WHERE seq <= $1`, [maxSeq]);
}

/** 待上傳筆數（UI 的 pending_ops 同義） */
export async function countOutbox(db: Database): Promise<number> {
  const rows = await db.select<{ n: number }[]>(`SELECT COUNT(*) AS n FROM sync_outbox`);
  return rows[0]?.n ?? 0;
}

/* ── 一次 execute 的交易批次 ── */

/** 把一句的 `$k` 全部加上 offset（`$1`→`$(1+offset)`）；只動 `$數字`，不碰字串字面值（本專案 SQL 沒有 `$` 字面值） */
export function renumber(sql: string, offset: number): string {
  return offset === 0 ? sql : sql.replace(/\$(\d+)/g, (_, n: string) => `$${Number(n) + offset}`);
}

/** 組成單一 query 字串：`BEGIN IMMEDIATE; s1; s2; …; COMMIT;`＋合併後的 args（供測試與 runWriteBatch 共用） */
export function composeBatch(stmts: WriteStmt[]): WriteStmt {
  const parts: string[] = ["BEGIN IMMEDIATE"];
  const args: unknown[] = [];
  for (const s of stmts) {
    parts.push(renumber(s.sql, args.length));
    args.push(...s.args);
  }
  parts.push("COMMIT");
  return { sql: parts.join(";\n") + ";", args };
}

/**
 * 資料語句＋（每筆 op 的）同步語句，一次 execute、同一交易。
 * 失敗：先 `recoverOpenTransaction(db)`，再把原錯誤丟回去（呼叫端的錯誤處理與現在一樣）。
 * 成功：丟 `SYNC_WRITE_EVENT`（有 op 才丟；純快取寫入不吵 syncStore）。
 */
export async function runWriteBatch(db: Database, stmts: WriteStmt[], ops: OutboxOp[]): Promise<void> {
  if (!stmts.length && !ops.length) return;
  // 缺表（舊 DB／還原中途）＝當作沒有 op；有表才產同步語句，加入與否由 SQL 端的 WHERE EXISTS 再判一次
  const withSync = ops.length ? await ensureSyncTables(db) : false;
  if (!stmts.length && !withSync) return;
  const hlc17 = withSync ? nextHlc() : "";
  const all = [...stmts];
  if (withSync) for (const op of ops) all.push(...syncSideStatements(op, hlc17));
  const batch = composeBatch(all);
  try {
    await db.execute(batch.sql, batch.args);
  } catch (e) {
    await recoverOpenTransaction(db);
    throw e;
  }
  if (withSync && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(SYNC_WRITE_EVENT));
  }
}

/**
 * 批次中途失敗後，那條連線會留著未收的交易（sqlx 歸還 pool 時不會替我們 ROLLBACK；已讀 `pool/connection.rs`）。
 * 連續 ROLLBACK 最多 10 次（pool 上限 10 條、idle 佇列 FIFO ⇒ 逐次輪到每一條）；成功一次＝找到了，停。
 * 其餘的 ROLLBACK 會回「cannot rollback - no transaction is active」，吞掉。
 */
export async function recoverOpenTransaction(db: Database): Promise<void> {
  for (let i = 0; i < 10; i++) {
    try {
      await db.execute("ROLLBACK");
      return;
    } catch {
      /* 這條連線沒有開著的交易，換下一條 */
    }
  }
}

/* ── 小工 ── */

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(text: string): Uint8Array {
  const pad = text.length % 4 === 0 ? "" : "=".repeat(4 - (text.length % 4));
  const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/") + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
