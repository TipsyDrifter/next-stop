/**
 * inlineMentions——旅客筆記與日記共用的行內 `@路線`／`@日期` 參照解析、智慧補完與格式化純函式（回饋專卷二第三梯 v1.49 · 3A-5；D-1.47-9）。
 *
 * 領域層純淨鐵則：
 *   - 零 React／零 Store／零 Tauri 執行期依賴（僅使用可剝除 TypeScript 語法，`node --experimental-strip-types` 可直跑測試）。
 *   - 觸發前置邊界與 `#荷札` 完全同標準：`@` 前面必須是行首、空白（含全形空白）或全形標點，
 *     且嚴格排除圍欄程式碼區塊（``` / ~~~）、行內反引號（`...`）、Markdown 連結 href 與網址（Email、git@github.com、`@tauri-apps/api` 100% 不誤判）。
 */

export interface MentionRouteLike {
  id: string;
  name: string;
  code?: string | null;
  color?: string | null;
  line_id?: string | null;
  arrived_on?: string | null;
}

export interface DateMentionNode {
  kind: "dateMention";
  day: string;
  raw: string;
}

export interface AtMentionNode {
  kind: "atMention";
  name: string;
  raw: string;
}

export type MentionInlineNode = DateMentionNode | AtMentionNode;

export type MentionOccurrence =
  | {
      kind: "dateMention";
      start: number;
      end: number;
      day: string;
      raw: string;
    }
  | {
      kind: "atMention";
      start: number;
      end: number;
      name: string;
      raw: string;
    };

export interface MentionCaretHit {
  /** `@` 符號在全文中的起始索引 */
  start: number;
  /** 建議補完將取代的結束索引 */
  end: number;
  /** 剝除前導雙引號後的查詢字串 */
  query: string;
  /** `@` 後至游標處的原始片段 */
  rawQuery: string;
  /** 是否為 `@"...` 引號模式 */
  quoted: boolean;
}

export interface MentionDateSuggestion {
  kind: "date";
  key: string;
  day: string;
  /** 語意別名（如「今天」「昨天」「明天」；純數字輸入時為 null） */
  alias: string | null;
  /** 例：`12月17日（週四）` 或跨年 `2025年12月15日（週一）` */
  dateLabel: string;
  /** 選單主顯示文字（如 `今天 · 12月17日（週四）` 或 `📅 12月12日（週六）`） */
  displayLabel: string;
  /** 實際插入的標記本體（不含尾空白）：`@YYYY-MM-DD` */
  insertToken: string;
}

export interface MentionRouteSuggestion<R extends MentionRouteLike = MentionRouteLike> {
  kind: "route";
  key: string;
  route: R;
  score: number;
  /** 實際插入的標記本體（不含尾空白）：`@路線名` 或 `@"含空白路線"` */
  insertToken: string;
}

export type MentionSuggestionItem<R extends MentionRouteLike = MentionRouteLike> =
  | MentionDateSuggestion
  | MentionRouteSuggestion<R>;

export interface BuildMentionSuggestionsInput<R extends MentionRouteLike = MentionRouteLike> {
  query: string;
  today: string;
  liveRoutes: readonly R[];
  maxRoutes?: number;
}

export interface MentionSuggestResult<R extends MentionRouteLike = MentionRouteLike> {
  query: string;
  dateItems: MentionDateSuggestion[];
  routeItems: MentionRouteSuggestion<R>[];
  items: MentionSuggestionItem<R>[];
}

/* ═══ 一、邊界常數與遮罩（與 tags.ts 同標準，外加 Markdown 連結 href 保護） ═══ */

const MASK = "\u0000";
const URL_SRC = "(?:https?:\\/\\/|www\\.)[^\\s<>\"'）」』、，。；！？\\u0000]+";

/** `@` 前面允許的前置字元：空白（含換行、Tab、全形空白）與全形標點 */
const PRE_MENTION_CLASS = "\\s\\u3000，。、；：！？「」『』（）【】《》〈〉…—";
const PRE_MENTION_RE = new RegExp("[" + PRE_MENTION_CLASS + "]");

/** 未加雙引號 `@路線名` 的結束字元集（空白、全形標點、半形標點與斜線） */
const UNQUOTED_STOP_CLASS =
  "\\s\\u3000\\u0000，。、；：！？「」『』（）【】《》〈〉…—・,.;:!?()\\[\\]{}<>\"'`/\\\\|@#$%^&*+=~";
const UNQUOTED_STOP_RE = new RegExp("[" + UNQUOTED_STOP_CLASS + "]");
const UNQUOTED_BODY_RE = new RegExp("^@([^" + UNQUOTED_STOP_CLASS + "]+)");

