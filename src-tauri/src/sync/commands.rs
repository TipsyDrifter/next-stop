//! 同步的 `#[tauri::command]`（v1.1.3 契約 §4；invoke 名稱＝函式名，參數名＝JS args 物件的鍵）。
//!
//! v1.1.3 改了什麼（契約 §4.1 對照表；契約席 2026-09-21）：
//!   * `sync_configure` **拿掉** → `sync_join`（單一入口：填憑證→先列桶→第一台／直接拉／問一次／重接）。
//!   * `sync_apply_pairing_code` **改名** `sync_decode_pairing_code`（降為便利：只解碼回四欄，無副作用）。
//!   * `sync_begin_new_epoch` **改名** `sync_finish_restore`（讀標記檔的 choice：回到過去／接上現在）。
//!   * 新增 `sync_change_passphrase`（兩層鑰匙：重包 `<root>/KEY`）、`sync_restore_choice`（對話框的選擇先落檔）。
//!   * 其餘（status／set_enabled／push／pull／reset_local／make_pairing_code／adopt_epoch／read_wizard_env）同名。
//!
//! **v1.1.4（契約席 2026-09-22；契約 §4）**：`sync_change_passphrase` 多一個 `rotate: bool`（勾了「同時換掉資料鑰匙」
//!   走七步輪替）；新增六支——`sync_cloud_snapshot_now`／`sync_cloud_snapshot_auto`／`sync_cloud_snapshot_list`／
//!   `sync_cloud_restore`（雲端備份，殼在這裡、機制在 `snapshot.rs`）、`sync_finish_rotation`（boot 續跑換鑰匙）。
//!   既有 command 名一個都不改。（當時的 `sync_export_to_file` 由失物招領的 `export_write_picked` 取代後移除。）
//!
//! **v1.1.5（契約席 2026-09-25；契約 §5）**：`sync_join` 的 `input` 多 `recovery_code`（與密語二選一）；新增兩支——
//!   `sync_recovery_generate`（只回一次碼）／`sync_recovery_clear`。`SyncStatus` 多 `fail_streak`／`recovery_set`／
//!   `needs_passphrase`／`notif_asked`。既有 command 名一個都不改；通知不經 command（JS 直接叫外掛）。
//!
//! **v1.1.6（契約席 2026-09-28；重新開始契約 §3.1）**：新增一支 `sync_start_over`（〈備份與還原〉危險區的
//!   「只清這台」／「所有裝置一起重新開始」；機制在 `engine::start_over`）。`sync_finish_restore` 的回傳多 `reason`
//!   （restore／reset）。`SyncStatus` 不加欄、既有 command 名一個都不改。共二十二支。
//!
//! **主線③（2026-10-18；同步復活提示契約 §3.2）**：新增一支 `sync_ack_merges`（同步頁「知道了」：清掉
//!   `sync_meta.merge_notices`、回最新 status）。`SyncStatus`／`PullReport` 多 `notices`；既有 command 名一個都不改。累計二十四支（上一段 v1.1.6 的「共二十二支」是當時少數了一支，`sync/mod.rs` 與 `lib.rs` 的二十三支才是實數）。
//!
//! 全部回 `Result<T, String>`，Err 一律**人話**（沿 backup.rs 的口吻），且**不夾帶憑證、密語與復原碼**。
//! 兩端（桌機／Android）都註冊（`lib.rs` 兩份 `generate_handler!`）。
//!
//! 這一層只做三件事：把 JS 的 args 轉成 engine 的型別、呼叫 engine、把結果原樣回去。
//! 所有判斷（雲端空不空、本機空不空、血統對不對、in-flight、LWW）都在 engine——command 薄一點，換 engine 不必動這裡。

use serde::Deserialize;
use tauri::AppHandle;

