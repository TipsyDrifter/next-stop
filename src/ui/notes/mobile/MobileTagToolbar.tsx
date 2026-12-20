/**
 * MobileTagToolbar——手機筆記／日記整頁編輯中，貼在 `.m-page` 底的一條工具列（旅客筆記車次③契約 §5.5、7.2-6）。
 * 同檔另有 `MobileTagSuggest`：游標處打 `#` 時的建議清單（工具列上方；捕捉面板也用它，貼在打字框下）。
 *
 * 工具列：第一顆「#」（44px）＝開點選器的插入模式（`tagStore.openPicker({ mode:"insert", onInsert })`），
 *   選好的荷札插在**按下時的游標處**；最右「完成」＝離開編輯（手機沒有 Esc，與點外面同一條路）。
 *   `position: sticky; bottom: 0`，只在編輯中出現——不是頁面常駐的底部列，不宣告 `--m-page-dock-h`（契約 0-23）。
 * 建議：`useCaretTag` 認到游標處的 `#…`（組字中不算）⇒ `tagStore.suggest(q, { limit: 4 })` 的列＋「建立 #○○」＋提示；
 *   點一列＝把 `#q` 換成 `#名稱 `、游標放到空白後；「收起」＝這一個 # 不再自己跳出來。
 * 所有按鈕在 mousedown 時 preventDefault：不搶打字框的焦點（搶了＝失焦＝離開編輯，工具列跟著消失）。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import {
  applyMentionPick,
  buildMentionSuggestions,
  insertAtTriggerAtSelection,
  mentionAtCaret,
  type MentionCaretHit,
} from "../../../domain/inlineMentions";
import { todayKey } from "../../../lib/date";
import { useNodeStore } from "../../../store/nodeStore";
import { useTagStore } from "../../../store/tagStore";
import { useUiStore } from "../../../store/uiStore";
import { IconCamera } from "../../common/attachments/AttachmentCountBadge";
import { RouteRoundel } from "../../common/RouteRoundel";
import type { NoteSnippetKind } from "../editor";
import { IconPlus } from "./mobileDiaryBits";
import { IconXs, TagGlyph, TagName, keepFocus, replaceAtCaret, useCaretTag } from "./mobileTagBits";

/* ═══ 游標處的建議清單 ═══ */

export interface MobileTagSuggestProps {
  /** `#` 之後到游標的字 */
  q: string;
  /** 選了一個名稱（含「建立 #○○」） */
  onPick(name: string): void;
  onDismiss(): void;
}

