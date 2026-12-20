// 備份三件套（M3 ⑥）。v1.1.0 D-1.1-1 甲曾讓 Android 整組不編；收官磨光 Q2-a（使用者 10-28：雙端同等，
// 「不該有電腦有手機卻沒有的功能」）起**兩殼都編**：sqlx 直連＋`VACUUM INTO`＋app_config_dir 在 Android 一樣成立
// （plugin-sql 兩殼的 DB 都在 app_config_dir，見 db_gate::DB_FILE）。Android 做不到的兩件改用手機的做法：
// 第二備份位置（SAF 給的是 content:// URI，不是資料夾路徑）→「另存一份…」（backup_export_picked）；
// 從檔案還原的 content:// URI → 先複製進 App 暫存（backup_import_picked）再走同一條驗檔／還原。
mod backup;

// v1.1.1 同步地基（契約席 2026-09-18 立骨架、WP7 2026-09-18 填實作）：兩端都編（手機是 replica、桌機是 primary）。
// plugin 只 manage 一顆狀態（不碰 DB），八支 command 兩端都註冊——單向是 engine 內部的判斷，
// 不是「手機沒有 push 這支」；v1.1.2 開雙向時 TS 一行都不必改。
mod sync;

// 並行地基 甲1（契約 2026-09-29 §4）：migration 清單的唯一來源（含 `lf()` 與守門測試）。
// pub：清單與 `version_of` 是給 sync（`SCHEMA_VERSION`、同步表 spec 的 `since`）與 probe 讀的介面。
pub mod migrations;

// 主線④（接縫 #80）：降版閘門——plugin-sql 只在第一次 load 驗 migration，前端每次開庫前改先叫這裡驗。兩殼都編。
mod db_gate;

// 時刻表 ①a 補充契約（D-時-24／25）：桌機系統匣＋按 ✕ 縮到系統匣。全 App 的殼層行為，時刻表只透過
// `tray_set_status` 告訴它顯示什麼。手機沒有系統匣，整支不編（`desktop` cfg 由 tauri-build 設，與 `mobile` 互斥）。
#[cfg(desktop)]
mod motion_watch;
#[cfg(desktop)]
mod tray;

// 旅客筆記線 ⑤（契約 2026-10-16 §3.1／§3.5；接縫 #68 #2／#55）：全域鍵 Ctrl+Alt+N 叫出捕捉小窗、開機自啟、
// 存檔後把前景還給原本的 App。手機沒有這些，整支不編（與 tray 同一個 `desktop` cfg）。
#[cfg(desktop)]
mod capture;

// MCP 接口班（契約 2026-10-25 §3；D-主-90）：外部助理的本機端點（127.0.0.1＋金鑰），工具在 WebView 執行。
// 手機不編：Claude 手機版連不到手機本機（D-主-96）。
#[cfg(desktop)]
mod mcp;

// ⑨ 截止提醒（契約 2026-11-04 §5）：桌機自己送 toast，點了回 App 直達（外掛 2.3.3 沒有點擊回呼）。手機走 tt-notice 的鬧鐘，不編。
#[cfg(desktop)]
mod reminder_toast;

// ⑬ 外部入口（契約 2026-11-06）：`nextstop://` 連結的記憶體佇列與 Windows 登錄（external）、桌面小窗殼層（pin）。
// 手機走 tt-notice 的 `NsExternalOpenActivity` 與主畫面小工具，不編。
#[cfg(desktop)]
mod external;
#[cfg(desktop)]
mod pin;

/// `main.rs` 看到 `--mcp-stdio` 就叫這支（Claude 桌面版的 stdio 轉接；D-主-91），回傳行程結束碼。
#[cfg(desktop)]
pub fn run_mcp_stdio() -> i32 {
    mcp::run_stdio_bridge()
}

// G0 金樣（`sync/foundation_golden.rs`，凍結）以 `crate::lf` 呼叫——`lf()` 搬家後在原位置留一個別名。
#[cfg(test)]
use migrations::lf;

