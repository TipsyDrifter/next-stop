/**
 * useInlineMentionSuggest——桌機 `<textarea>` 游標處輸入 `@` 即時補完 `@路線` 與 `@YYYY-MM-DD` 日期（回饋專卷二第三梯 v1.49 · 3A-5；D-1.47-9）。
 *
 * 對齊 `useInlineTagSuggest` 與 `useSlashMenu` 邊界鐵則：
 *   1. IME 組字守門：`e.nativeEvent.isComposing || e.keyCode === 229` 一律放行不攔截；`compositionend` 後自動重算建議。
 *   2. 鏡像游標定位 Portal 浮層（`.techo-card.ns-mention-menu`），貼近視窗底端自動上翻，捲動／縮放即時重算。
 *   3. `↑/↓` 選取、`Enter/Tab` 補完、`Esc` 僅收起建議不退編輯（同位置字未變前不再重彈）。
 *   4. 浮層 `onMouseDown` 呼叫 `e.preventDefault()` 防 `<textarea>` 失焦誤退回閱讀態。
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  applyMentionPick,
  buildMentionSuggestions,
  insertAtTriggerAtSelection,
  insertMentionAtSelection,
  mentionAtCaret,
  type MentionSuggestionItem,
} from "../../../domain/inlineMentions";
import type { NodeRow } from "../../../domain/node";
import { todayKey } from "../../../lib/date";
import { useNodeStore } from "../../../store/nodeStore";
import { useUiStore } from "../../../store/uiStore";
import { RouteRoundel } from "../../common/RouteRoundel";
import "./noteEditorTools.css";

const MENTION_POP_W = 308;
const MENTION_POP_MAX_H = 296;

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

interface MentionSugState {
  start: number;
  end: number;
  rawQuery: string;
  activeIdx: number;
  items: MentionSuggestionItem<NodeRow>[];
  left: number;
  top: number;
  above: boolean;
}

export interface InlineMentionSuggest {
  update: () => void;
  close: () => void;
  /** `<textarea onKeyDown>` 交給它；回 `true` 代表建議清單已處理該按鍵 */
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  /** 於游標／選取處直接插入指定 `@...` 標記（供工具列顯式選單共用） */
  insertToken: (token: string) => void;
  /** 於游標／選取處插入 `@` 並立即喚出補完浮層（供 `/mention` 或工具列共用） */
  triggerAtCaret: () => void;
  open: boolean;
  popup: ReactNode;
  bind: { onSelect: () => void; onKeyUp: () => void; onClick: () => void };
}

