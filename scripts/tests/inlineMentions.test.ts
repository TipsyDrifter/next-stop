/**
 * 旅客筆記與日記・行內 `@路線`／`@日期` 標註純函式與 Markdown AST 單元測試（回饋專卷二第三梯 v1.49 · 3A-5；D-1.47-9）。
 * 跑法：`node --experimental-strip-types --test scripts/tests/inlineMentions.test.ts`
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyMentionPick,
  buildMentionSuggestions,
  formatMentionDateChipLabel,
  formatRouteMentionToken,
  insertAtTriggerAtSelection,
  insertMentionAtSelection,
  isValidIsoDay,
  mentionAtCaret,
  needsMentionQuotes,
  parseDateMentionQuery,
  parseMentions,
  resolveRouteMention,
  type MentionRouteLike,
} from "../../src/domain/inlineMentions.ts";
import {
  extractMarkdownToc,
  inlinePlainText,
  mdPlainText,
  parseInline,
  parseMarkdown,
  type MdInline,
} from "../../src/domain/markdown.ts";
import { excerpt, noteTitle, stripMdLine, toDiaryHit } from "../../src/domain/notes.ts";
import { inlineSegments } from "../../src/domain/tags.ts";
import { replaceSlashWithInlineToken } from "../../src/ui/notes/editor/noteInsertSnippets.ts";

const SAMPLE_ROUTES: readonly MentionRouteLike[] = [
  { id: "r1", name: "私鐵手帳", code: "NS", arrived_on: null },
  { id: "r2", name: "Side Project", code: "SIDE", arrived_on: null },
  { id: "r3", name: "日文 / N2", code: "JP2", arrived_on: null },
  { id: "r4", name: "演算法筆記", code: "ALGO", arrived_on: "2026-08-01" },
];

const parseInl = (line: string): MdInline[] => parseInline(inlineSegments(line));

/* ═══ 一、日期合法性與前置防誤判邊界 ═══ */

test("isValidIsoDay：驗證月份 1–12 與閏年真實天數", () => {
  assert.equal(isValidIsoDay("2026-12-17"), true);
  assert.equal(isValidIsoDay("2024-02-29"), true); // 閏年
  assert.equal(isValidIsoDay("2000-02-29"), true); // 400 倍數閏年
  assert.equal(isValidIsoDay("1900-02-29"), false); // 100 倍數平年
  assert.equal(isValidIsoDay("2025-02-29"), false);
  assert.equal(isValidIsoDay("2026-02-30"), false);
  assert.equal(isValidIsoDay("2026-04-31"), false);
  assert.equal(isValidIsoDay("2026-13-01"), false);
  assert.equal(isValidIsoDay("2026-00-10"), false);
  assert.equal(isValidIsoDay("2026-5-4"), false);
});

test("parseMentions：Email、git@github、行內反引號、圍欄程式碼、網址與 Markdown 連結 href 100% 不誤判", () => {
  const sample = [
    "聯絡 foo@bar.com 或 user.name@gmail.com、git@github.com:shitetsu/next-stop.git",
    "套件 `@tauri-apps/api` 與 `@2026-12-17` 在反引號裡",
    "網址 https://github.com/@user 與 www.example.com/@2026-12-17",
    "連結 [官網](https://example.com/@私鐵手帳) 與 [寄信](mailto:foo@bar.com) 與 [相對](@2026-12-17)",
    "```ts",
    "@私鐵手帳 @2026-12-17 @\"Side Project\"",
    "```",
    "~~~",
    "@日文",
    "~~~",
  ].join("\n");

  assert.deepEqual(parseMentions(sample), []);
});

test("parseMentions：行首、半形／全形空白與全形標點後正常解析 @日期 與 @路線／@\"含空白路線\"", () => {
  const text = "@2026-12-17　今天推進 @私鐵手帳，順便整理（@\"Side Project\"）與「@\"日文 / N2\"」！";
  const hits = parseMentions(text);
  assert.deepEqual(
    hits.map((h) => (h.kind === "dateMention" ? [h.kind, h.day, h.raw] : [h.kind, h.name, h.raw])),
    [
      ["dateMention", "2026-12-17", "@2026-12-17"],
      ["atMention", "私鐵手帳", "@私鐵手帳"],
      ["atMention", "Side Project", '@"Side Project"'],
      ["atMention", "日文 / N2", '@"日文 / N2"'],
    ],
  );
});