/** 打字游標處未加引號 `@...` 允許含 `/` 與 `-`（支援輸入 `@12/12`、`@2026/5/14`、`@12-12` 即時轉日期） */
const CARET_UNQUOTED_STOP_CLASS =
  "\\s\\u3000\\u0000，。、；：！？「」『』（）【】《》〈〉…—・,.;:!?()\\[\\]{}<>\"'`\\\\|@#$%^&*+=~";
const CARET_UNQUOTED_STOP_RE = new RegExp("[" + CARET_UNQUOTED_STOP_CLASS + "]");

const WEEKDAYS_ZH = ["日", "一", "二", "三", "四", "五", "六"] as const;

function fillMask(n: number): string {
  return n > 0 ? MASK.repeat(n) : "";
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** `@` 前一字元是否符合觸發邊界（空字串代表行首／文首） */
export function isPreMentionBoundary(prevChar: string): boolean {
  return prevChar === "" || PRE_MENTION_RE.test(prevChar);
}

/**
 * 強調符號（`*` 或 `_`）本身前方允許的合法起始邊界：
 *   - 行首／文首（`""`）、空白與全形標點（同 `isPreMentionBoundary`）
 *   - 半形開放括號／引號（`(`、`[`、`{`、`"`、`'`）
 *   - CJK 文字（漢字、平假名、片假名、注音；排除片假名中點 `・` U+30FB 以免 `・@x` 誤觸）
 * 嚴格排除英數字與一般半形符號（如 `foo*@bar`、`2*@3`、`` `@a`*@b ``）。
 */
const PRE_EMPHASIS_EXTRA_RE =
  /[([{"'\u3041-\u3096\u30a1-\u30fa\u30fc-\u30fe\u3105-\u312f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

export function isPreEmphasisMentionBoundary(prevChar: string): boolean {
  return isPreMentionBoundary(prevChar) || PRE_EMPHASIS_EXTRA_RE.test(prevChar);
}

interface MentionBoundaryCheck {
  ok: boolean;
  emphasisMarker: "" | "*" | "_";
  emphasisLen: number;
}

/** 判斷單行前綴 `prefix` 尾端連續的 `*`／`_` 是否已被前方配對成閉合粗斜體（如 `**粗**@` 的尾 `**` 為閉合符而非起始符） */
function isTrailingEmphasisConsumed(prefix: string, marker: "*" | "_"): boolean {
  let p = 0;
  while (p < prefix.length) {
    const rest = prefix.slice(p);
    let m: RegExpExecArray | null = null;
    if (marker === "*") {
      if ((m = /^\*\*\*(?=\S)([^*]*?\S)\*\*\*/.exec(rest))) {
        p += m[0].length;
        if (p === prefix.length) return true;
        continue;
      }
      if ((m = /^\*\*(?=\S)([\s\S]*?\S)\*\*/.exec(rest)) && m[1].indexOf("**") < 0) {
        p += m[0].length;
        if (p === prefix.length) return true;
        continue;
      }
      if ((m = /^\*(?=[^\s*])([^*]*?[^\s*])\*(?!\*)/.exec(rest)) || (m = /^\*([^\s*])\*(?!\*)/.exec(rest))) {
        p += m[0].length;
        if (p === prefix.length) return true;
        continue;
      }
    } else {
      if ((m = /^___(?=\S)([^_]*?\S)___/.exec(rest))) {
        p += m[0].length;
        if (p === prefix.length) return true;
        continue;
      }
      if ((m = /^__(?=\S)([\s\S]*?\S)__/.exec(rest)) && m[1].indexOf("__") < 0) {
        p += m[0].length;
        if (p === prefix.length) return true;
        continue;
      }
      if ((m = /^_(?=[^\s_])([^_]*?[^\s_])_(?!_)/.exec(rest)) || (m = /^_([^\s_])_(?!_)/.exec(rest))) {
        p += m[0].length;
        if (p === prefix.length) return true;
        continue;
      }
    }
    p++;
  }
  return false;
}

/**
 * 檢查單行 `maskedLine` 中索引 `atInLine`（`@` 位置）的前置邊界：
 *   - 一般情況：前一字元須滿足 `isPreMentionBoundary`
 *   - 粗斜體前導：允許 1～3 個未閉合的起始 `*` 或 `_`（如 `**@`、`*@`、`推進**@私鐵手帳**`、`回看*@2026-12-15*`），
 *     且該串強調符號自身前方須滿足 `isPreEmphasisMentionBoundary`（排除 `foo*@bar` 與已閉合的 `**粗**@`）。
 */
function resolveLineMentionBoundary(
  maskedLine: string,
  atInLine: number,
  lineLeadingChar = "",
): MentionBoundaryCheck {
  if (atInLine <= 0) {
    return { ok: isPreMentionBoundary(lineLeadingChar), emphasisMarker: "", emphasisLen: 0 };
  }
  const prev = maskedLine.charAt(atInLine - 1);
  if (prev !== "*" && prev !== "_") {
    return { ok: isPreMentionBoundary(prev), emphasisMarker: "", emphasisLen: 0 };
  }
  const marker = prev;
  let runStart = atInLine - 1;
  while (runStart > 0 && maskedLine.charAt(runStart - 1) === marker) {
    runStart--;
  }
  const runLen = atInLine - runStart;
  if (runLen > 3) {
    return { ok: false, emphasisMarker: "", emphasisLen: 0 };
  }
  const leadBeforeRun = runStart === 0 ? lineLeadingChar : maskedLine.charAt(runStart - 1);
  if (!isPreEmphasisMentionBoundary(leadBeforeRun)) {
    return { ok: false, emphasisMarker: "", emphasisLen: 0 };
  }
  if (isTrailingEmphasisConsumed(maskedLine.slice(0, atInLine), marker)) {
    return { ok: false, emphasisMarker: "", emphasisLen: 0 };
  }
  return { ok: true, emphasisMarker: marker, emphasisLen: runLen };
}

/**
 * 將不應解析 `@` 的區間等長替換為 `\u0000`：
 *   1. 圍欄程式碼區塊（``` 或 ~~~，含打字中尚未閉合的圍欄）
 *   2. 行內反引號（`` `...` ``）
 *   3. 裸網址（`http://`、`https://`、`www.`）
 *   4. Markdown 連結／圖片括號內的目標位址 `[文字](href)` / `![alt](uri)`
 */
export function maskMentionText(text: string): string {
  const lines = String(text || "").split("\n");
  let inFence: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    let ln = lines[i];
    const fm = /^ {0,3}(`{3,}|~{3,})/.exec(ln);
    if (inFence) {
      lines[i] = fillMask(ln.length);
      if (
        fm &&
        fm[1].charAt(0) === inFence.charAt(0) &&
        fm[1].length >= inFence.length &&
        /^\s*$/.test(ln.slice(fm[0].length))
      ) {
        inFence = null;
      }
      continue;
    }
    if (fm) {
      inFence = fm[1];
      lines[i] = fillMask(ln.length);
      continue;
    }
    // 1. 行內反引號
    ln = ln.replace(/(`+)[^`]*?\1/g, (m) => fillMask(m.length));
    // 2. Markdown 連結／圖片的 (href) 區段（保留 [label] 長度與位置，遮罩括號與 href）
    ln = ln.replace(/(!?\[[^\[\]\n]*\])(\([^)\s]+\))/g, (_m, head: string, parenHref: string) => {
      return head + fillMask(parenHref.length);
    });
    // 3. 裸網址
    ln = ln.replace(new RegExp(URL_SRC, "gi"), (m) => fillMask(m.length));
    lines[i] = ln;
  }
  return lines.join("\n");
}

/** 檢查單行在 `caretInLine` 之前是否處於未閉合的行內反引號中（避免打 `` `@tauri `` 一半時誤彈建議） */
function isInsideUnclosedInlineCode(line: string, caretInLine: number): boolean {
  const limit = Math.max(0, Math.min(line.length, caretInLine));
  let i = 0;
  while (i < limit) {
    if (line.charAt(i) === "`") {
      let ticks = 1;
      while (i + ticks < line.length && line.charAt(i + ticks) === "`") ticks++;
      const fence = line.slice(i, i + ticks);
      const closeAt = line.indexOf(fence, i + ticks);
      if (closeAt < 0) return true;
      if (limit <= closeAt) return true;
      i = closeAt + ticks;
      continue;
    }
    i++;
  }
  return false;
}

/* ═══ 二、日曆日期合法性驗證與加減運算 ═══ */

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) return 0;
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

export function isValidYmd(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || year < 1000 || year > 9999) return false;
  if (!Number.isInteger(month) || month < 1 || month > 12) return false;
  const maxDay = daysInMonth(year, month);
  return Number.isInteger(day) && day >= 1 && day <= maxDay;
}

/** 驗證 `YYYY-MM-DD` 是否為真實合法日曆日期（含月 1–12 與閏年天數） */
export function isValidIsoDay(day: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ""));
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  return isValidYmd(y, mo, d);
}

/** 純日曆加減天數（使用本地 `Date(y, m - 1, d + delta)`，零 UTC 時區偏移風險） */
export function shiftIsoDay(baseIso: string, deltaDays: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(baseIso);
  if (!m) return baseIso;
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays);
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

export function weekdayZhOfIso(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return "";
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return WEEKDAYS_ZH[dt.getDay()] ?? "";
}

/** 建議清單顯示用：`12月17日（週四）` 或跨年 `2025年12月15日（週一）` */
export function formatMentionDateVerbose(day: string, refToday?: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dow = weekdayZhOfIso(day);
  const sameYear = refToday && refToday.slice(0, 4) === m[1];
  const base = sameYear || !refToday ? `${mo}月${d}日` : `${y}年${mo}月${d}日`;
  return dow ? `${base}（週${dow}）` : base;
}

/** 閱讀態日期小膠囊文字：同年 `12月15日`、跨年 `2025/12/15` */
export function formatMentionDateChipLabel(day: string, refToday?: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (refToday && refToday.slice(0, 4) !== m[1]) {
    return `${m[1]}/${pad2(mo)}/${pad2(d)}`;
  }
  return `${mo}月${d}日`;
}

/* ═══ 三、內文解析（parseMentions ＆ splitPlainTextMentions） ═══ */

function matchMentionAt(
  src: string,
  masked: string,
  at: number,
  emphasisMarker: "" | "*" | "_" = "",
  emphasisLen = 0,
): { kind: "dateMention"; len: number; day: string; raw: string } | { kind: "atMention"; len: number; name: string; raw: string } | null {
  const restMasked = masked.slice(at);
  const restSrc = src.slice(at);

  // 1. 日期參照 `@YYYY-MM-DD`（後方不可緊接連字號、斜線、底線或英數字，如 `@2026-12-17-v2`；但放行對稱閉合底線如 `_@2026-12-15_`）
  const dm = /^@(\d{4}-\d{2}-\d{2})/.exec(restMasked);
  if (dm) {
    const afterDate = restMasked.slice(dm[0].length);
    const nextCh = afterDate.charAt(0);
    const isClosingUnderscore =
      emphasisMarker === "_" &&
      emphasisLen > 0 &&
      afterDate.startsWith("_".repeat(emphasisLen)) &&
      !/^[-_A-Za-z0-9/]/.test(afterDate.slice(emphasisLen));
    const trailingAttached = !isClosingUnderscore && nextCh !== "" && /[-_A-Za-z0-9/]/.test(nextCh);
    if (!trailingAttached && isValidIsoDay(dm[1])) {
      const raw = restSrc.slice(0, dm[0].length);
      return { kind: "dateMention", len: dm[0].length, day: dm[1], raw };
    }
    // 形如 `@2026-02-30` 或 `@2026-12-17-v2` 的非法日期字串不退回假路線名，直接略過
    return null;
  }

  // 2. 雙引號路線參照 `@"含空白路線名"`
  const qm = /^@"([^"\r\n\u0000]+)"/.exec(restMasked);
  if (qm) {
    const raw = restSrc.slice(0, qm[0].length);
    const inner = restSrc.slice(2, qm[0].length - 1);
    if (inner.trim().length > 0) {
      return { kind: "atMention", len: qm[0].length, name: inner, raw };
    }
    return null;
  }

  // 3. 無空白／無標點路線參照 `@路線名`
  const um = UNQUOTED_BODY_RE.exec(restMasked);
  if (um) {
    let bodyCandidate = um[1];
    if (emphasisMarker === "_" && emphasisLen > 0) {
      const closeSeq = "_".repeat(emphasisLen);
      const closeAt = bodyCandidate.indexOf(closeSeq);
      if (closeAt >= 0) bodyCandidate = bodyCandidate.slice(0, closeAt);
    }
    const trimmedBody = bodyCandidate.replace(/[-_]+$/, "");
    if (!trimmedBody) return null;
    if (/^\d{4}-\d{2}-\d{2}/.test(trimmedBody)) return null;
    const len = 1 + trimmedBody.length;
    const name = restSrc.slice(1, len);
    const raw = restSrc.slice(0, len);
    return { kind: "atMention", len, name, raw };
  }

  return null;
}

/**
 * 掃描完整 Markdown 文字中的所有合法 `@YYYY-MM-DD` 與 `@路線名`／`@"含空白路線名"`。
 * 自動排除圍欄程式碼區塊、行內反引號、Markdown 連結 href、裸網址與 Email（`foo@bar.com`）。
 */
export function parseMentions(text: string): MentionOccurrence[] {
  const src = String(text || "");
  const masked = maskMentionText(src);
  const out: MentionOccurrence[] = [];
  let i = 0;
  while (i < masked.length) {
    const at = masked.indexOf("@", i);
    if (at < 0) break;
    const lineStart = masked.lastIndexOf("\n", at - 1) + 1;
    const lineEndIdx = masked.indexOf("\n", at);
    const maskedLine = masked.slice(lineStart, lineEndIdx < 0 ? masked.length : lineEndIdx);
    const bInfo = resolveLineMentionBoundary(maskedLine, at - lineStart, "");
    if (!bInfo.ok) {
      i = at + 1;
      continue;
    }
    const hit = matchMentionAt(src, masked, at, bInfo.emphasisMarker, bInfo.emphasisLen);
    if (!hit) {
      i = at + 1;
      continue;
    }
    if (hit.kind === "dateMention") {
      out.push({ kind: "dateMention", start: at, end: at + hit.len, day: hit.day, raw: hit.raw });
    } else {
      out.push({ kind: "atMention", start: at, end: at + hit.len, name: hit.name, raw: hit.raw });
    }
    i = at + hit.len;
  }
  return out;
}

/**
 * 供 `domain/markdown.ts` 的 `parseInline` 在已完成程式碼／網址／連結切段後的純文字片段上切出 `dateMention` 與 `atMention`。
 * `leadingChar` 代表緊鄰此文字片段之前的原始字元（空字串 `""` 代表行首），確保 `` `@code`@2026-12-17 ``、`>@路線`、`**粗**@路線` 不誤判。
 */
export function splitPlainTextMentions(
  text: string,
  leadingChar = "",
): Array<{ kind: "text"; text: string } | MentionInlineNode> {
  const src = String(text || "");
  if (!src || src.indexOf("@") < 0) {
    return src ? [{ kind: "text", text: src }] : [];
  }
  // 保護殘留的非 http Markdown `[label](href)` 括號目標（如 `[信箱](mailto:a@b.co)` 或 `[相對](@2026-12-17)`）
  const masked = src.replace(/(!?\[[^\[\]\n]*\])(\([^)\s]+\))/g, (_m, head: string, parenHref: string) => {
    return head + fillMask(parenHref.length);
  });

  const out: Array<{ kind: "text"; text: string } | MentionInlineNode> = [];
  let pos = 0;
  let i = 0;
  while (i < masked.length) {
    const at = masked.indexOf("@", i);
    if (at < 0) break;
    const lineStart = masked.lastIndexOf("\n", at - 1) + 1;
    const lineEndIdx = masked.indexOf("\n", at);
    const maskedLine = masked.slice(lineStart, lineEndIdx < 0 ? masked.length : lineEndIdx);
    const bInfo = resolveLineMentionBoundary(
      maskedLine,
      at - lineStart,
      lineStart === 0 ? leadingChar : "",
    );
    if (!bInfo.ok) {
      i = at + 1;
      continue;
    }
    const hit = matchMentionAt(src, masked, at, bInfo.emphasisMarker, bInfo.emphasisLen);
    if (!hit) {
      i = at + 1;
      continue;
    }
    if (at > pos) {
      out.push({ kind: "text", text: src.slice(pos, at) });
    }
    if (hit.kind === "dateMention") {
      out.push({ kind: "dateMention", day: hit.day, raw: hit.raw });
    } else {
      out.push({ kind: "atMention", name: hit.name, raw: hit.raw });
    }
    pos = at + hit.len;
    i = pos;
  }
  if (pos < src.length) {
    out.push({ kind: "text", text: src.slice(pos) });
  }
  return out;
}

