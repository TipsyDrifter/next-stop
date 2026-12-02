//! 時刻表 ①c ＋ 專卷 α 第三梯（iOS 原生整合）：
//! - Android：轉給 Kotlin `TtNoticePlugin`（常駐通知、待處理佇列、AlarmManager、Share／Widget／NFC）。
//! - iOS：轉給 Swift `TtNoticePlugin`（UNUserNotificationCenter 本地排程提醒、App Group Share Extension 收件佇列、
//!   `nextstop://` 深層連結佇列、WidgetKit 時間線同步）。
//! - 桌機＝空殼（不註冊任何東西）。原生層絕不直接寫入 SQLite。
use tauri::{
    plugin::{Builder, TauriPlugin},
    Runtime,
};

#[cfg(target_os = "android")]
const PLUGIN_IDENTIFIER: &str = "app.shitetsu.nextstop.ttnotice";

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_tt_notice);

#[cfg(target_os = "ios")]
struct IosNoticeHandle<R: Runtime>(tauri::plugin::PluginHandle<R>);

/// iOS 透過 `RunEvent::Opened` 收到 `nextstop://` 深層連結時，直接送入 Swift 佇列並通知前端。
#[cfg(target_os = "ios")]
pub fn handle_ios_urls<R: Runtime>(app: &tauri::AppHandle<R>, urls: &[String]) {
    use tauri::Manager;
    if urls.is_empty() {
        return;
    }
    if let Some(state) = app.try_state::<IosNoticeHandle<R>>() {
        #[derive(serde::Serialize)]
        struct UrlsPayload<'a> {
            urls: &'a [String],
        }
        if let Err(e) = state
            .0
            .run_mobile_plugin::<serde_json::Value>("extEnqueue", UrlsPayload { urls })
        {
            eprintln!("[tt-notice:ios] 寫入深層連結佇列失敗：{e}");
        }
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("tt-notice")
        .setup(|_app, _api| {
            // 寫法照 tauri-plugin-notification 2.3.3 src/mobile.rs:15-31
            #[cfg(target_os = "android")]
            let _handle = _api.register_android_plugin(PLUGIN_IDENTIFIER, "TtNoticePlugin")?;
            #[cfg(target_os = "ios")]
            {
                use tauri::Manager;
                let handle = _api.register_ios_plugin(init_plugin_tt_notice)?;
                _app.manage(IosNoticeHandle(handle));
            }
            Ok(())
        })
        .build()
}
