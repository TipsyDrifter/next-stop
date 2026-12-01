/**
 * PendingOutboxList——人話版「待送出修改（離線佇列 sync_outbox）」透明檢視器（第九本第二梯 v1.41 · 2B）。
 *
 * 雙殼共用（SyncTab 桌機 ＋ MobileSync 手機）：
 *   - `PendingOutboxToggle`：將原本靜態的「待上傳 N 筆」升級為可點擊展開按鈕（`待上傳 N 項 ▾`）；
 *     即使 `0` 筆時點開或同步送完後，也能優雅顯示「目前所有修改皆已同步送出」。
 *   - `PendingOutboxList`：展開後以私鐵手帳語彙列出白話明細（同一實體連續多次修改自動歸併），
 *     點擊存活項目立即透過 `runAtomicNav` 跳轉至對應車票／路線／筆記／日記／帳目／時刻表／候車室／手札。
 *
 * 資料流：UI 元件不直接碰 repository，一律經 `syncMergeLabels.loadPendingOutboxItems(shell)` 讀取與轉譯。
 */
import { useCallback, useEffect, useState } from "react";
import { SYNC_WRITE_EVENT } from "../../data/syncRepository";
import { formatOutboxLine, type GroupedOutboxItem } from "../../domain/syncOutbox";
import { runAtomicNav } from "../../store/navHistoryStore";
import {
  coreCols,
  loadPendingOutboxItems,
  type PendingOutboxSnapshot,
  type ResolvedMergeLabel,
} from "../../store/syncMergeLabels";
import { fmtSyncStamp, type SyncShell } from "../../store/syncStore";
import { useNotesStore } from "../../store/notesStore";
import { useTicketStore } from "../../store/ticketStore";
import { useUiStore } from "../../store/uiStore";
import { jumpToNodeMobile } from "../mobile/routeMapReveal";
import { notesFlush } from "../notes/notesFlush";
import { jumpDiary, jumpNote } from "../notes/quickJumpNotes";
import { jumpToNode } from "./QuickJump";
import "./pendingOutbox.css";

const OUTBOX_LIMIT = 300;
const EMPTY_SNAP: PendingOutboxSnapshot = { rawCount: 0, items: [], labels: {} };

export function PendingOutboxToggle({
  shell,
  pendingOps,
  open,
  onToggle,
}: {
  shell: SyncShell;
  pendingOps: number;
  open: boolean;
  onToggle: () => void;
}) {
  const hasPending = pendingOps > 0;
  return (
    <button
      type="button"
      className={`ns-ob-toggle${hasPending ? " has-pending" : ""}${open ? " is-open" : ""}`}
      aria-expanded={open}
      aria-controls={`ns-ob-panel-${shell}`}
      title={
        hasPending
          ? `這台裝置還有 ${pendingOps} 筆變更尚未送上雲端（點擊展開明細）`
          : "目前所有修改皆已同步送出（點擊檢視）"
      }
      onClick={onToggle}
    >
      {hasPending && <i className="ns-ob-toggle-dot" aria-hidden="true" />}
      <span>待上傳 {pendingOps} 項</span>
      <span className="ns-ob-toggle-caret" aria-hidden="true">
        {open ? "▴" : "▾"}
      </span>
    </button>
  );
}