/* ═══ 四、路線比對、格式化與游標補完智慧解析 ═══ */

export function foldMentionKey(s: string): string {
  return String(s || "")
    .normalize("NFKC")
    .trim()
    .toLowerCase();
}

/**
 * 對照路線清單（含運行中與已入車庫路線），以 NFKC 小寫精確比對 `r.name` 或 `r.code`。
 * 若有同名路線，優先命中運行中（`arrived_on == null`）路線，其次命中已收車庫路線；對不上回傳 `null`。
 */
export function resolveRouteMention<R extends MentionRouteLike>(
  rawName: string,
  routes: readonly R[],
): R | null {
  const key = foldMentionKey(rawName);
  if (!key || routes.length === 0) return null;

  for (const r of routes) {
    if (!r.arrived_on && foldMentionKey(r.name) === key) return r;
  }
  for (const r of routes) {
    if (!r.arrived_on && r.code && foldMentionKey(r.code) === key) return r;
  }
  for (const r of routes) {
    if (foldMentionKey(r.name) === key) return r;
  }
  for (const r of routes) {
    if (r.code && foldMentionKey(r.code) === key) return r;
  }
  return null;
}

/** 判斷路線名稱寫入行內參照時是否需要雙引號包裹（含空白、斜線、標點、尾連字號或形似 YYYY-MM-DD） */
export function needsMentionQuotes(routeName: string): boolean {
  const clean = String(routeName || "").trim();
  if (!clean) return false;
  if (UNQUOTED_STOP_RE.test(clean)) return true;
  if (/[-_]$/.test(clean)) return true;
  if (/^\d{4}-\d{2}-\d{2}/.test(clean)) return true;
  return false;
}

