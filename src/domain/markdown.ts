/**
 * 📝 旅客筆記・Markdown 解析（車次④「筆記掛樹・Markdown」＋ v1.42「結構化知識庫與內嵌相片」；D-1.42-1）
 *
 * 這支只做「字串 → AST」，不產 HTML：畫面由 React 畫 AST（`MdBody`／`MobileMdBody`），整條線不用 HTML 注入屬性。
 * 行內切段（荷札／行內程式碼／網址）由呼叫端傳進來的 `split`（＝③ 的 `inlineSegments`）做，所以荷札的判定與存檔時一致。
 *
 * 寫法限制：
 *   - 零執行期依賴（只有 `import type`）——`node --test` 可直接載入本檔
 *   - 只用可剝除語法：不用 enum／namespace／參數屬性
 *
 * 支援區塊與行內結構：
 *   - 標題：行首 `#`×1–6 ＋ 空白；層級＝min(井號數, 3)，附穩定 `anchorId`（`"md-h-0"`, `"md-h-1"`, …）與 `extractMarkdownToc`
 *   - 清單與核取方塊：支援 `- [ ]`／`- [x]`（`checked: boolean | null` ＋ 0-based `lineIndex`）與 `toggleMarkdownTaskAtLine`
 *   - GFM 表格：管線表格、`:---`／`:---:`／`---:` 對齊、`\|` 跳脫與行內反引號保護
 *   - 可摺疊段落：`<details [open]>` ＋ `<summary>標題</summary>` … `</details>`（支援巢狀計數與遞迴解析）
 *   - 內嵌相片：`![alt](ns-att://<id>)`（嚴格白名單 `ns-att://[A-Za-z0-9_-]+`，不開放外部 `http://` 圖片自動載入）
 *   - 連結只放行 http／https（`isSafeHref`），其他 scheme 與相對路徑一律當純文字
 */
import {
  isPreEmphasisMentionBoundary,
  splitPlainTextMentions,
  type AtMentionNode,
  type DateMentionNode,
} from "./inlineMentions.ts";
import type { InlineSegment } from "./tags";

/* ═══ 型別 ═══ */

export type MdTableAlign = "left" | "center" | "right" | null;

export type MdInline =
  | InlineSegment // text／tag／code／url（③ 既有）
  | DateMentionNode // @YYYY-MM-DD（v1.49 D-1.47-9）
  | AtMentionNode // @路線名 或 @"含空白路線名"（v1.49 D-1.47-9）
  | { kind: "strong"; children: MdInline[] }
  | { kind: "em"; children: MdInline[] }
  | { kind: "link"; text: string; href: string } // [text](href)；href 經 isSafeHref 否則整段退成 text
  | { kind: "attachment"; type: "attachment"; attId: string; alt: string }; // ![alt](ns-att://<id>)

export interface MdListItem {
  inline: MdInline[];
  /** 只會是 list（巢狀）；深度 ≤ 3 */
  children: MdBlock[];
  /** v1.42：核取方塊狀態（null＝一般條列；false＝未完成 `- [ ]`；true＝已完成 `- [x]`） */
  checked: boolean | null;
  /** v1.42：在原始內文中的 0-based 行號（供閱讀態點擊直接翻轉 `[ ]` ⇄ `[x]`） */
  lineIndex: number;
}

export type MdListBlock = {
  type: "list";
  ordered: boolean;
  /** 有序清單第一項的號碼（全形數字已轉半形；畫 `<ol start>`）；無序＝1（P6） */
  start: number;
  items: MdListItem[];
};

export type MdTableBlock = {
  type: "table";
  headers: MdInline[][];
  aligns: MdTableAlign[];
  rows: MdInline[][][];
};

export type MdDetailsBlock = {
  type: "details";
  open: boolean;
  summary: MdInline[];
  children: MdBlock[];
};

export type MdBlock =
  | { type: "heading"; level: 1 | 2 | 3; inline: MdInline[]; anchorId: string }
  | { type: "paragraph"; lines: MdInline[][] } // 段內一行一個陣列（畫 <br>，與 plainParagraphs 同口徑）
  | MdListBlock
  | { type: "quote"; lines: MdInline[][] }
  | { type: "code"; text: string; lang: string | null } // 圍欄；text 原樣、不切段
  | MdTableBlock
  | MdDetailsBlock
  | { type: "hr" };

export interface TocItem {
  anchorId: string;
  level: 1 | 2 | 3;
  text: string;
}

/** 一行字 → text／tag／code／url 段；正式 App 傳 `inlineSegments`（`tags.ts`） */
export type InlineSplitter = (line: string) => InlineSegment[];

/* ═══ 安全與協議白名單 ═══ */

const NS_ATT_ID_RE = /^[A-Za-z0-9_-]+$/;
const NS_ATT_HREF_RE = /^ns-att:\/\/([A-Za-z0-9_-]+)$/;

/** 連結只放行 http／https（`mailto:`／`javascript:`／`file:`／`data:`／相對路徑都不放行） */
export function isSafeHref(href: string): boolean {
  return /^https?:\/\//i.test(String(href || ""));
}