use super::cloud_bridge::{
    self, CloudActivateMode, CloudActivateReport, CloudInspectReport, CloudPreparedPush,
    CloudPullItemInput, CloudSealedSnapshot,
};
use super::engine::{
    self, AdoptReport, JoinArgs, JoinMode, JoinReport, PairingFields, PassphraseReport, PullReport, PushReport,
    RestoreChoice, RestoreReport, RotationReport, SyncStatus, WizardEnv,
};
/// v1.1.6：型別定義在 engine（`start_over` 的參數），這裡 re-export 讓 command 的簽名自己讀得懂
pub use super::engine::StartOverScope;
use super::recovery::{self, RecoveryReport};
use super::snapshot::{self, SnapshotContent, SnapshotEntry, SnapshotKind};

/// `sync_join` 的參數（JS：`invoke("sync_join", { input: {...} })`；契約 §4.2）。**不 derive Debug**。
#[derive(Deserialize)]
pub struct JoinInput {
    pub endpoint: String,
    pub bucket: String,
    pub access_key_id: String,
    pub secret_access_key: String,
    /// 第一台＝設定它；其餘＝用它拆 KEY（或舊血統直接派生，契約 §7 ⑤）
    pub passphrase: String,
    /// 省略＝`v1`；沙盒用 `v1-sb-<run>`（DEV 版表單才露出）
    pub root: Option<String>,
    /// 兩邊都有料且第一次呼叫沒帶 ⇒ 回 `needs_choice`；UI 問完再帶回來
    pub mode: Option<JoinMode>,
    /// **v1.1.5（契約 §4.6）**：「忘記密語？用復原碼」——與 `passphrase` **二選一**（帶了碼就把密語留白）。
    /// 引擎先 `recovery::normalize`（校驗碼、不打網路），再用碼拆 `<root>/RECOVERY` 取資料鑰匙，其餘同正規 join；
    /// 成功後 `sync_meta.needs_passphrase='1'`（UI 導去〈密語〉頁設新密語）。省略／空字串＝正規路。
    #[serde(default)]
    pub recovery_code: Option<String>,
}

impl From<JoinInput> for JoinArgs {
    fn from(i: JoinInput) -> Self {
        JoinArgs {
            endpoint: i.endpoint,
            bucket: i.bucket,
            access_key_id: i.access_key_id,
            secret_access_key: i.secret_access_key,
            passphrase: i.passphrase,
            root: i.root,
            mode: i.mode,
            recovery_code: i.recovery_code.filter(|c| !c.trim().is_empty()),
        }
    }
}

/// 讀狀態（契約 §4.3）。副作用只有三件、值變了才寫：`schema_gate`、`role`→`joined` 遷移、device_id 快取回寫。
#[tauri::command]
pub async fn sync_status(app: AppHandle) -> Result<SyncStatus, String> {
    engine::status(&app).await
}

/// 單一入口「加入同步」（契約 §4.2）。回 `needs_choice` 時本機零改變，UI 問完帶 `mode` 再呼叫一次。
#[tauri::command]
pub async fn sync_join(app: AppHandle, input: JoinInput) -> Result<JoinReport, String> {
    engine::join(&app, input.into()).await
}

/// v1.1.4 修正席（產品評審 B1）：**用新密語重新加入**——四欄沿用鑰匙圈現成那組，只帶密語。
/// 走的就是 `sync_join`（回 `needs_choice` 時同樣要帶 `mode` 再呼叫一次），所以回傳型別一樣。
#[tauri::command]
pub async fn sync_rejoin(
    app: AppHandle,
    passphrase: String,
    mode: Option<JoinMode>,
) -> Result<JoinReport, String> {
    engine::rejoin(&app, &passphrase, mode).await
}

/// 改密語（契約 §4.4）：只重包 `<root>/KEY`，資料不重傳；舊血統升級後第一次＝封存（`sealed_first_time`）。
/// v1.1.4：`rotate=true`（JS 可省略＝false）⇒ 連資料鑰匙一起換（七步輪替，契約 §5）；此時 `current` 必填。
#[tauri::command]
pub async fn sync_change_passphrase(
    app: AppHandle,
    current: String,
    next: String,
    rotate: Option<bool>,
) -> Result<PassphraseReport, String> {
    engine::change_passphrase(&app, &current, &next, rotate.unwrap_or(false)).await
}

