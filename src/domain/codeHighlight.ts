/**
 * 零外部依賴輕量程式碼語法醒目分詞器（第九本第三梯 v1.42 · 3A）。
 *
 * 鐵則：
 *   - 零執行期依賴，供 `node --test` 直接測試。
 *   - 100% 無損恆等律：`tokenizeCode(code, lang).map(t => t.text).join("") === code` 永遠成立。
 *   - 支援 TS/JS/TSX, Rust, Python, SQL, JSON, Bash/Sh, HTML/CSS, C/C++ 的七種語意 Token，
 *     前端 `notes-md.css` 100% 映射語意層 CSS Tokens（零裸色碼）。
 */

export type CodeTokenKind =
  | "comment"
  | "string"
  | "number"
  | "keyword"
  | "type"
  | "func"
  | "plain";

export interface CodeToken {
  kind: CodeTokenKind;
  text: string;
}

type LangFamily =
  | "js"
  | "rust"
  | "python"
  | "sql"
  | "json"
  | "shell"
  | "html"
  | "css"
  | "c";

const LANG_MAP: Readonly<Record<string, LangFamily>> = {
  js: "js",
  javascript: "js",
  mjs: "js",
  cjs: "js",
  jsx: "js",
  ts: "js",
  typescript: "js",
  tsx: "js",
  rust: "rust",
  rs: "rust",
  py: "python",
  python: "python",
  sql: "sql",
  sqlite: "sql",
  postgres: "sql",
  postgresql: "sql",
  mysql: "sql",
  json: "json",
  jsonc: "json",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  shell: "shell",
  console: "shell",
  ps1: "shell",
  powershell: "shell",
  html: "html",
  htm: "html",
  xml: "html",
  svg: "html",
  css: "css",
  scss: "css",
  less: "css",
  c: "c",
  h: "c",
  cpp: "c",
  "c++": "c",
  cc: "c",
  cxx: "c",
  hpp: "c",
  java: "c",
  go: "c",
};

const JS_KEYWORDS = new Set([
  "async", "await", "break", "case", "catch", "class", "const", "continue", "debugger", "default",
  "delete", "do", "else", "enum", "export", "extends", "false", "finally", "for", "from", "function",
  "get", "if", "implements", "import", "in", "instanceof", "interface", "keyof", "let", "new", "null",
  "of", "private", "protected", "public", "readonly", "return", "satisfies", "set", "static", "super",
  "switch", "this", "throw", "true", "try", "type", "typeof", "undefined", "var", "void", "while", "yield", "as",
]);

const JS_TYPES = new Set([
  "Array", "Boolean", "Date", "Error", "Map", "Never", "Number", "Object", "Partial", "Pick", "Omit",
  "Promise", "Readonly", "Record", "RegExp", "Required", "Set", "String", "Symbol", "Uint8Array",
  "WeakMap", "WeakSet", "any", "bigint", "boolean", "never", "number", "object", "string", "symbol", "unknown",
]);

const RUST_KEYWORDS = new Set([
  "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else", "enum", "extern",
  "false", "fn", "for", "if", "impl", "in", "let", "loop", "match", "mod", "move", "mut", "pub",
  "ref", "return", "self", "Self", "static", "struct", "super", "trait", "true", "type", "unsafe",
  "use", "where", "while",
]);

const RUST_TYPES = new Set([
  "Arc", "BTreeMap", "BTreeSet", "Box", "Cow", "Err", "HashMap", "HashSet", "None", "Ok", "Option",
  "Path", "PathBuf", "Pin", "Rc", "Result", "Some", "String", "Vec", "bool", "char", "f32", "f64",
  "i8", "i16", "i32", "i64", "i128", "isize", "str", "u8", "u16", "u32", "u64", "u128", "usize",
]);

const PY_KEYWORDS = new Set([
  "False", "None", "True", "and", "as", "assert", "async", "await", "break", "class", "continue",
  "def", "del", "elif", "else", "except", "finally", "for", "from", "global", "if", "import", "in",
  "is", "lambda", "match", "case", "nonlocal", "not", "or", "pass", "raise", "return", "try", "while",
  "with", "yield", "self",
]);

const PY_TYPES = new Set([
  "Any", "Callable", "Dict", "Exception", "Iterable", "List", "Optional", "Sequence", "Set", "Tuple",
  "Type", "Union", "bool", "bytes", "dict", "float", "frozenset", "int", "list", "object", "set", "str", "tuple",
]);