/** 驗證是否為合法內部相片附件 URI `ns-att://<id>`，合法回傳 `<id>`，否則回 `null` */
export function parseNoteAttachmentUri(uri: string): string | null {
  const m = NS_ATT_HREF_RE.exec(String(uri || "").trim());
  return m ? m[1] : null;
}

/**
 * 裸網址段（`url` kind）可以拿去當 `<a href>` 的字：http(s) 照用；`www.` 開頭補 `https://`；
 * 其餘＝null（畫成純文字）。
 */
export function urlSegHref(text: string): string | null {
  const t = String(text || "");
  if (isSafeHref(t)) return t;
  if (/^www\./i.test(t)) return "https://" + t;
  return null;
}

/* ═══ 行內（parseInline：跨段合併連結 ＋ 內嵌相片 ns-att://） ═══ */

/** **x** → strong、*x* → em；x 首尾不是空白；`***x***`＝strong 含 em；不配對的星號原樣；strong 裡可含 em、不再深 */
function emph(text: string, allowStrong: boolean, leadingChar = ""): MdInline[] {
  const out: MdInline[] = [];
  let buf = "";
  let bufLead = leadingChar;
  const flush = (): void => {
    if (buf) {
      for (const seg of splitPlainTextMentions(buf, bufLead)) {
        out.push(seg);
      }
      buf = "";
    }
  };
  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);
    const curLead = i === 0 ? leadingChar : text.charAt(i - 1);
    const innerLead = isPreEmphasisMentionBoundary(curLead) ? "" : curLead;
    let m: RegExpExecArray | null;
    if (allowStrong && (m = /^\*\*\*(?=\S)([^*]*?\S)\*\*\*/.exec(rest))) {
      flush();
      out.push({
        kind: "strong",
        children: [{ kind: "em", children: splitPlainTextMentions(m[1], innerLead) }],
      });
      i += m[0].length;
      bufLead = "*";
      continue;
    }
    if (allowStrong && (m = /^\*\*(?=\S)([\s\S]*?\S)\*\*/.exec(rest)) && m[1].indexOf("**") < 0) {
      flush();
      out.push({ kind: "strong", children: emph(m[1], false, innerLead) });
      i += m[0].length;
      bufLead = "*";
      continue;
    }
    if ((m = /^\*(?=[^\s*])([^*]*?[^\s*])\*(?!\*)/.exec(rest)) || (m = /^\*([^\s*])\*(?!\*)/.exec(rest))) {
      flush();
      out.push({ kind: "em", children: splitPlainTextMentions(m[1], innerLead) });
      i += m[0].length;
      bufLead = "*";
      continue;
    }
    if (!buf) bufLead = curLead;
    buf += text.charAt(i);
    i++;
  }
  flush();
  return out;
}

const LINK_HEAD = /(?<!!)\[([^\[\]\n]+)\]\($/;

/**
 * text 段裡的內嵌相片 `![alt](ns-att://<id>)` 與完整連結 `[字](網址)`。
 * 注意：外部圖片 `![alt](https://...)` 刻意不當成圖片載入（也不誤轉為缺 `!` 的連結），原樣保留為純文字以守住離線與隱私邊界。
 */
function textWithLinksAndAttachments(text: string, leadingChar = ""): MdInline[] {
  let out: MdInline[] = [];
  const re = /(!?)\[([^\[\]\n]*)\]\(([^)\s]+)\)/g;
  let pos = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const bang = m[1] === "!";
    const label = m[2];
    const target = m[3];
    if (bang) {
      const attId = parseNoteAttachmentUri(target);
      if (!attId) continue; // 非 ns-att:// 圖片一律原樣保留文字
      if (m.index > pos) out = out.concat(emph(text.slice(pos, m.index), true, pos === 0 ? leadingChar : ")"));
      out.push({ kind: "attachment", type: "attachment", attId, alt: label });
      pos = m.index + m[0].length;
      continue;
    }
    if (!label || !isSafeHref(target)) continue;
    if (m.index > pos) out = out.concat(emph(text.slice(pos, m.index), true, pos === 0 ? leadingChar : ")"));
    out.push({ kind: "link", text: label, href: target });
    pos = m.index + m[0].length;
  }
  if (pos < text.length) out = out.concat(emph(text.slice(pos), true, pos === 0 ? leadingChar : ")"));
  return out;
}

/** 還原跨段圖說文字（當 alt 內意外含 #荷札 或反引號被切開時，合併回純圖說字串） */
function inlineSegmentRaw(seg: InlineSegment): string {
  return seg.kind === "tag" ? "#" + seg.occ.raw : seg.text;
}

/**
 * 只對 `text` 段做 `![alt](ns-att://id)`／`[文字](網址)`／`**粗**`／`*斜*`／`@日期`／`@路線`；`tag`／`code`／`url` 段原樣穿過。
 * P1：`inlineSegments` 先把網址切成 `url` 段，所以連結要跨段合併（排除前導 `!` 的外部圖片語法）。
 */