test("parseMentions：@YYYY-MM-DD 後方緊接連字號或英數字（如 @2026-12-17-v2）或非法日曆日不誤判為日期", () => {
  assert.deepEqual(parseMentions("@2026-12-17-v2 @2026-12-17T09:00 @2026-02-30 @2025-02-29"), []);
  // 後接全形標點、空白或中文則合法
  const ok = parseMentions("@2026-12-17，以及 @2024-02-29 的紀錄");
  assert.equal(ok.length, 2);
  assert.equal(ok[0].kind === "dateMention" && ok[0].day, "2026-12-17");
  assert.equal(ok[1].kind === "dateMention" && ok[1].day, "2024-02-29");
});

/* ═══ 二、Markdown AST 整合（markdown.ts） ═══ */

test("parseInline：AST 產出 dateMention 與 atMention，且排除程式碼／連結／緊貼星號與半形字尾", () => {
  const nodes = parseInl('進度 @2026-12-17 在 @私鐵手帳 與 @"Side Project" #荷札 `@code` foo@bar.com');
  assert.deepEqual(
    nodes.map((n) => {
      if (n.kind === "dateMention") return `date:${n.day}`;
      if (n.kind === "atMention") return `at:${n.name}`;
      if (n.kind === "tag") return `tag:${n.occ.name}`;
      return `${n.kind}:${n.kind === "text" || n.kind === "code" ? n.text : ""}`;
    }),
    [
      "text:進度 ",
      "date:2026-12-17",
      "text: 在 ",
      "at:私鐵手帳",
      "text: 與 ",
      "at:Side Project",
      "text: ",
      "tag:荷札",
      "text: ",
      "code:`@code`",
      "text: foo@bar.com",
    ],
  );

  // 緊貼在反引號、粗體收尾或半形標點後的 @ 不誤判（與 #荷札 同標準）
  assert.equal(parseInl("`@a`@2026-12-17").some((n) => n.kind === "dateMention"), false);
  assert.equal(parseInl("**粗**@私鐵手帳").some((n) => n.kind === "atMention"), false);
  assert.equal(parseInl("foo**@私鐵手帳**").some((n) => n.kind === "atMention"), false);

  // 獨立粗體包裹的標註仍正常解析
  const bold = parseInl("重點 **@私鐵手帳** 完成");
  assert.equal(bold[1]?.kind, "strong");
  if (bold[1]?.kind === "strong") {
    assert.deepEqual(bold[1].children, [{ kind: "atMention", name: "私鐵手帳", raw: "@私鐵手帳" }]);
  }
});

test("parseMarkdown：段落、標題、清單、引用、表格與摺疊區塊一體支援，且 >@x／・@x 無空白不誤觸", () => {
  const md = [
    "## @2026-12-17 開發紀錄",
    "- [ ] 推進 @私鐵手帳",
    "> 回顧 @\"Side Project\"",
    ">@不該觸發",
    "・@不該觸發",
    "| 日期 | 路線 |",
    "| :--- | :--- |",
    "| @2026-12-15 | @NS |",
  ].join("\n");

  const blocks = parseMarkdown(md, inlineSegments);
  const toc = extractMarkdownToc(blocks);
  assert.equal(toc[0]?.text, "@2026-12-17 開發紀錄");

  const quote = blocks.find((b) => b.type === "quote");
  assert.ok(quote && quote.type === "quote");
  if (quote && quote.type === "quote") {
    assert.equal(quote.lines[0].some((n) => n.kind === "atMention" && n.name === "Side Project"), true);
    assert.equal(quote.lines[1].some((n) => n.kind === "atMention"), false);
  }

  const plain = mdPlainText(blocks);
  assert.ok(plain.includes("@2026-12-17"));
  assert.ok(plain.includes('@"Side Project"'));
  assert.equal(inlinePlainText(parseInl('看 @2026-12-17 與 @"Side Project"')), '看 @2026-12-17 與 @"Side Project"');
});

/* ═══ 三、路線對照與格式化來回一致性 ═══ */

