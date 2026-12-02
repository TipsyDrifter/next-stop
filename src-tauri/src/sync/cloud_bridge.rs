//! 官方雲端帳號同步橋接層——將前端 `CloudSyncClient`（HTTP 單次增量游標 ＋ WebSocket 即時推播）
//! 無縫對接至本機既有的 SQLite HLC 欄位級 LWW 同步引擎（零新業務 SQL Migration）。
//!
//! 設計契約：
//!   * 憑證標識：`credstore` 存入 `endpoint = "official://cloud-sync"`、`data_key_b64`、`device_id`、`root = "v1"`。
//!   * 舊庫無損遷移：`sync_cloud_activate(..., SeedOrMerge)` 呼叫 `engine::stamp_missing_cells` ＋
//!     `engine::snapshot_into_outbox`，把本機全部 30 張業務表與白名單設定補戳並排入 `sync_outbox`。
//!   * 加密封裝相容：沿用 `OplogObject` JSON → `crypto::seal`（zstd level 3 ＋ XChaCha20-Poly1305，AAD = `client_key`），
//!     拉回後以 `crypto::open` 解密解壓並逐包交由 `engine::apply_object` 套用與重算快取。

use base64::engine::general_purpose::{STANDARD as B64_STD, URL_SAFE_NO_PAD as B64_URL};
use base64::Engine as _;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sqlx::{Pool, Row, Sqlite};
use std::collections::{BTreeMap, BTreeSet};
use tauri::{AppHandle, Manager};

use super::credstore::{self, SyncCredentials};
use super::crypto;
use super::engine::{
    self, BusyGuard, Op, OpKind, OplogHead, OplogObject, PullReport, RestoreChoice, SyncState,
    OPLOG_VERSION, PUSH_BATCH, UNREADABLE_OBJECT,
};
use super::hlc;
use super::snapshot::{self, SnapshotContent, SnapshotEntry, SnapshotKind, STAMP_FMT};
use super::tables::Registry;
use super::SCHEMA_VERSION;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CloudActivateMode {
    SeedOrMerge,
    AdoptRemote,
}

