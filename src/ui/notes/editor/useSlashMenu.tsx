/**
 * useSlashMenu ＋ NoteEditorToolbar——桌機 `<textarea>` 行首 `/` 斜線選單與顯式插入工具列（第九本第三梯 v1.42 · 3A/3B）。
 *
 * 邊界鐵則：
 *   1. IME 組字守門：`e.nativeEvent.isComposing || e.keyCode === 229` 一律放行不攔截。
 *   2. 精準行首觸發：僅在行首（允許空白／Tab／全形空白縮排）輸入單一 `/` 後接中英數關鍵字時觸發；
 *      圍欄程式碼內、行內反引號、`https://` 網址、`11/30` 日期、`#荷札/子荷札` 或 `//` 註解皆 100% 不誤觸！
 *   3. 視覺規範法則 05「快捷鍵不是唯一入口」：同步匯出可點擊的 `<NoteEditorToolbar />`
 *      （含 `＋ 插入結構 ▾` 共用 `PopMenu` 與 `🖼 插入相片` 按鈕）。
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  formatMentionDateChipLabel,
  formatRouteMentionToken,
  shiftIsoDay,
} from "../../../domain/inlineMentions";
import { todayKey } from "../../../lib/date";
import { useNodeStore } from "../../../store/nodeStore";
import { useUiStore } from "../../../store/uiStore";
import { IconCamera } from "../../common/attachments/AttachmentCountBadge";
import { PopMenu, type PopMenuItem } from "../../common/PopMenu";
import {
  NOTE_SNIPPET_ITEMS,
  applyNoteSnippet,
  replaceSlashWithInlineToken,
  replaceSlashWithSnippet,
  type NoteSnippetKind,
} from "./noteInsertSnippets";
import type { InsertPhotoRange } from "./useNotePhotoInsert";
import "./noteEditorTools.css";

const SLASH_POP_W = 264;
const SLASH_POP_MAX_H = 300;
const RE_FENCE_LINE = /^ {0,3}(`{3,}|~{3,})/;

export type SlashActionItem =
  | {
      id: NoteSnippetKind;
      kind: "snippet";
      glyph: string;
      label: string;
      hint: string;
      keywords: readonly string[];
    }
  | {
      id: "date";
      kind: "date";
      glyph: string;
      label: string;
      hint: string;
      keywords: readonly string[];
    }
  | {
      id: "mention";
      kind: "mention";
      glyph: string;
      label: string;
      hint: string;
      keywords: readonly string[];
    }
  | {
      id: "photo";
      kind: "photo";
      glyph: string;
      label: string;
      hint: string;
      keywords: readonly string[];
    };

const DATE_SLASH_ITEM: SlashActionItem = {
  id: "date",
  kind: "date",
  glyph: "📅",
  label: "今天日期",
  hint: "插入 @YYYY-MM-DD 日期參照小牌",
  keywords: ["date", "today", "day", "日期", "今天", "日付"],
};

const MENTION_SLASH_ITEM: SlashActionItem = {
  id: "mention",
  kind: "mention",
  glyph: "@",
  label: "標註路線或日期",
  hint: "插入 @ 喚出路線與日期補完清單",
  keywords: ["mention", "route", "at", "標註", "路線", "參照"],
};

const PHOTO_SLASH_ITEM: SlashActionItem = {
  id: "photo",
  kind: "photo",
  glyph: "🖼",
  label: "插入相片",
  hint: "選取圖片壓縮同步（或直接 Ctrl+V 貼上）",
  keywords: ["photo", "image", "img", "pic", "相片", "圖片", "照片", "截圖"],
};

const ALL_SLASH_ITEMS: readonly SlashActionItem[] = [
  DATE_SLASH_ITEM,
  MENTION_SLASH_ITEM,
  ...NOTE_SNIPPET_ITEMS.map(
    (it): SlashActionItem => ({
      id: it.kind,
      kind: "snippet",
      glyph: it.glyph,
      label: it.label,
      hint: it.hint,
      keywords: it.keywords,
    }),
  ),
  PHOTO_SLASH_ITEM,
];

/**
 * 判斷游標處是否正處於合法的行首 `/關鍵字` 斜線指令：
 *   - 排除圍欄程式碼區塊（``` 或 ~~~）
 *   - 僅匹配「行首（含縮排）＋單一 `/`＋零或多個中英數識別字」，絕不干擾網址、日期與 `#荷札`
 */