test("formatRouteMentionToken ＆ resolveRouteMention：NFKC 小寫比對名稱與代碼（含車庫路線），未知 @小明 回 null", () => {
  for (const r of SAMPLE_ROUTES) {
    const tok = formatRouteMentionToken(r.name);
    const parsed = parseMentions(tok);
    assert.equal(parsed.length, 1, r.name);
    assert.equal(parsed[0].kind, "atMention");
    if (parsed[0].kind === "atMention") {
      assert.equal(parsed[0].name, r.name);
      assert.equal(resolveRouteMention(parsed[0].name, SAMPLE_ROUTES)?.id, r.id);
    }
  }

  assert.equal(needsMentionQuotes("私鐵手帳"), false);
  assert.equal(needsMentionQuotes("Side Project"), true);
  assert.equal(needsMentionQuotes("日文 / N2"), true);

  // 代碼不分大小寫與全半形（NFKC）皆可對上
  assert.equal(resolveRouteMention("ns", SAMPLE_ROUTES)?.id, "r1");
  assert.equal(resolveRouteMention("ＮＳ", SAMPLE_ROUTES)?.id, "r1");
  // 已入車庫路線照樣可對上
  assert.equal(resolveRouteMention("演算法筆記", SAMPLE_ROUTES)?.id, "r4");
  assert.equal(resolveRouteMention("algo", SAMPLE_ROUTES)?.id, "r4");
  // 未知人名退回 null（閱讀態原樣顯示純文字）
  assert.equal(resolveRouteMention("小明", SAMPLE_ROUTES), null);
});

test("formatMentionDateChipLabel：同年顯示 M月D日、跨年顯示 YYYY/MM/DD", () => {
  assert.equal(formatMentionDateChipLabel("2026-12-15", "2026-12-17"), "12月15日");
  assert.equal(formatMentionDateChipLabel("2026-05-04", "2026-12-17"), "5月4日");
  assert.equal(formatMentionDateChipLabel("2025-12-15", "2026-12-17"), "2025/12/15");
});

/* ═══ 四、游標偵測與智慧日期／路線補完建議 ═══ */

test("mentionAtCaret：精準辨識 @、@關鍵字、@\"含空白、@12/12，並擋下未閉合反引號、圍欄與 Email", () => {
  assert.deepEqual(mentionAtCaret("@", 1), {
    start: 0,
    end: 1,
    query: "",
    rawQuery: "",
    quoted: false,
  });
  assert.deepEqual(mentionAtCaret("今天 @12/12", 9), {
    start: 3,
    end: 9,
    query: "12/12",
    rawQuery: "12/12",
    quoted: false,
  });
  assert.deepEqual(mentionAtCaret('整理 @"Side Pro', 13), {
    start: 3,
    end: 13,
    query: "Side Pro",
    rawQuery: '"Side Pro',
    quoted: true,
  });

  // 負向防誤觸
  assert.equal(mentionAtCaret("foo@bar", 7), null);
  assert.equal(mentionAtCaret("`npm i @tauri", 13), null);
  assert.equal(mentionAtCaret("```\n@私鐵", 7), null);
  assert.equal(mentionAtCaret("https://x.com/@user", 19), null);
});

test("parseDateMentionQuery ＆ buildMentionSuggestions：空查詢與自然日期詞／數字日期解析", () => {
  const today = "2026-12-17";
  const liveRoutes = SAMPLE_ROUTES.filter((r) => !r.arrived_on);

  // 空查詢：預設今天、昨天 ＋ 活躍路線（不含已入車庫的 r4）
  const emptySug = buildMentionSuggestions({ query: "", today, liveRoutes });
  assert.deepEqual(
    emptySug.dateItems.map((d) => [d.alias, d.day, d.insertToken]),
    [
      ["今天", "2026-12-17", "@2026-12-17"],
      ["昨天", "2026-12-16", "@2026-12-16"],
    ],
  );
  assert.deepEqual(
    emptySug.routeItems.map((r) => r.route.id),
    ["r1", "r2", "r3"],
  );

  // 各式自然語意與數字日期輸入皆置頂轉為標準 @YYYY-MM-DD
  const dateCases: Array<[string, string]> = [
    ["今天", "2026-12-17"],
    ["今", "2026-12-17"],
    ["today", "2026-12-17"],
    ["昨天", "2026-12-16"],
    ["昨", "2026-12-16"],
    ["前天", "2026-12-15"],
    ["明天", "2026-12-18"],
    ["12/12", "2026-12-12"],
    ["12-12", "2026-12-12"],
    ["1212", "2026-12-12"],
    ["2026/5/14", "2026-05-14"],
    ["2026-05-14", "2026-05-14"],
  ];
  for (const [q, expectedDay] of dateCases) {
    assert.equal(parseDateMentionQuery(q, today)?.day, expectedDay, q);
    const sug = buildMentionSuggestions({ query: q, today, liveRoutes });
    assert.equal(sug.items[0]?.kind, "date", q);
    if (sug.items[0]?.kind === "date") {
      assert.equal(sug.items[0].insertToken, `@${expectedDay}`, q);
    }
  }

  // 非法數字日期（如 13/40、2026）不出假日期建議
  assert.equal(parseDateMentionQuery("13/40", today), null);
  assert.equal(parseDateMentionQuery("2026", today), null);

  // 路線代碼與名稱搜尋排序
  const routeSug = buildMentionSuggestions({ query: "side", today, liveRoutes });
  assert.equal(routeSug.routeItems[0]?.route.id, "r2");
  assert.equal(routeSug.routeItems[0]?.insertToken, '@"Side Project"');
});