export function parseInline(input: readonly InlineSegment[], leadingChar = ""): MdInline[] {
  const segs: InlineSegment[] = input.slice();
  let out: MdInline[] = [];
  let prevChar = leadingChar;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];

    // 若 `![alt](ns-att://id)` 的 alt 含 `#tag` 等被切成多段，跨段收攏為單一 attachment 節點
    if (s.kind === "text") {
      const bangAt = s.text.lastIndexOf("![");
      if (bangAt >= 0 && s.text.indexOf("]", bangAt + 2) < 0 && i + 2 < segs.length) {
        let altBuf = s.text.slice(bangAt + 2);
        let j = i + 1;
        let matchedAtt: { attId: string; restText: string; endIdx: number } | null = null;
        while (j < segs.length) {
          const cur = segs[j];
          if (cur.kind === "text") {
            const closeM = /^([^\[\]\n]*)\]\(ns-att:\/\/([A-Za-z0-9_-]+)\)/.exec(cur.text);
            if (closeM) {
              altBuf += closeM[1];
              matchedAtt = {
                attId: closeM[2],
                restText: cur.text.slice(closeM[0].length),
                endIdx: j,
              };
              break;
            }
            if (cur.text.includes("]") || cur.text.includes("\n")) break;
          }
          altBuf += inlineSegmentRaw(cur);
          j++;
        }
        if (matchedAtt) {
          if (bangAt > 0) out = out.concat(textWithLinksAndAttachments(s.text.slice(0, bangAt), prevChar));
          out.push({ kind: "attachment", type: "attachment", attId: matchedAtt.attId, alt: altBuf });
          prevChar = ")";
          if (matchedAtt.restText) {
            segs[matchedAtt.endIdx] = { kind: "text", text: matchedAtt.restText };
            i = matchedAtt.endIdx - 1;
          } else {
            i = matchedAtt.endIdx;
          }
          continue;
        }
      }
    }

    const nextSeg = segs[i + 1];
    if (s.kind === "text" && nextSeg && nextSeg.kind === "url" && LINK_HEAD.test(s.text)) {
      const u = nextSeg.text;
      const nx = segs[i + 2];
      const cut = u.indexOf(")");
      let href: string | null = null;
      let after: string | null = null;
      if (cut > 0) {
        href = u.slice(0, cut);
        after = u.slice(cut + 1);
      } else if (nx && nx.kind === "text" && nx.text.charAt(0) === ")") {
        href = u;
        after = null;
      }
      const safe = href ? urlSegHref(href) : null;
      if (safe) {
        const hm = LINK_HEAD.exec(s.text) as RegExpExecArray;
        out = out.concat(textWithLinksAndAttachments(s.text.slice(0, hm.index), prevChar));
        out.push({ kind: "link", text: hm[1], href: safe });
        prevChar = ")";
        if (after !== null) {
          if (after) segs.splice(i + 2, 0, { kind: "text", text: after });
          i += 1;
        } else if (nx && nx.kind === "text") {
          segs[i + 2] = { kind: "text", text: nx.text.slice(1) };
          i += 1;
        }
        continue;
      }
    }
    if (s.kind === "text") {
      out = out.concat(textWithLinksAndAttachments(s.text, prevChar));
      if (s.text.length > 0) prevChar = s.text.charAt(s.text.length - 1);
    } else {
      out.push(s);
      prevChar = s.kind === "code" ? "`" : "a";
    }
  }
  return out.filter((x) => !(x.kind === "text" && !x.text));
}

/* ═══ GFM 表格切欄輔助 ═══ */

/**
 * 切分管線表格單列儲存格：
 *   - 保護行內反引號 `` `a | b` `` 內的 `|` 不切欄
 *   - 支援 `\|` 跳脫為字面 `|`
 *   - 若整行沒有未跳脫且不在反引號內的 `|`，回傳 `null`
 */
function splitTableCells(rawLine: string): string[] | null {
  const s = rawLine.trim();
  if (!s) return null;

  const rawCells: string[] = [];
  let buf = "";
  let pipeCount = 0;
  let i = 0;

  while (i < s.length) {
    const ch = s.charAt(i);
    if (ch === "`") {
      let ticks = 1;
      while (i + ticks < s.length && s.charAt(i + ticks) === "`") ticks++;
      const fence = s.slice(i, i + ticks);
      const closeAt = s.indexOf(fence, i + ticks);
      if (closeAt >= 0) {
        buf += s.slice(i, closeAt + ticks);
        i = closeAt + ticks;
        continue;
      }
      buf += fence;
      i += ticks;
      continue;
    }
    if (ch === "\\" && i + 1 < s.length && s.charAt(i + 1) === "|") {
      buf += "|";
      i += 2;
      continue;
    }
    if (ch === "|") {
      pipeCount++;
      rawCells.push(buf);
      buf = "";
      i++;
      continue;
    }
    buf += ch;
    i++;
  }
  if (pipeCount === 0) return null;
  rawCells.push(buf);

  // 剝除首尾邊界管線產生的兩端空字串（例：`| A | B |` → `["A", "B"]`）
  if (s.startsWith("|") && rawCells.length > 0 && rawCells[0].trim() === "") {
    rawCells.shift();
  }
  // 確認行尾的 `|` 不是被 `\` 跳脫的字面管線
  const endsWithUnescapedPipe = s.endsWith("|") && !/(?:^|[^\\])(\\\\)*\\\|$/.test(s);
  if (endsWithUnescapedPipe && rawCells.length > 0 && rawCells[rawCells.length - 1].trim() === "") {
    rawCells.pop();
  }

  return rawCells.length > 0 ? rawCells.map((c) => c.trim()) : null;
}

