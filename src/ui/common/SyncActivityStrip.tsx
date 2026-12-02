/**
 * SyncActivityStrip — 開機與切回前景「同步感知防重記」微提示帶（β-1；兩殼共用）。
 *
 * 視覺契約（docs/視覺規範.md）：
 *   - 嚴守六條法則：不開深面，採用「紙／浮」輕霧底（--color-paper-high）＋ 髮絲線（--color-line）；
 *   - 同步進行中走紙面作用中色（--accent：粉彩靛／銀河金）極柔和呼吸微光；
 *   - 逾 3 秒弱網／離線轉為溫和赭柔色（--color-late）安心提示，絕不搶用朱色（--color-seal）；
 *   - 僅在今日頁、時刻表、售票口、旅客筆記四大高頻記錄頁顯示，且只在冷啟動／切回前景
 *     同步逾 250ms 時浮現，平時 DOM 零節點不佔位、不打擾。
 */
import { useSyncStore } from "../../store/syncStore";
import { useUiStore } from "../../store/uiStore";
import {
  describeSyncActivity,
  shouldShowSyncStripOnPage,
  type SyncActivityShell,
} from "../../domain/syncNotice";
import "../../styles/sync.css";

export function SyncActivityStrip({ shell }: { shell: SyncActivityShell }) {
  const status = useSyncStore((s) => s.status);
  const phase = useSyncStore((s) => s.activityPhase);
  const updatedObjects = useSyncStore((s) => s.activityUpdatedObjects);
  const offline = useSyncStore((s) => s.activityOffline);
  const dismiss = useSyncStore((s) => s.dismissActivityStrip);
  const page = useUiStore((s) => s.page);
  const mobileTab = useUiStore((s) => s.mobileTab);

  // 未啟用同步或總開關關閉時零 DOM；非四大核心頁亦不干擾
  if (!status || !status.configured || !status.enabled) return null;
  if (!shouldShowSyncStripOnPage(shell, page, mobileTab)) return null;

  const info = describeSyncActivity(phase, updatedObjects, offline);
  if (!info) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-tone={info.tone}
      data-shell={shell}
      className="ns-sync-strip"
    >
      <span className="ns-sync-strip-inner">
        <span className="ns-sync-strip-dot" aria-hidden="true" />
        <span className="ns-sync-strip-text">{info.text}</span>
        {info.tone === "offline" && (
          <button
            type="button"
            className="ns-sync-strip-dismiss"
            onClick={dismiss}
            aria-label="收起同步提示"
          >
            先收起
          </button>
        )}
      </span>
      {info.tone === "syncing" && <span className="ns-sync-strip-sheen" aria-hidden="true" />}
    </div>
  );
}
