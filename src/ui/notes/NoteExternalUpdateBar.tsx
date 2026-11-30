/**
 * NoteExternalUpdateBar——雙機同篇筆記／日記在線編輯「外部更新非阻斷提示條」（第九本第二梯 v1.41 · 2B）。
 *
 * 四處編輯器共用（桌機 NoteContent、桌機 DiaryEntry、手機 MobileNotePage、手機 MobileDiaryEntry）：
 *   - 所有互動鈕皆掛 `onMouseDown={(e) => e.preventDefault()}`，點擊展開差異或選擇動作時絕不搶走 `textarea` 游標焦點；
 *   - 清楚四選：
 *     1. `檢視差異 ▾`：原位展開唯讀對照預覽（支援逐行差異對照 ⇄ 新版全文切換）；
 *     2. `合併兩邊`：將另一台新版以 `---` 分隔溫和附加於本機內文下方並存檔，100% 零掉字；
 *     3. `套用新版`：切換為另一台新版（附 6 秒 Toast「復原」還原剛才的本地草稿）；
 *     4. `保留這台`：確認以本機目前版本為準並立即寫入。
 */
import { useMemo, useState, type MouseEvent } from "react";
import { diffNoteBodyLines, normalizeNoteTitle } from "../../domain/syncOutbox";
import type { NoteExternalUpdateState } from "./useNoteExternalUpdate";
import "./noteExternalUpdate.css";

export interface NoteExternalUpdateBarProps {
  update: NoteExternalUpdateState | null;
  localTitle: string;
  localBody: string;
  onMergeBoth: () => void | Promise<void>;
  onApplyRemote: () => void | Promise<void>;
  onKeepLocal: () => void | Promise<void>;
}

const keepFocus = (e: MouseEvent) => {
  e.preventDefault();
};