/* ── v1.1.4 雲端備份（契約 §4；機制在 snapshot.rs） ── */

/// 立即拍一份快照上雲。`kind` 省略＝`manual`（JS：`invoke("sync_cloud_snapshot_now", { kind: "manual" })`）。
#[tauri::command]
pub async fn sync_cloud_snapshot_now(app: AppHandle, kind: Option<String>) -> Result<SnapshotEntry, String> {
    let kind = kind
        .as_deref()
        .map(|k| SnapshotKind::parse(k).ok_or_else(|| "備份類型不正確，請重新操作一次。".to_string()))
        .transpose()?
        .unwrap_or(SnapshotKind::Manual);
    let pool = engine::pool(&app).await?;
    snapshot::upload(&app, &pool, kind).await
}

/// 每日一份（TS `runCycle` 成功後叫；引擎判「今天拍過就回 null」）。
#[tauri::command]
pub async fn sync_cloud_snapshot_auto(app: AppHandle) -> Result<Option<SnapshotEntry>, String> {
    let pool = engine::pool(&app).await?;
    snapshot::upload_auto(&app, &pool).await
}

/// 列出 `<root>/snapshots/`（只 list 不下載；新到舊）。
#[tauri::command]
pub async fn sync_cloud_snapshot_list(app: AppHandle) -> Result<Vec<SnapshotEntry>, String> {
    let pool = engine::pool(&app).await?;
    snapshot::list(&app, &pool).await
}

/// 讀一份雲端快照的內容（失物招領 §3.1，撿回單筆）：下載、拆封、驗證；**不碰資料庫、不留底、不重啟**。
/// JS：`invoke("sync_cloud_snapshot_read", { key })`。快照比 App 新 ⇒ Err「請先更新」。
#[tauri::command]
pub async fn sync_cloud_snapshot_read(app: AppHandle, key: String) -> Result<SnapshotContent, String> {
    snapshot::cloud_snapshot_read(&app, &key).await
}

/// `sync_cloud_restore` 的參數（JS：`invoke("sync_cloud_restore", { input: { key, choice, label } })`）
#[derive(Deserialize)]
pub struct CloudRestoreInput {
    /// 列表回來的完整物件鍵
    pub key: String,
    /// 回到過去／接上現在——與桌機本機還原同義（契約 §6）
    pub choice: RestoreChoice,
    /// 給 EPOCH.bin 的 `label` 與改正待ち文案（UI 組「雲端快照 9/22 14:03」）
    pub label: Option<String>,
}

/// 從雲端快照還原：留底 → 匯入 → 寫既有還原標記 → `app.restart()`。成功**不會回來**；失敗＝本機零改變或已留底。
#[tauri::command]
pub async fn sync_cloud_restore(app: AppHandle, input: CloudRestoreInput) -> Result<(), String> {
    snapshot::cloud_restore(&app, &input.key, input.choice, input.label).await
}

/// 資料匯出（失物招領 §4）：把前端組好的 JSON／zip（base64）寫到使用者在存檔畫面選的位置。
/// JS：`invoke("export_write_picked", { target, base64 })`。`target`＝`plugin-dialog` `save()` 回的路徑（桌機）或 `content://`（手機）。
/// 不看鑰匙圈、不碰資料庫——內容完全由前端組。寫不進去就回人話 Err，不退回私有資料夾。
#[tauri::command]
pub async fn export_write_picked(app: AppHandle, target: String, base64: String) -> Result<(), String> {
    snapshot::export_write_picked(&app, &target, &base64)
}