const SQL_KEYWORDS = new Set([
  "add", "all", "alter", "and", "as", "asc", "begin", "between", "by", "cascade", "case", "check",
  "collate", "column", "commit", "conflict", "constraint", "create", "cross", "default", "delete",
  "desc", "distinct", "do", "drop", "else", "end", "escape", "except", "exists", "false", "filter",
  "foreign", "from", "full", "group", "having", "if", "ignore", "in", "index", "inner", "insert",
  "intersect", "into", "is", "join", "key", "left", "like", "limit", "not", "nothing", "null",
  "offset", "on", "or", "order", "outer", "over", "partition", "pragma", "primary", "references",
  "replace", "restrict", "returning", "right", "rollback", "row", "select", "set", "table", "temp",
  "then", "transaction", "trigger", "true", "union", "unique", "update", "using", "vacuum", "values",
  "view", "when", "where", "with", "without",
]);

const SQL_TYPES = new Set([
  "bigint", "blob", "boolean", "char", "date", "datetime", "decimal", "double", "float", "int",
  "integer", "json", "numeric", "real", "serial", "smallint", "text", "time", "timestamp", "uuid", "varchar",
]);

const SHELL_KEYWORDS = new Set([
  "case", "do", "done", "elif", "else", "esac", "export", "fi", "for", "function", "if", "in",
  "local", "readonly", "return", "select", "set", "shift", "source", "then", "trap", "unset", "until", "while",
  "true", "false",
]);

const C_KEYWORDS = new Set([
  "auto", "break", "case", "catch", "class", "const", "constexpr", "continue", "default", "delete",
  "do", "else", "enum", "explicit", "extern", "false", "final", "for", "friend", "func", "go", "goto",
  "if", "import", "inline", "interface", " mutable", "namespace", "new", "noexcept", "null", "nullptr",
  "operator", "override", "package", "private", "protected", "public", "range", "register", "return",
  "sizeof", "static", "struct", "switch", "template", "this", "throw", "true", "try", "typedef",
  "typename", "union", "using", "var", "virtual", "volatile", "while",
]);

const C_TYPES = new Set([
  "FILE", "String", "bool", "byte", "char", "double", "error", "float", "int", "int8_t", "int16_t",
  "int32_t", "int64_t", "long", "ptrdiff_t", "short", "signed", "size_t", "std", "string", "uint",
  "uint8_t", "uint16_t", "uint32_t", "uint64_t", "uintptr_t", "unsigned", "vector", "void", "wchar_t",
]);

const CSS_KEYWORDS = new Set([
  "important", "inherit", "initial", "unset", "revert", "none", "auto", "solid", "dashed", "dotted",
  "transparent", "currentColor", "flex", "grid", "block", "inline", "relative", "absolute", "fixed", "sticky",
]);

/** 正規化語言標籤（例：`"ts"`, `"rust"`, `"sql"`），不支援或空白回 `null` */
export function normalizeCodeLang(lang: string | null | undefined): LangFamily | null {
  if (!lang) return null;
  const first = lang.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (!first) return null;
  return LANG_MAP[first] ?? null;
}

function pushToken(out: CodeToken[], kind: CodeTokenKind, text: string): void {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.kind === kind && kind === "plain") {
    last.text += text;
  } else {
    out.push({ kind, text });
  }
}

function scanQuotedString(src: string, start: number, quote: string, allowMultiline: boolean): number {
  let i = start + quote.length;
  while (i < src.length) {
    if (src.startsWith(quote, i)) return i + quote.length;
    const ch = src.charAt(i);
    if (ch === "\\" && i + 1 < src.length) {
      i += 2;
      continue;
    }
    if (!allowMultiline && ch === "\n") {
      return i;
    }
    i++;
  }
  return src.length;
}

const RE_NUM = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?[\d_]+)?)[a-zA-Z0-9_]*/;
const RE_IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*/;
const RE_RUST_CHAR = /^'(?:\\.|[^'\\\n])'/;
const RE_RUST_LIFETIME = /^'[A-Za-z_][A-Za-z0-9_]*/;

function tokenizeHtml(code: string): CodeToken[] {
  const out: CodeToken[] = [];
  let i = 0;
  while (i < code.length) {
    if (code.startsWith("<!--", i)) {
      const end = code.indexOf("-->", i + 4);
      const stop = end < 0 ? code.length : end + 3;
      pushToken(out, "comment", code.slice(i, stop));
      i = stop;
      continue;
    }
    const tagMatch = /^<\/?[A-Za-z][A-Za-z0-9:-]*/.exec(code.slice(i));
    if (tagMatch) {
      const openLen = code.charAt(i + 1) === "/" ? 2 : 1;
      pushToken(out, "plain", code.slice(i, i + openLen));
      pushToken(out, "keyword", tagMatch[0].slice(openLen));
      i += tagMatch[0].length;
      while (i < code.length) {
        if (code.startsWith("/>", i)) {
          pushToken(out, "plain", "/>");
          i += 2;
          break;
        }
        if (code.charAt(i) === ">") {
          pushToken(out, "plain", ">");
          i += 1;
          break;
        }
        const ch = code.charAt(i);
        if (ch === '"' || ch === "'") {
          const stop = scanQuotedString(code, i, ch, true);
          pushToken(out, "string", code.slice(i, stop));
          i = stop;
          continue;
        }
        const attr = /^[A-Za-z_:][A-Za-z0-9_.:-]*/.exec(code.slice(i));
        if (attr) {
          pushToken(out, "type", attr[0]);
          i += attr[0].length;
          continue;
        }
        pushToken(out, "plain", ch);
        i++;
      }
      continue;
    }
    pushToken(out, "plain", code.charAt(i));
    i++;
  }
  return out;
}

