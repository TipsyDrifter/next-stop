/**
 * NoteToc——長篇筆記可收合標題大綱面板（第九本第三梯 v1.42 · 3A）。
 *
 * - 當標題數 `< 2` 時完全不渲染，保持短便簽與日記版面清爽。
 * - 點擊項目一律 `e.stopPropagation()` 並以 `scrollIntoView` 平滑捲動至對應標題，
 *   絕不改寫 `location.hash` 或瀏覽器 history（嚴守返回鍵探針規範）。
 */
import { useMemo, useState, type MouseEvent, type RefObject } from "react";
import { extractMarkdownToc, parseMarkdown, type TocItem } from "../../../domain/markdown";
import { inlineSegments } from "../../../domain/tags";
import { IconChevron } from "../../common/icons";
import "./noteEditorTools.css";

export interface NoteTocProps {
  /** 已計算好的 TOC 陣列（與 `body` 二擇一傳入即可） */
  toc?: readonly TocItem[];
  /** 原始 Markdown 內文（未傳 `toc` 時自動解析擷取） */
  body?: string;
  /** 選填：指定搜尋標題元素的容器範圍（預設從 `document` 尋找） */
  containerRef?: RefObject<HTMLElement | null>;
  /** 預設展開狀態（預設 false，收合為單行「本頁大綱（N）」條） */
  defaultOpen?: boolean;
  className?: string;
}

export function NoteToc({
  toc,
  body,
  containerRef,
  defaultOpen = false,
  className,
}: NoteTocProps) {
  const items = useMemo<readonly TocItem[]>(() => {
    if (toc) return toc;
    if (!body || !body.includes("#")) return [];
    return extractMarkdownToc(parseMarkdown(body, inlineSegments));
  }, [toc, body]);

  const [open, setOpen] = useState(defaultOpen);

  if (items.length < 2) return null;

  const handleJump = (e: MouseEvent<HTMLButtonElement>, anchorId: string) => {
    e.preventDefault();
    e.stopPropagation();
    const root = containerRef?.current ?? (typeof document !== "undefined" ? document : null);
    if (!root) return;
    const target =
      root instanceof Document
        ? root.getElementById(anchorId)
        : root.querySelector<HTMLElement>(`[data-md-anchor="${anchorId}"], #${anchorId}`);
    if (!target) return;

    // 若目標標題位於收合中的 <details> 內，自動展開其祖先 <details>
    let parent: HTMLElement | null = target.parentElement;
    while (parent) {
      if (parent instanceof HTMLDetailsElement && !parent.open) {
        parent.open = true;
      }
      parent = parent.parentElement;
    }

    const reduceMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    target.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  };

  const cls = className ? `ns-note-toc ${className}` : "ns-note-toc";

  return (
    <nav
      className={open ? `${cls} is-open` : cls}
      aria-label="本頁大綱"
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className="ns-note-toc-toggle"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        <IconChevron open={open} size={13} />
        <span className="ns-note-toc-title">本頁大綱</span>
        <span className="ns-note-toc-count">{items.length}</span>
      </button>

      {open && (
        <ol className="ns-note-toc-list">
          {items.map((it) => (
            <li key={it.anchorId} className={`ns-note-toc-li lv-${it.level}`}>
              <button
                type="button"
                className="ns-note-toc-btn"
                onClick={(e) => handleJump(e, it.anchorId)}
              >
                {it.text}
              </button>
            </li>
          ))}
        </ol>
      )}
    </nav>
  );
}