/** 將路線名稱格式化為標準行內標記本體（不含尾隨空白）：`@私鐵手帳` 或 `@"Side Project"` */
export function formatRouteMentionToken(routeName: string): string {
  const clean = String(routeName || "")
    .replace(/[\r\n"]+/g, " ")
    .trim();
  if (!clean) return "@";
  return needsMentionQuotes(clean) ? `@"${clean}"` : `@${clean}`;
}

/**
 * 偵測游標 `caret` 處是否正處於合法的 `@`／`@關鍵字`／`@"關鍵字` 輸入中。
 * 嚴格排除圍欄程式碼、已閉合與未閉合的行內反引號、網址、Markdown 連結 href 以及 Email 中段（`foo@bar`）。
 */
export function mentionAtCaret(text: string, caret: number): MentionCaretHit | null {
  const src = String(text ?? "");
  if (caret <= 0 || caret > src.length) return null;

  const masked = maskMentionText(src);
  const lineStart = src.lastIndexOf("\n", caret - 1) + 1;
  const lineEndIdx = src.indexOf("\n", caret);
  const lineEnd = lineEndIdx < 0 ? src.length : lineEndIdx;
  const line = src.slice(lineStart, lineEnd);

  if (isInsideUnclosedInlineCode(line, caret - lineStart)) {
    return null;
  }

  const maskedLine = masked.slice(lineStart, lineEnd);

  for (let i = caret - 1; i >= lineStart; i--) {
    const ch = src.charAt(i);
    if (ch === "\r") break;
    if (ch !== "@") continue;
    // 被遮罩的 `@`（位於圍欄程式碼、行內程式碼、網址或連結 href 內）直接略過
    if (masked.charAt(i) !== "@") return null;
    const bInfo = resolveLineMentionBoundary(maskedLine, i - lineStart, "");
    if (!bInfo.ok) continue;

    const slice = src.slice(i + 1, caret);
    if (slice.startsWith('"')) {
      const inner = slice.slice(1);
      // 若已閉合雙引號且游標在引號外，代表該標註已完成
      if (inner.includes('"')) return null;
      let end = caret;
      if (end < lineEnd && src.charAt(end) === '"') {
        end += 1;
      }
      return {
        start: i,
        end,
        query: inner,
        rawQuery: slice,
        quoted: true,
      };
    }

    if (CARET_UNQUOTED_STOP_RE.test(slice)) {
      continue;
    }
    const closeUnderscore =
      bInfo.emphasisMarker === "_" && bInfo.emphasisLen > 0 ? "_".repeat(bInfo.emphasisLen) : "";
    if (closeUnderscore && slice.includes(closeUnderscore)) {
      continue;
    }

    let end = caret;
    while (
      end < lineEnd &&
      !CARET_UNQUOTED_STOP_RE.test(src.charAt(end)) &&
      src.charAt(end) !== "\r" &&
      !(closeUnderscore && src.slice(end, end + closeUnderscore.length) === closeUnderscore)
    ) {
      end++;
    }
    return {
      start: i,
      end,
      query: slice,
      rawQuery: slice,
      quoted: false,
    };
  }

  return null;
}

/**
 * 解析 `@` 後的自然日期關鍵字或數字日期查詢：
 *   - 語意詞：`今天`／`今`／`today`、`昨天`／`昨`、`前天`、`明天`／`明`、`後天`
 *   - 數字日期：`12/12`、`12-12`、`1212`、`12月12日`、`2026/5/14`、`2026-05-14`、`20260514`
 */
export function parseDateMentionQuery(
  rawQuery: string,
  todayIso: string,
): { day: string; alias: string | null } | null {
  const q = foldMentionKey(rawQuery);
  if (!q || !isValidIsoDay(todayIso)) return null;

  const curYear = Number(todayIso.slice(0, 4));

  // 1. 語意日期詞
  if (q === "今天" || q === "今" || q === "本日" || (q.length >= 2 && "today".startsWith(q))) {
    return { day: todayIso, alias: "今天" };
  }
  if (q === "昨天" || q === "昨" || q === "昨日" || (q.length >= 3 && "yesterday".startsWith(q))) {
    return { day: shiftIsoDay(todayIso, -1), alias: "昨天" };
  }
  if (q === "前天" || q === "前日") {
    return { day: shiftIsoDay(todayIso, -2), alias: "前天" };
  }
  if (
    q === "明天" ||
    q === "明" ||
    q === "明日" ||
    q === "tmr" ||
    (q.length >= 3 && "tomorrow".startsWith(q))
  ) {
    return { day: shiftIsoDay(todayIso, 1), alias: "明天" };
  }
  if (q === "後天" || q === "後日") {
    return { day: shiftIsoDay(todayIso, 2), alias: "後天" };
  }

  // 2. 完整年月日：`YYYY/M/D`、`YYYY-M-D`、`YYYY年M月D日`
  let m = /^(\d{4})(?:[/-](\d{1,2})[/-](\d{1,2})|年(\d{1,2})月(\d{1,2})[日號]?)$/.exec(q);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2] ?? m[4]);
    const d = Number(m[3] ?? m[5]);
    if (!isValidYmd(y, mo, d)) return null;
    return { day: `${y}-${pad2(mo)}-${pad2(d)}`, alias: null };
  }

  // 3. 8 碼純數字：`YYYYMMDD`
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(q);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (!isValidYmd(y, mo, d)) return null;
    return { day: `${y}-${pad2(mo)}-${pad2(d)}`, alias: null };
  }

  // 4. 當年月／日：`M/D`、`M-D`、`M月D日`
  m = /^(?:(\d{1,2})[/-](\d{1,2})|(\d{1,2})月(\d{1,2})[日號]?)$/.exec(q);
  if (m) {
    const mo = Number(m[1] ?? m[3]);
    const d = Number(m[2] ?? m[4]);
    if (!isValidYmd(curYear, mo, d)) return null;
    return { day: `${curYear}-${pad2(mo)}-${pad2(d)}`, alias: null };
  }

  // 5. 4 碼純數字月日：`MMDD`（例如 `1212` → 12月12日、`0514` → 5月14日）
  m = /^(\d{2})(\d{2})$/.exec(q);
  if (m) {
    const mo = Number(m[1]);
    const d = Number(m[2]);
    if (!isValidYmd(curYear, mo, d)) return null;
    return { day: `${curYear}-${pad2(mo)}-${pad2(d)}`, alias: null };
  }

  return null;
}

