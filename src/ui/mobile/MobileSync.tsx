/**
 * MobileSync——手機「更多 → 同步」頁。
 *
 * 版面結構（移除所有 Cloudflare R2 開發者設定，與桌機雙端一致）：
 *   ⓪ 「← 更多」返回列
 *   ① 私鐵手帳雲端帳號中心（`CloudAccountPanel`）
 *   ② 未登入時保留「先存一份到手機」匯出 JSON 區塊
 *   ③ 已登入時顯示：同步狀態與上次同步時間、待上傳修改清單、最近兩台撞到的、同步總開關、立即同步、雲端備份快照（`CloudSnapshots`）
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
import { CLOUD_TEXT, CloudSnapshots } from "../common/CloudSnapshots";
import { MergeNotices } from "../common/MergeNotices";
import { PendingOutboxList, PendingOutboxToggle } from "../common/PendingOutboxList";
import { useDataExport } from "../settings/DataExportBlock";

export default function MobileSync({ onBack }: { onBack: () => void }) {
  const status = useSyncStore((s) => s.status);
  const working = useSyncStore((s) => s.working);
  const bridgeError = useSyncStore((s) => s.bridgeError);
  const syncNow = useSyncStore((s) => s.syncNow);
  const setEnabled = useSyncStore((s) => s.setEnabled);
  const refreshStatus = useSyncStore((s) => s.refreshStatus);
  const dataExport = useDataExport();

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
    <div className="m-page m2-page" aria-label="同步">
      <button type="button" className="m2-back" onClick={onBack}>
        ← 更多
      </button>

      <section className="m2-sec" aria-labelledby="m2-sec-sync">
        <h2 id="m2-sec-sync" className="m2-sec-title">
          帳號與雲端同步
        </h2>

        <CloudAccountPanel shell="mobile" />

        {!signedIn ? (
          <div className="m2-block">
            <span className="m2-block-label">先存一份到手機</span>
            <p className="m2-note">{CLOUD_TEXT.exportNote}</p>
            <div className="m2-sy-actions">
              <button
                type="button"
                className="ns-btn btn-ghost m2-sy-go"
                disabled={working || dataExport.busy}
                onClick={() => void dataExport.run("all", "json")}
              >
                {CLOUD_TEXT.exportMobile}
              </button>
            </div>
            {dataExport.error && (
              <p className="m2-note is-fail" role="alert">
                {dataExport.error}
              </p>
            )}
            <p className="m2-note">{CLOUD_TEXT.exportNotJoined}</p>
          </div>
        ) : (
          <>
            {/* ① 同步狀態與上次同步時間 */}
            <div className="m2-block ns-sync-status-block">
              <p className={`m2-sy-phase${phase === "stopped" ? " is-fail" : ""}`}>
                {status || bridgeError ? SYNC_PHASE_LABEL[phase] : "讀取中…"}
              </p>
              <p className="m2-note">
                {status?.last_sync_at ? `上次同步 ${fmtSyncStamp(status.last_sync_at)}` : "還沒同步過"}
              </p>
              {phase === "stopped" && status?.last_error && <p className="m2-note is-fail">{status.last_error}</p>}
              {phase === "gated" && (
                <p className="m2-note is-fail">
                  兩台裝置的 App 版本不一致
                  {status?.remote_schema != null ? `（雲端資料格式 ${status.remote_schema}）` : ""}
                  ，請先更新較舊的那一台即可恢復自動同步。
                </p>
              )}
              {!!status?.skipped_missing_total && (
                <p className="m2-note">{describeSkipped(status.skipped_missing_total)}</p>
              )}
              {bridgeError && <p className="m2-note is-fail">暫時讀不到同步狀態（{bridgeError}）。</p>}
              <div>
                <PendingOutboxToggle
                  shell="mobile"
                  pendingOps={status?.pending_ops ?? 0}
                  open={outboxOpen}
                  onToggle={() => setOutboxOpen((v) => !v)}
                />
              </div>
              {status?.last_orphans && (
                <p className="m2-note m2-sy-orphans">
                  上次切換資料時，已另存 {status.last_orphans.count} 筆未送出的修改
                  {status.last_orphans.at ? `（${fmtSyncStamp(status.last_orphans.at)}）` : ""}
                  <br />
                  <span className="m2-sy-orphans-path">{status.last_orphans.path}</span>
                </p>
              )}
              {status?.last_export && (
                <p className="m2-note m2-sy-orphans">
                  上次清空或切換資料前，這台的全部資料已另存於
                  {status.last_export.at ? `（${fmtSyncStamp(status.last_export.at)}）` : ""}
                  <br />
                  <span className="m2-sy-orphans-path">{status.last_export.path}</span>
                </p>
              )}
              <p className="m2-note m2-sy-oneway">
                這台蓋的章、改的紀錄會自動加密同步到其他裝置。若兩台在離線時各自改到同一格，會保留較晚修改的值，並把撞到的紀錄列在下方「最近兩台撞到的」。
              </p>
            </div>

            {outboxOpen && (
              <PendingOutboxList
                shell="mobile"
                pendingOps={status?.pending_ops ?? 0}
                lastSyncAt={status?.last_sync_at ?? null}
                onClose={() => setOutboxOpen(false)}
              />
            )}

            {/* ② 最近兩台撞到的 */}
            <MergeNotices shell="mobile" />

            {/* ③ 同步總開關 */}
            <div className="m2-block">
              <span className="m2-block-label">同步總開關</span>
              <div role="radiogroup" aria-label="同步總開關" className="m2-choices">
                {[true, false].map((v) => (
                  <button
                    key={String(v)}
                    type="button"
                    role="radio"
                    aria-checked={enabled === v}
                    disabled={working}
                    onClick={() => void setEnabled(v)}
                    className={"m2-choice" + (enabled === v ? " is-on" : "")}
                  >
                    <span className="m2-choice-label">{v ? "開" : "關"}</span>
                    <span className="m2-choice-note">
                      {v
                        ? "開啟時會自動背景同步，有修改也會馬上傳送"
                        : "關閉時暫停收發；期間的修改會先存著，重開後再一起同步"}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* ④ 立即同步 */}
            <div className="m2-block m2-sy-actions">
              <button
                type="button"
                className="ns-btn btn-seal m2-sy-go"
                disabled={working || !enabled || blocked}
                onClick={() => void syncNow()}
              >
                {working ? "同步中…" : "立即同步"}
              </button>
            </div>

            {/* ⑤ 雲端備份快照 */}
            <CloudSnapshots shell="mobile" />
          </>
        )}
      </section>
    </div>
  );
}