function parseTableAlignRow(rawLine: string, expectedCols: number): MdTableAlign[] | null {
  const cells = splitTableCells(rawLine);
  if (!cells || cells.length !== expectedCols) return null;
  const aligns: MdTableAlign[] = [];
  for (const c of cells) {
    if (!/^:?-+:?$/.test(c)) return null;
    const left = c.startsWith(":");
    const right = c.endsWith(":");
    aligns.push(left && right ? "center" : right ? "right" : left ? "left" : null);
  }
  return aligns;
}

/* ═══ 區塊解析（parseMarkdown） ═══ */

const RE_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const RE_FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})\s*$/;
/** 標題：`#`×1–6（P3）；層級取 min(井號數, 3) */
const RE_HEAD = /^(#{1,6})[ \t　]+(.*)$/;
const RE_HR = /^[-*_]{3,}\s*$/;
const RE_QUOTE = /^>[ \t]?(.*)$/;
const RE_BULLET_SPACED = /^[-*+－＊][ \t　]+/;
const RE_BULLET_GLYPH = /^[・•‧·∙●○◦▪■□][ \t　]*/;
/** 有序：符號後一定要有空白（P8：`１．一`、`3、4 月…` 不算） */
const RE_ORDERED = /^([0-9０-９]{1,3})[.．、)）][ \t　]+/;
const RE_TASK_BOX = /^\[([ xX])\](?:[ \t　]+([\s\S]*)|$)/;
const RE_DETAILS_OPEN = /^[ \t]*<details(\s+open(?:=(?:"[^"]*"|'[^']*'|[^\s>]*))?)?[ \t]*>(.*)$/i;
const RE_DETAILS_CLOSE_LINE = /^[ \t]*<\/details>[ \t]*$/i;
const RE_SUMMARY_INLINE = /^<summary>([\s\S]*?)<\/summary>[ \t]*(.*)$/i;
const RE_SUMMARY_FULL_LINE = /^[ \t]*<summary>([\s\S]*?)<\/summary>[ \t]*$/i;

/** 前導空白寬度：空白 1、Tab 2、全形空白 2 */
function indentOf(line: string): number {
  let w = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line.charAt(i);
    if (c === " ") w += 1;
    else if (c === "\t" || c === "　") w += 2;
    else break;
  }
  return w;
}

/** 「１２」→ 12 */
function toInt(s: string): number {
  const half = s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  return parseInt(half, 10) || 1;
}

interface ListFrame {
  d: number;
  list: MdListBlock;
  holder: MdListItem | null;
}
interface ListState {
  root: MdListBlock;
  base: number;
  stack: ListFrame[];
}

interface ParseContext {
  headingSeq: number;
}

function parseMarkdownLines(
  lines: readonly string[],
  split: InlineSplitter,
  baseLineOffset: number,
  ctx: ParseContext,
): MdBlock[] {
  const inl = (line: string): MdInline[] => parseInline(split(line));
  const inlWith = (prefix: string, text: string): MdInline[] => {
    if (!prefix) return inl(text);
    const trail = prefix.charAt(prefix.length - 1);
    const segs = split(prefix + text);
    const first = segs[0];
    if (!first || first.kind !== "text" || first.text.indexOf(prefix) !== 0) return parseInline(split(text), trail);
    const n = prefix.length;
    const shifted: InlineSegment[] = [];
    for (let k = 0; k < segs.length; k++) {
      const sg = segs[k];
      if (k === 0) {
        const rest = (sg as { text: string }).text.slice(n);
        if (rest) shifted.push({ kind: "text", text: rest });
      } else if (sg.kind === "tag") {
        shifted.push({ kind: "tag", occ: { ...sg.occ, start: sg.occ.start - n, end: sg.occ.end - n } });
      } else shifted.push(sg);
    }
    return parseInline(shifted, trail);
  };

  const blocks: MdBlock[] = [];
  let para: string[] | null = null;
  let quote: [string, string][] | null = null;
  let lst: ListState | null = null;

  const flushPara = (): void => {
    if (para) {
      blocks.push({ type: "paragraph", lines: para.map(inl) });
      para = null;
    }
  };
  const flushQuote = (): void => {
    if (quote) {
      blocks.push({ type: "quote", lines: quote.map((q) => inlWith(q[0], q[1])) });
      quote = null;
    }
  };
  const flushList = (): void => {
    if (lst) {
      blocks.push(lst.root);
      lst = null;
    }
  };
  const flushAll = (): void => {
    flushPara();
    flushQuote();
    flushList();
  };
  const newList = (ordered: boolean, start: number, item: MdListItem): MdListBlock => ({
    type: "list",
    ordered,
    start: ordered ? start : 1,
    items: [item],
  });

  const addItem = (
    rel: number,
    ordered: boolean,
    num: number,
    rawBody: string,
    bulletPrefix: string,
    lineIndex: number,
  ): void => {
    let checked: boolean | null = null;
    let text = rawBody;
    let fullPrefix = bulletPrefix;
    const tm = RE_TASK_BOX.exec(rawBody);
    if (tm) {
      checked = tm[1] === "x" || tm[1] === "X";
      text = tm[2] ?? "";
      fullPrefix = bulletPrefix + rawBody.slice(0, rawBody.length - text.length);
    }
    const item: MdListItem = {
      inline: text ? inlWith(fullPrefix, text) : [],
      children: [],
      checked,
      lineIndex,
    };
    if (!lst) {
      const root = newList(ordered, num, item);
      lst = { root, base: rel, stack: [{ d: 0, list: root, holder: null }] };
      return;
    }
    const st = lst.stack;
    const d = Math.max(0, Math.min(2, Math.floor((rel - lst.base) / 2)));
    while (st.length > 1 && st[st.length - 1].d > d && st[st.length - 2].d >= d) st.pop();
    let top = st[st.length - 1];
    if (d > top.d && top.list.items.length) {
      const holder = top.list.items[top.list.items.length - 1];
      const child = newList(ordered, num, item);
      child.items = [];
      holder.children.push(child);
      st.push({ d, list: child, holder });
      top = st[st.length - 1];
    }
    if (top.list.ordered !== ordered) {
      const sib = newList(ordered, num, item);
      sib.items = [];
      if (!top.holder) {
        flushList();
        lst = { root: sib, base: rel, stack: [{ d: 0, list: sib, holder: null }] };
        top = lst.stack[0];
      } else {
        top.holder.children.push(sib);
        top.list = sib;
      }
    }
    top.list.items.push(item);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const absLineIndex = baseLineOffset + i;
    let m: RegExpExecArray | null;

    // 1. 圍欄程式碼區塊
    if ((m = RE_FENCE.exec(line))) {
      flushAll();
      const mark = m[1];
      const lang = m[2].trim() || null;
      const buf: string[] = [];
      for (i = i + 1; i < lines.length; i++) {
        const fm = RE_FENCE_CLOSE.exec(lines[i]);
        if (fm && fm[1].charAt(0) === mark.charAt(0) && fm[1].length >= mark.length) break;
        buf.push(lines[i]);
      }
      blocks.push({ type: "code", text: buf.join("\n"), lang });
      continue;
    }

    // 2. 可摺疊段落 <details [open]> ... </details>（支援巢狀計數與遞迴解析）
    if ((m = RE_DETAILS_OPEN.exec(line))) {
      flushAll();
      const isOpen = !!m[1];
      const rest0 = m[2].trim();

      // 單行 `<details><summary>標題</summary>內容</details>`
      const singleClose = /^(.*)<\/details>[ \t]*$/i.exec(rest0);
      if (singleClose && !/<details\b/i.test(singleClose[1])) {
        const innerRaw = singleClose[1].trim();
        const sm = RE_SUMMARY_INLINE.exec(innerRaw);
        const summaryText = sm ? sm[1].trim() : "展開詳情";
        const bodySingle = sm ? sm[2].trim() : innerRaw;
        const summary = inl(summaryText || "展開詳情");
        const children = bodySingle
          ? parseMarkdownLines([bodySingle], split, absLineIndex, ctx)
          : [];
        blocks.push({ type: "details", open: isOpen, summary, children });
        continue;
      }

      let summaryNodes: MdInline[] | null = null;
      const innerLines: string[] = [];
      let innerOffset = absLineIndex + 1;

      if (rest0) {
        const sm0 = RE_SUMMARY_INLINE.exec(rest0);
        if (sm0) {
          summaryNodes = inl(sm0[1].trim() || "展開詳情");
          if (sm0[2].trim()) {
            innerLines.push(sm0[2]);
            innerOffset = absLineIndex;
          }
        } else {
          innerLines.push(rest0);
          innerOffset = absLineIndex;
        }
      }

      let depth = 1;
      let innerFence: string | null = null;
      let j = i + 1;
      for (; j < lines.length; j++) {
        const subLine = lines[j];
        const fm = RE_FENCE.exec(subLine);
        if (innerFence) {
          const fc = RE_FENCE_CLOSE.exec(subLine);
          if (fc && fc[1].charAt(0) === innerFence.charAt(0) && fc[1].length >= innerFence.length) {
            innerFence = null;
          }
          innerLines.push(subLine);
          continue;
        }
        if (fm) {
          innerFence = fm[1];
          innerLines.push(subLine);
          continue;
        }
        if (RE_DETAILS_OPEN.test(subLine)) {
          depth++;
          innerLines.push(subLine);
          continue;
        }
        if (RE_DETAILS_CLOSE_LINE.test(subLine)) {
          depth--;
          if (depth === 0) break;
          innerLines.push(subLine);
          continue;
        }
        innerLines.push(subLine);
      }

      i = j; // j 若停在 </details>，for 迴圈 i++ 會跳到下一行

      // 若開頭同行未附 <summary>，檢查內部第一個非空行是否為 <summary>...</summary>
      let bodyStartIdx = 0;
      if (summaryNodes === null) {
        let firstNonEmpty = 0;
        while (firstNonEmpty < innerLines.length && !innerLines[firstNonEmpty].trim()) {
          firstNonEmpty++;
        }
        if (firstNonEmpty < innerLines.length) {
          const smLine = RE_SUMMARY_FULL_LINE.exec(innerLines[firstNonEmpty]);
          if (smLine) {
            summaryNodes = inl(smLine[1].trim() || "展開詳情");
            bodyStartIdx = firstNonEmpty + 1;
          }
        }
      }
      if (summaryNodes === null) {
        summaryNodes = [{ kind: "text", text: "展開詳情" }];
      }

      const sliceLines = innerLines.slice(bodyStartIdx);
      const children = parseMarkdownLines(sliceLines, split, innerOffset + bodyStartIdx, ctx);
      blocks.push({
        type: "details",
        open: isOpen,
        summary: summaryNodes,
        children,
      });
      continue;
    }

    const t = line.replace(/[ \t　]+$/, "");
    if (!t.replace(/^[ \t　]+/, "")) {
      flushAll();
      continue;
    }

    // 3. 標題（附穩定 anchorId）
    if ((m = RE_HEAD.exec(t))) {
      flushAll();
      const anchorId = `md-h-${ctx.headingSeq++}`;
      blocks.push({
        type: "heading",
        level: Math.min(3, m[1].length) as 1 | 2 | 3,
        inline: inl(m[2]),
        anchorId,
      });
      continue;
    }

    // 4. 分隔線
    if (RE_HR.test(t)) {
      flushAll();
      blocks.push({ type: "hr" });
      continue;
    }

    // 5. 引用
    if ((m = RE_QUOTE.exec(t))) {
      flushPara();
      flushList();
      (quote = quote || []).push([t.slice(0, t.length - m[1].length), m[1]]);
      continue;
    }

    // 6. 清單（含核取方塊 `- [ ]`／`- [x]`）
    const s = t.replace(/^[ \t　]+/, "");
    const ind = indentOf(t);
    if (RE_BULLET_SPACED.test(s) || RE_BULLET_GLYPH.test(s)) {
      flushPara();
      flushQuote();
      const body = s.replace(RE_BULLET_SPACED, "").replace(RE_BULLET_GLYPH, "");
      addItem(ind, false, 1, body, s.slice(0, s.length - body.length), absLineIndex);
      continue;
    }
    if ((m = RE_ORDERED.exec(s))) {
      flushPara();
      flushQuote();
      addItem(ind, true, toInt(m[1]), s.slice(m[0].length), "", absLineIndex);
      continue;
    }

    // 7. GFM 表格（當前行與下一行為合法表頭＋分隔對齊列）
    if (i + 1 < lines.length) {
      const headerCells = splitTableCells(t);
      if (headerCells) {
        const aligns = parseTableAlignRow(lines[i + 1], headerCells.length);
        if (aligns) {
          flushAll();
          const colCount = headerCells.length;
          const headers = headerCells.map(inl);
          const rows: MdInline[][][] = [];
          let r = i + 2;
          for (; r < lines.length; r++) {
            const rl = lines[r].replace(/[ \t　]+$/, "");
            if (!rl.trim()) break;
            if (RE_FENCE.test(lines[r]) || RE_HEAD.exec(rl) || RE_HR.test(rl) || RE_QUOTE.exec(rl) || RE_DETAILS_OPEN.test(rl)) {
              break;
            }
            const rowCells = splitTableCells(rl);
            if (!rowCells) break;
            const normalizedRow: MdInline[][] = [];
            for (let c = 0; c < colCount; c++) {
              normalizedRow.push(c < rowCells.length ? inl(rowCells[c]) : []);
            }
            rows.push(normalizedRow);
          }
          i = r - 1;
          blocks.push({ type: "table", headers, aligns, rows });
          continue;
        }
      }
    }

    // 8. 一般段落
    flushList();
    flushQuote();
    (para = para || []).push(s);
  }

  flushAll();
  return blocks;
}

/**
 * 整份內文 → 區塊 AST。
 */
export function parseMarkdown(body: string, split: InlineSplitter): MdBlock[] {
  const lines = String(body || "").replace(/\r\n?/g, "\n").split("\n");
  return parseMarkdownLines(lines, split, 0, { headingSeq: 0 });
}

/* ═══ 互動輔助：核取方塊行號切換、標題大綱 TOC、內嵌相片 AST／字串操作 ═══ */

const RE_TOGGLE_TASK_LINE =
  /^([ \t　]*(?:[-*+－＊][ \t　]+|[・•‧·∙●○◦▪■□][ \t　]*|[0-9０-９]{1,3}[.．、)）][ \t　]+))\[([ xX])\]([\s\S]*)$/;