/** 路線名稱／代碼模糊與前綴匹配評分（對齊 quickSuggestModel.matchSuggestScore） */
export function matchMentionRouteScore(query: string, name: string, code?: string | null): number | null {
  const q = foldMentionKey(query);
  if (!q) return 0;
  const nm = foldMentionKey(name);
  const cd = code ? foldMentionKey(code) : "";
  if (cd && cd === q) return 100;
  if (nm === q) return 96;
  if (cd && cd.startsWith(q)) return 90;
  if (nm.startsWith(q)) return 85;
  if (cd && cd.includes(q)) return 75;
  if (nm.includes(q)) return 70;
  let qi = 0;
  for (let i = 0; i < nm.length && qi < q.length; i++) {
    if (nm.charAt(i) === q.charAt(qi)) qi++;
  }
  return qi === q.length ? 40 : null;
}

function makeDateSuggestion(day: string, alias: string | null, today: string): MentionDateSuggestion {
  const dateLabel = formatMentionDateVerbose(day, today);
  const displayLabel = alias ? `${alias} · ${dateLabel}` : dateLabel;
  return {
    kind: "date",
    key: `date:${alias ?? "pick"}:${day}`,
    day,
    alias,
    dateLabel,
    displayLabel,
    insertToken: `@${day}`,
  };
}