/// boot 看到 `status.rotation_stage` 就叫：從標記記錄的階段續跑換鑰匙（提交點之前＝回滾）。
#[tauri::command]
pub async fn sync_finish_rotation(app: AppHandle) -> Result<RotationReport, String> {
    engine::finish_rotation(&app).await
}

/* ── v1.1.5 復原碼（契約 §5；機制在 recovery.rs） ── */

/// 產生（或重新產生＝舊碼作廢）復原碼：PUT `<root>/RECOVERY`、`sync_meta.recovery_set='1'`。
/// **碼只在這一次回傳裡出現**（不存本機、不進 log）；之後 `sync_status` 只回 `recovery_set`。
#[tauri::command]
pub async fn sync_recovery_generate(app: AppHandle) -> Result<RecoveryReport, String> {
    recovery::set_recovery(&app).await
}

/// 作廢復原碼：DELETE `<root>/RECOVERY`、`sync_meta.recovery_set='0'`。桶裡本來就沒有＝成功（冪等）。
#[tauri::command]
pub async fn sync_recovery_clear(app: AppHandle) -> Result<(), String> {
    recovery::clear_recovery(&app).await
}

/// 還原對話框的選擇先落檔（契約 §4.5／§6 步驟 2）；`choice` 為 null ⇒ 清掉。鑰匙圈缺 ⇒ Err（UI 據此不問）。
#[tauri::command]
pub async fn sync_restore_choice(
    app: AppHandle,
    choice: Option<RestoreChoice>,
    label: Option<String>,
) -> Result<(), String> {
    engine::restore_choice(&app, choice, label)
}

/// 重啟後的還原收尾（契約 §6 步驟 5）：past＝開新紀元（**不 push**，TS 接著叫 `sync_push`）；present＝只清游標。
#[tauri::command]
pub async fn sync_finish_restore(app: AppHandle) -> Result<RestoreReport, String> {
    engine::finish_restore(&app).await
}

/// 總開關（enabled '0'|'1'）。關＝不 push 不 pull、TS 端 outbox／cells 照記（SQL 端 WHERE EXISTS 看 `joined`）。
#[tauri::command]
pub async fn sync_set_enabled(app: AppHandle, enabled: bool) -> Result<SyncStatus, String> {
    engine::set_enabled(&app, enabled).await
}

#[tauri::command]
pub async fn sync_push(app: AppHandle) -> Result<PushReport, String> {
    engine::push(&app).await
}

#[tauri::command]
pub async fn sync_pull(app: AppHandle) -> Result<PullReport, String> {
    engine::pull(&app).await
}

/// 重設本機（③重新加入的「拿掉」）：清 credstore（**含身分**）、sync_outbox、sync_cells、整張 sync_meta、enabled='0'。
/// 不碰 nodes／work_logs／occurrences／settings，不碰雲端。放回去＝再按「加入同步」＝新的一台。
#[tauri::command]
pub async fn sync_reset_local(app: AppHandle) -> Result<SyncStatus, String> {
    engine::reset_local(&app).await
}

/// v1.1.6：〈備份與還原〉危險區「重新開始」（契約 §2）。
/// JS：`invoke("sync_start_over", { scope: "this_device" | "all_devices" })`。
/// 成功**不會回來**（`restart_app`：Android 前景重啟、其餘 `app.restart()`）；Err＝零改變（或只多了一份留底），字串是人話、TS 不再包一層。
/// 兩殼都註冊——桌機沒加入也要能「只清這台」（此時純本機、不打網路）。
#[tauri::command]
pub async fn sync_start_over(app: AppHandle, scope: StartOverScope) -> Result<(), String> {
    engine::start_over(&app, scope).await
}

/// 主線③（契約 §3.2）：同步頁「知道了」——清掉 `sync_meta.merge_notices`，回最新 status。
/// JS：`invoke("sync_ack_merges")`。兩殼都註冊。
#[tauri::command]
pub async fn sync_ack_merges(app: AppHandle) -> Result<SyncStatus, String> {
    engine::ack_merges(&app).await
}