function buildOpenAction(
  item: GroupedOutboxItem,
  r: ResolvedMergeLabel | null | "fallback" | undefined,
  shell: SyncShell,
): (() => Promise<void>) | undefined {
  if (item.action === "deleted" || r === null) return undefined;

  if (r && r !== "fallback") {
    if (r.open) {
      const openFn = r.open;
      return () =>
        runAtomicNav(async () => {
          await openFn();
        });
    }
    if (r.noteTarget) {
      const nt = r.noteTarget;
      return () =>
        runAtomicNav(async () => {
          const ui = useUiStore.getState();
          if (shell === "desktop") ui.setSettingsOpen(false);
          if (nt.kind === "diary") {
            await jumpDiary(nt.id, nt.day ?? "");
            return;
          }
          if (nt.inbox) {
            await notesFlush.fn?.();
            if (shell === "mobile") {
              useNotesStore.getState().setSection("inbox");
              useNotesStore.getState().selectInbox({ kind: "note", id: nt.id });
              ui.setMobileTab("notes");
            } else {
              ui.setPage("notes");
              useNotesStore.getState().setSection("inbox");
              useNotesStore.getState().selectInbox({ kind: "note", id: nt.id });
            }
            return;
          }
          await jumpNote(nt.id);
        });
    }
    if (r.node && r.node.kind !== "line") {
      const node = r.node;
      return () =>
        runAtomicNav(async () => {
          if (shell === "desktop") useUiStore.getState().setSettingsOpen(false);
          await (shell === "mobile" ? jumpToNodeMobile(node) : jumpToNode(node));
        });
    }
  }

  if (item.tbl === "tk_entries") {
    return () =>
      runAtomicNav(async () => {
        const ui = useUiStore.getState();
        if (shell === "desktop") {
          ui.setSettingsOpen(false);
          ui.setPage("ticket");
        } else {
          ui.setMobileTab("ticket");
        }
        await useTicketStore.getState().jumpToEntry(item.row_id);
      });
  }

  if (item.tbl === "tk_accounts") {
    return () =>
      runAtomicNav(async () => {
        const ui = useUiStore.getState();
        if (shell === "desktop") {
          ui.setSettingsOpen(false);
          ui.setPage("ticket");
        } else {
          ui.setMobileTab("ticket");
        }
        const tk = useTicketStore.getState();
        await tk.init(shell);
        await tk.setView("list");
        tk.openAccount(item.row_id);
      });
  }

  if (item.tbl === "tk_contracts") {
    return () =>
      runAtomicNav(async () => {
        const ui = useUiStore.getState();
        if (shell === "desktop") {
          ui.setSettingsOpen(false);
          ui.setPage("ticket");
        } else {
          ui.setMobileTab("ticket");
        }
        const tk = useTicketStore.getState();
        await tk.init(shell);
        await tk.setView("accounts");
        tk.focusContract(item.row_id);
      });
  }

  if (item.tbl === "tk_budgets" || item.tbl === "tk_categories" || item.tbl === "tk_repeats" || item.tbl === "tk_templates") {
    return () =>
      runAtomicNav(async () => {
        const ui = useUiStore.getState();
        if (shell === "desktop") {
          ui.setSettingsOpen(false);
          ui.setPage("ticket");
        } else {
          ui.setMobileTab("ticket");
        }
        const tk = useTicketStore.getState();
        await tk.init(shell);
        if (item.tbl === "tk_budgets") {
          await tk.setView("accounts");
        }
      });
  }

  if (item.tbl === "tk_wishes" || item.tbl === "wr_kinds") {
    return () =>
      runAtomicNav(() => {
        const ui = useUiStore.getState();
        if (shell === "desktop") {
          ui.setSettingsOpen(false);
          ui.setPage("waitroom");
        } else {
          ui.setMobileTab("waitroom");
        }
      });
  }

  if (item.tbl === "ideal_cards" || item.tbl === "ideal_reflections") {
    return () =>
      runAtomicNav(() => {
        const ui = useUiStore.getState();
        if (shell === "desktop") {
          ui.setSettingsOpen(false);
          ui.setPage("ideal");
        } else {
          ui.setMobileTab("ideal");
        }
      });
  }

  if (item.tbl === "week_aims") {
    return () =>
      runAtomicNav(() => {
        const ui = useUiStore.getState();
        if (shell === "desktop") {
          ui.setSettingsOpen(false);
          ui.setPage("today");
        } else {
          ui.setMobileTab("today");
        }
      });
  }

  return undefined;
}