/**
 * 建立 `@` 行內標註整合建議清單：
 *   - 空查詢：預設提供快捷項「今天（`@YYYY-MM-DD`）」、「昨天（`@YYYY-MM-DD`）」＋ 全部運行中路線 `liveRoutes`
 *   - 有關鍵字：若符合自然日期詞或數字日期，動態置頂「M月D日（週X） → 插入 `@YYYY-MM-DD`」，下方列出符合的 `liveRoutes`
 */
export function buildMentionSuggestions<R extends MentionRouteLike>(
  input: BuildMentionSuggestionsInput<R>,
): MentionSuggestResult<R> {
  const { query, today, liveRoutes, maxRoutes = 12 } = input;
  const trimmed = query.trim();
  const dateItems: MentionDateSuggestion[] = [];

  if (!trimmed) {
    if (isValidIsoDay(today)) {
      dateItems.push(makeDateSuggestion(today, "今天", today));
      dateItems.push(makeDateSuggestion(shiftIsoDay(today, -1), "昨天", today));
    }
  } else {
    const parsedDate = parseDateMentionQuery(trimmed, today);
    if (parsedDate) {
      dateItems.push(makeDateSuggestion(parsedDate.day, parsedDate.alias, today));
    }
  }

  const scoredRoutes: Array<{ route: R; score: number; idx: number }> = [];
  for (let idx = 0; idx < liveRoutes.length; idx++) {
    const r = liveRoutes[idx];
    const score = matchMentionRouteScore(trimmed, r.name, r.code);
    if (score !== null) {
      scoredRoutes.push({ route: r, score, idx });
    }
  }
  if (trimmed) {
    scoredRoutes.sort((a, b) => b.score - a.score || a.idx - b.idx);
  }

  const routeItems: MentionRouteSuggestion<R>[] = scoredRoutes.slice(0, maxRoutes).map((hit) => ({
    kind: "route",
    key: `route:${hit.route.id}`,
    route: hit.route,
    score: hit.score,
    insertToken: formatRouteMentionToken(hit.route.name),
  }));

  return {
    query: trimmed,
    dateItems,
    routeItems,
    items: [...dateItems, ...routeItems],
  };
}