/**
 * 依原始 0-based `lineIndex` 精準翻轉該行 `- [ ]` ⇄ `- [x]`（排除程式碼圍欄內的行）。
 * 若該行不是合法核取清單項，回傳 `null`。
 */
export function toggleMarkdownTaskAtLine(
  body: string,
  lineIndex: number,
): { body: string; checked: boolean } | null {
  const normalized = String(body || "").replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  if (!Number.isInteger(lineIndex) || lineIndex < 0 || lineIndex >= lines.length) return null;

  // 防呆：確認目標行不在圍欄程式碼內
  let inFence: string | null = null;
  for (let i = 0; i <= lineIndex; i++) {
    const ln = lines[i];
    if (inFence) {
      const fc = RE_FENCE_CLOSE.exec(ln);
      if (fc && fc[1].charAt(0) === inFence.charAt(0) && fc[1].length >= inFence.length) {
        inFence = null;
      }
      if (i === lineIndex) return null;
      continue;
    }
    const fm = RE_FENCE.exec(ln);
    if (fm) {
      if (i === lineIndex) return null;
      inFence = fm[1];
    }
  }

  const m = RE_TOGGLE_TASK_LINE.exec(lines[lineIndex]);
  if (!m) return null;
  const wasChecked = m[2] === "x" || m[2] === "X";
  const checked = !wasChecked;
  lines[lineIndex] = `${m[1]}[${checked ? "x" : " "}]${m[3]}`;
  return { body: lines.join("\n"), checked };
}