export function PendingOutboxList({
  shell,
  pendingOps,
  lastSyncAt,
  onClose,
}: {
  shell: SyncShell;
  pendingOps: number;
  lastSyncAt?: string | null;
  onClose: () => void;
}) {
  const [snap, setSnap] = useState<PendingOutboxSnapshot>(EMPTY_SNAP);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(() => {
    let alive = true;
    void loadPendingOutboxItems(shell, OUTBOX_LIMIT)
      .then((next) => {
        if (!alive) return;
        setSnap(next);
        setLoading(false);
      })
      .catch((e) => {
        console.warn("[next-stop] 待送出修改佇列讀取失敗：", e);
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [shell]);

  useEffect(() => reload(), [reload, pendingOps, lastSyncAt]);

  // 檢視器開著期間若本機又有新寫入，微去抖即時刷新清單
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onWrite = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        reload();
      }, 220);
    };
    window.addEventListener(SYNC_WRITE_EVENT, onWrite);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener(SYNC_WRITE_EVENT, onWrite);
    };
  }, [reload]);

  const { items, labels, rawCount } = snap;
  const isEmpty = !loading && items.length === 0;

  return (
    <section id={`ns-ob-panel-${shell}`} className="ns-ob" aria-labelledby={`ns-ob-title-${shell}`}>
      <div className="ns-ob-head">
        <h3 id={`ns-ob-title-${shell}`} className="ns-ob-title">
          待送出的修改
        </h3>
        <button type="button" className="btn-ghost ns-btn ns-btn--sm ns-ob-close" onClick={onClose}>
          收起
        </button>
      </div>

      {loading && items.length === 0 ? (
        <p className="ns-note ns-ob-intro">讀取中…</p>
      ) : isEmpty ? (
        <p className="ns-ob-empty" role="status">
          目前所有修改皆已同步送出
        </p>
      ) : (
        <>
          <p className="ns-note ns-ob-intro">
            以下 {items.length} 項修改已安全保存在這台裝置，連上雲端後會自動送出
            {rawCount > items.length ? `（合併自 ${rawCount} 筆變更）` : ""}。點擊項目可前往查看。
          </p>
          <ul className="ns-ob-list">
            {items.map((item) => {
              const r = labels[item.key];
              const resolvedObj = r && r !== "fallback" ? r : null;
              const line = formatOutboxLine(item, {
                label: resolvedObj?.label ?? null,
                cols: resolvedObj?.cols ?? coreCols(item.tbl),
              });
              const open = buildOpenAction(item, r, shell);
              const note = resolvedObj?.note;
              const body = (
                <>
                  <time className="ns-ob-when" dateTime={item.latestAt}>
                    {item.latestAt ? fmtSyncStamp(item.latestAt) : "剛剛"}
                  </time>
                  <span className="ns-ob-main">
                    <span className="ns-ob-subject">{line.subject}</span>
                    <span className="ns-ob-sep" aria-hidden="true">
                      ·
                    </span>
                    <span className="ns-ob-detail">{line.detail}</span>
                    {open && (
                      <span className="ns-ob-jump-hint" aria-hidden="true">
                        ›
                      </span>
                    )}
                  </span>
                  {note && <span className="ns-ob-note">{note}</span>}
                </>
              );
              return (
                <li key={item.key} className={`ns-ob-row is-${item.action}${open ? " is-open" : ""}`}>
                  {open ? (
                    <button
                      type="button"
                      className="ns-ob-open"
                      onClick={() => {
                        void open().catch((e) => console.warn("[next-stop] 待送出清單跳轉失敗：", e));
                      }}
                    >
                      {body}
                    </button>
                  ) : (
                    <div className="ns-ob-static">{body}</div>
                  )}
                </li>
              );
            })}
          </ul>
          {rawCount >= OUTBOX_LIMIT && (
            <p className="ns-ob-cap">僅顯示最近 {OUTBOX_LIMIT} 筆待送出變更。</p>
          )}
        </>
      )}
    </section>
  );
}