export function NoteExternalUpdateBar({
  update,
  localTitle,
  localBody,
  onMergeBoth,
  onApplyRemote,
  onKeepLocal,
}: NoteExternalUpdateBarProps) {
  const [diffOpen, setDiffOpen] = useState(false);
  const [viewMode, setViewMode] = useState<"diff" | "raw">("diff");
  const [busy, setBusy] = useState(false);

  const chunks = useMemo(() => {
    if (!update || !diffOpen || viewMode !== "diff") return [];
    return diffNoteBodyLines(localBody, update.body);
  }, [update, diffOpen, viewMode, localBody]);

  if (!update) return null;

  const titleChanged = normalizeNoteTitle(localTitle) !== normalizeNoteTitle(update.title);

  const run = (fn: () => void | Promise<void>) => {
    if (busy) return;
    setBusy(true);
    void Promise.resolve()
      .then(fn)
      .finally(() => {
        setBusy(false);
        setDiffOpen(false);
      });
  };

  return (
    <aside className="ns-note-extbar" role="region" aria-label="外部同步更新提示">
      <div className="ns-note-extbar-row">
        <div className="ns-note-extbar-msg">
          <i className="ns-note-extbar-dot" aria-hidden="true" />
          <span>{update.tagOnly ? "另一台裝置剛更新了這篇內容（#荷札異動）" : "另一台裝置剛更新了這篇內容"}</span>
          <span className="ns-note-extbar-sub">已暫停自動覆寫，可繼續打字或選擇處理方式</span>
        </div>

        <div className="ns-note-extbar-actions">
          <button
            type="button"
            className="ns-btn ns-btn--sm btn-ghost"
            aria-expanded={diffOpen}
            disabled={busy}
            onMouseDown={keepFocus}
            onClick={() => setDiffOpen((v) => !v)}
          >
            檢視差異 {diffOpen ? "▴" : "▾"}
          </button>
          <button
            type="button"
            className="ns-btn ns-btn--sm btn-seal"
            disabled={busy}
            title="將另一台的新版以分隔線附加在這台內文下方並存檔，兩邊一字不漏"
            onMouseDown={keepFocus}
            onClick={() => run(onMergeBoth)}
          >
            合併兩邊
          </button>
          <button
            type="button"
            className="ns-btn ns-btn--sm btn-ghost"
            disabled={busy}
            title="切換為另一台的新版（6 秒內可復原這台草稿）"
            onMouseDown={keepFocus}
            onClick={() => run(onApplyRemote)}
          >
            套用新版
          </button>
          <button
            type="button"
            className="ns-btn ns-btn--sm btn-ghost"
            disabled={busy}
            title="以這台目前的內容為準並立即寫入"
            onMouseDown={keepFocus}
            onClick={() => run(onKeepLocal)}
          >
            保留這台
          </button>
        </div>
      </div>

      {diffOpen && (
        <div className="ns-note-extdiff">
          <div className="ns-note-extdiff-head">
            <div className="ns-note-extdiff-legend">
              {viewMode === "diff" ? (
                <>
                  <span className="ns-note-extdiff-badge">
                    <i className="ns-note-extdiff-swatch is-remote" aria-hidden="true" />
                    新版（另一台）
                  </span>
                  <span className="ns-note-extdiff-badge">
                    <i className="ns-note-extdiff-swatch is-local" aria-hidden="true" />
                    這台目前草稿
                  </span>
                </>
              ) : (
                <span>另一台的新版完整內容（唯讀預覽）</span>
              )}
            </div>
            <button
              type="button"
              className="ns-note-extdiff-mode"
              onMouseDown={keepFocus}
              onClick={() => setViewMode((m) => (m === "diff" ? "raw" : "diff"))}
            >
              {viewMode === "diff" ? "看新版全文" : "看逐行對照"}
            </button>
          </div>

          {titleChanged && (
            <div className="ns-note-extdiff-titles">
              <div className="ns-note-extdiff-title-local">這台標題：{localTitle.trim() || "（無標題）"}</div>
              <div className="ns-note-extdiff-title-remote">新版標題：{update.title.trim() || "（無標題）"}</div>
            </div>
          )}

          <div className="ns-note-extdiff-box techo-scroll">
            {viewMode === "raw" ? (
              <pre className="ns-note-extdiff-raw">{update.body || "（空白內文）"}</pre>
            ) : chunks.length === 0 ? (
              <div className="ns-note-extdiff-fold">內文相同（僅標題異動）</div>
            ) : (
              chunks.map((chunk, idx) => {
                if (chunk.kind === "same") {
                  if (chunk.lines.length <= 2) {
                    return chunk.lines.map((line, li) => (
                      <div key={`s-${idx}-${li}`} className="ns-note-extdiff-line is-same">
                        <span className="ns-note-extdiff-tag">相同</span>
                        <span>{line || " "}</span>
                      </div>
                    ));
                  }
                  const first = chunk.lines[0];
                  const last = chunk.lines[chunk.lines.length - 1];
                  const hiddenCount = chunk.lines.length - 2;
                  return (
                    <div key={`s-${idx}`}>
                      <div className="ns-note-extdiff-line is-same">
                        <span className="ns-note-extdiff-tag">相同</span>
                        <span>{first || " "}</span>
                      </div>
                      {hiddenCount > 0 && (
                        <div className="ns-note-extdiff-fold">⋯ 略過 {hiddenCount} 行相同內容 ⋯</div>
                      )}
                      <div className="ns-note-extdiff-line is-same">
                        <span className="ns-note-extdiff-tag">相同</span>
                        <span>{last || " "}</span>
                      </div>
                    </div>
                  );
                }
                if (chunk.kind === "local") {
                  return (
                    <div key={`l-${idx}`} className="ns-note-extdiff-line is-local">
                      <span className="ns-note-extdiff-tag">這台</span>
                      <span>{chunk.line || " "}</span>
                    </div>
                  );
                }
                return (
                  <div key={`r-${idx}`} className="ns-note-extdiff-line is-remote">
                    <span className="ns-note-extdiff-tag">新版</span>
                    <span>{chunk.line || " "}</span>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