export function useInlineMentionSuggest(
  taRef: RefObject<HTMLTextAreaElement | null>,
  setText: (next: string) => void,
): InlineMentionSuggest {
  const [state, setState] = useState<MentionSugState | null>(null);
  const liveRoutes = useNodeStore((s) => s.liveRoutes);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const pendingCaret = useRef<number | null>(null);
  const reopenAfterCaret = useRef(false);
  const dismissed = useRef<{ start: number; rawQuery: string } | null>(null);
  const composingRef = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);

  const update = useCallback(() => {
    const ta = taRef.current;
    if (!ta || composingRef.current || ta.selectionStart !== ta.selectionEnd || document.activeElement !== ta) {
      if (!ta || document.activeElement !== ta) setState(null);
      return;
    }
    const hit = mentionAtCaret(ta.value, ta.selectionStart);
    if (!hit) {
      dismissed.current = null;
      setState(null);
      return;
    }
    const d = dismissed.current;
    if (d && d.start === hit.start && d.rawQuery === hit.rawQuery) {
      setState(null);
      return;
    }
    dismissed.current = null;

    const today = todayKey(useUiStore.getState().dayStartHour);
    const sug = buildMentionSuggestions({
      query: hit.query,
      today,
      liveRoutes: useNodeStore.getState().liveRoutes,
      maxRoutes: 16,
    });
    if (sug.items.length === 0) {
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
    const above = below + MENTION_POP_MAX_H > window.innerHeight - 8 && lineTop - MENTION_POP_MAX_H > 8;
    const left = Math.max(8, Math.min(x - 4, window.innerWidth - MENTION_POP_W - 8));

    setState((prev) => ({
      start: hit.start,
      end: hit.end,
      rawQuery: hit.rawQuery,
      activeIdx:
        prev && prev.start === hit.start && prev.rawQuery === hit.rawQuery
          ? Math.min(prev.activeIdx, sug.items.length - 1)
          : 0,
      items: sug.items,
      left,
      top: above ? lineTop - 4 : below,
      above,
    }));
  }, [taRef]);

  const close = useCallback(() => setState(null), []);

  // 路線或日界線更新時若建議開著即重算
  useEffect(() => {
    if (state) update();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveRoutes, dayStartHour]);

  // IME 組字結束後自動更新建議清單
  useEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    const onCompStart = () => {
      composingRef.current = true;
    };
    const onCompEnd = () => {
      composingRef.current = false;
      window.setTimeout(update, 0);
    };
    ta.addEventListener("compositionstart", onCompStart);
    ta.addEventListener("compositionend", onCompEnd);
    return () => {
      ta.removeEventListener("compositionstart", onCompStart);
      ta.removeEventListener("compositionend", onCompEnd);
    };
  });

  // 捲動或視窗縮放時重新定位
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

  // 鍵盤上下選取時將高亮列捲入可視區
  useEffect(() => {
    if (!state || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>(".ns-mention-item.is-active");
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [state?.activeIdx]);

  // 插入後還原游標與焦點（必要時立即喚出 `@` 建議清單）
  useLayoutEffect(() => {
    const pos = pendingCaret.current;
    const ta = taRef.current;
    if (pos === null || !ta) return;
    pendingCaret.current = null;
    const shouldReopen = reopenAfterCaret.current;
    reopenAfterCaret.current = false;
    ta.focus({ preventScroll: true });
    const clamped = Math.max(0, Math.min(ta.value.length, pos));
    ta.setSelectionRange(clamped, clamped);
    if (shouldReopen) {
      dismissed.current = null;
      update();
    }
  });

  const pickItem = useCallback(
    (item: MentionSuggestionItem<NodeRow>) => {
      const ta = taRef.current;
      if (!ta || !state) return;
      const end = Math.max(state.end, ta.selectionStart);
      const res = applyMentionPick(ta.value, state.start, end, item.insertToken);
      pendingCaret.current = res.caret;
      setState(null);
      setText(res.text);
    },
    [setText, state, taRef],
  );

  const insertToken = useCallback(
    (token: string) => {
      const ta = taRef.current;
      if (!ta) return;
      const res = insertMentionAtSelection(ta.value, ta.selectionStart, ta.selectionEnd, token);
      pendingCaret.current = res.caret;
      setState(null);
      setText(res.text);
    },
    [setText, taRef],
  );

  const triggerAtCaret = useCallback(() => {
    const ta = taRef.current;
    if (!ta) return;
    const res = insertAtTriggerAtSelection(ta.value, ta.selectionStart, ta.selectionEnd);
    dismissed.current = null;
    if (res.text === ta.value) {
      ta.focus({ preventScroll: true });
      ta.setSelectionRange(res.caret, res.caret);
      update();
      return;
    }
    pendingCaret.current = res.caret;
    reopenAfterCaret.current = true;
    setText(res.text);
  }, [setText, taRef, update]);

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
        dismissed.current = { start: state.start, rawQuery: state.rawQuery };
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
            className={state.above ? "techo-card ns-mention-menu is-above" : "techo-card ns-mention-menu"}
            role="listbox"
            aria-label="路線與日期標註建議"
            style={
              state.above
                ? { left: state.left, bottom: window.innerHeight - state.top }
                : { left: state.left, top: state.top }
            }
            onMouseDown={(e) => {
              // 防止點擊建議列觸發 textarea onBlur 退回閱讀態
              e.preventDefault();
              e.stopPropagation();
            }}
          >
            <div className="ns-mention-head">標註日期或路線 · 可輸入今天、12/12 或路線名</div>
            <div ref={listRef} className="ns-mention-list">
              {state.items.map((it, idx) => {
                const active = idx === state.activeIdx;
                const prev = idx > 0 ? state.items[idx - 1] : null;
                const showRouteDivider = it.kind === "route" && prev?.kind === "date";
                return (
                  <div key={it.key} className={showRouteDivider ? "ns-mention-rowwrap is-cut" : "ns-mention-rowwrap"}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={active ? "ns-mention-item is-active" : "ns-mention-item"}
                      onMouseEnter={() => setState((s) => (s ? { ...s, activeIdx: idx } : s))}
                      onClick={(e) => {
                        e.stopPropagation();
                        pickItem(it);
                      }}
                    >
                      {it.kind === "date" ? (
                        <>
                          <span className="ns-mention-dateico" aria-hidden="true">
                            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3">
                              <rect x="2.3" y="3.2" width="11.4" height="10.3" rx="1.4" />
                              <path d="M2.3 6.4h11.4M5.3 1.8v2.6M10.7 1.8v2.6" strokeLinecap="round" />
                            </svg>
                          </span>
                          <span className="ns-mention-main">{it.displayLabel}</span>
                          <span className="ns-mention-token">{it.insertToken}</span>
                        </>
                      ) : (
                        <>
                          <RouteRoundel route={it.route} size={16} className="ns-mention-roundel" />
                          <span className="ns-mention-main">{it.route.name}</span>
                          <span className="ns-mention-token">{it.route.code || it.insertToken}</span>
                        </>
                      )}
                    </button>
                  </div>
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
    insertToken,
    triggerAtCaret,
    open: !!state,
    popup,
    bind,
  };
}