/// 任何已加入的裝置都能產配對碼（契約 §4.6；payload v2：憑證＋root＋epoch，不含鹽與身分）。
#[tauri::command]
pub async fn sync_make_pairing_code(app: AppHandle) -> Result<String, String> {
    engine::make_pairing_code(&app).await
}

/// 解配對碼回四欄填表（**無副作用**；v1／v2 都吃）。主人照樣按「加入同步」。
#[tauri::command]
pub async fn sync_decode_pairing_code(_app: AppHandle, code: String) -> Result<PairingFields, String> {
    engine::decode_pairing_code(&code)
}

/// 改正待ち→「改用那份」：未推的 outbox 先匯出 JSON、清資料表與同步表、換上 pending_epoch。
/// 不 pull（TS 接著叫 `sync_pull` 拉全量）。沒有 pending_epoch 時回 Err。
#[tauri::command]
pub async fn sync_adopt_epoch(app: AppHandle) -> Result<AdoptReport, String> {
    engine::adopt_epoch(&app).await
}

/// 桌機：讀精靈寫的 `%LOCALAPPDATA%/NextStop/r2.env`，回四欄填表（主人仍要自己按「加入」）。手機回 Err。
#[tauri::command]
pub async fn sync_read_wizard_env(app: AppHandle) -> Result<WizardEnv, String> {
    engine::read_wizard_env(&app)
}

/* ── 官方雲端帳號同步橋接（對接 CloudSyncClient HTTP 單次增量游標 ＋ WebSocket 推播） ── */

#[tauri::command(rename_all = "snake_case")]
pub async fn sync_cloud_inspect_local(app: AppHandle) -> Result<CloudInspectReport, String> {
    cloud_bridge::inspect_local(&app).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn sync_cloud_activate(
    app: AppHandle,
    epoch: String,
    device_id: String,
    data_key_b64: String,
    mode: CloudActivateMode,
) -> Result<CloudActivateReport, String> {
    cloud_bridge::activate(&app, epoch, device_id, data_key_b64, mode).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn sync_cloud_prepare_push(
    app: AppHandle,
    max_batches: Option<u32>,
) -> Result<CloudPreparedPush, String> {
    cloud_bridge::prepare_push(&app, max_batches).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn sync_cloud_ack_push(
    app: AppHandle,
    max_seq: i64,
    synced_at: Option<String>,
) -> Result<(), String> {
    cloud_bridge::ack_push(&app, max_seq, synced_at).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn sync_cloud_apply_pull(
    app: AppHandle,
    items: Vec<CloudPullItemInput>,
    latest_seq: u64,
    synced_at: Option<String>,
) -> Result<PullReport, String> {
    cloud_bridge::apply_pull(&app, items, latest_seq, synced_at).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn sync_cloud_record_error(app: AppHandle, message: String) -> Result<(), String> {
    cloud_bridge::record_cloud_error(&app, message).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn sync_cloud_seal_snapshot(
    app: AppHandle,
    kind: Option<String>,
    auto_only: Option<bool>,
) -> Result<Option<CloudSealedSnapshot>, String> {
    cloud_bridge::seal_snapshot(&app, kind, auto_only.unwrap_or(false)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn sync_cloud_mark_snapshot(app: AppHandle, at: String) -> Result<(), String> {
    cloud_bridge::mark_snapshot_uploaded(&app, at).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn sync_cloud_open_snapshot(
    app: AppHandle,
    key: String,
    ciphertext_b64: String,
) -> Result<SnapshotContent, String> {
    cloud_bridge::open_snapshot(&app, key, ciphertext_b64).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn sync_cloud_restore_snapshot(
    app: AppHandle,
    key: String,
    ciphertext_b64: String,
    choice: RestoreChoice,
    label: Option<String>,
) -> Result<(), String> {
    cloud_bridge::restore_snapshot(&app, key, ciphertext_b64, choice, label).await
}