test("applyMentionPick／insertMentionAtSelection／insertAtTriggerAtSelection／replaceSlashWithInlineToken：空白去重與前導邊界補白", () => {
  // 1. 游標補完：自動補單一半形空白；若後方已有空白則不重複補
  const p1 = applyMentionPick("今天 @私", 3, 5, "@私鐵手帳");
  assert.deepEqual(p1, { text: "今天 @私鐵手帳 ", caret: 9 });

  const p2 = applyMentionPick("今天 @私 繼續寫", 3, 5, '@"Side Project"');
  assert.deepEqual(p2, { text: '今天 @"Side Project" 繼續寫', caret: 19 });

  // 2. 顯式工具列插入：緊接中英文字尾時自動補前導空白，確保 @ 前置邊界合法
  const ins1 = insertMentionAtSelection("已完成進度", 5, 5, "@2026-12-17");
  assert.deepEqual(ins1, { text: "已完成進度 @2026-12-17 ", caret: 18 });

  const ins2 = insertMentionAtSelection("（", 1, 1, "@私鐵手帳");
  assert.deepEqual(ins2, { text: "（@私鐵手帳 ", caret: 7 });

  // 3. 手機 `@ 標註` 按鈕插入觸發符
  const trig1 = insertAtTriggerAtSelection("筆記內容", 4, 4);
  assert.deepEqual(trig1, { text: "筆記內容 @", caret: 6, triggerStart: 5 });
  // 已停在 `@` 後方時再按不重複插入第二顆 `@`
  const trig2 = insertAtTriggerAtSelection(trig1.text, trig1.caret, trig1.caret);
  assert.deepEqual(trig2, { text: "筆記內容 @", caret: 6, triggerStart: 5 });

  // 4. 斜線選單 `/date` 替換
  const slashRes = replaceSlashWithInlineToken("/date", 0, 5, "@2026-12-17", true);
  assert.deepEqual(slashRes, { text: "@2026-12-17 ", selStart: 12, selEnd: 12 });
});

/* ═══ 五、粗斜體包覆 @標註 的游標觸發、parseMentions 與 Markdown AST 一致性 ＋ 摘要引號剝除 ═══ */

function collectRenderedMentions(nodes: readonly MdInline[]): string[] {
  const out: string[] = [];
  for (const n of nodes) {
    if (n.kind === "dateMention") out.push(`date:${n.day}`);
    else if (n.kind === "atMention") out.push(`at:${n.name}`);
    else if (n.kind === "strong" || n.kind === "em") out.push(...collectRenderedMentions(n.children));
  }
  return out;
}

