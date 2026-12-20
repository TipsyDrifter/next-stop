/**
 * noteInsertSnippets——筆記／日記編輯器結構化 Markdown 插入與選取計算純函式（第九本第三梯 v1.42 · 3A）。
 *
 * 零 React／DOM 依賴，供桌機 `/` 斜線選單、`NoteEditorToolbar` 與手機鍵盤快捷列一體共用。
 * 回傳 `{ text, selStart, selEnd }`，由呼叫端寫入 state 並在 layout 階段還原 `<textarea>` 選取位置。
 */

export type NoteSnippetKind =
  | "task"
  | "h1"
  | "h2"
  | "h3"
  | "table"
  | "details"
  | "code"
  | "quote"
  | "hr";

export interface SnippetEditResult {
  text: string;
  selStart: number;
  selEnd: number;
}

export interface NoteSnippetMeta {
  kind: NoteSnippetKind;
  /** 簡短圖符徽記（斜線選單左側顯示） */
  glyph: string;
  label: string;
  hint: string;
  /** 斜線選單過濾關鍵字（中英文皆可命中） */
  keywords: readonly string[];
}

export const NOTE_SNIPPET_ITEMS: readonly NoteSnippetMeta[] = [
  {
    kind: "task",
    glyph: "☑",
    label: "待辦核取",
    hint: "- [ ] 可直接點擊勾選",
    keywords: ["todo", "task", "check", "checkbox", "待辦", "核取", "清單"],
  },
  {
    kind: "h1",
    glyph: "H1",
    label: "大標題",
    hint: "# 章節主標題",
    keywords: ["h1", "heading1", "title", "大標題", "標題"],
  },
  {
    kind: "h2",
    glyph: "H2",
    label: "中標題",
    hint: "## 段落副標題",
    keywords: ["h2", "heading2", "subtitle", "中標題", "副標", "標題"],
  },
  {
    kind: "h3",
    glyph: "H3",
    label: "小標題",
    hint: "### 小節標題",
    keywords: ["h3", "heading3", "小標題", "標題"],
  },
  {
    kind: "table",
    glyph: "⊞",
    label: "表格（3×2）",
    hint: "GFM 管線對齊表格",
    keywords: ["table", "grid", "表格", "欄"],
  },
  {
    kind: "details",
    glyph: "▸",
    label: "可摺疊段落",
    hint: "<details> 展開／收合補充內容",
    keywords: ["details", "summary", "fold", "toggle", "collapse", "摺疊", "收合", "展開"],
  },
  {
    kind: "code",
    glyph: "</>",
    label: "程式碼區塊",
    hint: "``` 支援語法醒目與複製",
    keywords: ["code", "fence", "pre", "程式碼", "代碼"],
  },
  {
    kind: "quote",
    glyph: "❝",
    label: "引用段落",
    hint: "> 摘錄或旁註",
    keywords: ["quote", "blockquote", "引用", "摘錄"],
  },
  {
    kind: "hr",
    glyph: "―",
    label: "分隔線",
    hint: "--- 虛線分隔",
    keywords: ["hr", "divider", "line", "分隔線", "線"],
  },
];

function clampRange(len: number, selStart: number, selEnd: number): [number, number] {
  const a = Math.max(0, Math.min(len, Math.floor(selStart)));
  const b = Math.max(a, Math.min(len, Math.floor(selEnd)));
  return [a, b];
}

/**
 * 在字串 `value` 的選取範圍 `[selStart, selEnd]` 套用指定結構化 Markdown 片段。
 */
