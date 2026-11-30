import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  extractMarkdownToc,
  extractNoteAttachmentIds,
  inlinePlainText,
  parseMarkdown,
  removeAttachmentFromMarkdown,
  toggleMarkdownTaskAtLine,
  updateAttachmentAltInMarkdown,
} from "./markdown.ts";
import { inlineSegments } from "./tags.ts";

const parse = (body: string) => parseMarkdown(body, inlineSegments);

describe("domain/markdown v1.42 結構化知識庫與內嵌相片 AST", () => {
  test("GFM 表格：對齊列、跳脫管線 \\| 與行內反引號內 | 保護", () => {
    const md = [
      "| 項目 | 語法範例 | 金額 | 備註 |",
      "| :--- | :---: | ---: | --- |",
      "| 聯集型別 | `string | number` | 1,200 | 含跳脫 \\| 符號 |",
      "| **重點** | #讀書/日文 | 80 | |",
    ].join("\n");

    const blocks = parse(md);
    assert.equal(blocks.length, 1);
    const tbl = blocks[0];
    assert.equal(tbl.type, "table");
    if (tbl.type !== "table") return;

    assert.deepEqual(tbl.aligns, ["left", "center", "right", null]);
    assert.deepEqual(tbl.headers.map(inlinePlainText), ["項目", "語法範例", "金額", "備註"]);
    assert.equal(tbl.rows.length, 2);
    assert.deepEqual(tbl.rows[0].map(inlinePlainText), [
      "聯集型別",
      "string | number",
      "1,200",
      "含跳脫 | 符號",
    ]);
    assert.equal(tbl.rows[1][1].some((n) => n.kind === "tag"), true);
  });

  test("可摺疊段落 <details>／<details open>：支援巢狀計數與內部遞迴解析", () => {
    const md = [
      "<details open>",
      "<summary>第一章推導 **重點**</summary>",
      "",
      "- [ ] 驗證邊界條件",
      "",
      "<details>",
      "<summary>內層補充</summary>",
      "內層文字",
      "</details>",
      "</details>",
    ].join("\n");

    const blocks = parse(md);
    assert.equal(blocks.length, 1);
    const det = blocks[0];
    assert.equal(det.type, "details");
    if (det.type !== "details") return;

    assert.equal(det.open, true);
    assert.equal(inlinePlainText(det.summary), "第一章推導 重點");
    assert.equal(det.children.length, 2);
    assert.equal(det.children[0].type, "list");
    assert.equal(det.children[1].type, "details");

    // 內層核取方塊的 lineIndex 精準對應外層原始第 3 行（0-based）
    if (det.children[0].type === "list") {
      const item = det.children[0].items[0];
      assert.equal(item.checked, false);
      assert.equal(item.lineIndex, 3);
      const toggled = toggleMarkdownTaskAtLine(md, item.lineIndex);
      assert.ok(toggled);
      assert.equal(toggled.checked, true);
      assert.equal(toggled.body.split("\n")[3], "- [x] 驗證邊界條件");
    }
  });

  test("核取方塊 - [ ] ⇄ - [x]：保留精準 lineIndex，不怕同名項目或程式碼圍欄干擾", () => {
    const md = [
      "```md",
      "- [ ] 圍欄裡的範例不可勾選",
      "```",
      "- [ ] 重複名稱",
      "- 一般條列",
      "  - [X] 重複名稱",
    ].join("\n");

    const blocks = parse(md);
    assert.equal(blocks[0].type, "code");
    assert.equal(blocks[1].type, "list");
    if (blocks[1].type !== "list") return;

    const first = blocks[1].items[0];
    const second = blocks[1].items[1];
    assert.equal(first.checked, false);
    assert.equal(first.lineIndex, 3);
    assert.equal(second.checked, null);

    const nestedList = second.children[0];
    assert.equal(nestedList.type, "list");
    if (nestedList.type !== "list") return;
    assert.equal(nestedList.items[0].checked, true);
    assert.equal(nestedList.items[0].lineIndex, 5);

    // 圍欄內行號拒絕切換
    assert.equal(toggleMarkdownTaskAtLine(md, 1), null);
    // 一般條列行號拒絕切換
    assert.equal(toggleMarkdownTaskAtLine(md, 4), null);

    // 切換第 5 行（子項）只改第 5 行，第 3 行同名項目不受影響
    const step1 = toggleMarkdownTaskAtLine(md, 5);
    assert.ok(step1);
    assert.equal(step1.checked, false);
    assert.equal(step1.body.split("\n")[3], "- [ ] 重複名稱");
    assert.equal(step1.body.split("\n")[5], "  - [ ] 重複名稱");
  });

  test("內嵌相片 ![alt](ns-att://<id>)：嚴格白名單、拒絕外部圖片網址、支援擷取／改圖說／刪除", () => {
    const md = [
      "課堂板書：",
      "![黑板推導](ns-att://att_01-abc)",
      "行內混排 ![無框小圖](ns-att://att_02) 與外部 ![外圖](https://evil.example/a.png)",
      "`![程式碼範例](ns-att://ignored_inline)`",
      "```",
      "![圍欄範例](ns-att://ignored_fence)",
      "```",
    ].join("\n");

    assert.deepEqual(extractNoteAttachmentIds(md), ["att_01-abc", "att_02"]);

    const blocks = parse(md);
    assert.equal(blocks[0].type, "paragraph");
    if (blocks[0].type === "paragraph") {
      const line1 = blocks[0].lines[1];
      assert.equal(line1[0].kind, "attachment");
      if (line1[0].kind === "attachment") {
        assert.equal(line1[0].type, "attachment");
        assert.equal(line1[0].attId, "att_01-abc");
        assert.equal(line1[0].alt, "黑板推導");
      }
      // 外部 https:// 圖片絕不轉為 attachment，亦不誤吃 `!`
      const line2 = blocks[0].lines[2];
      assert.equal(line2.filter((n) => n.kind === "attachment").length, 1);
      assert.equal(line2.some((n) => n.kind === "link"), false);
    }

    const renamed = updateAttachmentAltInMarkdown(md, "att_01-abc", "線性代數 [Ch.3] 板書");
    assert.ok(renamed.includes("![線性代數 （Ch.3） 板書](ns-att://att_01-abc)"));
    // 程式碼圍欄內的字串不變
    assert.ok(renamed.includes("![圍欄範例](ns-att://ignored_fence)"));

    const removed = removeAttachmentFromMarkdown(renamed, "att_01-abc");
    assert.equal(removed.includes("att_01-abc"), false);
    assert.deepEqual(extractNoteAttachmentIds(removed), ["att_02"]);
  });

  test("標題大綱 TOC：穩定 anchorId 與 extractMarkdownToc", () => {
    const md = "# 總覽\n段落\n## 架構設計\n<details>\n<summary>附錄</summary>\n### 細節補充\n</details>";
    const blocks = parse(md);
    const toc = extractMarkdownToc(blocks);
    assert.deepEqual(toc, [
      { anchorId: "md-h-0", level: 1, text: "總覽" },
      { anchorId: "md-h-1", level: 2, text: "架構設計" },
      { anchorId: "md-h-2", level: 3, text: "細節補充" },
    ]);
  });
});