function tokenizeCss(code: string): CodeToken[] {
  const out: CodeToken[] = [];
  let i = 0;
  while (i < code.length) {
    if (code.startsWith("/*", i)) {
      const end = code.indexOf("*/", i + 2);
      const stop = end < 0 ? code.length : end + 2;
      pushToken(out, "comment", code.slice(i, stop));
      i = stop;
      continue;
    }
    const ch = code.charAt(i);
    if (ch === '"' || ch === "'") {
      const stop = scanQuotedString(code, i, ch, false);
      pushToken(out, "string", code.slice(i, stop));
      i = stop;
      continue;
    }
    const rest = code.slice(i);
    const atRule = /^@[a-zA-Z-]+/.exec(rest);
    if (atRule) {
      pushToken(out, "keyword", atRule[0]);
      i += atRule[0].length;
      continue;
    }
    const cssVar = /^--[a-zA-Z0-9_-]+/.exec(rest);
    if (cssVar) {
      pushToken(out, "type", cssVar[0]);
      i += cssVar[0].length;
      continue;
    }
    const num = /^-?(?:\d+\.?\d*|\.\d+)(?:%|px|em|rem|vh|vw|vmin|vmax|ms|s|deg|fr)?\b/.exec(rest);
    if (num && (i === 0 || !/[A-Za-z0-9_-]/.test(code.charAt(i - 1)))) {
      pushToken(out, "number", num[0]);
      i += num[0].length;
      continue;
    }
    const ident = /^[a-zA-Z_-][a-zA-Z0-9_-]*/.exec(rest);
    if (ident) {
      const w = ident[0];
      const after = rest.slice(w.length);
      if (/^\s*\(/.test(after)) {
        pushToken(out, "func", w);
      } else if (/^\s*:/.test(after) && !/^\s*::/.test(after)) {
        pushToken(out, "keyword", w);
      } else if (CSS_KEYWORDS.has(w)) {
        pushToken(out, "keyword", w);
      } else {
        pushToken(out, "plain", w);
      }
      i += w.length;
      continue;
    }
    pushToken(out, "plain", ch);
    i++;
  }
  return out;
}

/**
 * 將程式碼字串切分為語法高亮 Token 陣列（不支援的語言安全退回單一 `plain` Token）。
 */
export function tokenizeCode(code: string, lang: string | null | undefined): CodeToken[] {
  if (!code) return [];
  const family = normalizeCodeLang(lang);
  if (!family) return [{ kind: "plain", text: code }];
  if (family === "html") return tokenizeHtml(code);
  if (family === "css") return tokenizeCss(code);

  const out: CodeToken[] = [];
  let i = 0;

  while (i < code.length) {
    const ch = code.charAt(i);
    const rest = code.slice(i);

    // 1. 註解
    if (
      (family === "js" || family === "rust" || family === "c" || family === "json") &&
      code.startsWith("//", i)
    ) {
      const nl = code.indexOf("\n", i + 2);
      const stop = nl < 0 ? code.length : nl;
      pushToken(out, "comment", code.slice(i, stop));
      i = stop;
      continue;
    }
    if (
      (family === "js" || family === "rust" || family === "c" || family === "sql" || family === "json") &&
      code.startsWith("/*", i)
    ) {
      const end = code.indexOf("*/", i + 2);
      const stop = end < 0 ? code.length : end + 2;
      pushToken(out, "comment", code.slice(i, stop));
      i = stop;
      continue;
    }
    if ((family === "python" || family === "shell") && ch === "#") {
      const nl = code.indexOf("\n", i + 1);
      const stop = nl < 0 ? code.length : nl;
      pushToken(out, "comment", code.slice(i, stop));
      i = stop;
      continue;
    }
    if (family === "sql" && code.startsWith("--", i)) {
      const nl = code.indexOf("\n", i + 2);
      const stop = nl < 0 ? code.length : nl;
      pushToken(out, "comment", code.slice(i, stop));
      i = stop;
      continue;
    }
    if (family === "c" && ch === "#" && (i === 0 || code.charAt(i - 1) === "\n")) {
      const prep = /^#[ \t]*[a-zA-Z_]+/.exec(rest);
      if (prep) {
        pushToken(out, "keyword", prep[0]);
        i += prep[0].length;
        continue;
      }
    }

    // 2. 字串與字元常值
    if (family === "python" && (code.startsWith('"""', i) || code.startsWith("'''", i))) {
      const q3 = code.slice(i, i + 3);
      const stop = scanQuotedString(code, i, q3, true);
      pushToken(out, "string", code.slice(i, stop));
      i = stop;
      continue;
    }
    if (family === "rust" && ch === "'") {
      const cm = RE_RUST_CHAR.exec(rest);
      if (cm) {
        pushToken(out, "string", cm[0]);
        i += cm[0].length;
        continue;
      }
      const lt = RE_RUST_LIFETIME.exec(rest);
      if (lt) {
        pushToken(out, "type", lt[0]);
        i += lt[0].length;
        continue;
      }
    } else if (
      ch === '"' ||
      (ch === "'" && family !== "json") ||
      (ch === "`" && (family === "js" || family === "sql" || family === "shell" || family === "c"))
    ) {
      const stop = scanQuotedString(code, i, ch, ch === "`");
      // JSON 的 `"key":` 標記為 type 以區分欄位鍵與字串值
      if (family === "json" && ch === '"') {
        const afterQuote = code.slice(stop);
        const isKey = /^\s*:/.test(afterQuote);
        pushToken(out, isKey ? "type" : "string", code.slice(i, stop));
      } else {
        pushToken(out, "string", code.slice(i, stop));
      }
      i = stop;
      continue;
    }

    // 3. 數字（前一個字元不可為識別字元）
    if (
      ((ch >= "0" && ch <= "9") || (ch === "-" && family === "json" && /[0-9]/.test(code.charAt(i + 1)))) &&
      (i === 0 || !/[A-Za-z0-9_$]/.test(code.charAt(i - 1)))
    ) {
      const nm = family === "json" ? /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(rest) : RE_NUM.exec(rest);
      if (nm) {
        pushToken(out, "number", nm[0]);
        i += nm[0].length;
        continue;
      }
    }

    // 4. Shell 變數 `$VAR`／`${VAR}`
    if (family === "shell" && ch === "$") {
      const vm = /^\$(?:\{[A-Za-z0-9_]+\}|[A-Za-z_][A-Za-z0-9_]*|[0-9?*@#$-])/.exec(rest);
      if (vm) {
        pushToken(out, "type", vm[0]);
        i += vm[0].length;
        continue;
      }
    }

    // 5. 識別字：關鍵字／型別／函式呼叫
    const idm = RE_IDENT.exec(rest);
    if (idm) {
      const word = idm[0];
      const after = rest.slice(word.length);

      if (family === "json") {
        if (word === "true" || word === "false" || word === "null") {
          pushToken(out, "keyword", word);
        } else {
          pushToken(out, "plain", word);
        }
        i += word.length;
        continue;
      }

      if (family === "sql") {
        const lw = word.toLowerCase();
        if (SQL_KEYWORDS.has(lw)) {
          pushToken(out, "keyword", word);
        } else if (SQL_TYPES.has(lw)) {
          pushToken(out, "type", word);
        } else if (/^\s*\(/.test(after)) {
          pushToken(out, "func", word);
        } else {
          pushToken(out, "plain", word);
        }
        i += word.length;
        continue;
      }

      const kwSet =
        family === "js"
          ? JS_KEYWORDS
          : family === "rust"
            ? RUST_KEYWORDS
            : family === "python"
              ? PY_KEYWORDS
              : family === "shell"
                ? SHELL_KEYWORDS
                : C_KEYWORDS;
      const typeSet =
        family === "js"
          ? JS_TYPES
          : family === "rust"
            ? RUST_TYPES
            : family === "python"
              ? PY_TYPES
              : family === "c"
                ? C_TYPES
                : null;

      if (kwSet.has(word)) {
        pushToken(out, "keyword", word);
      } else if (typeSet?.has(word) || (family !== "shell" && /^[A-Z][A-Za-z0-9_]*$/.test(word) && !/^\s*\(/.test(after))) {
        pushToken(out, "type", word);
      } else if (/^(?:\s*\(|!)/.test(after)) {
        pushToken(out, "func", word);
      } else {
        pushToken(out, "plain", word);
      }
      i += word.length;
      continue;
    }

    pushToken(out, "plain", ch);
    i++;
  }

  return out;
}