export function MobileTagSuggest({ q, onPick, onDismiss }: MobileTagSuggestProps) {
  const index = useTagStore((s) => s.index);
  const suggest = useTagStore((s) => s.suggest);
  const nameOf = useTagStore((s) => s.nameOf);
  // index 還沒載（例：沒進過荷札段就在筆記裡打 #）：載一次
  useEffect(() => {
    if (!useTagStore.getState().index && !useTagStore.getState().loading) void useTagStore.getState().loadIndex();
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const res = useMemo(() => suggest(q, { limit: 4 }), [suggest, q, index]);
  const empty = !res.items.length && !res.create && !res.hint;
  return (
    <div className="ns-notes-msug" role="listbox" aria-label="荷札建議">
      {res.browse && res.items.length > 0 && <p className="ns-notes-msughead">#{nameOf(res.browse)} 底下</p>}
      {res.items.map((it) => (
        <button
          key={it.key}
          type="button"
          role="option"
          aria-selected={false}
          className={"ns-notes-msugrow" + (it.real ? "" : " virtual")}
          onMouseDown={keepFocus}
          onClick={() => onPick(it.name)}
        >
          <TagGlyph real={it.real} />
          <span className="nm">
            <TagName name={it.name} hl={it.hl} />
          </span>
          <span className="n">{it.real ? `${it.count} 處` : "上層分類"}</span>
        </button>
      ))}
      {res.create && (
        <button type="button" role="option" aria-selected={false} className="ns-notes-msugrow create" onMouseDown={keepFocus} onClick={() => onPick(res.create!.name)}>
          <IconPlus />
          <span className="nm">
            建立 <b>#{res.create.name}</b>
          </span>
        </button>
      )}
      {res.hint && <p className="ns-notes-msughint">{res.hint}</p>}
      {empty && <p className="ns-notes-msughint">找不到符合的荷札</p>}
      <button type="button" className="ns-notes-msugclose" onMouseDown={keepFocus} onClick={onDismiss} aria-label="收起荷札建議">
        <IconXs size={10} />
        收起
      </button>
    </div>
  );
}

/* ═══ 游標處的 `@路線`／`@日期` 即時建議清單（v1.49 · D-1.47-9） ═══ */

function useCaretMention(
  taRef: MutableRefObject<HTMLTextAreaElement | null>,
  value: string,
  enabled: boolean,
): {
  at: MentionCaretHit | null;
  dismiss: () => void;
  reopenNow: () => void;
} {
  const [at, setAt] = useState<MentionCaretHit | null>(null);
  const composing = useRef(false);
  const dismissedAt = useRef<number | null>(null);

  const compute = useCallback(() => {
    const ta = taRef.current;
    if (!enabled || !ta || composing.current || document.activeElement !== ta) {
      if (!ta || document.activeElement !== ta) setAt(null);
      return;
    }
    const s = ta.selectionStart;
    if (s !== ta.selectionEnd) {
      setAt(null);
      return;
    }
    const hit = mentionAtCaret(ta.value, s);
    if (!hit) {
      dismissedAt.current = null;
      setAt(null);
      return;
    }
    if (dismissedAt.current === hit.start) {
      setAt(null);
      return;
    }
    setAt((cur) =>
      cur && cur.start === hit.start && cur.end === hit.end && cur.rawQuery === hit.rawQuery
        ? cur
        : hit,
    );
  }, [enabled, taRef]);

  useEffect(() => {
    const ta = taRef.current;
    if (!enabled || !ta) {
      setAt(null);
      return;
    }
    const onCompStart = () => {
      composing.current = true;
    };
    const onCompEnd = () => {
      composing.current = false;
      window.setTimeout(compute, 0);
    };
    const onSel = () => {
      if (document.activeElement === ta) compute();
    };
    const onBlur = () => setAt(null);
    ta.addEventListener("input", compute);
    ta.addEventListener("click", compute);
    ta.addEventListener("keyup", compute);
    ta.addEventListener("focus", compute);
    ta.addEventListener("blur", onBlur);
    ta.addEventListener("compositionstart", onCompStart);
    ta.addEventListener("compositionend", onCompEnd);
    document.addEventListener("selectionchange", onSel);
    compute();
    return () => {
      ta.removeEventListener("input", compute);
      ta.removeEventListener("click", compute);
      ta.removeEventListener("keyup", compute);
      ta.removeEventListener("focus", compute);
      ta.removeEventListener("blur", onBlur);
      ta.removeEventListener("compositionstart", onCompStart);
      ta.removeEventListener("compositionend", onCompEnd);
      document.removeEventListener("selectionchange", onSel);
    };
  }, [compute, enabled, taRef]);

  // 程式化插入 `@` 更新受控 value 後，於下一拍（游標還原完成後）立即重算展開建議列
  useEffect(() => {
    if (!enabled) return;
    compute();
  }, [compute, enabled, value]);

  return {
    at,
    dismiss: () => {
      if (at) dismissedAt.current = at.start;
      setAt(null);
    },
    reopenNow: () => {
      dismissedAt.current = null;
      compute();
    },
  };
}

export interface MobileMentionSuggestProps {
  query: string;
  onPick: (insertToken: string) => void;
  onDismiss: () => void;
}

export function MobileMentionSuggest({ query, onPick, onDismiss }: MobileMentionSuggestProps) {
  const liveRoutes = useNodeStore((s) => s.liveRoutes);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const today = useMemo(() => todayKey(dayStartHour), [dayStartHour]);
  const res = useMemo(
    () =>
      buildMentionSuggestions({
        query,
        today,
        liveRoutes,
        maxRoutes: 14,
      }),
    [liveRoutes, query, today],
  );
  const empty = res.items.length === 0;

  return (
    <div className="ns-notes-msug ns-notes-mmentionsug" role="listbox" aria-label="路線與日期標註建議">
      {res.items.map((it, idx) => {
        const prev = idx > 0 ? res.items[idx - 1] : null;
        const cut = it.kind === "route" && prev?.kind === "date";
        return (
          <button
            key={it.key}
            type="button"
            role="option"
            aria-selected={false}
            className={
              "ns-notes-msugrow" +
              (it.kind === "date" ? " is-date" : " is-route") +
              (cut ? " is-cut" : "")
            }
            onMouseDown={keepFocus}
            onClick={() => onPick(it.insertToken)}
          >
            {it.kind === "date" ? (
              <>
                <span className="ns-notes-mdateico" aria-hidden="true">
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3">
                    <rect x="2.3" y="3.2" width="11.4" height="10.3" rx="1.4" />
                    <path d="M2.3 6.4h11.4M5.3 1.8v2.6M10.7 1.8v2.6" strokeLinecap="round" />
                  </svg>
                </span>
                <span className="nm">{it.displayLabel}</span>
                <span className="n">{it.insertToken}</span>
              </>
            ) : (
              <>
                <RouteRoundel route={it.route} size={16} className="ns-notes-mroundel xs" />
                <span className="nm">{it.route.name}</span>
                <span className="n">{it.route.code || it.insertToken}</span>
              </>
            )}
          </button>
        );
      })}
      {empty && (
        <p className="ns-notes-msughint">找不到符合的路線或日期（可輸入今天、12/12 或路線名）</p>
      )}
      <button
        type="button"
        className="ns-notes-msugclose"
        onMouseDown={keepFocus}
        onClick={onDismiss}
        aria-label="收起標註建議"
      >
        <IconXs size={10} />
        收起
      </button>
    </div>
  );
}

/* ═══ 工具列 ═══ */

export interface MobileTagToolbarProps {
  taRef: MutableRefObject<HTMLTextAreaElement | null>;
  /** 打字框目前的字（與 taRef 的 value 同步） */
  value: string;
  /** 游標處建議選了一個：新的全文與游標位置（呼叫端 setBody＋排存檔＋把游標放回去） */
  onReplace(next: { text: string; caret: number }): void;
  /** 點選器插入模式完成：names 可能是空的（沒勾就完成）；caret＝按「#」那一刻的游標 */
  onInsertTags(names: string[], caret: number | null): void;
  /** v1.42：插入結構化 Markdown 片段（待辦／標題／表格／摺疊／程式／分隔線） */
  onInsertSnippet?: (kind: NoteSnippetKind) => void;
  /** v1.42：開啟相簿選取內嵌相片 */
  onPickPhoto?: () => void;
  /** 選填：相片壓縮寫入中狀態 */
  photoBusy?: boolean;
}

function nextHeadingSnippetFor(text: string, caret: number): NoteSnippetKind {
  const pos = Math.max(0, Math.min(text.length, caret));
  const lineStart = text.lastIndexOf("\n", pos - 1) + 1;
  const lineEndIdx = text.indexOf("\n", pos);
  const line = text.slice(lineStart, lineEndIdx < 0 ? text.length : lineEndIdx);
  const m = /^[ \t　]*(#{1,6})[ \t　]+/.exec(line);
  if (!m) return "h2";
  const lv = m[1].length;
  if (lv === 2) return "h3";
  if (lv >= 3) return "h1";
  return "h2";
}

export function MobileTagToolbar({
  taRef,
  value,
  onReplace,
  onInsertTags,
  onInsertSnippet,
  onPickPhoto,
  photoBusy = false,
}: MobileTagToolbarProps) {
  const openPicker = useTagStore((s) => s.openPicker);
  const { at, dismiss } = useCaretTag(taRef, true);
  const {
    at: mentionAt,
    dismiss: dismissMention,
    reopenNow: reopenMentionNow,
  } = useCaretMention(taRef, value, true);

  const openInsert = () => {
    const ta = taRef.current;
    const caret = ta && document.activeElement === ta ? ta.selectionStart : null;
    openPicker({ mode: "insert", entityType: null, entityId: null, name: "", onInsert: (names) => onInsertTags(names, caret) });
  };

  const triggerMention = () => {
    const ta = taRef.current;
    const cur = ta ? ta.value : value;
    const s = ta && document.activeElement === ta ? ta.selectionStart : cur.length;
    const e = ta && document.activeElement === ta ? ta.selectionEnd : s;
    const res = insertAtTriggerAtSelection(cur, s, e);
    if (res.text === cur) {
      if (ta) {
        ta.focus();
        ta.setSelectionRange(res.caret, res.caret);
      }
      reopenMentionNow();
      return;
    }
    reopenMentionNow();
    onReplace({ text: res.text, caret: res.caret });
  };

  const triggerHeading = () => {
    if (!onInsertSnippet) return;
    const ta = taRef.current;
    const pos = ta ? ta.selectionStart : value.length;
    onInsertSnippet(nextHeadingSnippetFor(ta ? ta.value : value, pos));
  };

  return (
    <div className="ns-notes-mtagbar">
      {mentionAt ? (
        <MobileMentionSuggest
          query={mentionAt.query}
          onPick={(token) => onReplace(applyMentionPick(value, mentionAt.start, mentionAt.end, token))}
          onDismiss={dismissMention}
        />
      ) : at ? (
        <MobileTagSuggest
          q={at.q}
          onPick={(name) => onReplace(replaceAtCaret(value, at.start, at.caret, name))}
          onDismiss={dismiss}
        />
      ) : null}
      <div className="ns-notes-mtagbar-in" role="toolbar" aria-label="編輯工具列">
        <div className="ns-notes-mtagbar-tools">
          <button
            type="button"
            className="ns-notes-mtoolbtn is-hash"
            onMouseDown={keepFocus}
            onClick={openInsert}
            aria-label="插入荷札"
          >
            <span className="g" aria-hidden="true">#</span>
            <span>荷札</span>
          </button>

          <button
            type="button"
            className="ns-notes-mtoolbtn is-at"
            onMouseDown={keepFocus}
            onClick={triggerMention}
            aria-label="標註路線或日期"
          >
            <span className="g" aria-hidden="true">@</span>
            <span>標註</span>
          </button>

          {onInsertSnippet && (
            <>
              <button
                type="button"
                className="ns-notes-mtoolbtn"
                onMouseDown={keepFocus}
                onClick={() => onInsertSnippet("task")}
                aria-label="插入待辦核取方塊"
              >
                <span className="g" aria-hidden="true">☑</span>
                <span>待辦</span>
              </button>
              <button
                type="button"
                className="ns-notes-mtoolbtn"
                onMouseDown={keepFocus}
                onClick={triggerHeading}
                aria-label="插入或切換標題層級"
              >
                <span className="g" aria-hidden="true">H</span>
                <span>標題</span>
              </button>
              <button
                type="button"
                className="ns-notes-mtoolbtn"
                onMouseDown={keepFocus}
                onClick={() => onInsertSnippet("table")}
                aria-label="插入表格"
              >
                <span className="g" aria-hidden="true">⊞</span>
                <span>表格</span>
              </button>
              <button
                type="button"
                className="ns-notes-mtoolbtn"
                onMouseDown={keepFocus}
                onClick={() => onInsertSnippet("details")}
                aria-label="插入可摺疊段落"
              >
                <span className="g" aria-hidden="true">▸</span>
                <span>摺疊</span>
              </button>
              <button
                type="button"
                className="ns-notes-mtoolbtn"
                onMouseDown={keepFocus}
                onClick={() => onInsertSnippet("code")}
                aria-label="插入程式碼區塊"
              >
                <span className="g is-code" aria-hidden="true">&lt;/&gt;</span>
                <span>程式</span>
              </button>
              <button
                type="button"
                className="ns-notes-mtoolbtn"
                onMouseDown={keepFocus}
                onClick={() => onInsertSnippet("hr")}
                aria-label="插入分隔線"
              >
                <span className="g" aria-hidden="true">―</span>
                <span>分隔</span>
              </button>
            </>
          )}

          {onPickPhoto && (
            <button
              type="button"
              className="ns-notes-mtoolbtn is-photo"
              disabled={photoBusy}
              onMouseDown={keepFocus}
              onClick={onPickPhoto}
              aria-label="選取相片插入"
            >
              <IconCamera size={13} />
              <span>{photoBusy ? "壓縮中…" : "相片"}</span>
            </button>
          )}
        </div>

        <button
          type="button"
          className="done"
          onMouseDown={keepFocus}
          onClick={() => taRef.current?.blur()}
        >
          完成
        </button>
      </div>
    </div>
  );
}