export function slashQueryAtCaret(
  text: string,
  caret: number,
): { start: number; query: string } | null {
  const src = String(text ?? "");
  if (caret <= 0 || caret > src.length) return null;

  // 檢查游標前是否處於未閉合的圍欄程式碼區塊內
  const beforeAll = src.slice(0, caret);
  const linesBefore = beforeAll.split("\n");
  let inFence: string | null = null;
  for (let i = 0; i < linesBefore.length - 1; i++) {
    const ln = linesBefore[i];
    const fm = RE_FENCE_LINE.exec(ln);
    if (inFence) {
      if (fm && fm[1].charAt(0) === inFence.charAt(0) && fm[1].length >= inFence.length && /^\s*$/.test(ln.slice(fm[0].length))) {
        inFence = null;
      }
    } else if (fm) {
      inFence = fm[1];
    }
  }
  if (inFence) return null;

  const currentLineBeforeCaret = linesBefore[linesBefore.length - 1] ?? "";
  const m = /^([ \t　]*)\/([A-Za-z0-9\u4e00-\u9fff_-]*)$/.exec(currentLineBeforeCaret);
  if (!m) return null;

  const lineStartOffset = caret - currentLineBeforeCaret.length;
  const slashOffset = lineStartOffset + m[1].length;
  return {
    start: slashOffset,
    query: m[2].toLowerCase(),
  };
}

function filterSlashItems(query: string, includePhoto: boolean): SlashActionItem[] {
  const pool = includePhoto ? ALL_SLASH_ITEMS : ALL_SLASH_ITEMS.filter((x) => x.kind !== "photo");
  const q = query.trim().toLowerCase();
  if (!q) return [...pool];
  return pool.filter(
    (it) =>
      it.label.toLowerCase().includes(q) ||
      it.id.toLowerCase().includes(q) ||
      it.keywords.some((k) => k.toLowerCase().includes(q)),
  );
}

const MIRROR_PROPS = [
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "lineHeight",
  "letterSpacing",
  "wordSpacing",
  "textTransform",
  "paddingTop",
  "paddingLeft",
  "paddingRight",
  "paddingBottom",
  "borderTopWidth",
  "borderLeftWidth",
  "borderRightWidth",
  "boxSizing",
  "textIndent",
  "fontFeatureSettings",
  "tabSize",
] as const;

function caretXY(ta: HTMLTextAreaElement, pos: number): { x: number; y: number; lh: number } {
  const cs = getComputedStyle(ta);
  const div = document.createElement("div");
  for (const k of MIRROR_PROPS) {
    (div.style as unknown as Record<string, string>)[k] = cs[k];
  }
  Object.assign(div.style, {
    position: "absolute",
    visibility: "hidden",
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
    width: `${ta.offsetWidth}px`,
    top: "0",
    left: "-9999px",
  });
  div.textContent = ta.value.slice(0, pos);
  const sp = document.createElement("span");
  sp.textContent = ta.value.slice(pos) || ".";
  div.appendChild(sp);
  document.body.appendChild(div);
  const lhRaw = parseFloat(cs.lineHeight);
  const out = {
    x: sp.offsetLeft,
    y: sp.offsetTop,
    lh: Number.isFinite(lhRaw) ? lhRaw : parseFloat(cs.fontSize) * 1.6,
  };
  div.remove();
  return out;
}

interface SlashState {
  start: number;
  query: string;
  activeIdx: number;
  items: SlashActionItem[];
  left: number;
  top: number;
  above: boolean;
}

export interface UseSlashMenuOptions {
  taRef: RefObject<HTMLTextAreaElement | null>;
  setText: (nextText: string) => void;
  /** 點選「插入相片」時觸發（傳入已剝除 `/photo` 後的游標位置） */
  onInsertPhoto?: (replaceRange?: InsertPhotoRange) => void;
  /** 點選 `/mention` 插入 `@` 後通知行內標註建議立即展開 */
  onTriggerMention?: () => void;
}