test("粗斜體包覆 @標註：支援 **@、*@、***@、_@、__@ 及無空白 CJK／開放括號前導，且與 markdown.ts 渲染 100% 一致", () => {
  // 1. 游標補完觸發（mentionAtCaret）
  assert.deepEqual(mentionAtCaret("**@", 3), {
    start: 2,
    end: 3,
    query: "",
    rawQuery: "",
    quoted: false,
  });
  assert.deepEqual(mentionAtCaret("*@12/15", 7), {
    start: 1,
    end: 7,
    query: "12/15",
    rawQuery: "12/15",
    quoted: false,
  });
  assert.deepEqual(mentionAtCaret("推進**@私鐵", 7), {
    start: 4,
    end: 7,
    query: "私鐵",
    rawQuery: "私鐵",
    quoted: false,
  });
  assert.deepEqual(mentionAtCaret("回看*@2026-12-15", 14), {
    start: 3,
    end: 14,
    query: "2026-12-15",
    rawQuery: "2026-12-15",
    quoted: false,
  });
  assert.deepEqual(mentionAtCaret("推進__@私鐵", 7), {
    start: 4,
    end: 7,
    query: "私鐵",
    rawQuery: "私鐵",
    quoted: false,
  });
  assert.deepEqual(mentionAtCaret("(**@私", 5), {
    start: 3,
    end: 5,
    query: "私",
    rawQuery: "私",
    quoted: false,
  });

  // 已閉合粗斜體後方不再誤彈游標建議，且英數緊貼 *／_（乘法／萬用字元／識別字）或閉合星號後接 @ 嚴格排除
  assert.equal(mentionAtCaret("*@私鐵手帳*", 7), null);
  assert.equal(mentionAtCaret("_@私鐵手帳_", 7), null);
  assert.equal(mentionAtCaret("foo*@bar", 8), null);
  assert.equal(mentionAtCaret("foo**@私鐵", 8), null);
  assert.equal(mentionAtCaret("foo_@bar", 8), null);
  assert.equal(mentionAtCaret("**粗**@私鐵", 8), null);
  assert.equal(mentionAtCaret("`@a`*@私鐵", 8), null);

  // 在已成對 **|** 中間選取補完時，不插入多餘尾空白破壞粗體閉合
  assert.deepEqual(applyMentionPick("推進**@私**進度", 4, 6, "@私鐵手帳"), {
    text: "推進**@私鐵手帳**進度",
    caret: 9,
  });

  // 2. parseMentions 與 markdown.ts parseInline 逐案例 100% 對齊
  const consistentCases: Array<[string, string[]]> = [
    ["**@私鐵手帳**", ["at:私鐵手帳"]],
    ["*@2026-12-15*", ["date:2026-12-15"]],
    ["***@私鐵手帳***", ["at:私鐵手帳"]],
    ["推進**@私鐵手帳**進度", ["at:私鐵手帳"]],
    ['推進**@"Side Project"**進度', ["at:Side Project"]],
    ["回看*@2026-12-15*手札", ["date:2026-12-15"]],
    ["（**@私鐵手帳**）與 (**@2026-12-17**)", ["at:私鐵手帳", "date:2026-12-17"]],
    ["推進_@私鐵手帳_與回看__@2026-12-15__紀錄", ["at:私鐵手帳", "date:2026-12-15"]],
    ["**粗**推進**@私鐵手帳**", ["at:私鐵手帳"]],
    // 負向防誤判案例
    ["foo*@私鐵手帳*", []],
    ["foo**@私鐵手帳**", []],
    ["foo***@私鐵手帳***", []],
    ["2*@2026-12-15*", []],
    ["foo_@私鐵手帳_", []],
    ["**粗**@私鐵手帳", []],
    ["*斜*@2026-12-15", []],
    ["_斜_@私鐵手帳", []],
    ["****@私鐵手帳****", []],
    ["`@a`*@私鐵手帳*", []],
  ];

  for (const [sample, expected] of consistentCases) {
    const fromParse = parseMentions(sample).map((m) =>
      m.kind === "dateMention" ? `date:${m.day}` : `at:${m.name}`,
    );
    const fromAst = collectRenderedMentions(parseInl(sample));
    assert.deepEqual(fromParse, expected, `parseMentions(${sample})`);
    assert.deepEqual(fromAst, expected, `parseInline(${sample})`);
  }
});

test('stripMdLine／noteTitle／excerpt／toDiaryHit：剝除 @"含空白路線" 的雙引號且不留雜訊', () => {
  assert.equal(stripMdLine('今天整理 @"Side Project" 與 @"日文 / N2" 的進度'), "今天整理 @Side Project 與 @日文 / N2 的進度");
  assert.equal(stripMdLine('- [x] 推進**@"Side Project"**里程碑'), "推進@Side Project里程碑");

  const note = {
    id: "n-quote",
    entry_date: "2026-12-17",
    title: null,
    body: '### 檢視 @"Side Project" 路線\n下一步對齊 @"日文 / N2" 單字表與 @2026-12-15 手札',
  };
  assert.equal(noteTitle(note), "檢視 @Side Project 路線");
  assert.equal(excerpt(note, 80), "下一步對齊 @日文 / N2 單字表與 @2026-12-15 手札");

  const hit = toDiaryHit(note, 80);
  assert.deepEqual(hit, {
    id: "n-quote",
    day: "2026-12-17",
    title: "檢視 @Side Project 路線",
    excerpt: "下一步對齊 @日文 / N2 單字表與 @2026-12-15 手札",
  });
  assert.equal(hit.title.includes('"'), false);
  assert.equal(hit.excerpt.includes('"'), false);
});