/**
 * 將補完選中的 `insertToken`（如 `@2026-12-17` 或 `@"Side Project"`）取代原文 `[start, end)`：
 * 自動尾隨一個半形空白方便繼續打字；若 `end` 後方原本已有空白（半形／全形／Tab）則不重複補空白，並將游標移至該空白之後。
 */
export function applyMentionPick(
  text: string,
  start: number,
  end: number,
  insertToken: string,
): { text: string; caret: number } {
  const src = String(text ?? "");
  const a = Math.max(0, Math.min(src.length, start));
  const b = Math.max(a, Math.min(src.length, end));
  const before = src.slice(0, a);
  const after = src.slice(b);
  const token = insertToken.trim();

  if (/^[ \t\u3000]/.test(after)) {
    return {
      text: before + token + after,
      caret: before.length + token.length + 1,
    };
  }
  if (
    (before.endsWith("*") && after.startsWith("*")) ||
    (before.endsWith("_") && after.startsWith("_"))
  ) {
    return {
      text: before + token + after,
      caret: before.length + token.length,
    };
  }
  const inserted = `${token} `;
  return {
    text: before + inserted + after,
    caret: before.length + inserted.length,
  };
}

function canStartMentionAt(src: string, pos: number): boolean {
  if (pos <= 0) return true;
  const masked = maskMentionText(src);
  const lineStart = masked.lastIndexOf("\n", pos - 1) + 1;
  const lineEndIdx = masked.indexOf("\n", pos);
  const maskedLine = masked.slice(lineStart, lineEndIdx < 0 ? masked.length : lineEndIdx);
  return resolveLineMentionBoundary(maskedLine, pos - lineStart, "").ok;
}

