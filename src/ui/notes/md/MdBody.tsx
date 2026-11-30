/**
 * MdBody——筆記／日記閱讀態的 Markdown 排版（桌機與手機共用 AST 渲染器；車次④契約 §5.0 ＋ 第九本第三梯 v1.42 結構化與內嵌相片升級）。
 *
 * 鐵則：
 *   - 純 AST → React 元素渲染，整條線零 HTML 字串注入。
 *   - 所有閱讀態互動元素（核取方塊、`<details><summary>`、相片開燈箱、程式碼右上角複製鈕、連結、荷札小牌）
 *     一律 `e.stopPropagation()`，絕不誤觸外層 `.ns-notes-read` 跳入 `<textarea>` 編輯態！
 */
import {
  Fragment,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { attachmentRepo } from "../../../data/attachmentRepo";
import type { AttachmentRow } from "../../../domain/attachments";
import { tokenizeCode } from "../../../domain/codeHighlight";
import {
  extractNoteAttachmentIds,
  parseMarkdown,
  removeAttachmentFromMarkdown,
  updateAttachmentAltInMarkdown,
  urlSegHref,
  type MdBlock,
  type MdInline,
} from "../../../domain/markdown";
import { inlineSegments } from "../../../domain/tags";
import { useAttachmentStore } from "../../../store/attachmentStore";
import type { TagBackRef } from "../../../store/tagStore";
import { useTagStore } from "../../../store/tagStore";
import { useUiStore } from "../../../store/uiStore";
import { IconCamera } from "../../common/attachments/AttachmentCountBadge";
import { PhotoLightbox, type LightboxPhotoItem } from "../../common/attachments/PhotoLightbox";
import { openLink } from "../openLink";
import { TagChip } from "../tags/TagChip";
import { emRuns } from "./emRuns";
import { MdTagSlot } from "./mdTagSlot";
import { useNoteAttachments } from "./useNoteAttachments";
import "../notes-tags.css";
import "../notes-md.css";

export interface MdBodyProps {
  body: string;
  /** 點小牌時的「回到剛才」（點下去那一刻才算，標題可能剛改過） */
  backRef(): TagBackRef;
  /** 空白時那一行（閱讀態提示） */
  empty?: string;
  /** v1.42 3A：點擊核取方塊 `- [ ]` ⇄ `- [x]` 時回傳原始 0-based 行號 */
  onToggleTask?: (lineIndex: number) => void;
  /** v1.42 3B：於燈箱修改圖說或移除相片時，同步回寫 Markdown 內文 */
  onUpdateBody?: (updater: (prev: string) => string) => void;
  /** 選填：燈箱頂部來源說明（如筆記標題或日記日期） */
  sourceLabel?: string;
}

interface MdRenderCtxValue {
  attById: ReadonlyMap<string, AttachmentRow>;
  attLoading: boolean;
  onOpenPhoto: (attId: string) => void;
  onToggleTask?: (lineIndex: number) => void;
}

const MdRenderCtx = createContext<MdRenderCtxValue>({
  attById: new Map(),
  attLoading: false,
  onOpenPhoto: () => {},
});

function Link({ href, children }: { href: string; children: ReactNode }) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    e.stopPropagation();
    void openLink(href);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLAnchorElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") e.stopPropagation();
  };
  return (
    <a href={href} title={href} target="_blank" rel="noopener noreferrer" onClick={onClick} onKeyDown={onKeyDown}>
      {children}
    </a>
  );
}

function InlineAttachment({ attId, alt }: { attId: string; alt: string }) {
  const { attById, attLoading, onOpenPhoto } = useContext(MdRenderCtx);
  const row = attById.get(attId);
  const caption = alt.trim() || row?.caption?.trim() || "";

  if (!row) {
    return (
      <span
        className={attLoading ? "ns-md-att-placeholder is-loading" : "ns-md-att-placeholder"}
        onClick={(e) => e.stopPropagation()}
      >
        <IconCamera size={14} />
        <span>
          {attLoading
            ? "相片載入中…"
            : caption
              ? `相片「${caption}」尚未同步或已移除`
              : "相片尚未同步或已移除"}
        </span>
      </span>
    );
  }

  return (
    <span className="ns-md-att-wrap" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className="ns-md-att-card"
        aria-label={caption ? `放大檢視相片：${caption}` : "放大檢視相片"}
        onClick={(e) => {
          e.stopPropagation();
          onOpenPhoto(attId);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") e.stopPropagation();
        }}
      >
        <img
          src={row.photo_data}
          alt={caption || "筆記相片"}
          loading="lazy"
          className="ns-md-att-img"
        />
        {caption && <span className="ns-md-att-cap">{caption}</span>}
      </button>
    </span>
  );
}