/** 擷取區塊樹中的 H1–H3 標題大綱（含 `<details>` 內的標題，依出現順序） */
export function extractMarkdownToc(blocks: readonly MdBlock[]): TocItem[] {
  const out: TocItem[] = [];
  const walk = (bs: readonly MdBlock[]): void => {
    for (const b of bs) {
      if (b.type === "heading") {
        const text = inlinePlainText(b.inline).trim();
        if (text) out.push({ anchorId: b.anchorId, level: b.level, text });
      } else if (b.type === "details") {
        walk(b.children);
      }
    }
  };
  walk(blocks);
  return out;
}

/** 在單行中避開反引號程式碼區段，對非程式碼文字執行替換或掃描 */
function mapOutsideInlineCode(line: string, fn: (plainChunk: string) => string): string {
  let out = "";
  let i = 0;
  let plainStart = 0;
  while (i < line.length) {
    if (line.charAt(i) === "`") {
      let ticks = 1;
      while (i + ticks < line.length && line.charAt(i + ticks) === "`") ticks++;
      const fence = line.slice(i, i + ticks);
      const closeAt = line.indexOf(fence, i + ticks);
      if (closeAt >= 0) {
        if (i > plainStart) out += fn(line.slice(plainStart, i));
        out += line.slice(i, closeAt + ticks);
        i = closeAt + ticks;
        plainStart = i;
        continue;
      }
      i += ticks;
      continue;
    }
    i++;
  }
  if (plainStart < line.length) out += fn(line.slice(plainStart));
  return out;
}

