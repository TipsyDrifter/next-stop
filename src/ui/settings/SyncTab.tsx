/**
 * SyncTab——設定頁第四籤「同步」（桌機殼）。
 *
 * 版面結構（移除所有 Cloudflare R2 開發者設定，純粹面向一般旅客）：
 *   ① 私鐵手帳雲端帳號中心（`CloudAccountPanel`：註冊／登入／容量配額／裝置管理／改密碼／合規刪帳）
 *   ② 已登入時顯示：
 *      - 同步狀態與上次同步時間 ＋ 待上傳修改清單（`PendingOutboxToggle` / `PendingOutboxList`）
 *      - 最近兩台撞到的（`MergeNotices`）
 *      - 同步總開關（`.ns-choice` 開／關）
 *      - 立即同步（`.btn-seal`）
 */
import { useEffect, useState } from "react";
import { useCloudAccountStore } from "../../store/cloudAccountStore";
import {
  SYNC_PHASE_LABEL,
  describeSkipped,
  fmtSyncStamp,
  useSyncStore,
} from "../../store/syncStore";
import { CloudAccountPanel } from "../common/CloudAccountPanel";
import { MergeNotices } from "../common/MergeNotices";
import { PendingOutboxList, PendingOutboxToggle } from "../common/PendingOutboxList";
import "./settings.css";

export function SyncTab() {
  const status = useSyncStore((s) => s.status);
  const working = useSyncStore((s) => s.working);
  const bridgeError = useSyncStore((s) => s.bridgeError);
  const syncNow = useSyncStore((s) => s.syncNow);
  const setEnabled = useSyncStore((s) => s.setEnabled);
  const refreshStatus = useSyncStore((s) => s.refreshStatus);

  const user = useCloudAccountStore((s) => s.user);
  const vaultReady = useCloudAccountStore((s) => s.vaultReady);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const [outboxOpen, setOutboxOpen] = useState(false);

  const phase = status?.phase ?? "off";
  const enabled = Boolean(status?.enabled);
  const signedIn = Boolean((user && vaultReady) || status?.configured);
  const blocked = phase === "gated";

  return (
    <div className="ns-sync">
      <CloudAccountPanel shell="desktop" />

      {bridgeError && (
        <p className="ns-note is-fail" role="alert">
          暫時讀不到同步狀態（{bridgeError}）。
        </p>
      )}

      {signedIn && (
        <>
          {/* ① 同步狀態與上次同步時間 */}
          <section className="ns-bk-status ns-sync-status-block">
            <div className="min-w-0">
              <span className="techo-label block mb-1">同步狀態</span>
              <p className={`ns-bk-when${phase === "stopped" ? " is-fail" : ""}`}>
                {status || bridgeError ? SYNC_PHASE_LABEL[phase] : "讀取中…"}
              </p>
              <p className="ns-note ns-sy-when">
                {status?.last_sync_at ? `上次同步 ${fmtSyncStamp(status.last_sync_at)}` : "還沒同步過"}
              </p>
              {phase === "stopped" && status?.last_error && <p className="ns-bk-err">{status.last_error}</p>}
              {phase === "gated" && (
                <p className="ns-bk-err">
                  兩台裝置的 App 版本不一致
                  {status?.remote_schema != null ? `（雲端資料格式 ${status.remote_schema}）` : ""}
                  ，請先更新較舊的那一台即可恢復自動同步。
                </p>
              )}
              {!!status?.skipped_missing_total && (
                <p className="ns-note ns-sy-orphans">{describeSkipped(status.skipped_missing_total)}</p>
              )}
              {status?.last_orphans && (
                <p className="ns-note ns-sy-orphans">
                  上次切換資料時，已另存 {status.last_orphans.count} 筆未上傳的修改
                  {status.last_orphans.at ? `（${fmtSyncStamp(status.last_orphans.at)}）` : ""}：{status.last_orphans.path}
                </p>
              )}
              {status?.last_export && (
                <p className="ns-note ns-sy-orphans">
                  上次清空或切換資料前，這台裝置的資料已另存於 {status.last_export.path}
                  {status.last_export.at ? `（${fmtSyncStamp(status.last_export.at)}）` : ""}
                </p>
              )}
            </div>
            <PendingOutboxToggle
              shell="desktop"
              pendingOps={status?.pending_ops ?? 0}
              open={outboxOpen}
              onToggle={() => setOutboxOpen((v) => !v)}
            />
          </section>

          {outboxOpen && (
            <PendingOutboxList
              shell="desktop"
              pendingOps={status?.pending_ops ?? 0}
              lastSyncAt={status?.last_sync_at ?? null}
              onClose={() => setOutboxOpen(false)}
            />
          )}

          {/* ② 最近兩台撞到的 */}
          <MergeNotices shell="desktop" />

          {/* ③ 同步總開關 */}
          <section>
            <span className="techo-label block mb-2.5">同步總開關</span>
            <div role="radiogroup" aria-label="同步總開關" className="flex flex-wrap items-center gap-2">
              {[true, false].map((v) => (
                <button
                  key={String(v)}
                  type="button"
                  role="radio"
                  aria-checked={enabled === v}
                  disabled={working}
                  onClick={() => void setEnabled(v)}
                  className={`ns-choice${enabled === v ? " is-on" : ""}`}
                >
                  {v ? "開" : "關"}
                </button>
              ))}
            </div>
            <p className="ns-note mt-2">
              關閉時暫停上傳與下載，本機可照常使用；期間的修改會在重開後一併同步。
            </p>
          </section>

          {/* ④ 立即同步 */}
          <section className="ns-bk-actions">
            <button
              type="button"
              className="btn-seal ns-btn"
              disabled={working || !enabled || blocked}
              onClick={() => void syncNow()}
            >
              {working ? "同步中…" : "立即同步"}
            </button>
          </section>
        </>
      )}
    </div>
  );
}