/**
 * 於任意選取範圍 `[selStart, selEnd]` 直接插入完整標註（供工具列 `@ 標註 ▾` 與 `/date` 指令共用）：
 * 若前方緊鄰非空白／非全形標點字元（如中英文字尾），自動補一個前導半形空白確保 `@` 邊界合法。
 */
export function insertMentionAtSelection(
  text: string,
  selStart: number,
  selEnd: number,
  insertToken: string,
): { text: string; caret: number } {
  const src = String(text ?? "");
  const a = Math.max(0, Math.min(src.length, selStart));
  const b = Math.max(a, Math.min(src.length, selEnd));
  const lead = canStartMentionAt(src, a) ? "" : " ";
  const before = src.slice(0, a);
  const after = src.slice(b);
  const token = insertToken.trim();

  if (/^[ \t\u3000]/.test(after)) {
    const chunk = lead + token;
    return {
      text: before + chunk + after,
      caret: a + chunk.length + 1,
    };
  }
  if (
    !lead &&
    ((before.endsWith("*") && after.startsWith("*")) ||
      (before.endsWith("_") && after.startsWith("_")))
  ) {
    return {
      text: before + token + after,
      caret: a + token.length,
    };
  }
  const chunk = `${lead}${token} `;
  return {
    text: before + chunk + after,
    caret: a + chunk.length,
  };
}

/**
 * 於游標／選取處插入單一 `@` 觸發符以喚出路線與日期補完清單（供手機工具列 `@ 標註` 與 `/mention` 共用）：
 * 若游標已緊接在合法的單獨 `@` 後方則不重複插入；若前方非合法邊界則自動補一個前導半形空白。
 */
export function insertAtTriggerAtSelection(
  text: string,
  selStart: number,
  selEnd: number,
): { text: string; caret: number; triggerStart: number } {
  const src = String(text ?? "");
  const a = Math.max(0, Math.min(src.length, selStart));
  const b = Math.max(a, Math.min(src.length, selEnd));
  if (a === b) {
    const existing = mentionAtCaret(src, a);
    if (existing) {
      return { text: src, caret: a, triggerStart: existing.start };
    }
  }
  const lead = canStartMentionAt(src, a) ? "" : " ";
  const chunk = `${lead}@`;
  const nextText = src.slice(0, a) + chunk + src.slice(b);
  const caret = a + chunk.length;
  return {
    text: nextText,
    caret,
    triggerStart: caret - 1,
  };
}