export function applyNoteSnippet(
  value: string,
  selStart: number,
  selEnd: number,
  kind: NoteSnippetKind,
): SnippetEditResult {
  const src = String(value ?? "");
  const [from, to] = clampRange(src.length, selStart, selEnd);
  const selected = src.slice(from, to);

  // 1. 標題（H1 / H2 / H3）：替換或加上當前行開頭的 `# ` 前綴
  if (kind === "h1" || kind === "h2" || kind === "h3") {
    const hashes = kind === "h1" ? "# " : kind === "h2" ? "## " : "### ";
    const lineStart = src.lastIndexOf("\n", from - 1) + 1;
    const lineEndIdx = src.indexOf("\n", from);
    const lineEnd = lineEndIdx < 0 ? src.length : lineEndIdx;
    const line = src.slice(lineStart, lineEnd);
    const stripped = line.replace(/^[ \t　]*#{1,6}[ \t　]+/, "");
    const nextLine = hashes + stripped;
    const delta = nextLine.length - line.length;
    const text = src.slice(0, lineStart) + nextLine + src.slice(lineEnd);
    const nextStart = Math.max(lineStart + hashes.length, from + delta);
    const nextEnd = Math.max(nextStart, to + delta);
    return { text, selStart: nextStart, selEnd: nextEnd };
  }

  // 2. 待辦核取（`- [ ] `）：若當前行為條列則升格為核取框，否則於行首縮排後加上 `- [ ] `
  if (kind === "task") {
    const lineStart = src.lastIndexOf("\n", from - 1) + 1;
    const lineEndIdx = src.indexOf("\n", to);
    const lineEnd = lineEndIdx < 0 ? src.length : lineEndIdx;
    const block = src.slice(lineStart, lineEnd);
    const lines = block.split("\n");
    const transformed = lines.map((ln) => {
      const mIndent = /^([ \t　]*)(.*)$/.exec(ln)!;
      const indent = mIndent[1];
      const rest = mIndent[2];
      if (/^[-*+][ \t]+\[[ xX]\]/.test(rest)) return ln;
      const withoutBullet = rest.replace(/^[-*+・•][ \t　]*/, "");
      return `${indent}- [ ] ${withoutBullet}`;
    });
    const joined = transformed.join("\n");
    const text = src.slice(0, lineStart) + joined + src.slice(lineEnd);
    if (lines.length === 1) {
      const delta = joined.length - block.length;
      const caret = Math.max(lineStart + joined.indexOf("] ") + 2, from + delta);
      return { text, selStart: caret, selEnd: Math.max(caret, to + delta) };
    }
    return { text, selStart: lineStart, selEnd: lineStart + joined.length };
  }

  // 3. 引用段落（`> `）：支援單行或多行選取批次加上 `> `
  if (kind === "quote") {
    const lineStart = src.lastIndexOf("\n", from - 1) + 1;
    const lineEndIdx = src.indexOf("\n", to);
    const lineEnd = lineEndIdx < 0 ? src.length : lineEndIdx;
    const block = src.slice(lineStart, lineEnd);
    const lines = block.split("\n");
    const quoted = lines.map((ln) => (/^>[ \t]?/.test(ln) ? ln : `> ${ln}`)).join("\n");
    const text = src.slice(0, lineStart) + quoted + src.slice(lineEnd);
    if (lines.length === 1) {
      const delta = quoted.length - block.length;
      const pos = Math.max(lineStart + 2, from + delta);
      return { text, selStart: pos, selEnd: Math.max(pos, to + delta) };
    }
    return { text, selStart: lineStart, selEnd: lineStart + quoted.length };
  }

  // 區塊型片段：確保前後獨立成行
  const before = src.slice(0, from);
  const after = src.slice(to);
  const leadNl = before.length > 0 && !before.endsWith("\n") ? "\n" : "";
  const trailNl = after.length > 0 && !after.startsWith("\n") ? "\n" : "";

  // 4. 3×2 GFM 表格範本
  if (kind === "table") {
    const firstHeader = selected.trim() && !selected.includes("\n") ? selected.trim() : "欄位一";
    const snippet = [
      `| ${firstHeader} | 欄位二 | 欄位三 |`,
      `| :--- | :--- | :--- |`,
      `| 內容 | 內容 | 內容 |`,
      `| 內容 | 內容 | 內容 |`,
    ].join("\n");
    const insertStart = before.length + leadNl.length;
    const text = before + leadNl + snippet + trailNl + after;
    const col1Start = insertStart + 2;
    const col1End = col1Start + firstHeader.length;
    return { text, selStart: col1Start, selEnd: col1End };
  }

  // 5. 可摺疊段落 `<details>`
  if (kind === "details") {
    const summaryLabel = "展開詳情";
    const inner = selected.trim() ? selected : "內容";
    const openPart = `<details>\n<summary>`;
    const midPart = `</summary>\n\n${inner}\n</details>`;
    const snippet = openPart + summaryLabel + midPart;
    const insertStart = before.length + leadNl.length;
    const text = before + leadNl + snippet + trailNl + after;
    const sumStart = insertStart + openPart.length;
    return { text, selStart: sumStart, selEnd: sumStart + summaryLabel.length };
  }

  // 6. 程式碼區塊 ```
  if (kind === "code") {
    if (selected) {
      const openFence = "```\n";
      const closeFence = "\n```";
      const snippet = openFence + selected + closeFence;
      const insertStart = before.length + leadNl.length;
      const text = before + leadNl + snippet + trailNl + after;
      const innerStart = insertStart + openFence.length;
      return { text, selStart: innerStart, selEnd: innerStart + selected.length };
    }
    const snippet = "```\n\n```";
    const insertStart = before.length + leadNl.length;
    const text = before + leadNl + snippet + trailNl + after;
    const caret = insertStart + 4; // 停在中間空行直接打程式碼
    return { text, selStart: caret, selEnd: caret };
  }

  // 7. 分隔線 `---`
  const hrSnippet = after.length === 0 ? "---\n" : "---";
  const text = before + leadNl + hrSnippet + trailNl + after;
  const caret = before.length + leadNl.length + hrSnippet.length + trailNl.length;
  return { text, selStart: caret, selEnd: caret };
}

/**
 * 供 `/` 斜線選單使用：先移除 `[slashFrom, slashTo]` 的 `/關鍵字`，再於原位插入結構片段。
 */
export function replaceSlashWithSnippet(
  value: string,
  slashFrom: number,
  slashTo: number,
  kind: NoteSnippetKind,
): SnippetEditResult {
  const src = String(value ?? "");
  const [a, b] = clampRange(src.length, slashFrom, slashTo);
  const stripped = src.slice(0, a) + src.slice(b);
  return applyNoteSnippet(stripped, a, a, kind);
}

/**
 * 供 `/` 斜線選單 `/date` 與 `/mention` 使用：將 `[slashFrom, slashTo]` 替換為行內標記（如 `@2026-12-17` 或單一 `@`）。
 * 當 `appendSpace` 為 `true` 時尾隨一個半形空白（若後方已有空白則不重複補）。
 */
export function replaceSlashWithInlineToken(
  value: string,
  slashFrom: number,
  slashTo: number,
  token: string,
  appendSpace = true,
): SnippetEditResult {
  const src = String(value ?? "");
  const [a, b] = clampRange(src.length, slashFrom, slashTo);
  const before = src.slice(0, a);
  const after = src.slice(b);
  if (!appendSpace) {
    const text = before + token + after;
    const caret = before.length + token.length;
    return { text, selStart: caret, selEnd: caret };
  }
  if (/^[ \t\u3000]/.test(after)) {
    const text = before + token + after;
    const caret = before.length + token.length + 1;
    return { text, selStart: caret, selEnd: caret };
  }
  const inserted = `${token} `;
  const text = before + inserted + after;
  const caret = before.length + inserted.length;
  return { text, selStart: caret, selEnd: caret };
}