/// 私鐵手帳 · Next Stop — Tauri 入口
/// DB：sqlite:next-stop-v2.db（v2 彈性樹 schema；v0.1 的 next-stop.db 原地保留不讀）
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // sqlx Migrator：只跑 _sqlx_migrations 裡沒有的版本，已跑過的只驗 checksum
    // → 既有版本的 SQL 一個字都不能改（改了舊 DB 會啟動失敗），新東西一律新開一支。
    // 清單本體在 `migrations.rs`（唯一來源；新增＝尾端加一行）。
    let migrations = migrations::plugin_migrations();

    // 為什麼拆成 let 重綁而不是一路 `.plugin(...)` 串下去：`#[cfg]` 是「項目／陳述式」層級的屬性，
    // 貼不到鏈式呼叫的中間那一段（`.plugin(x)` 不是一個項目）。重綁同名 `builder` 是 Rust 裡
    // 做條件式 builder 的標準寫法，桌機編出來的鏈與 v1.0 逐字相同——桌機行為零改變。
    let builder = tauri::Builder::default();

    // 時刻表 ①a 補充契約 §2-7：單一執行個體，**必須是第一個 `.plugin`**（外掛 README：plugin 照加入順序跑，
    // 要確定它排第一）。原因看 2.4.5 原始碼 `platform_impl/windows.rs`：第二個執行個體是在**這支 plugin 的 setup** 裡
    // 發 WM_COPYDATA 給第一個、然後 `std::process::exit(0)`——排在後面的話，backup 的開機快照（VACUUM INTO）與
    // sql 的 migration 會先在第二個行程裡跑一次。鍵＝bundle identifier（mutex 名 `{identifier}-sim`），所以正式版、
    // 各線 dev（`.dev.timetable` 等）、沙盒（`sandbox.a`／`sandbox.b`）互不干擾。手機沒有這支（Cargo 只在桌機 target 拉）。
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
        // 第二次啟動＝叫出原本的視窗（可能正藏在系統匣），不開第二個。
        // ⑬ argv 帶 `nextstop://` 連結就走連結（由 external 決定要不要叫出視窗：発車／到着不叫）
        if !external::handle_argv(app, &argv) {
            tray::show_main_window(app);
        }
    }));

    // 旅客筆記 ⑤（契約 §3.5-②）：全域鍵 plugin 要在 setup 之前掛好，`capture::setup` 裡才能 register。
    // 排在 single-instance 之後（它必須是第一個 plugin，見上）。
    #[cfg(desktop)]
    let builder = capture::plugins(builder);

    // 時刻表 ①a 補充契約 §2-1、§2-6：桌機系統匣＋按 ✕ 縮到系統匣。
    //  * setup 建圖示；建不起來只記 log、App 照開（系統匣不是開 App 的前提）。
    //  * 只攔 label `main` 的 CloseRequested：先 hide 成功才 prevent_close——hide 失敗或系統匣根本沒建起來時
    //    放行舊的關閉（不然按 ✕ 視窗不動、又沒有系統匣可以「結束」，主人只剩工作管理員）。
    //  * 真的結束走系統匣「結束」→ `app.exit(0)`（tray.rs），收尾與舊的 ✕ 同一段（RunEvent::Exit → 各外掛 on_event）。
    #[cfg(desktop)]
    let builder = builder
        .setup(|app| {
            external::manage(app.handle());
            pin::manage(app.handle());
            // 旅客筆記 ⑤（契約 §3.5-⑤、0-14）：**必須是第一個有動作的**——主視窗在 tauri.conf.json 是 visible:false，
            // 「顯示」由它決定（沒帶 --minimized 就顯示）；排在 tray::init 之前，後面任何一步出錯都回不到隱藏。
            // capture::setup 自己永遠回 Ok，這個 Err 分支只是保險。
            // 上面兩支 manage 無副作用，排在前面是因為 capture 建 webview 會抽訊息，第二行程的連結可能先到。
            if let Err(e) = capture::setup(app.handle()) {
                eprintln!("[capture] setup：{e}");
            }
            if let Err(e) = tray::init(app.handle()) {
                eprintln!("[tray] 系統匣建立失敗（按 ✕ 會照舊直接關）：{e}");
            }
            // ⑬ 外部入口：收冷啟動連結＋寫 scheme 登錄；還原桌面小窗（上次開著就建）。都只 log，不擋啟動。
            if let Err(e) = external::setup(app.handle()) {
                eprintln!("[external] setup：{e}");
            }
            if let Err(e) = pin::setup(app.handle()) {
                eprintln!("[pin] setup：{e}");
            }
            motion_watch::start(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            // 旅客筆記 ⑤（契約 §3.5-④）：只認 capture 的 CloseRequested（攔成 hide）與 main 的 Focused(true)（熱鍵重試）；
            // 下面既有的 main CloseRequested 邏輯逐字不動。
            capture::on_window_event(window, event);
            pin::on_window_event(window, event); // ⑬ 只認 label pin（貼邊存位置、縮小停 webview、✕ 記成關）
            // v1.47 D-1.47-2：主視窗從系統匣喚醒或重新取得焦點時通知前端巡檢當日自動熱備份
            if window.label() == tray::MAIN_WINDOW {
                if let tauri::WindowEvent::Focused(true) = event {
                    use tauri::Emitter;
                    let _ = window.emit("backup-window-wake", ());
                }
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                use tauri::Manager;
                if window.label() != tray::MAIN_WINDOW || window.app_handle().tray_by_id(tray::TRAY_ID).is_none() {
                    return;
                }
                match window.hide() {
                    Ok(()) => api.prevent_close(),
                    Err(e) => eprintln!("[tray] 縮到系統匣失敗，照舊關閉：{e}"),
                }
            }
        });

    // M3 ⑥：備份 plugin 必須排在 sql plugin **之前**——PluginStore 是 Vec、依註冊順序
    // initialize_all，所以只有排在前面才能在 migration 跑之前拍到前一版 schema 的快照。
    // 收官磨光 Q2-a：兩殼都掛（手機也有開機自動備份）。
    let builder = builder.plugin(backup::init());

    let builder = builder.plugin(
        tauri_plugin_sql::Builder::default()
            .add_migrations("sqlite:next-stop-v2.db", migrations)
            .build(),
    );

    // v1.1.1：同步 plugin。排在 sql **之後**——它的 setup 只 app.manage() 一顆狀態，
    // 但 engine 取 pool 走的是 sql plugin 的 `DbInstances`，順序排後面語意才對（實際不依賴初始化順序）。
    let builder = builder.plugin(sync::init());

    // v1.1.4（契約 §6；WP-B）：檔案系統 plugin，**兩殼都掛**。
    // 唯一的用途是 Rust 端的 `FsExt::open`——手機「匯出到手機」拿到 SAF 的 `content://` URI 之後，
    // 只有這個 plugin 的 Android 實作能把它換成一個可寫的 fd（`std::fs` 打不開 content URI）。
    // JS 那十幾支 fs command 沒有給權限（capabilities 不含 `fs:*`），所以前端還是碰不到檔案系統。
    let builder = builder.plugin(tauri_plugin_fs::init());

    // v1.1.4：dialog plugin 從「只有桌機」改成**兩殼都掛**——手機要用它的 `save()`（Android 走 SAF 的
    // CreateDocument，主人自己挑「下載」之類看得到的位置）。查證：`download_dir()` 在 Android 回的是
    // app 專屬目錄，主人在檔案管理員看不到（docs/research/2026-09-22-v1.1.4-Android下載目錄寫入查證.md）。
    // 桌機這一行原本在下面的 `#[cfg(not(mobile))]` 區塊裡，搬上來兩殼共用；桌機的用法（選資料夾、選 .db）不變。
    let builder = builder.plugin(tauri_plugin_dialog::init());

    // v1.1.5（契約 §3；WP-B）：OS 通知，**兩殼都掛**。capabilities/default.json 只給 notify／is-permission-granted／
    // request-permission 三條、mobile.json 另加 create-channel（外掛 init 腳本覆寫 `window.Notification` 時會叫前兩支，
    // 所以一定要給）。只有 JS 端 `src/lib/notify.ts` 用它，Rust 端不叫；橫幅才是主力，通知失敗靜默。
    // 桌機零改變：沒加入同步就不會有告警，`notify.ts` 的外掛 import 是動態的、永不載入（init 腳本照常注入，無副作用）。
    let builder = builder.plugin(tauri_plugin_notification::init());

    // 時刻表 ①c（接縫 #23）：本地 plugin tt-notice，**兩殼都掛**；桌機是空殼。Android 的 Kotlin 命令由 tauri 轉發
    // （Rust 端沒有 handler），所以 `invoke_handler` 不加項；ACL 在 capabilities/mobile.json 的 `tt-notice:default`。
    let builder = builder.plugin(tauri_plugin_tt_notice::init());

    // 手機殼班 B5：本地 plugin ns-restart，**兩殼都掛**；桌機是空殼。還原／重新開始的重啟改叫
    // `tauri_plugin_ns_restart::restart_app()`（Android 走 Kotlin 前景重啟，其餘平台原樣 app.restart()）。
    // JS 平常不叫；ACL 在 capabilities/mobile.json 的 `ns-restart:default`（沙盒原型由 devtools 觸發用）。
    let builder = builder.plugin(tauri_plugin_ns_restart::init());

    // MCP 接口班：外部助理端點。setup 讀 mcp.json、起 127.0.0.1 server（埠被占用只記錯，App 照開）。
    #[cfg(desktop)]
    let builder = builder.plugin(mcp::init());

    #[cfg(not(mobile))]
    let builder = builder
        // 順序實證＋回歸護欄：這支空 plugin 排在 sql 之後，setup 時 `DbInstances` 必已就緒；
        // 與 backup::init() 那一行 log 對照，就能證明 plugin 是照註冊順序初始化的（不憑「應該是這樣」）。
        .plugin(backup::order_probe())
        // （v1.1.4 起 `tauri_plugin_dialog::init()` 搬到上面兩殼共用：桌機用它選資料夾／選 .db，
        //   手機用它的 `save()` 走 SAF 匯出。桌機這邊的行為一個字都沒變。）
        // `generate_handler!` 吃不下 `#[cfg]`（它要在編譯期把整份清單展開成一個 match），
        // 所以桌機／手機只能整句各寫一份；`invoke_handler` 又只能叫一次、後叫的會蓋掉先叫的。
        .invoke_handler(tauri::generate_handler![
            backup::backup_startup_report,
            backup::backup_now,
            backup::backup_ensure_daily,
            backup::backup_apply_policy,
            backup::backup_list,
            backup::backup_validate_file,
            backup::backup_restore,
            backup::reset_database_keep_settings,
            // 收官磨光 Q2-a：手機「從檔案還原／另存一份」的 SAF 兩支。桌機的 UI 不叫（桌機有第二位置與開資料夾），
            // 但一般路徑一樣走得通（FsExt 在桌機就是 std::fs）——兩殼同一份清單，沙盒也能在桌機上驗這兩支
            backup::backup_import_picked,
            backup::backup_export_picked,
            // v1.1.3 契約 §4.1：configure／apply_pairing_code／begin_new_epoch 退場，
            // 換成 join／decode_pairing_code／finish_restore，另加 change_passphrase／restore_choice。
            sync::commands::sync_status,
            sync::commands::sync_join,
            sync::commands::sync_rejoin,
            sync::commands::sync_change_passphrase,
            sync::commands::sync_restore_choice,
            sync::commands::sync_finish_restore,
            sync::commands::sync_set_enabled,
            sync::commands::sync_push,
            sync::commands::sync_pull,
            sync::commands::sync_reset_local,
            sync::commands::sync_make_pairing_code,
            sync::commands::sync_decode_pairing_code,
            sync::commands::sync_adopt_epoch,
            sync::commands::sync_read_wizard_env,
            // v1.1.4 契約 §4：雲端備份四支＋SAF 匯出＋換鑰匙續跑（兩殼都掛）
            sync::commands::sync_cloud_snapshot_now,
            sync::commands::sync_cloud_snapshot_auto,
            sync::commands::sync_cloud_snapshot_list,
            sync::commands::sync_cloud_restore,
            sync::commands::sync_finish_rotation,
            // v1.1.5 契約 §5：復原碼兩支（WP-A 填 recovery.rs；殼與註冊由契約席先立好）
            sync::commands::sync_recovery_generate,
            sync::commands::sync_recovery_clear,
            // v1.1.6 重新開始契約 §3.1：危險區「重新開始」（桌機沒加入也要能「只清這台」）
            sync::commands::sync_start_over,
            // 主線③ 同步復活提示契約 §3.2：同步頁「知道了」清掉兩台撞到的通知清單
            sync::commands::sync_ack_merges,
            // 官方雲端帳號同步橋接十支（兩殼都掛）
            sync::commands::sync_cloud_inspect_local,
            sync::commands::sync_cloud_activate,
            sync::commands::sync_cloud_prepare_push,
            sync::commands::sync_cloud_ack_push,
            sync::commands::sync_cloud_apply_pull,
            sync::commands::sync_cloud_record_error,
            sync::commands::sync_cloud_seal_snapshot,
            sync::commands::sync_cloud_mark_snapshot,
            sync::commands::sync_cloud_open_snapshot,
            sync::commands::sync_cloud_restore_snapshot,
            // 主線④ 降版閘門（接縫 #80）：前端每次開庫前先驗（兩殼都掛）
            db_gate::db_gate_check,
            // ── 旅客筆記線插槽（只有旅客筆記線在這一行下面加；桌機與手機兩份都要加）──
            // ⑤ 捕捉小窗（契約 §3.5-③、M-1）：五支，桌機限定（手機那份不加）
            capture::capture_hide,
            capture::capture_fit,
            capture::capture_status,
            capture::capture_set_hotkey, // ⑧ 自訂快捷鍵：換全域鍵
            capture::autostart_get,
            capture::autostart_set,
            // ── 時刻表線插槽 ──
            // ①a 補充契約 §2-8：系統匣顯示運行中（桌機限定；手機那份不加——手機沒有系統匣、tray mod 不編）
            tray::tray_set_status,
            // ── 售票口線插槽 ──
            // ── MCP 插槽（桌機限定；手機那份不加——mcp mod 不編）──
            mcp::commands::mcp_status,
            mcp::commands::mcp_set_access,
            mcp::commands::mcp_rotate_token,
            mcp::commands::mcp_register_tools,
            mcp::commands::mcp_reply,
            mcp::commands::mcp_recent,
            // ⑨ 截止提醒（桌機限定；手機那份不加——手機走 tt-notice 的 rem_sync）
            reminder_toast::reminder_toast,
            // 失物招領 §4 資料匯出：前端組好的 JSON／zip 寫到使用者選的位置（兩殼都掛）
            sync::commands::export_write_picked,
            // 失物招領 §3.1 撿回單筆：讀一份雲端快照的內容（兩殼都掛）
            sync::commands::sync_cloud_snapshot_read,
            // ⑬ 外部入口（桌機限定；手機那份不加——手機走 tt-notice 的 ext_*／widget_*）
            external::external_take,
            external::external_ack,
            external::external_scheme,
            external::external_show_main,
            pin::pin_status,
            pin::pin_set_visible,
            pin::pin_set_on_top,
            pin::pin_fit,
            motion_watch::motion_watch_state,
        ]);

    // 手機：同步二十四支（清單與桌機那份逐字相同）＋收官磨光 Q2-a 起的備份六支（重置那支是桌機 DEV 清場用，不掛）
    // ＋手機專用的 SAF 兩支（import／export_picked）。order_probe 同桌機：排在 sql 之後，證明註冊順序。
    #[cfg(mobile)]
    let builder = builder.plugin(backup::order_probe());
    #[cfg(mobile)]
    let builder = builder.invoke_handler(tauri::generate_handler![
        backup::backup_startup_report,
        backup::backup_now,
        backup::backup_ensure_daily,
        backup::backup_apply_policy,
        backup::backup_list,
        backup::backup_validate_file,
        backup::backup_restore,
        backup::backup_import_picked,
        backup::backup_export_picked,
        sync::commands::sync_status,
        sync::commands::sync_join,
        sync::commands::sync_rejoin,
        sync::commands::sync_change_passphrase,
        sync::commands::sync_restore_choice,
        sync::commands::sync_finish_restore,
        sync::commands::sync_set_enabled,
        sync::commands::sync_push,
        sync::commands::sync_pull,
        sync::commands::sync_reset_local,
        sync::commands::sync_make_pairing_code,
        sync::commands::sync_decode_pairing_code,
        sync::commands::sync_adopt_epoch,
        sync::commands::sync_read_wizard_env,
        sync::commands::sync_cloud_snapshot_now,
        sync::commands::sync_cloud_snapshot_auto,
        sync::commands::sync_cloud_snapshot_list,
        sync::commands::sync_cloud_restore,
        sync::commands::sync_finish_rotation,
        sync::commands::sync_recovery_generate,
        sync::commands::sync_recovery_clear,
        sync::commands::sync_start_over,
        sync::commands::sync_ack_merges,
        // 官方雲端帳號同步橋接十支（與桌機那份逐字相同）
        sync::commands::sync_cloud_inspect_local,
        sync::commands::sync_cloud_activate,
        sync::commands::sync_cloud_prepare_push,
        sync::commands::sync_cloud_ack_push,
        sync::commands::sync_cloud_apply_pull,
        sync::commands::sync_cloud_record_error,
        sync::commands::sync_cloud_seal_snapshot,
        sync::commands::sync_cloud_mark_snapshot,
        sync::commands::sync_cloud_open_snapshot,
        sync::commands::sync_cloud_restore_snapshot,
        // 主線④ 降版閘門（接縫 #80）
        db_gate::db_gate_check,
        // ── 旅客筆記線插槽（只有旅客筆記線在這一行下面加；桌機與手機兩份都要加）──
        // ── 時刻表線插槽 ──
        // ── 售票口線插槽 ──
        // 失物招領 §4 資料匯出（與桌機那份同一行）
        sync::commands::export_write_picked,
        // 失物招領 §3.1 撿回單筆（與桌機那份同一行）
        sync::commands::sync_cloud_snapshot_read,
    ]);

    // v1.1.2 D-1.1-6 甲：手機掃桌機的 QR（配對碼）。plugin 只在手機 target 有（Cargo 的 target 段），
    // 桌機沒相機也不掃碼。權限在 capabilities/mobile.json（barcode-scanner:allow-*），CAMERA 在 gen/android 的 Manifest。
    #[cfg(mobile)]
    let builder = builder.plugin(tauri_plugin_barcode_scanner::init());

    // opener 兩端都留（v1.1.1 同步分頁可能要開外部連結）；capabilities 兩邊都給 `opener:default`。
    let builder = builder.plugin(tauri_plugin_opener::init());

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|_app, _event| {
        // macOS 與 iOS 的 `nextstop://` 深層連結均透過 Apple Event / Scene 走 `RunEvent::Opened`
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = _event {
            let list: Vec<String> = urls.into_iter().map(|u| u.to_string()).collect();
            external::handle_urls(_app, &list);
        }
        #[cfg(target_os = "ios")]
        if let tauri::RunEvent::Opened { urls } = _event {
            let list: Vec<String> = urls.into_iter().map(|u| u.to_string()).collect();
            tauri_plugin_tt_notice::handle_ios_urls(_app, &list);
        }
    });
}
