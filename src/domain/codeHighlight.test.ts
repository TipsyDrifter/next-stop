import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { normalizeCodeLang, tokenizeCode } from "./codeHighlight.ts";

describe("domain/codeHighlight 零依賴程式碼語法分詞器", () => {
  test("normalizeCodeLang 辨識常見語言別名，未知語言回 null", () => {
    assert.equal(normalizeCodeLang("ts"), "js");
    assert.equal(normalizeCodeLang("tsx title=App.tsx"), "js");
    assert.equal(normalizeCodeLang("rs"), "rust");
    assert.equal(normalizeCodeLang("py"), "python");
    assert.equal(normalizeCodeLang("sqlite"), "sql");
    assert.equal(normalizeCodeLang("bash"), "shell");
    assert.equal(normalizeCodeLang("cpp"), "c");
    assert.equal(normalizeCodeLang("unknown_lang"), null);
    assert.equal(normalizeCodeLang(null), null);
  });

  test("所有支援語言皆嚴守 100% 字元無損還原，且精準標記語意 Token", () => {
    const samples: [string | null, string][] = [
      [
        "ts",
        `// 計算總和\nexport async function sum(xs: readonly number[]): Promise<number> {\n  const msg = "total";\n  return xs.reduce((a, b) => a + b, 0);\n}`,
      ],
      [
        "rust",
        `pub fn first<'a>(items: &'a [String]) -> Option<&'a str> {\n    let ch = 'x'; // lifetime 'a 不誤判為未閉合字串\n    items.first().map(|s| s.as_str())\n}`,
      ],
      [
        "python",
        `def greet(name: Optional[str] = None) -> str:\n    """Docstring"""\n    # comment\n    return f"Hi" if name else "Guest"`,
      ],
      [
        "sql",
        `-- 建立子頁面索引\nCREATE INDEX IF NOT EXISTS idx_notes_parent ON notes(parent_id, sort_key) WHERE deleted_at IS NULL;`,
      ],
      [
        "json",
        `{\n  "name": "next-stop",\n  "version": 42,\n  "enabled": true,\n  "extra": null\n}`,
      ],
      [
        "bash",
        `#!/usr/bin/env bash\nexport MODE="prod"\nif [ -n "$MODE" ]; then\n  echo "ok"\nfi`,
      ],
      [
        "html",
        `<!-- 摺疊卡 -->\n<details open class="ns-md-details">\n  <summary>展開</summary>\n</details>`,
      ],
      [
        "css",
        `.ns-md-table { border-radius: var(--radius-card); padding: 8px 12px; /* 語意 token */ }`,
      ],
      [
        "cpp",
        `#include <vector>\nint main() {\n  std::vector<uint32_t> xs = {1, 2, 3};\n  return 0;\n}`,
      ],
      [null, `純文字區塊 #不切分`],
    ];

    for (const [lang, src] of samples) {
      const tokens = tokenizeCode(src, lang);
      assert.equal(
        tokens.map((t) => t.text).join(""),
        src,
        `語言 ${String(lang)} 分詞後必須 100% 無損還原原始字串`,
      );
      if (lang !== null) {
        assert.ok(
          tokens.some((t) => t.kind !== "plain"),
          `語言 ${lang} 應標記至少一種語法高亮 Token`,
        );
      }
    }

    // 確認 Rust lifetime `'a` 標為 type，而 `'x'` 標為 string
    const rustTokens = tokenizeCode(`fn f<'a>(c: char) { let x = 'k'; }`, "rust");
    assert.ok(rustTokens.some((t) => t.kind === "type" && t.text === "'a"));
    assert.ok(rustTokens.some((t) => t.kind === "string" && t.text === "'k'"));
  });
});
