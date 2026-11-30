import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { applyNoteSnippet, replaceSlashWithSnippet } from "./noteInsertSnippets.ts";

describe("ui/notes/editor/noteInsertSnippets 結構插入與游標計算", () => {
  test("待辦核取、標題與引用：精準插入或替換當前行前綴", () => {
    const t1 = applyNoteSnippet("", 0, 0, "task");
    assert.equal(t1.text, "- [ ] ");
    assert.equal(t1.selStart, 6);

    const h2 = applyNoteSnippet("# 舊大標", 4, 4, "h2");
    assert.equal(h2.text, "## 舊大標");

    const q = applyNoteSnippet("第一行\n第二行", 0, 7, "quote");
    assert.equal(q.text, "> 第一行\n> 第二行");
  });

  test("表格、可摺疊段落、程式碼區塊與分隔線：自動補齊換行並選取關鍵填空位", () => {
    const tbl = replaceSlashWithSnippet("前言\n/table", 3, 9, "table");
    assert.ok(tbl.text.startsWith("前言\n| 欄位一 | 欄位二 | 欄位三 |\n| :--- | :--- | :--- |"));
    assert.equal(tbl.text.slice(tbl.selStart, tbl.selEnd), "欄位一");

    const det = applyNoteSnippet("補充說明內容", 0, 6, "details");
    assert.ok(det.text.includes("<summary>展開詳情</summary>\n\n補充說明內容\n</details>"));
    assert.equal(det.text.slice(det.selStart, det.selEnd), "展開詳情");

    const code = applyNoteSnippet("", 0, 0, "code");
    assert.equal(code.text, "```\n\n```");
    assert.equal(code.selStart, 4);

    const hr = applyNoteSnippet("上段", 2, 2, "hr");
    assert.equal(hr.text, "上段\n---\n");
  });
});