/**
 * 擷取 Markdown 內文中實際引用的所有 `ns-att://<id>` 相片 id（忽略圍欄與行內程式碼，依出現順序去重）。
 */
export function extractNoteAttachmentIds(body: string): string[] {
  const lines = String(body || "").replace(/\r\n?/g, "\n").split("\n");
  const seen = new Set<string>();
  const out: string[] = [];
  let inFence: string | null = null;

  for (const ln of lines) {
    if (inFence) {
      const fc = RE_FENCE_CLOSE.exec(ln);
      if (fc && fc[1].charAt(0) === inFence.charAt(0) && fc[1].length >= inFence.length) {
        inFence = null;
      }
      continue;
    }
    const fm = RE_FENCE.exec(ln);
    if (fm) {
      inFence = fm[1];
      continue;
    }
    mapOutsideInlineCode(ln, (chunk) => {
      const re = /!\[([^\[\]\n]*)\]\(ns-att:\/\/([A-Za-z0-9_-]+)\)/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(chunk))) {
        const id = m[2];
        if (!seen.has(id)) {
          seen.add(id);
          out.push(id);
        }
      }
      return chunk;
    });
  }
  return out;
}

function sanitizeAltForMarkdown(rawAlt: string): string {
  return String(rawAlt || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\[/g, "（")
    .replace(/\]/g, "）")
    .trim();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 將內文中指定 `ns-att://<attId>` 的圖說同步更新為 `nextAlt`（避開程式碼圍欄與行內程式碼）。
 */
export function updateAttachmentAltInMarkdown(body: string, attId: string, nextAlt: string): string {
  if (!NS_ATT_ID_RE.test(attId)) return body;
  const safeAlt = sanitizeAltForMarkdown(nextAlt);
  const lines = String(body || "").replace(/\r\n?/g, "\n").split("\n");
  const pat = new RegExp(`!\\[[^\\[\\]\\n]*\\]\\(ns-att:\\/\\/${escapeRegExp(attId)}\\)`, "g");
  let inFence: string | null = null;

  const updated = lines.map((ln) => {
    if (inFence) {
      const fc = RE_FENCE_CLOSE.exec(ln);
      if (fc && fc[1].charAt(0) === inFence.charAt(0) && fc[1].length >= inFence.length) {
        inFence = null;
      }
      return ln;
    }
    const fm = RE_FENCE.exec(ln);
    if (fm) {
      inFence = fm[1];
      return ln;
    }
    return mapOutsideInlineCode(ln, (chunk) => chunk.replace(pat, `![${safeAlt}](ns-att://${attId})`));
  });

  return updated.join("\n");
}

/**
 * 從內文中移除指定 `ns-att://<attId>` 的相片標記（若該行原本僅含該張相片則整行移除，不留多餘空洞）。
 */
export function removeAttachmentFromMarkdown(body: string, attId: string): string {
  if (!NS_ATT_ID_RE.test(attId)) return body;
  const lines = String(body || "").replace(/\r\n?/g, "\n").split("\n");
  const pat = new RegExp(`!\\[[^\\[\\]\\n]*\\]\\(ns-att:\\/\\/${escapeRegExp(attId)}\\)`, "g");
  const wholeLinePat = new RegExp(
    `^[ \\t　]*!\\[[^\\[\\]\\n]*\\]\\(ns-att:\\/\\/${escapeRegExp(attId)}\\)[ \\t　]*$`,
  );
  let inFence: string | null = null;
  const outLines: string[] = [];

  for (const ln of lines) {
    if (inFence) {
      const fc = RE_FENCE_CLOSE.exec(ln);
      if (fc && fc[1].charAt(0) === inFence.charAt(0) && fc[1].length >= inFence.length) {
        inFence = null;
      }
      outLines.push(ln);
      continue;
    }
    const fm = RE_FENCE.exec(ln);
    if (fm) {
      inFence = fm[1];
      outLines.push(ln);
      continue;
    }
    if (wholeLinePat.test(ln)) {
      continue;
    }
    const nextLn = mapOutsideInlineCode(ln, (chunk) => chunk.replace(pat, "")).replace(/[ \t]{2,}/g, " ").trimEnd();
    outLines.push(nextLn);
  }

  return outLines.join("\n").replace(/\n{3,}/g, "\n\n");
}

/* ═══ 純文字（測試與摘要用） ═══ */

/** 行內片段的純文字：tag＝`#原字`、code＝去反引號、url／link＝字面、attachment＝圖說、strong／em＝子節點 */
export function inlinePlainText(nodes: readonly MdInline[]): string {
  let s = "";
  for (const n of nodes) {
    switch (n.kind) {
      case "text":
      case "url":
        s += n.text;
        break;
      case "code":
        s += n.text.replace(/^(`+)([\s\S]*)\1$/, "$2");
        break;
      case "tag":
        s += "#" + n.occ.raw;
        break;
      case "dateMention":
      case "atMention":
        s += n.raw;
        break;
      case "link":
        s += n.text;
        break;
      case "attachment":
        s += n.alt || "相片";
        break;
      case "strong":
      case "em":
        s += inlinePlainText(n.children);
        break;
    }
  }
  return s;
}

/** 標題區塊的純文字；不是標題＝空字串 */
export function headingText(block: MdBlock): string {
  return block.type === "heading" ? inlinePlainText(block.inline) : "";
}

function listPlainLines(b: MdListBlock, depth: number, out: string[]): void {
  let n = b.start;
  for (const it of b.items) {
    const prefix = b.ordered ? n++ + ". " : it.checked === true ? "- [x] " : it.checked === false ? "- [ ] " : "- ";
    out.push("  ".repeat(depth) + prefix + inlinePlainText(it.inline));
    for (const c of it.children) if (c.type === "list") listPlainLines(c, depth + 1, out);
  }
}

/** 整份去符號的純文字（區塊以換行相接）。字數統計不用它——字數仍數 `body` */
export function mdPlainText(blocks: readonly MdBlock[]): string {
  const out: string[] = [];
  for (const b of blocks) {
    switch (b.type) {
      case "heading":
        out.push(inlinePlainText(b.inline));
        break;
      case "paragraph":
      case "quote":
        for (const l of b.lines) out.push(inlinePlainText(l));
        break;
      case "list":
        listPlainLines(b, 0, out);
        break;
      case "code":
        out.push(b.text);
        break;
      case "table":
        out.push(b.headers.map(inlinePlainText).join(" | "));
        for (const r of b.rows) out.push(r.map(inlinePlainText).join(" | "));
        break;
      case "details": {
        const sum = inlinePlainText(b.summary);
        if (sum) out.push(sum);
        const childText = mdPlainText(b.children);
        if (childText) out.push(childText);
        break;
      }
      case "hr":
        break;
    }
  }
  return out.join("\n");
}