function CodeBlock({ text, lang }: { text: string; lang: string | null }) {
  const tokens = useMemo(() => tokenizeCode(text, lang), [text, lang]);
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = (e: MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => setCopied(false), 1600);
      },
      () => undefined,
    );
  };

  const langLabel = lang?.trim().split(/\s+/)[0] ?? "";

  return (
    <div className="ns-md-codewrap">
      <div className="ns-md-codebar" onClick={(e) => e.stopPropagation()}>
        {langLabel ? <span className="ns-md-codelang">{langLabel}</span> : <span />}
        <button
          type="button"
          className="ns-md-codecopy"
          aria-label="複製程式碼"
          title="複製程式碼"
          onClick={handleCopy}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") e.stopPropagation();
          }}
        >
          {copied ? "已複製" : "複製"}
        </button>
      </div>
      <pre data-lang={lang ?? undefined}>
        <code>
          {tokens.map((tok, idx) =>
            tok.kind === "plain" ? (
              <Fragment key={idx}>{tok.text}</Fragment>
            ) : (
              <span key={idx} className={`ns-tok-${tok.kind}`}>
                {tok.text}
              </span>
            ),
          )}
        </code>
      </pre>
    </div>
  );
}

function Inlines({ nodes, backRef, inEm }: { nodes: readonly MdInline[]; backRef(): TagBackRef; inEm?: boolean }) {
  const renderTag = useContext(MdTagSlot);
  return (
    <>
      {nodes.map((n, i) => {
        switch (n.kind) {
          case "text":
            if (inEm)
              return (
                <Fragment key={i}>
                  {emRuns(n.text).map((r, k) =>
                    r.latin ? (
                      <span key={k} className="lat">
                        {r.text}
                      </span>
                    ) : (
                      <Fragment key={k}>{r.text}</Fragment>
                    ),
                  )}
                </Fragment>
              );
            return <Fragment key={i}>{n.text}</Fragment>;
          case "code":
            return <code key={i}>{n.text.replace(/^(`+)([\s\S]*)\1$/, "$2")}</code>;
          case "url": {
            const href = urlSegHref(n.text);
            return href ? (
              <Link key={i} href={href}>
                {n.text}
              </Link>
            ) : (
              <Fragment key={i}>{n.text}</Fragment>
            );
          }
          case "link":
            return (
              <Link key={i} href={n.href}>
                {n.text}
              </Link>
            );
          case "attachment":
            return <InlineAttachment key={i} attId={n.attId} alt={n.alt} />;
          case "tag":
            if (renderTag) return <Fragment key={i}>{renderTag(n.occ)}</Fragment>;
            return (
              <TagChip
                key={i}
                size="sm"
                name={n.occ.raw}
                title={`看 #${n.occ.name} 的清單`}
                onOpen={(e) => {
                  e.stopPropagation();
                  void useTagStore.getState().openTagPage(n.occ.key, backRef());
                }}
              />
            );
          case "strong":
            return (
              <strong key={i}>
                <Inlines nodes={n.children} backRef={backRef} inEm={inEm} />
              </strong>
            );
          case "em":
            return (
              <em key={i}>
                <Inlines nodes={n.children} backRef={backRef} inEm />
              </em>
            );
        }
      })}
    </>
  );
}

function Lines({ lines, backRef }: { lines: readonly MdInline[][]; backRef(): TagBackRef }) {
  return (
    <>
      {lines.map((l, j) => (
        <Fragment key={j}>
          {j > 0 && <br />}
          <Inlines nodes={l} backRef={backRef} />
        </Fragment>
      ))}
    </>
  );
}

function Block({ b, backRef }: { b: MdBlock; backRef(): TagBackRef }): ReactNode {
  const { onToggleTask } = useContext(MdRenderCtx);

  switch (b.type) {
    case "heading": {
      const H = b.level === 1 ? "h3" : b.level === 2 ? "h4" : "h5";
      return (
        <H id={b.anchorId} data-md-anchor={b.anchorId}>
          <Inlines nodes={b.inline} backRef={backRef} />
        </H>
      );
    }
    case "paragraph":
      return (
        <p>
          <Lines lines={b.lines} backRef={backRef} />
        </p>
      );
    case "quote":
      return (
        <blockquote>
          <Lines lines={b.lines} backRef={backRef} />
        </blockquote>
      );
    case "list": {
      const hasTask = b.items.some((it) => it.checked !== null);
      const items = b.items.map((it, k) => {
        if (it.checked !== null) {
          const isDone = it.checked;
          const interactive = !!onToggleTask;
          return (
            <li key={k} className={isDone ? "ns-md-task is-done" : "ns-md-task"}>
              <span className="ns-md-task-row">
                <input
                  type="checkbox"
                  className="ns-md-task-cb"
                  checked={isDone}
                  disabled={!interactive}
                  aria-label={isDone ? "取消勾選待辦項目" : "勾選完成待辦項目"}
                  title={!interactive ? "此處為唯讀預覽" : undefined}
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") e.stopPropagation();
                  }}
                  onChange={(e) => {
                    e.stopPropagation();
                    onToggleTask?.(it.lineIndex);
                  }}
                />
                <span className="ns-md-task-txt">
                  <Inlines nodes={it.inline} backRef={backRef} />
                </span>
              </span>
              {it.children.map((c, ci) => (
                <Block key={ci} b={c} backRef={backRef} />
              ))}
            </li>
          );
        }
        return (
          <li key={k}>
            <Inlines nodes={it.inline} backRef={backRef} />
            {it.children.map((c, ci) => (
              <Block key={ci} b={c} backRef={backRef} />
            ))}
          </li>
        );
      });
      const cls = hasTask ? "ns-md-tasklist" : undefined;
      return b.ordered ? (
        <ol className={cls} start={b.start !== 1 ? b.start : undefined}>
          {items}
        </ol>
      ) : (
        <ul className={cls}>{items}</ul>
      );
    }
    case "table":
      return (
        <div className="ns-md-tablewrap" onClick={(e) => e.stopPropagation()}>
          <table className="ns-md-table">
            <thead>
              <tr>
                {b.headers.map((cell, ci) => (
                  <th key={ci} style={b.aligns[ci] ? { textAlign: b.aligns[ci]! } : undefined}>
                    <Inlines nodes={cell} backRef={backRef} />
                  </th>
                ))}
              </tr>
            </thead>
            {b.rows.length > 0 && (
              <tbody>
                {b.rows.map((row, ri) => (
                  <tr key={ri}>
                    {row.map((cell, ci) => (
                      <td key={ci} style={b.aligns[ci] ? { textAlign: b.aligns[ci]! } : undefined}>
                        <Inlines nodes={cell} backRef={backRef} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            )}
          </table>
        </div>
      );
    case "details":
      return (
        <details className="ns-md-details" open={b.open || undefined}>
          <summary
            className="ns-md-summary"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") e.stopPropagation();
            }}
          >
            <span className="ns-md-summary-txt">
              <Inlines nodes={b.summary} backRef={backRef} />
            </span>
          </summary>
          <div className="ns-md-details-body">
            {b.children.map((c, ci) => (
              <Block key={ci} b={c} backRef={backRef} />
            ))}
          </div>
        </details>
      );
    case "code":
      return <CodeBlock text={b.text} lang={b.lang} />;
    case "hr":
      return <hr />;
  }
}

/** 從 AST 收集每個 `attId` 在內文裡的圖說（`![alt](ns-att://id)` 的 `alt`） */
function collectAltMap(blocks: readonly MdBlock[]): Map<string, string> {
  const map = new Map<string, string>();
  const walkInlines = (nodes: readonly MdInline[]): void => {
    for (const n of nodes) {
      if (n.kind === "attachment") {
        if (!map.has(n.attId) && n.alt.trim()) map.set(n.attId, n.alt.trim());
      } else if (n.kind === "strong" || n.kind === "em") {
        walkInlines(n.children);
      }
    }
  };
  const walkBlocks = (bs: readonly MdBlock[]): void => {
    for (const b of bs) {
      if (b.type === "heading") walkInlines(b.inline);
      else if (b.type === "paragraph" || b.type === "quote") b.lines.forEach(walkInlines);
      else if (b.type === "list") {
        for (const it of b.items) {
          walkInlines(it.inline);
          walkBlocks(it.children);
        }
      } else if (b.type === "table") {
        b.headers.forEach(walkInlines);
        b.rows.forEach((r) => r.forEach(walkInlines));
      } else if (b.type === "details") {
        walkInlines(b.summary);
        walkBlocks(b.children);
      }
    }
  };
  walkBlocks(blocks);
  return map;
}

export function MdBody({
  body,
  backRef,
  empty = "（空白，點一下開始寫）",
  onToggleTask,
  onUpdateBody,
  sourceLabel,
}: MdBodyProps) {
  const blocks = useMemo(() => parseMarkdown(body, inlineSegments), [body]);
  const attIds = useMemo(() => extractNoteAttachmentIds(body), [body]);
  const altById = useMemo(() => collectAltMap(blocks), [blocks]);
  const { byId: attById, loading: attLoading, updateLocalRow, removeLocalId } = useNoteAttachments(attIds);
  const [openAttId, setOpenAttId] = useState<string | null>(null);

  const lightboxItems = useMemo<LightboxPhotoItem[]>(() => {
    const items: LightboxPhotoItem[] = [];
    for (const id of attIds) {
      const row = attById.get(id);
      if (!row) continue;
      const mdAlt = altById.get(id);
      items.push({
        id: row.id,
        photoData: row.photo_data,
        caption: mdAlt ?? row.caption,
        width: row.width,
        height: row.height,
        byteSize: row.byte_size,
        sourceLabel,
      });
    }
    return items;
  }, [attIds, attById, altById, sourceLabel]);

  const openIndex = useMemo(() => {
    if (!openAttId) return -1;
    return lightboxItems.findIndex((it) => it.id === openAttId);
  }, [openAttId, lightboxItems]);

  const onOpenPhoto = useCallback((attId: string) => {
    setOpenAttId(attId);
  }, []);

  const handleUpdateCaption = useCallback(
    async (id: string, nextCaption: string) => {
      try {
        const updated = await attachmentRepo.updateCaption(id, nextCaption);
        updateLocalRow(updated);
        onUpdateBody?.((prev) => updateAttachmentAltInMarkdown(prev, id, updated.caption));
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        useUiStore.getState().showToast({ message: msg || "更新圖說失敗" });
      }
    },
    [onUpdateBody, updateLocalRow],
  );

  const handleDeletePhoto = useCallback(
    async (id: string) => {
      if (!onUpdateBody) return;
      try {
        const row = attById.get(id);
        const curIdx = lightboxItems.findIndex((it) => it.id === id);
        const nextList = lightboxItems.filter((it) => it.id !== id);
        await attachmentRepo.deleteAttachment(id);
        removeLocalId(id);
        if (row) {
          useAttachmentStore.getState().bumpCount(row.entity_type, row.entity_id, -1);
        }
        onUpdateBody((prev) => removeAttachmentFromMarkdown(prev, id));
        if (nextList.length === 0) {
          setOpenAttId(null);
        } else {
          const nextIdx = Math.min(Math.max(0, curIdx), nextList.length - 1);
          setOpenAttId(nextList[nextIdx].id);
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        useUiStore.getState().showToast({ message: msg || "移除相片失敗" });
      }
    },
    [attById, lightboxItems, onUpdateBody, removeLocalId],
  );

  const ctxVal = useMemo<MdRenderCtxValue>(
    () => ({
      attById,
      attLoading,
      onOpenPhoto,
      onToggleTask,
    }),
    [attById, attLoading, onOpenPhoto, onToggleTask],
  );

  if (!blocks.length) return <p className="ph">{empty}</p>;

  return (
    <MdRenderCtx.Provider value={ctxVal}>
      {blocks.map((b, i) => (
        <Block key={i} b={b} backRef={backRef} />
      ))}
      {openIndex >= 0 && (
        <PhotoLightbox
          backId="notes.mdPhotoLightbox"
          items={lightboxItems}
          index={openIndex}
          onIndexChange={(idx) => {
            const target = lightboxItems[idx];
            if (target) setOpenAttId(target.id);
          }}
          onClose={() => setOpenAttId(null)}
          onUpdateCaption={onUpdateBody ? handleUpdateCaption : undefined}
          onDelete={onUpdateBody ? handleDeletePhoto : undefined}
        />
      )}
    </MdRenderCtx.Provider>
  );
}