#[derive(Debug, Clone, Serialize)]
pub struct CloudInspectReport {
    pub local_alive: u64,
    pub pending_ops: u64,
    pub had_legacy_r2: bool,
    pub current_epoch: Option<String>,
    pub cloud_last_seq: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct CloudActivateReport {
    pub epoch: String,
    pub device_id: String,
    pub local_alive: u64,
    pub snapshot_ops: u64,
    pub cloud_last_seq: u64,
    pub export_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudPreparedItem {
    pub client_key: String,
    pub hlc_from: String,
    pub hlc_to: String,
    pub schema_version: u32,
    pub ciphertext_b64: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct CloudPreparedPush {
    pub epoch: String,
    pub items: Vec<CloudPreparedItem>,
    pub max_seq: i64,
    pub total_ops: u64,
    pub has_more: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CloudPullItemInput {
    pub server_seq: u64,
    pub epoch: String,
    pub device_id: String,
    pub client_key: String,
    pub hlc_from: String,
    pub hlc_to: String,
    pub schema_version: u32,
    pub ciphertext_b64: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct CloudSealedSnapshot {
    pub key: String,
    pub at: String,
    pub device_id: String,
    pub kind: SnapshotKind,
    pub size: u64,
    pub ciphertext_b64: String,
}

fn decode_any_b64(raw: &str) -> Result<Vec<u8>, String> {
    let trimmed = raw.trim();
    B64_URL
        .decode(trimmed)
        .or_else(|_| B64_STD.decode(trimmed))
        .map_err(|_| "雲端加密資料格式不完整，無法讀取。".to_string())
}

fn load_official_creds(app: &AppHandle) -> Result<(SyncCredentials, [u8; crypto::KEY_LEN]), String> {
    let creds = credstore::load(app)?.ok_or_else(|| "尚未登入私鐵手帳雲端帳號。".to_string())?;
    if !credstore::is_official_cloud(&creds) {
        return Err("目前尚未啟用官方雲端帳號同步。".into());
    }
    let key = crypto::key_from_b64(&creds.data_key_b64)?;
    Ok((creds, key))
}

pub async fn inspect_local(app: &AppHandle) -> Result<CloudInspectReport, String> {
    let pool = engine::pool(app).await?;
    let creds = credstore::load(app).ok().flatten();
    let had_legacy_r2 = creds.as_ref().is_some_and(|c| !credstore::is_official_cloud(c));
    inspect_local_pool(&pool, had_legacy_r2).await
}

pub(crate) async fn inspect_local_pool(
    pool: &Pool<Sqlite>,
    had_legacy_r2: bool,
) -> Result<CloudInspectReport, String> {
    let local_alive = engine::local_alive_count(pool).await?;
    let pending_ops: i64 = sqlx::query("SELECT COUNT(*) AS n FROM sync_outbox")
        .fetch_one(pool)
        .await
        .map_err(engine::db_err)?
        .try_get("n")
        .map_err(engine::db_err)?;
    let meta = engine::meta_all(pool).await?;
    let current_epoch = meta.get("epoch").filter(|s| !s.is_empty()).cloned();
    let cloud_last_seq = meta
        .get("cloud_last_seq")
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    Ok(CloudInspectReport {
        local_alive,
        pending_ops: pending_ops.max(0) as u64,
        had_legacy_r2,
        current_epoch,
        cloud_last_seq,
    })
}

pub async fn activate(
    app: &AppHandle,
    epoch: String,
    device_id: String,
    data_key_b64: String,
    mode: CloudActivateMode,
) -> Result<CloudActivateReport, String> {
    let Some(st) = app.try_state::<SyncState>() else {
        return Err("同步功能還在準備中，請稍後再試。".into());
    };
    let Some(_busy) = BusyGuard::acquire(&st.busy) else {
        return Err("同步正在進行中，請稍候再試。".into());
    };
    let epoch = epoch.trim().to_string();
    let device_id = device_id.trim().to_string();
    if epoch.is_empty() || device_id.is_empty() {
        return Err("雲端帳號同步參數不完整，請重新登入後再試。".into());
    }
    let _ = crypto::key_from_b64(&data_key_b64)?;

    let pool = engine::pool(app).await?;
    let prev_creds = credstore::load(app).ok().flatten();
    let prev_official = prev_creds.as_ref().is_some_and(credstore::is_official_cloud);
    let meta = engine::meta_all(&pool).await?;
    let local_alive = engine::local_alive_count(&pool).await?;

    let mut export_path: Option<String> = None;
    let mut orphans: (u64, Option<String>) = (0, None);
    if mode == CloudActivateMode::AdoptRemote {
        if cfg!(mobile) && local_alive > 0 {
            export_path = Some(engine::export_full_json(app, &pool).await?);
        }
        orphans = engine::export_outbox_orphans(
            app,
            &pool,
            &device_id,
            meta.get("epoch").map(String::as_str).unwrap_or(""),
            &epoch,
        )
        .await?;
    }

    credstore::save(
        app,
        &SyncCredentials {
            endpoint: credstore::OFFICIAL_CLOUD_ENDPOINT.to_string(),
            bucket: "official".to_string(),
            access_key_id: String::new(),
            secret_access_key: String::new(),
            root: credstore::DEFAULT_ROOT.to_string(),
            data_key_b64,
            salt_b64: None,
            device_id: Some(device_id.clone()),
            data_key_next_b64: None,
            recovery_wrap_b64: None,
            recovery_salt_b64: None,
        },
    )?;

    let report = activate_pool(
        &pool,
        &epoch,
        &device_id,
        mode,
        prev_official,
        export_path,
        orphans,
    )
    .await?;

    st.set_gate(None);
    st.clear_bucket_meta_done();
    Ok(report)
}

pub(crate) async fn activate_pool(
    pool: &Pool<Sqlite>,
    epoch: &str,
    device_id: &str,
    mode: CloudActivateMode,
    prev_official: bool,
    export_path: Option<String>,
    orphans: (u64, Option<String>),
) -> Result<CloudActivateReport, String> {
    let meta = engine::meta_all(pool).await?;
    let local_alive = engine::local_alive_count(pool).await?;
    let prev_epoch = meta.get("epoch").filter(|s| !s.is_empty()).map(String::as_str);
    let was_same_official_epoch =
        prev_official && prev_epoch == Some(epoch) && meta.get("joined").map(String::as_str) == Some("1");
    let old_dev = meta.get("device_id").cloned().unwrap_or_default();

    match mode {
        CloudActivateMode::AdoptRemote => {
            let mut tx = pool.begin().await.map_err(engine::db_err)?;
            engine::wipe_local_data(&mut tx).await?;
            sqlx::query(engine::EPOCH_SCOPED_META)
                .execute(&mut *tx)
                .await
                .map_err(engine::db_err)?;
            sqlx::query("DELETE FROM sync_meta WHERE key IN ('cloud_inflight_max_seq','cloud_inflight_hlc_to')")
                .execute(&mut *tx)
                .await
                .map_err(engine::db_err)?;
            engine::meta_set(&mut *tx, "joined", "1").await?;
            engine::meta_set(&mut *tx, "enabled", "1").await?;
            engine::meta_set(&mut *tx, "epoch", epoch).await?;
            engine::meta_set(&mut *tx, "root", credstore::DEFAULT_ROOT).await?;
            engine::meta_set(&mut *tx, "device_id", device_id).await?;
            engine::meta_set(&mut *tx, "cloud_last_seq", "0").await?;
            engine::meta_set(&mut *tx, "last_error", "").await?;
            if orphans.0 > 0 {
                engine::meta_set(&mut *tx, "last_orphans_count", &orphans.0.to_string()).await?;
                engine::meta_set(
                    &mut *tx,
                    "last_orphans_path",
                    orphans.1.as_deref().unwrap_or(""),
                )
                .await?;
                engine::meta_set(&mut *tx, "last_orphans_at", &engine::now_iso()).await?;
            }
            if let Some(p) = export_path.as_deref() {
                engine::meta_set(&mut *tx, "last_export_path", p).await?;
                engine::meta_set(&mut *tx, "last_export_at", &engine::now_iso()).await?;
            }
            tx.commit().await.map_err(engine::db_err)?;
            engine::reset_fail_streak(pool).await?;
            Ok(CloudActivateReport {
                epoch: epoch.to_string(),
                device_id: device_id.to_string(),
                local_alive,
                snapshot_ops: 0,
                cloud_last_seq: 0,
                export_path,
            })
        }
        CloudActivateMode::SeedOrMerge => {
            let mut tx = pool.begin().await.map_err(engine::db_err)?;
            if !old_dev.is_empty() && old_dev != device_id {
                sqlx::query("UPDATE sync_cells SET device_id = ? WHERE device_id = ?")
                    .bind(device_id)
                    .bind(&old_dev)
                    .execute(&mut *tx)
                    .await
                    .map_err(engine::db_err)?;
            }
            if !was_same_official_epoch {
                sqlx::query("DELETE FROM sync_outbox")
                    .execute(&mut *tx)
                    .await
                    .map_err(engine::db_err)?;
                sqlx::query(engine::EPOCH_SCOPED_META)
                    .execute(&mut *tx)
                    .await
                    .map_err(engine::db_err)?;
                sqlx::query("DELETE FROM sync_meta WHERE key IN ('cloud_inflight_max_seq','cloud_inflight_hlc_to')")
                    .execute(&mut *tx)
                    .await
                    .map_err(engine::db_err)?;
                engine::meta_set(&mut *tx, "cloud_last_seq", "0").await?;
            }
            engine::stamp_missing_cells(&mut tx, device_id).await?;
            engine::meta_set(&mut *tx, "joined", "1").await?;
            engine::meta_set(&mut *tx, "enabled", "1").await?;
            engine::meta_set(&mut *tx, "epoch", epoch).await?;
            engine::meta_set(&mut *tx, "root", credstore::DEFAULT_ROOT).await?;
            engine::meta_set(&mut *tx, "device_id", device_id).await?;
            engine::meta_set(&mut *tx, "last_error", "").await?;
            tx.commit().await.map_err(engine::db_err)?;

            let snapshot_ops = if !was_same_official_epoch {
                engine::snapshot_into_outbox(pool, device_id).await?
            } else {
                0
            };
            engine::reset_fail_streak(pool).await?;
            let cloud_last_seq = if was_same_official_epoch {
                meta.get("cloud_last_seq")
                    .and_then(|s| s.parse::<u64>().ok())
                    .unwrap_or(0)
            } else {
                0
            };
            Ok(CloudActivateReport {
                epoch: epoch.to_string(),
                device_id: device_id.to_string(),
                local_alive,
                snapshot_ops,
                cloud_last_seq,
                export_path: None,
            })
        }
    }
}

pub async fn prepare_push(app: &AppHandle, max_batches: Option<u32>) -> Result<CloudPreparedPush, String> {
    let Some(st) = app.try_state::<SyncState>() else {
        return Err("同步功能還在準備中，請稍後再試。".into());
    };
    let Some(_busy) = BusyGuard::acquire(&st.busy) else {
        return Err("同步正在進行中，請稍候再試。".into());
    };
    let (creds, data_key) = load_official_creds(app)?;
    let pool = engine::pool(app).await?;
    let meta = engine::meta_all(&pool).await?;
    let epoch = meta
        .get("epoch")
        .filter(|s| !s.is_empty())
        .cloned()
        .ok_or_else(|| "這台的雲端同步紀元尚未初始化，請重新登入帳號。".to_string())?;
    let device_id = creds
        .device_id
        .filter(|d| !d.is_empty())
        .unwrap_or(engine::ensure_device_id(&pool).await?);
    prepare_push_pool(&pool, &data_key, &epoch, &device_id, max_batches.unwrap_or(25)).await
}

pub(crate) async fn prepare_push_pool(
    pool: &Pool<Sqlite>,
    data_key: &[u8; crypto::KEY_LEN],
    epoch: &str,
    device_id: &str,
    max_batches: u32,
) -> Result<CloudPreparedPush, String> {
    let batch_cap = (max_batches.clamp(1, 100) as i64) * PUSH_BATCH;
    let meta = engine::meta_all(pool).await?;
    let inflight_cap = meta
        .get("cloud_inflight_max_seq")
        .and_then(|s| s.parse::<i64>().ok());

    let mut rows = match inflight_cap {
        Some(cap) => sqlx::query(
            "SELECT seq, hlc, tbl, row_id, op, payload FROM sync_outbox WHERE seq <= ? ORDER BY seq ASC LIMIT ?",
        )
        .bind(cap)
        .bind(batch_cap + 1)
        .fetch_all(pool)
        .await
        .map_err(engine::db_err)?,
        None => sqlx::query(
            "SELECT seq, hlc, tbl, row_id, op, payload FROM sync_outbox ORDER BY seq ASC LIMIT ?",
        )
        .bind(batch_cap + 1)
        .fetch_all(pool)
        .await
        .map_err(engine::db_err)?,
    };

    if rows.is_empty() && inflight_cap.is_some() {
        sqlx::query("DELETE FROM sync_meta WHERE key IN ('cloud_inflight_max_seq','cloud_inflight_hlc_to')")
            .execute(pool)
            .await
            .map_err(engine::db_err)?;
        rows = sqlx::query(
            "SELECT seq, hlc, tbl, row_id, op, payload FROM sync_outbox ORDER BY seq ASC LIMIT ?",
        )
        .bind(batch_cap + 1)
        .fetch_all(pool)
        .await
        .map_err(engine::db_err)?;
    }

    if rows.is_empty() {
        return Ok(CloudPreparedPush {
            epoch: epoch.to_string(),
            items: Vec::new(),
            max_seq: 0,
            total_ops: 0,
            has_more: false,
        });
    }

    let mut has_more = (rows.len() as i64) > batch_cap;
    if has_more {
        rows.truncate(batch_cap as usize);
    } else if inflight_cap.is_some() {
        let extra = sqlx::query("SELECT 1 FROM sync_outbox WHERE seq > ? LIMIT 1")
            .bind(inflight_cap.unwrap_or(0))
            .fetch_optional(pool)
            .await
            .map_err(engine::db_err)?;
        has_more = extra.is_some();
    }

    let seen: BTreeMap<String, String> = meta
        .iter()
        .filter_map(|(k, v)| k.strip_prefix("seen:").map(|d| (d.to_string(), v.clone())))
        .collect();

    let mut items: Vec<CloudPreparedItem> = Vec::new();
    let mut overall_max_seq: i64 = 0;
    let mut overall_max_hlc = String::new();
    let mut total_ops: u64 = 0;

    for chunk in rows.chunks(PUSH_BATCH as usize) {
        let mut ops = Vec::with_capacity(chunk.len());
        let mut min_seq: i64 = i64::MAX;
        let mut max_seq: i64 = 0;
        for row in chunk {
            let seq: i64 = row.try_get("seq").map_err(engine::db_err)?;
            min_seq = min_seq.min(seq);
            max_seq = max_seq.max(seq);
            let payload: String = row.try_get("payload").map_err(engine::db_err)?;
            let cols: Map<String, Value> = serde_json::from_str(&payload)
                .map_err(|_| "待同步的修改裡有一筆格式損壞，請稍後重試。".to_string())?;
            let kind: String = row.try_get("op").map_err(engine::db_err)?;
            ops.push(Op {
                hlc: row.try_get("hlc").map_err(engine::db_err)?,
                tbl: row.try_get("tbl").map_err(engine::db_err)?,
                row_id: row.try_get("row_id").map_err(engine::db_err)?,
                op: if kind == "delete" {
                    OpKind::Delete
                } else {
                    OpKind::Upsert
                },
                cols,
            });
        }
        overall_max_seq = overall_max_seq.max(max_seq);
        total_ops += ops.len() as u64;

        let hlc_from = ops.iter().map(|o| o.hlc.clone()).min().unwrap_or_default();
        let hlc_to = ops.iter().map(|o| o.hlc.clone()).max().unwrap_or_default();
        if hlc_to > overall_max_hlc {
            overall_max_hlc = hlc_to.clone();
        }
        let client_key = format!("v1/{epoch}/{device_id}/seq-{min_seq}-{max_seq}.bin");
        let obj = OplogObject {
            version: OPLOG_VERSION,
            epoch: epoch.to_string(),
            device_id: device_id.to_string(),
            hlc_from: hlc_from.clone(),
            hlc_to: hlc_to.clone(),
            schema: SCHEMA_VERSION,
            seen: seen.clone(),
            ops,
        };
        let plain =
            serde_json::to_vec(&obj).map_err(|_| "無法整理待上傳的同步資料，請稍後再試。".to_string())?;
        let blob = crypto::seal(data_key, &client_key, &plain)?;
        items.push(CloudPreparedItem {
            client_key,
            hlc_from,
            hlc_to,
            schema_version: SCHEMA_VERSION,
            ciphertext_b64: crypto::b64_encode(&blob),
        });
    }

    if inflight_cap.is_none() && overall_max_seq > 0 {
        let mut tx = pool.begin().await.map_err(engine::db_err)?;
        engine::meta_set(&mut *tx, "cloud_inflight_max_seq", &overall_max_seq.to_string()).await?;
        engine::meta_set(&mut *tx, "cloud_inflight_hlc_to", &overall_max_hlc).await?;
        tx.commit().await.map_err(engine::db_err)?;
    }

    Ok(CloudPreparedPush {
        epoch: epoch.to_string(),
        items,
        max_seq: overall_max_seq,
        total_ops,
        has_more,
    })
}

pub async fn ack_push(
    app: &AppHandle,
    max_seq: i64,
    synced_at: Option<String>,
) -> Result<(), String> {
    let Some(st) = app.try_state::<SyncState>() else {
        return Err("同步功能還在準備中，請稍後再試。".into());
    };
    let Some(_busy) = BusyGuard::acquire(&st.busy) else {
        return Err("同步正在進行中，請稍候再試。".into());
    };
    let pool = engine::pool(app).await?;
    let at = synced_at
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(engine::now_iso);
    ack_push_pool(&pool, max_seq, &at).await
}

pub(crate) async fn ack_push_pool(
    pool: &Pool<Sqlite>,
    max_seq: i64,
    synced_at: &str,
) -> Result<(), String> {
    let meta = engine::meta_all(pool).await?;
    let hlc_to = meta.get("cloud_inflight_hlc_to").cloned().unwrap_or_default();
    let prev_push = meta.get("last_push_hlc").cloned().unwrap_or_default();

    let mut tx = pool.begin().await.map_err(engine::db_err)?;
    if max_seq > 0 {
        sqlx::query("DELETE FROM sync_outbox WHERE seq <= ?")
            .bind(max_seq)
            .execute(&mut *tx)
            .await
            .map_err(engine::db_err)?;
    }
    if !hlc_to.is_empty() && hlc_to > prev_push {
        engine::meta_set(&mut *tx, "last_push_hlc", &hlc_to).await?;
    }
    engine::meta_set(&mut *tx, "last_sync_at", synced_at).await?;
    sqlx::query("DELETE FROM sync_meta WHERE key IN ('cloud_inflight_max_seq','cloud_inflight_hlc_to')")
        .execute(&mut *tx)
        .await
        .map_err(engine::db_err)?;
    tx.commit().await.map_err(engine::db_err)?;
    engine::clear_error(pool).await
}

pub async fn apply_pull(
    app: &AppHandle,
    items: Vec<CloudPullItemInput>,
    latest_seq: u64,
    synced_at: Option<String>,
) -> Result<PullReport, String> {
    let Some(st) = app.try_state::<SyncState>() else {
        return Err("同步功能還在準備中，請稍後再試。".into());
    };
    let Some(_busy) = BusyGuard::acquire(&st.busy) else {
        return Ok(PullReport {
            objects: 0,
            applied_ops: 0,
            skipped_ops: 0,
            gated: false,
            changed_tables: Vec::new(),
            busy: true,
            conflicts: 0,
            max_hlc: None,
            skipped_missing: 0,
            notices: Vec::new(),
        });
    };
    let (creds, data_key) = load_official_creds(app)?;
    let pool = engine::pool(app).await?;
    let my_device_id = creds
        .device_id
        .filter(|d| !d.is_empty())
        .unwrap_or(engine::ensure_device_id(&pool).await?);
    let at = synced_at
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(engine::now_iso);

    match apply_pull_pool(&pool, &data_key, &my_device_id, items, latest_seq, &at, Some(&st)).await {
        Ok(report) => Ok(report),
        Err(e) => {
            engine::record_error(&pool, &e).await;
            Err(e)
        }
    }
}

pub(crate) async fn apply_pull_pool(
    pool: &Pool<Sqlite>,
    data_key: &[u8; crypto::KEY_LEN],
    my_device_id: &str,
    mut items: Vec<CloudPullItemInput>,
    latest_seq: u64,
    synced_at: &str,
    st: Option<&SyncState>,
) -> Result<PullReport, String> {
    let mut report = PullReport {
        objects: 0,
        applied_ops: 0,
        skipped_ops: 0,
        gated: false,
        changed_tables: Vec::new(),
        busy: false,
        conflicts: 0,
        max_hlc: None,
        skipped_missing: 0,
        notices: Vec::new(),
    };

    let meta = engine::meta_all(pool).await?;
    let prev_seq = meta
        .get("cloud_last_seq")
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    // 首次從 0 拉齊歷史時若本機原本全空則不產生舊併發通知；日常增量拉取則照實落進 merge_notices
    let has_cells = sqlx::query("SELECT 1 FROM sync_cells LIMIT 1")
        .fetch_optional(pool)
        .await
        .map_err(engine::db_err)?
        .is_some();
    let persist_notices = prev_seq > 0 || has_cells;

    items.sort_by_key(|i| i.server_seq);
    let mut safe_seq = prev_seq;
    let mut tables: BTreeSet<String> = BTreeSet::new();
    let now_ms = hlc::now_ms();

    for item in &items {
        if item.device_id == my_device_id {
            safe_seq = safe_seq.max(item.server_seq);
            continue;
        }
        let blob = decode_any_b64(&item.ciphertext_b64)?;
        let plain = crypto::open(data_key, &item.client_key, &blob)
            .map_err(|_| "雲端加密資料無法用目前的帳號金鑰解開，請確認帳號密碼是否一致。".to_string())?;

        let head: OplogHead =
            serde_json::from_slice(&plain).map_err(|_| UNREADABLE_OBJECT.to_string())?;
        if engine::head_blocks(&head) {
            if let Some(st) = st {
                st.set_gate(Some(head.schema));
            }
            report.gated = true;
            // 停在較新版本封包之前，不把 cloud_last_seq 推過它，確保更新 App 後能無損重拉
            break;
        }

        let obj: OplogObject =
            serde_json::from_slice(&plain).map_err(|_| UNREADABLE_OBJECT.to_string())?;
        let outcome = engine::apply_object(pool, &obj, &item.client_key, my_device_id).await?;
        if persist_notices && !outcome.notices.is_empty() {
            if let Err(e) = engine::merge_notices_push(pool, &outcome.notices).await {
                eprintln!("[sync:cloud_pull] merge_notices_push failed: {e}");
            }
            report.notices.extend(outcome.notices);
        }

        report.objects += 1;
        report.applied_ops += outcome.applied;
        report.skipped_ops += outcome.skipped;
        report.skipped_missing += outcome.skipped_missing;
        report.conflicts += outcome.conflicts;
        tables.extend(outcome.changed);

        if hlc::within_drift(&obj.hlc_to, now_ms, hlc::MAX_DRIFT_MS)
            && report.max_hlc.as_deref().unwrap_or("") < obj.hlc_to.as_str()
        {
            report.max_hlc = Some(obj.hlc_to.clone());
        }
        safe_seq = safe_seq.max(item.server_seq);
    }

    if !report.gated {
        if let Some(st) = st {
            st.set_gate(None);
        }
        safe_seq = safe_seq.max(latest_seq);
    }

    let mut tx = pool.begin().await.map_err(engine::db_err)?;
    engine::meta_set(&mut *tx, "cloud_last_seq", &safe_seq.to_string()).await?;
    engine::meta_set(&mut *tx, "last_sync_at", synced_at).await?;
    if report.skipped_missing > 0 {
        let prev_skipped = meta
            .get("skipped_missing_total")
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0);
        engine::meta_set(
            &mut *tx,
            "skipped_missing_total",
            &(prev_skipped + report.skipped_missing).to_string(),
        )
        .await?;
    }
    tx.commit().await.map_err(engine::db_err)?;

    if !report.gated {
        engine::clear_error(pool).await?;
    }
    report.changed_tables = tables.into_iter().collect();
    Ok(report)
}

pub async fn record_cloud_error(app: &AppHandle, message: String) -> Result<(), String> {
    let pool = engine::pool(app).await?;
    engine::record_error(&pool, &message).await;
    Ok(())
}

/* ── 官方雲端帳號快照封裝與解封（對接 `/v1/blobs/snapshot/<blob_key>`） ── */

/// 解析官方雲端快照鍵名 `<YYYYMMDDTHHMMSSZ>_<device_id>_<auto|manual|safety>.bin`
/// 支援 `device_id` 本身含底線（例如 `dev_xxxx`）或連字號（UUID）。
pub fn parse_cloud_snapshot_blob_key(blob_key: &str) -> Option<(DateTime<Utc>, String, SnapshotKind)> {
    let clean = blob_key.rsplit('/').next().unwrap_or(blob_key);
    let stem = clean.strip_suffix(".bin")?;
    let (stamp, rest) = stem.split_once('_')?;
    let (device_id, kind_str) = rest.rsplit_once('_')?;
    if device_id.is_empty() {
        return None;
    }
    let kind = SnapshotKind::parse(kind_str)?;
    let at = chrono::NaiveDateTime::parse_from_str(stamp, STAMP_FMT)
        .ok()?
        .and_utc();
    Some((at, device_id.to_string(), kind))
}

pub async fn seal_snapshot(
    app: &AppHandle,
    kind: Option<String>,
    auto_only_if_due: bool,
) -> Result<Option<CloudSealedSnapshot>, String> {
    let Some(st) = app.try_state::<SyncState>() else {
        return Err("同步功能還在準備中，請稍後再試。".into());
    };
    let Some(_busy) = BusyGuard::acquire(&st.busy) else {
        if auto_only_if_due {
            return Ok(None);
        }
        return Err("同步正在進行中，請稍候再試。".into());
    };
    let (creds, data_key) = load_official_creds(app)?;
    let pool = engine::pool(app).await?;
    if auto_only_if_due {
        let meta = engine::meta_all(&pool).await?;
        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
        if snapshot::already_snapshotted_today(
            meta.get("last_cloud_snapshot_day").map(String::as_str),
            &today,
        ) {
            return Ok(None);
        }
    }
    let parsed_kind = kind
        .as_deref()
        .map(|k| SnapshotKind::parse(k).ok_or_else(|| "備份類型不正確，請重新操作一次。".to_string()))
        .transpose()?
        .unwrap_or(if auto_only_if_due {
            SnapshotKind::Auto
        } else {
            SnapshotKind::Manual
        });
    let device_id = creds
        .device_id
        .filter(|d| !d.is_empty())
        .unwrap_or(engine::ensure_device_id(&pool).await?);
    let safe_dev: String = device_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        .take(64)
        .collect();
    let dev_part = if safe_dev.is_empty() { "device" } else { &safe_dev };
    let at = Utc::now();
    let blob_key = format!("{}_{}_{}.bin", at.format(STAMP_FMT), dev_part, parsed_kind.as_str());
    let text = engine::build_full_json(&pool, parsed_kind).await?;
    let blob = crypto::seal(&data_key, &blob_key, text.as_bytes())?;
    let at_iso = at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    Ok(Some(CloudSealedSnapshot {
        key: blob_key,
        at: at_iso,
        device_id,
        kind: parsed_kind,
        size: blob.len() as u64,
        ciphertext_b64: crypto::b64_encode(&blob),
    }))
}

pub async fn mark_snapshot_uploaded(app: &AppHandle, at_iso: String) -> Result<(), String> {
    let pool = engine::pool(app).await?;
    engine::meta_set(&pool, "last_cloud_snapshot_at", &at_iso).await?;
    engine::meta_set(
        &pool,
        "last_cloud_snapshot_day",
        &chrono::Local::now().format("%Y-%m-%d").to_string(),
    )
    .await
}

pub fn parse_snapshot_entries(
    blobs: Vec<(String, u64)>,
) -> Vec<SnapshotEntry> {
    let mut out: Vec<SnapshotEntry> = blobs
        .into_iter()
        .filter_map(|(key, size)| {
            parse_cloud_snapshot_blob_key(&key).map(|(at, device_id, kind)| SnapshotEntry {
                key,
                at: at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
                device_id,
                kind,
                size,
            })
        })
        .collect();
    out.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| b.key.cmp(&a.key)));
    out
}

pub async fn open_snapshot(
    app: &AppHandle,
    key: String,
    ciphertext_b64: String,
) -> Result<SnapshotContent, String> {
    let (_, data_key) = load_official_creds(app)?;
    let clean_key = key.rsplit('/').next().unwrap_or(&key);
    let blob = decode_any_b64(&ciphertext_b64)?;
    let plain = crypto::open(&data_key, clean_key, &blob)
        .map_err(|_| "目前的帳號金鑰無法解開這份雲端備份（可能已重設過密碼）。".to_string())?;
    let text = String::from_utf8(plain)
        .map_err(|_| "這份雲端備份的內容不完整，無法讀取。".to_string())?;
    snapshot::snapshot_content(Registry::production(), &text)
}

pub async fn restore_snapshot(
    app: &AppHandle,
    key: String,
    ciphertext_b64: String,
    choice: RestoreChoice,
    label: Option<String>,
) -> Result<(), String> {
    let Some(st) = app.try_state::<SyncState>() else {
        return Err("同步功能還在準備中，請稍後再試。".into());
    };
    let _busy = BusyGuard::acquire(&st.busy).ok_or_else(|| "同步正在進行中，請稍候再試。".to_string())?;
    let (creds, data_key) = load_official_creds(app)?;
    let clean_key = key.rsplit('/').next().unwrap_or(&key);
    if parse_cloud_snapshot_blob_key(clean_key).is_none() {
        return Err("這不是私鐵手帳的雲端備份，無法讀取。".into());
    }
    let blob = decode_any_b64(&ciphertext_b64)?;
    let plain = crypto::open(&data_key, clean_key, &blob)
        .map_err(|_| "目前的帳號金鑰無法解開這份雲端備份（可能已重設過密碼）。".to_string())?;
    let text = String::from_utf8(plain)
        .map_err(|_| "這份雲端備份的內容不完整，無法讀取。".to_string())?;
    snapshot::validate_full_json(&text)?;

    let pool = engine::pool(app).await?;
    let meta = engine::meta_all(&pool).await?;
    let device_id = creds
        .device_id
        .filter(|d| !d.is_empty())
        .unwrap_or(engine::ensure_device_id(&pool).await?);

    #[cfg(not(mobile))]
    crate::backup::safety_snapshot(app)
        .await
        .map_err(|e| format!("還原前先在本機留底失敗，已取消還原（{e}）"))?;

    let (orphan_ops, orphans_path) = engine::export_outbox_orphans(
        app,
        &pool,
        &device_id,
        meta.get("epoch").map(String::as_str).unwrap_or(""),
        "cloud-restore",
    )
    .await?;

    engine::mark_restore_with(app, choice, label, "restore")?;
    if let Err(e) = snapshot::import_full_json(&pool, &text, &device_id).await {
        engine::clear_restore_pending(app);
        return Err(e);
    }

    if let Some(path) = orphans_path.as_deref() {
        engine::meta_set(&pool, "last_orphans_count", &orphan_ops.to_string()).await?;
        engine::meta_set(&pool, "last_orphans_path", path).await?;
        engine::meta_set(&pool, "last_orphans_at", &engine::now_iso()).await?;
    }
    sqlx::query("DELETE FROM sync_outbox")
        .execute(&pool)
        .await
        .map_err(engine::db_err)?;

    tauri_plugin_ns_restart::restart_app(app)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
    use std::sync::atomic::{AtomicU32, Ordering};

    static TEST_SEQ: AtomicU32 = AtomicU32::new(0);

    async fn make_temp_pool(tag: &str) -> (Pool<Sqlite>, std::path::PathBuf) {
        let n = TEST_SEQ.fetch_add(1, Ordering::SeqCst);
        let path = std::env::temp_dir().join(format!(
            "ns-cloud-bridge-test-{tag}-{}-{n}.db",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);
        let pool = SqlitePoolOptions::new()
            .max_connections(2)
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(&path)
                    .create_if_missing(true)
                    .foreign_keys(true),
            )
            .await
            .unwrap();
        for m in crate::migrations::MIGRATIONS {
            sqlx::raw_sql(m.sql).execute(&pool).await.unwrap();
        }
        (pool, path)
    }

    async fn drop_temp_pool(pool: Pool<Sqlite>, path: std::path::PathBuf) {
        pool.close().await;
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn cloud_bridge_roundtrip_legacy_db_migration_and_pull() {
        tauri::async_runtime::block_on(async {
            let (pool_a, path_a) = make_temp_pool("devA").await;
            let (pool_b, path_b) = make_temp_pool("devB").await;

            // 裝置 A 已有舊資料庫紀錄（幹線＋路線＋車票＋旅客筆記）
            sqlx::query(
                "INSERT INTO nodes (id, kind, name, position, status, created_at, updated_at) \
                 VALUES ('line-1', 'line', '山手線', 0, 'todo', '2026-11-01T08:00:00.000Z', '2026-11-01T08:00:00.000Z')",
            )
            .execute(&pool_a)
            .await
            .unwrap();
            sqlx::query(
                "INSERT INTO nodes (id, kind, parent_id, line_id, name, position, status, created_at, updated_at) \
                 VALUES ('route-1', 'route', 'line-1', 'line-1', '日文自學', 0, 'doing', '2026-11-01T08:01:00.000Z', '2026-11-01T08:01:00.000Z')",
            )
            .execute(&pool_a)
            .await
            .unwrap();
            sqlx::query(
                "INSERT INTO nodes (id, kind, parent_id, line_id, route_id, name, position, status, created_at, updated_at) \
                 VALUES ('ticket-1', 'ticket', 'route-1', 'line-1', 'route-1', '背五十音平假名', 0, 'done', '2026-11-01T08:02:00.000Z', '2026-11-01T09:00:00.000Z')",
            )
            .execute(&pool_a)
            .await
            .unwrap();
            sqlx::query(
                "INSERT INTO notes (id, kind, title, body, noted_at, created_at, updated_at) \
                 VALUES ('note-1', 'note', '京都旅記', '鴨川散步 #旅行', '2026-11-02T10:00:00.000Z', '2026-11-02T10:00:00.000Z', '2026-11-02T10:00:00.000Z')",
            )
            .execute(&pool_a)
            .await
            .unwrap();

            let inspect_a = inspect_local_pool(&pool_a, true).await.unwrap();
            assert!(inspect_a.local_alive >= 4);
            assert!(inspect_a.had_legacy_r2);

            let data_key = crypto::random_data_key().unwrap();
            let epoch = "1764650000000";

            // 裝置 A 啟用官方雲端同步（SeedOrMerge）：自動補戳並排入 outbox
            let act_a = activate_pool(
                &pool_a,
                epoch,
                "dev-alpha-0001",
                CloudActivateMode::SeedOrMerge,
                false,
                None,
                (0, None),
            )
            .await
            .unwrap();
            assert!(act_a.snapshot_ops >= 4);

            // 裝置 A 封裝加密待推送封包並確認送出
            let prep = prepare_push_pool(&pool_a, &data_key, epoch, "dev-alpha-0001", 10)
                .await
                .unwrap();
            assert!(!prep.items.is_empty());
            assert_eq!(prep.total_ops, act_a.snapshot_ops);
            ack_push_pool(&pool_a, prep.max_seq, "2026-12-02T06:00:00.000Z")
                .await
                .unwrap();
            let after_ack = inspect_local_pool(&pool_a, false).await.unwrap();
            assert_eq!(after_ack.pending_ops, 0);

            // 裝置 B 啟用同一紀元並拉回解密套用
            activate_pool(
                &pool_b,
                epoch,
                "dev-beta-0002",
                CloudActivateMode::AdoptRemote,
                false,
                None,
                (0, None),
            )
            .await
            .unwrap();

            let pull_inputs: Vec<CloudPullItemInput> = prep
                .items
                .iter()
                .enumerate()
                .map(|(idx, it)| CloudPullItemInput {
                    server_seq: (idx + 1) as u64,
                    epoch: epoch.to_string(),
                    device_id: "dev-alpha-0001".to_string(),
                    client_key: it.client_key.clone(),
                    hlc_from: it.hlc_from.clone(),
                    hlc_to: it.hlc_to.clone(),
                    schema_version: it.schema_version,
                    ciphertext_b64: it.ciphertext_b64.clone(),
                })
                .collect();

            let pull_rep = apply_pull_pool(
                &pool_b,
                &data_key,
                "dev-beta-0002",
                pull_inputs,
                prep.items.len() as u64,
                "2026-12-02T06:00:02.000Z",
                None,
            )
            .await
            .unwrap();
            assert!(!pull_rep.gated);
            assert!(pull_rep.applied_ops >= 4);
            assert!(pull_rep.changed_tables.contains(&"nodes".to_string()));
            assert!(pull_rep.changed_tables.contains(&"notes".to_string()));

            let ticket_name: String = sqlx::query("SELECT name FROM nodes WHERE id = 'ticket-1'")
                .fetch_one(&pool_b)
                .await
                .unwrap()
                .try_get("name")
                .unwrap();
            assert_eq!(ticket_name, "背五十音平假名");

            let note_title: String = sqlx::query("SELECT title FROM notes WHERE id = 'note-1'")
                .fetch_one(&pool_b)
                .await
                .unwrap()
                .try_get("title")
                .unwrap();
            assert_eq!(note_title, "京都旅記");

            drop_temp_pool(pool_a, path_a).await;
            drop_temp_pool(pool_b, path_b).await;
        });
    }

    #[test]
    fn snapshot_blob_key_parses_both_uuid_and_underscored_device_id() {
        let k1 = "20261202T054713Z_dev_1a2b3c4d_manual.bin";
        let (_, dev1, kind1) = parse_cloud_snapshot_blob_key(k1).expect("應支援含底線的 device_id");
        assert_eq!(dev1, "dev_1a2b3c4d");
        assert_eq!(kind1, SnapshotKind::Manual);

        let k2 = "20261202T054713Z_3f9c2b1e-0000-4000-8000-000000000000_auto.bin";
        let (_, dev2, kind2) = parse_cloud_snapshot_blob_key(k2).expect("應支援 UUID device_id");
        assert_eq!(dev2, "3f9c2b1e-0000-4000-8000-000000000000");
        assert_eq!(kind2, SnapshotKind::Auto);
    }
}