export interface SlashMenuController {
  update: () => void;
  close: () => void;
  /** `<textarea onKeyDown>` 先交給它；回 `true` 代表斜線選單已處理該按鍵 */
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  /** 直接在目前游標處套用某個結構片段（供工具列按鈕共用） */
  insertSnippet: (kind: NoteSnippetKind) => void;
  open: boolean;
  popup: ReactNode;
  bind: { onSelect: () => void; onKeyUp: () => void; onClick: () => void };
}

export function useSlashMenu({
  taRef,
  setText,
  onInsertPhoto,
  onTriggerMention,
}: UseSlashMenuOptions): SlashMenuController {
  const [state, setState] = useState<SlashState | null>(null);
  const pendingSelection = useRef<{ start: number; end: number } | null>(null);
  const pendingNotifyMention = useRef(false);
  const dismissed = useRef<{ start: number; query: string } | null>(null);
  const hasPhoto = !!onInsertPhoto;

  const update = useCallback(() => {
    const ta = taRef.current;
    if (!ta || ta.selectionStart !== ta.selectionEnd || document.activeElement !== ta) {
      setState(null);
      return;
    }
    const hit = slashQueryAtCaret(ta.value, ta.selectionStart);
    if (!hit) {
      dismissed.current = null;
      setState(null);
      return;
    }
    const d = dismissed.current;
    if (d && d.start === hit.start && d.query === hit.query) {
      setState(null);
      return;
    }
    dismissed.current = null;
    const items = filterSlashItems(hit.query, hasPhoto);
    if (items.length === 0) {
      setState(null);
      return;
    }
    const rect = ta.getBoundingClientRect();
    if (!rect.width) {
      setState(null);
      return;
    }
    const c = caretXY(ta, hit.start);
    const x = rect.left + c.x - ta.scrollLeft;
    const lineTop = rect.top + c.y - ta.scrollTop;
    const below = lineTop + c.lh + 4;
    const above = below + SLASH_POP_MAX_H > window.innerHeight - 8 && lineTop - SLASH_POP_MAX_H > 8;
    const left = Math.max(8, Math.min(x - 4, window.innerWidth - SLASH_POP_W - 8));

    setState((prev) => ({
      start: hit.start,
      query: hit.query,
      activeIdx:
        prev && prev.start === hit.start && prev.query === hit.query
          ? Math.min(prev.activeIdx, items.length - 1)
          : 0,
      items,
      left,
      top: above ? lineTop - 4 : below,
      above,
    }));
  }, [hasPhoto, taRef]);

  const close = useCallback(() => setState(null), []);

  useEffect(() => {
    if (!state) return;
    const onScroll = () => update();
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [state !== null, update]);

  useLayoutEffect(() => {
    const sel = pendingSelection.current;
    const ta = taRef.current;
    if (!sel || !ta) return;
    pendingSelection.current = null;
    const notifyMention = pendingNotifyMention.current;
    pendingNotifyMention.current = false;
    ta.focus({ preventScroll: true });
    const a = Math.max(0, Math.min(ta.value.length, sel.start));
    const b = Math.max(a, Math.min(ta.value.length, sel.end));
    ta.setSelectionRange(a, b);
    if (notifyMention) {
      onTriggerMention?.();
    }
  });

  const insertSnippet = useCallback(
    (kind: NoteSnippetKind) => {
      const ta = taRef.current;
      if (!ta) return;
      const res = applyNoteSnippet(ta.value, ta.selectionStart, ta.selectionEnd, kind);
      pendingSelection.current = { start: res.selStart, end: res.selEnd };
      setState(null);
      setText(res.text);
    },
    [setText, taRef],
  );

  const pickItem = useCallback(
    (item: SlashActionItem) => {
      const ta = taRef.current;
      if (!ta || !state) return;
      const caret = ta.selectionStart;
      if (item.kind === "photo") {
        const stripped = ta.value.slice(0, state.start) + ta.value.slice(caret);
        pendingSelection.current = { start: state.start, end: state.start };
        setState(null);
        setText(stripped);
        onInsertPhoto?.({ from: state.start, to: state.start });
        return;
      }
      if (item.kind === "date") {
        const today = todayKey(useUiStore.getState().dayStartHour);
        const res = replaceSlashWithInlineToken(ta.value, state.start, caret, `@${today}`, true);
        pendingSelection.current = { start: res.selStart, end: res.selEnd };
        setState(null);
        setText(res.text);
        return;
      }
      if (item.kind === "mention") {
        const res = replaceSlashWithInlineToken(ta.value, state.start, caret, "@", false);
        pendingSelection.current = { start: res.selStart, end: res.selEnd };
        pendingNotifyMention.current = true;
        setState(null);
        setText(res.text);
        return;
      }
      const res = replaceSlashWithSnippet(ta.value, state.start, caret, item.id);
      pendingSelection.current = { start: res.selStart, end: res.selEnd };
      setState(null);
      setText(res.text);
    },
    [onInsertPhoto, setText, state, taRef],
  );

  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (!state) return false;
      if (e.nativeEvent.isComposing || e.keyCode === 229) return false;
      const count = state.items.length;
      if (!count) return false;

      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const dir = e.key === "ArrowDown" ? 1 : -1;
        const nextIdx = (state.activeIdx + dir + count) % count;
        setState({ ...state, activeIdx: nextIdx });
        return true;
      }
      if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const chosen = state.items[Math.min(state.activeIdx, count - 1)];
        if (!chosen) return false;
        e.preventDefault();
        e.stopPropagation();
        pickItem(chosen);
        return true;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        dismissed.current = { start: state.start, query: state.query };
        setState(null);
        return true;
      }
      return false;
    },
    [pickItem, state],
  );

  const popup =
    state && typeof document !== "undefined"
      ? createPortal(
          <div
            className={state.above ? "techo-card ns-slash-menu is-above" : "techo-card ns-slash-menu"}
            role="listbox"
            aria-label="插入結構選單"
            style={
              state.above
                ? { left: state.left, bottom: window.innerHeight - state.top }
                : { left: state.left, top: state.top }
            }
            onMouseDown={(e) => {
              // 防止點擊選單項目時觸發 textarea onBlur 提前退出編輯態
              e.preventDefault();
              e.stopPropagation();
            }}
          >
            <div className="ns-slash-head">插入結構 · 輸入關鍵字篩選</div>
            <div className="ns-slash-list">
              {state.items.map((it, idx) => {
                const active = idx === state.activeIdx;
                return (
                  <button
                    key={it.id}
                    type="button"
                    role="option"
                    aria-selected={active}
                    className={active ? "ns-slash-item is-active" : "ns-slash-item"}
                    onMouseEnter={() => setState((prev) => (prev ? { ...prev, activeIdx: idx } : prev))}
                    onClick={(e) => {
                      e.stopPropagation();
                      pickItem(it);
                    }}
                  >
                    <span className="ns-slash-glyph" aria-hidden="true">
                      {it.glyph}
                    </span>
                    <span className="ns-slash-text">
                      <span className="ns-slash-label">{it.label}</span>
                      <span className="ns-slash-hint">{it.hint}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>,
          document.body,
        )
      : null;

  const bind = useMemo(() => ({ onSelect: update, onKeyUp: update, onClick: update }), [update]);

  return {
    update,
    close,
    onKeyDown,
    insertSnippet,
    open: !!state,
    popup,
    bind,
  };
}

/* ═══════════ 顯式可點入口工具列（遵守視覺規範法則 05「快捷鍵不是唯一入口」） ═══════════ */

export interface NoteEditorToolbarProps {
  onInsertSnippet: (kind: NoteSnippetKind) => void;
  /** 一鍵插入 `@YYYY-MM-DD` 或 `@路線名` 標註 */
  onInsertMention?: (token: string) => void;
  /** 於游標處插入 `@` 並展開即時補完建議 */
  onTriggerMention?: () => void;
  onInsertPhoto?: () => void;
  photoBusy?: boolean;
  /**
   * 選填：當工具列 PopMenu（「插入結構 ▾」或「@ 標註 ▾」）開啟並接管焦點期間設為 `true`，
   * 供外層 `<textarea onBlur>` 守門免於誤退回閱讀態。
   */
  menuOpenRef?: MutableRefObject<boolean>;
  /** 關閉選單後把焦點還回 `<textarea>` */
  taRef?: RefObject<HTMLTextAreaElement | null>;
  className?: string;
}

export function NoteEditorToolbar({
  onInsertSnippet,
  onInsertMention,
  onTriggerMention,
  onInsertPhoto,
  photoBusy = false,
  menuOpenRef,
  taRef,
  className,
}: NoteEditorToolbarProps) {
  const [openMenu, setOpenMenu] = useState<"struct" | "mention" | null>(null);
  const structTriggerRef = useRef<HTMLButtonElement>(null);
  const mentionTriggerRef = useRef<HTMLButtonElement>(null);
  const liveRoutes = useNodeStore((s) => s.liveRoutes);
  const dayStartHour = useUiStore((s) => s.dayStartHour);

  const setOpenWithGuard = useCallback(
    (next: "struct" | "mention" | null) => {
      if (menuOpenRef) menuOpenRef.current = next !== null;
      setOpenMenu(next);
    },
    [menuOpenRef],
  );

  const restoreTextareaFocus = useCallback(() => {
    if (typeof requestAnimationFrame === "undefined") {
      if (!menuOpenRef?.current) {
        const ta = taRef?.current;
        if (ta && document.activeElement !== ta) ta.focus({ preventScroll: true });
      }
      return;
    }
    requestAnimationFrame(() => {
      if (menuOpenRef?.current) return;
      const ta = taRef?.current;
      if (ta && document.activeElement !== ta) {
        ta.focus({ preventScroll: true });
      }
    });
  }, [menuOpenRef, taRef]);

  const closeMenuAndRefocus = useCallback(() => {
    setOpenWithGuard(null);
    restoreTextareaFocus();
  }, [restoreTextareaFocus, setOpenWithGuard]);

  const toggleMenu = useCallback(
    (target: "struct" | "mention") => {
      if (openMenu === target) {
        closeMenuAndRefocus();
      } else {
        setOpenWithGuard(target);
      }
    },
    [closeMenuAndRefocus, openMenu, setOpenWithGuard],
  );

  useEffect(() => {
    return () => {
      if (menuOpenRef) menuOpenRef.current = false;
    };
  }, [menuOpenRef]);

  const structMenuItems = useMemo<PopMenuItem[]>(() => {
    const pick = (kind: NoteSnippetKind) => () => {
      setOpenWithGuard(null);
      onInsertSnippet(kind);
    };
    return [
      { key: "task", label: "☑ 待辦核取", caps: "- [ ]", onSelect: pick("task") },
      { key: "h1", label: "H1 大標題", caps: "#", group: "標題段落", onSelect: pick("h1") },
      { key: "h2", label: "H2 中標題", caps: "##", group: "標題段落", onSelect: pick("h2") },
      { key: "h3", label: "H3 小標題", caps: "###", group: "標題段落", onSelect: pick("h3") },
      { key: "table", label: "⊞ 表格（3×2）", onSelect: pick("table") },
      { key: "details", label: "▸ 可摺疊段落", onSelect: pick("details") },
      { key: "code", label: "</> 程式碼區塊", caps: "```", onSelect: pick("code") },
      { key: "quote", label: "❝ 引用段落", caps: ">", onSelect: pick("quote") },
      { key: "hr", label: "― 分隔線", caps: "---", cut: true, onSelect: pick("hr") },
    ];
  }, [onInsertSnippet, setOpenWithGuard]);

  const mentionMenuItems = useMemo<PopMenuItem[]>(() => {
    if (!onInsertMention) return [];
    const today = todayKey(dayStartHour);
    const yesterday = shiftIsoDay(today, -1);
    const items: PopMenuItem[] = [
      {
        key: "date-today",
        label: `📅 今天（${formatMentionDateChipLabel(today, today)}）`,
        caps: `@${today}`,
        onSelect: () => {
          setOpenWithGuard(null);
          onInsertMention(`@${today}`);
        },
      },
      {
        key: "date-yesterday",
        label: `📅 昨天（${formatMentionDateChipLabel(yesterday, today)}）`,
        caps: `@${yesterday}`,
        onSelect: () => {
          setOpenWithGuard(null);
          onInsertMention(`@${yesterday}`);
        },
      },
    ];
    if (onTriggerMention) {
      items.push({
        key: "type-at",
        label: "輸入 @ 自訂日期或搜尋…",
        caps: "@12/12",
        onSelect: () => {
          setOpenWithGuard(null);
          onTriggerMention();
        },
      });
    }
    if (liveRoutes.length === 0) {
      items.push({
        key: "$no-route",
        label: "尚無運行中路線",
        disabled: true,
        why: "目前沒有運行中的路線可標註",
        cut: true,
        onSelect: () => undefined,
      });
    } else {
      liveRoutes.forEach((r, idx) => {
        const tok = formatRouteMentionToken(r.name);
        items.push({
          key: `route:${r.id}`,
          label: r.code ? `● ${r.name}（${r.code}）` : `● ${r.name}`,
          caps: tok,
          cut: idx === 0,
          onSelect: () => {
            setOpenWithGuard(null);
            onInsertMention(tok);
          },
        });
      });
    }
    return items;
  }, [dayStartHour, liveRoutes, onInsertMention, onTriggerMention, setOpenWithGuard]);

  const cls = className ? `ns-note-edtools ${className}` : "ns-note-edtools";

  return (
    <div
      className={cls}
      role="toolbar"
      aria-label="筆記結構、標註與相片工具列"
      onClick={(e) => e.stopPropagation()}
    >
      <button
        ref={structTriggerRef}
        type="button"
        className="ns-btn btn-ghost ns-btn--sm ns-note-edbtn"
        aria-haspopup="menu"
        aria-expanded={openMenu === "struct"}
        title="插入表格、待辦核取、摺疊段落或標題（亦可在行首輸入 / 喚出）"
        onMouseDown={(e) => {
          e.preventDefault();
        }}
        onClick={(e) => {
          e.stopPropagation();
          toggleMenu("struct");
        }}
      >
        <span>＋ 插入結構 ▾</span>
      </button>

      {onInsertMention && (
        <button
          ref={mentionTriggerRef}
          type="button"
          className="ns-btn btn-ghost ns-btn--sm ns-note-edbtn"
          aria-haspopup="menu"
          aria-expanded={openMenu === "mention"}
          title="標註路線或日期（亦可直接輸入 @ 或 /date）"
          onMouseDown={(e) => {
            e.preventDefault();
          }}
          onClick={(e) => {
            e.stopPropagation();
            toggleMenu("mention");
          }}
        >
          <span>@ 標註 ▾</span>
        </button>
      )}

      {onInsertPhoto && (
        <button
          type="button"
          className="ns-btn btn-ghost ns-btn--sm ns-note-edbtn"
          disabled={photoBusy}
          title="選取相片壓縮內嵌（亦可直接 Ctrl+V 貼上截圖）"
          onMouseDown={(e) => {
            e.preventDefault();
          }}
          onClick={(e) => {
            e.stopPropagation();
            onInsertPhoto();
          }}
        >
          <IconCamera size={13} />
          <span>{photoBusy ? "壓縮相片中…" : "插入相片"}</span>
        </button>
      )}

      <span className="ns-note-edhint">輸入 @ 標註路線／日期・行首 / 插入結構</span>

      {openMenu === "struct" && (
        <PopMenu
          anchor={structTriggerRef.current}
          overline={{ zh: "插入結構", latin: "Insert" }}
          label="插入 Markdown 結構"
          items={structMenuItems}
          onClose={closeMenuAndRefocus}
          returnFocus={() => taRef?.current ?? structTriggerRef.current}
        />
      )}

      {openMenu === "mention" && (
        <PopMenu
          anchor={mentionTriggerRef.current}
          overline={{ zh: "行內標註", latin: "Mention" }}
          label="標註日期或路線"
          items={mentionMenuItems}
          onClose={closeMenuAndRefocus}
          returnFocus={() => taRef?.current ?? mentionTriggerRef.current}
        />
      )}
    </div>
  );
}
