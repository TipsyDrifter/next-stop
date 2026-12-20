/**
 * 售票口月曆微視覺充實 ＆ 雙端常駐「一日帳目側板／底部抽屜」單元測試（《回饋專卷二》4A · D-1.47-7）。
 * 跑法：`node --experimental-strip-types --test scripts/tests/ticketCalendarPanel.test.ts`
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(spec: string, ctx: unknown, next: (s: string, c: unknown) => unknown) {
    try {
      return next(spec, ctx);
    } catch {
      return next(spec + ".ts", ctx);
    }
  },
});

const { CURRENCY_TWD_ID, groupByDay, monthOf } = await import("../../src/domain/ticket.ts");
type AccountRow = import("../../src/domain/ticket.ts").AccountRow;
type CurrencyRow = import("../../src/domain/ticket.ts").CurrencyRow;
type EntryRow = import("../../src/domain/ticket.ts").EntryRow;

const {
  buildCalendarDaySummary,
  buildDayNewSeed,
  calendarCellAriaLabel,
  dayStepKey,
  enrichCalendarMonthCells,
  formatCalendarDayHeader,
  selectCalendarDayEntries,
} = await import("../../src/domain/ticketCalendarDay.ts");
const { calendarCells } = await import("../../src/domain/ticketView.ts");
const { BackStack } = await import("../../src/ui/mobile/backStackCore.ts");

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");

const CUR_TWD: CurrencyRow = {
  id: CURRENCY_TWD_ID,
  code: "TWD",
  name: "新台幣",
  decimals: 2,
  rate_to_main: "1",
  is_main: 1,
  position: 0,
  device_id: null,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  synced_at: null,
  deleted_at: null,
};

const CUR_BY_CODE: Record<string, CurrencyRow> = { TWD: CUR_TWD };

function mkAccount(id: string, name: string, archivedAt: string | null = null): AccountRow {
  return {
    id,
    name,
    group_key: "bank",
    currency: "TWD",
    position: 0,
    archived_at: archivedAt,
    statement_day: null,
    payment_due_day: null,
    auto_pay_account_id: null,
    device_id: null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    synced_at: null,
    deleted_at: null,
  };
}

function mkEntry(partial: Partial<EntryRow> & Pick<EntryRow, "id" | "kind" | "occurred_on">): EntryRow {
  const minor = partial.amount_minor ?? 0;
  return {
    id: partial.id,
    kind: partial.kind,
    occurred_on: partial.occurred_on,
    occurred_at: partial.occurred_at ?? `${partial.occurred_on}T04:00:00.000Z`,
    account_id: partial.account_id ?? "acc-cash",
    to_account_id: partial.to_account_id ?? null,
    category_id: partial.category_id ?? null,
    amount_minor: minor,
    currency: partial.currency ?? "TWD",
    main_minor: partial.main_minor ?? minor,
    account_minor: partial.account_minor ?? minor,
    to_amount_minor: partial.to_amount_minor ?? (partial.kind === "transfer" ? minor : null),
    item: partial.item ?? "",
    note: partial.note ?? "",
    fee_minor: partial.fee_minor ?? null,
    fee_main_minor: partial.fee_main_minor ?? partial.fee_minor ?? null,
    installment_group_id: null,
    installment_index: null,
    installment_total: null,
    route_id: partial.route_id ?? null,
    repeat_id: partial.repeat_id ?? null,
    import_id: null,
    import_source: null,
    import_utime: null,
    device_id: null,
    created_at: partial.created_at ?? `${partial.occurred_on}T04:00:00.000Z`,
    updated_at: partial.updated_at ?? `${partial.occurred_on}T04:00:00.000Z`,
    synced_at: null,
    deleted_at: partial.deleted_at ?? null,
  };
}

test("4A-1 月曆格素箋留白與純轉帳／精算日微記號：消除 count===0 空日盲區並標記 onlyNonFlow", () => {
  const entries: EntryRow[] = [
    // 12/10：一般支出 2,000 元（2 筆）
    mkEntry({ id: "e1", kind: "expense", occurred_on: "2026-12-10", amount_minor: 150000 }),
    mkEntry({ id: "e2", kind: "expense", occurred_on: "2026-12-10", amount_minor: 50000 }),
    // 12/11：小額支出 100 元
    mkEntry({ id: "e3", kind: "expense", occurred_on: "2026-12-11", amount_minor: 10000 }),
    // 12/12：純轉帳免手續費（以往 calendarCells 的 count===0 看起來像死白空日）
    mkEntry({
      id: "e4",
      kind: "transfer",
      occurred_on: "2026-12-12",
      account_id: "acc-bank",
      to_account_id: "acc-cash",
      amount_minor: 300000,
    }),
    // 12/13：純餘額精算
    mkEntry({ id: "e5", kind: "adjust", occurred_on: "2026-12-13", amount_minor: -5000 }),
    // 已刪除的墓碑帳目不得計入
    mkEntry({
      id: "e6",
      kind: "transfer",
      occurred_on: "2026-12-14",
      amount_minor: 10000,
      deleted_at: "2026-12-14T09:00:00.000Z",
    }),
  ];

  const baseGrid = calendarCells(entries, "2026-12", 1, "2026-12-15", 1);
  // 驗證舊有 calendarCells 在 12/12 純轉帳日確實 count===0
  const rawTransferCell = baseGrid.flat().find((c) => c.dayKey === "2026-12-12")!;
  assert.equal(rawTransferCell.count, 0);

  const enriched = enrichCalendarMonthCells(baseGrid, entries, "2026-12", 1);

  const d10 = enriched.byDay["2026-12-10"]!;
  assert.equal(d10.totalCount, 2);
  assert.equal(d10.onlyNonFlow, false);

  const d11 = enriched.byDay["2026-12-11"]!;
  assert.equal(d11.totalCount, 1);
  assert.equal(d11.onlyNonFlow, false);

  const d12 = enriched.byDay["2026-12-12"]!;
  assert.equal(d12.totalCount, 1);
  assert.equal(d12.transferCount, 1);
  assert.equal(d12.onlyNonFlow, true);
  assert.match(
    calendarCellAriaLabel(d12, 2, "TWD", { masked: false }),
    /12\/12：1 筆帳務紀錄（轉帳 1 筆）/,
  );

  const d13 = enriched.byDay["2026-12-13"]!;
  assert.equal(d13.totalCount, 1);
  assert.equal(d13.adjustCount, 1);
  assert.equal(d13.onlyNonFlow, true);

  const d14 = enriched.byDay["2026-12-14"]!;
  assert.equal(d14.totalCount, 0);
  assert.equal(d14.onlyNonFlow, false);
});

test("4A-1 極簡月曆格契約與讀屏遮罩守門：退掉『N 筆』／『·N』與底部 2px 橫條，僅純轉帳／精算日渲染淡墨 ⇄", () => {
  const deskCalSrc = readFileSync(path.join(ROOT, "src/ui/ticket/view/TicketCalendar.tsx"), "utf8");
  const mobCalSrc = readFileSync(path.join(ROOT, "src/ui/ticket/mobile/MobileTicketCalendar.tsx"), "utf8");
  const calCss = readFileSync(path.join(ROOT, "src/ui/ticket/ticket-cal-panel.css"), "utf8");

  for (const [name, src] of [
    ["TicketCalendar.tsx", deskCalSrc],
    ["MobileTicketCalendar.tsx", mobCalSrc],
  ] as const) {
    assert.equal(src.includes("ns-tk-cal-cnt"), false, `${name} 不得渲染右上角筆數中文字`);
    assert.equal(src.includes("ns-tk-mcal-cnt"), false, `${name} 不得渲染手機右上角 ·N 筆數`);
    assert.equal(src.includes("ns-tk-cal-bar"), false, `${name} 不得渲染格底 2px 比例橫條`);
    assert.equal(src.includes("ns-tk-cal-xfer"), true, `${name} 須於純轉帳／精算日渲染 ns-tk-cal-xfer ⇄ 微記號`);
    assert.equal(src.includes("⇄"), true, `${name} 須渲染 ⇄ 符號`);
  }
  assert.equal(calCss.includes("ns-tk-cal-bar"), false, "ticket-cal-panel.css 已徹底移除 2px 橫條樣式");
  assert.equal(calCss.includes("ns-tk-cal-xfer"), true, "ticket-cal-panel.css 定義純轉帳／精算日 ⇄ 微記號樣式");

  const entries: EntryRow[] = [
    mkEntry({ id: "e1", kind: "expense", occurred_on: "2026-12-10", amount_minor: 500000 }),
    mkEntry({ id: "e2", kind: "income", occurred_on: "2026-12-10", amount_minor: 120000 }),
  ];
  const baseGrid = calendarCells(entries, "2026-12", 1, "2026-12-15", 1);
  const enriched = enrichCalendarMonthCells(baseGrid, entries, "2026-12", 1);
  const ariaMasked = calendarCellAriaLabel(enriched.byDay["2026-12-10"]!, 2, "TWD", { masked: true });
  assert.equal(ariaMasked.includes("5,000"), false, "開啟遮罩時讀屏文案不得洩漏真實支出金額");
  assert.equal(ariaMasked.includes("1,200"), false, "開啟遮罩時讀屏文案不得洩漏真實收入金額");
  assert.match(ariaMasked, /支出 NT\$ \*\*\*\*、收入 NT\$ \*\*\*\*/);
});

test("[P1-3] enrichCalendarMonthCells 帳戶篩選隔離：entries 暫含他戶帳目時絕不冒出幽靈『1 筆』微記號（轉入方符合篩選時正常計入）", () => {
  const entries: EntryRow[] = [
    // 他戶（acc-cash）在 12/15 的支出與精算：篩選 acc-card 時必須完全排除
    mkEntry({ id: "cash-exp", kind: "expense", occurred_on: "2026-12-15", account_id: "acc-cash", amount_minor: 50000 }),
    mkEntry({ id: "cash-adj", kind: "adjust", occurred_on: "2026-12-16", account_id: "acc-cash", amount_minor: 10000 }),
    // 以 acc-card 為轉入方（繳卡費）在 12/18 的轉帳：篩選 acc-card 時應計入 1 筆
    mkEntry({
      id: "pay-card",
      kind: "transfer",
      occurred_on: "2026-12-18",
      account_id: "acc-bank",
      to_account_id: "acc-card",
      amount_minor: 120000,
    }),
  ];
  const cardOnlyEntries = entries.filter((e) => e.account_id === "acc-card" || e.to_account_id === "acc-card");
  const cardGrid = calendarCells(cardOnlyEntries, "2026-12", 1, "2026-12-20", 1);
  const enriched = enrichCalendarMonthCells(cardGrid, entries, "2026-12", 1, "acc-card");

  assert.equal(enriched.byDay["2026-12-15"]!.totalCount, 0, "他戶支出不得污染被篩選帳戶的月曆筆數");
  assert.equal(enriched.byDay["2026-12-16"]!.totalCount, 0, "他戶精算不得污染被篩選帳戶的月曆筆數");
  assert.equal(enriched.byDay["2026-12-16"]!.onlyNonFlow, false);
  assert.equal(enriched.byDay["2026-12-18"]!.totalCount, 1, "以被篩選帳戶為轉入方的轉帳正常顯示 1 筆");
  assert.equal(enriched.byDay["2026-12-18"]!.transferCount, 1);
});

test("4A-2 自訂帳務月起算日與跨月日期翻頁：monthStartDay=5 時 12/01～12/04 歸屬 2026-11 帳務月", () => {
  const startDay = 5;
  assert.equal(monthOf("2026-12-05", startDay), "2026-12");
  assert.equal(dayStepKey("2026-12-05", -1), "2026-12-04");
  assert.equal(monthOf(dayStepKey("2026-12-05", -1), startDay), "2026-11");

  const entries: EntryRow[] = [
    mkEntry({ id: "nov-tail", kind: "transfer", occurred_on: "2026-12-04", amount_minor: 80000 }),
    mkEntry({ id: "dec-head", kind: "expense", occurred_on: "2026-12-05", amount_minor: 45000 }),
  ];
  const novGrid = calendarCells(
    entries.filter((e) => monthOf(e.occurred_on, startDay) === "2026-11"),
    "2026-11",
    1,
    "2026-12-05",
    startDay,
  );
  const novEnriched = enrichCalendarMonthCells(novGrid, entries, "2026-11", startDay);
  assert.equal(novEnriched.byDay["2026-12-04"]!.inMonth, true);
  assert.equal(novEnriched.byDay["2026-12-04"]!.totalCount, 1);
  // 12/05 在 2026-11 帳務月是補齊格（inMonth===false），不應誤算進 2026-11 的筆數
  assert.equal(novEnriched.byDay["2026-12-05"]!.inMonth, false);
  assert.equal(novEnriched.byDay["2026-12-05"]!.totalCount, 0);
});

test("4A-2 一日帳目小計與明細順序：與 groupByDay 同口徑（含手續費、轉帳／精算標示、帳戶篩選與遮罩保護）", () => {
  const entries: EntryRow[] = [
    mkEntry({
      id: "morning-exp",
      kind: "expense",
      occurred_on: "2026-12-15",
      occurred_at: "2026-12-15T01:30:00.000Z",
      account_id: "acc-cash",
      amount_minor: 12000, // 120
    }),
    mkEntry({
      id: "noon-xfer",
      kind: "transfer",
      occurred_on: "2026-12-15",
      occurred_at: "2026-12-15T04:15:00.000Z",
      account_id: "acc-bank",
      to_account_id: "acc-cash",
      amount_minor: 100000, // 1,000 轉帳本金不入收支，但手續費 15 元計入支出
      fee_minor: 1500,
      fee_main_minor: 1500,
    }),
    mkEntry({
      id: "evening-inc",
      kind: "income",
      occurred_on: "2026-12-15",
      occurred_at: "2026-12-15T11:00:00.000Z",
      account_id: "acc-bank",
      amount_minor: 200000, // 2,000
    }),
    mkEntry({
      id: "other-day",
      kind: "expense",
      occurred_on: "2026-12-16",
      amount_minor: 99900,
    }),
  ];

  // 明細順序與帳簿 groupByDay（新到舊 newestFirst）完全一致
  const dayList = selectCalendarDayEntries(entries, "2026-12-15", null);
  assert.deepEqual(
    dayList.map((e) => e.id),
    ["evening-inc", "noon-xfer", "morning-exp"],
  );
  const grouped = groupByDay(dayList, null);
  assert.equal(grouped.length, 1);

  const sum = buildCalendarDaySummary(entries, "2026-12-15", {
    filterAccountId: null,
    curByCode: CUR_BY_CODE,
    masked: false,
  });
  assert.equal(sum.expense, grouped[0]!.expense); // 120 + 15 = 135 元 = 13500
  assert.equal(sum.income, grouped[0]!.income); // 2,000 元 = 200000
  assert.equal(sum.net, 200000 - 13500);
  assert.equal(sum.totalCount, 3);
  assert.equal(sum.transferCount, 1);
  assert.equal(sum.expenseText, "135");
  assert.equal(sum.incomeText, "＋2,000");
  assert.equal(sum.netText, "＋1,865");
  assert.equal(sum.nonFlowNote, "含轉帳 1 筆");

  // 隱私遮罩開啟時：支出、收入、淨額全數遮罩為 NT$ ****，不洩漏「＋」或正負差額
  const maskedSum = buildCalendarDaySummary(entries, "2026-12-15", {
    filterAccountId: null,
    curByCode: CUR_BY_CODE,
    masked: true,
  });
  assert.equal(maskedSum.expenseText, "NT$ ****");
  assert.equal(maskedSum.incomeText, "NT$ ****");
  assert.equal(maskedSum.netText, "NT$ ****");

  // 篩選單一帳戶 acc-cash 時：涵蓋以 acc-cash 為轉入方的轉帳與該帳戶支出
  const cashSum = buildCalendarDaySummary(entries, "2026-12-15", {
    filterAccountId: "acc-cash",
    curByCode: CUR_BY_CODE,
    masked: false,
  });
  assert.deepEqual(
    cashSum.entries.map((e) => e.id),
    ["noon-xfer", "morning-exp"],
  );
});

test("4A-2 抬頭文案與「＋ 補記這一天」預填種子（自動帶入有效篩選帳戶、略過封存帳戶）", () => {
  const hdrSameYear = formatCalendarDayHeader("2026-12-15", 2026);
  assert.equal(hdrSameYear.title, "12月15日（二）");
  assert.equal(hdrSameYear.backLabel, "回 12/15 帳目");

  const hdrCrossYear = formatCalendarDayHeader("2025-12-31", 2026);
  assert.equal(hdrCrossYear.title, "2025年12月31日（三）");
  assert.equal(hdrCrossYear.backLabel, "回 12/31 帳目");

  const accById: Record<string, AccountRow> = {
    "acc-live": mkAccount("acc-live", "生活卡", null),
    "acc-arch": mkAccount("acc-arch", "舊存摺", "2026-06-01T00:00:00.000Z"),
  };
  assert.deepEqual(buildDayNewSeed("2026-12-15", null, accById), { dayKey: "2026-12-15" });
  assert.deepEqual(buildDayNewSeed("2026-12-15", "acc-live", accById), {
    dayKey: "2026-12-15",
    accountId: "acc-live",
  });
  assert.deepEqual(buildDayNewSeed("2026-12-15", "acc-arch", accById), { dayKey: "2026-12-15" });
});

test("4A-2 手機返回堆疊順序：從一日帳目抽屜（sheet）打開單筆表單（full）後，首次返回先退回抽屜、第二次才收起抽屜", () => {
  const stack = new BackStack();
  const events: string[] = [];

  // MobileTicketCalendarDaySheet 與 MSheet 以同 id "ticket.cal.day" (kind="sheet") 合併登記
  const relSheetHook = stack.push("ticket.cal.day", "sheet", () => events.push("close-day-sheet"));
  const relMSheet = stack.push("ticket.cal.day", "sheet", () => events.push("close-day-sheet"));
  assert.equal(stack.size, 1);

  // 點擊某筆帳目或「＋ 補記這一天」彈出 MobileEntryForm (MFullPage backId="ticket.form", kind="full")
  let relForm: (() => void) | null = null;
  relForm = stack.push("ticket.form", "full", () => {
    events.push("close-entry-form");
    relForm?.();
  });

  assert.equal(stack.top()?.id, "ticket.form");

  // 第一次按系統返回鍵：退掉單筆表單，回到一日帳目抽屜
  const popped1 = stack.popTop();
  assert.equal(popped1, "ticket.form");
  assert.deepEqual(events, ["close-entry-form"]);
  assert.equal(stack.top()?.id, "ticket.cal.day");

  // 第二次按系統返回鍵：收起一日帳目抽屜
  const popped2 = stack.popTop();
  assert.equal(popped2, "ticket.cal.day");
  assert.deepEqual(events, ["close-entry-form", "close-day-sheet"]);

  relMSheet();
  relSheetHook();
  assert.equal(stack.size, 0);
});

test("4A 視覺 Token 與 Store 紀律靜態守門：ticket-cal-panel.css 零裸色碼／零 --seal／零紙面 --color-gold，且 UI 零直呼 ticketRepo", () => {
  const cssPath = path.join(ROOT, "src/ui/ticket/ticket-cal-panel.css");
  const rawCss = readFileSync(cssPath, "utf8");
  const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, "");

  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false, "ticket-cal-panel.css 不可含裸 #hex 色碼");
  assert.equal(/\brgba?\s*\(/i.test(css), false, "ticket-cal-panel.css 不可含裸 rgb()/rgba()");
  assert.equal(/\bhsla?\s*\(/i.test(css), false, "ticket-cal-panel.css 不可含裸 hsl()/hsla()");
  assert.equal(/--(?:color-)?seal\b/.test(css), false, "ticket-cal-panel.css 不可使用 --seal 朱紅");
  assert.equal(/--color-gold(?!-ink)\b/.test(css), false, "ticket-cal-panel.css 不可在紙面使用 --color-gold");
  assert.equal(css.includes("prefers-reduced-motion: reduce"), true, "必須支援 prefers-reduced-motion");

  for (const m of css.matchAll(/border(?:-(?:top|bottom)-(?:left|right))?-radius\s*:\s*([^;]+);/g)) {
    const val = m[1].trim();
    const ok =
      val === "0" ||
      val === "50%" ||
      val === "var(--radius-ctl)" ||
      val === "var(--radius-card)" ||
      val === "var(--radius-sheet)";
    assert.equal(ok, true, `不允許的圓角值：${val}`);
  }

  for (const relFile of [
    "src/ui/ticket/view/TicketCalendar.tsx",
    "src/ui/ticket/view/TicketCalendarDayPanel.tsx",
    "src/ui/ticket/mobile/MobileTicketCalendar.tsx",
    "src/ui/ticket/mobile/MobileTicketCalendarDaySheet.tsx",
  ]) {
    const code = readFileSync(path.join(ROOT, relFile), "utf8");
    assert.equal(/\bticketRepo\b/.test(code), false, `${relFile} 不可直接存取 ticketRepo`);
  }

  // [P2-1] 手機翻日鈕 44x44px 觸控目標 ＆ 桌機側板頭尾黏著列採用 --color-paper-high 混色與 --float-blur
  assert.match(
    css,
    /\[data-shell="mobile"\]\s*\.ns-tk-mcd-stepbtn\s*\{[^}]*width:\s*44px;[^}]*height:\s*44px;/,
    "手機 .ns-tk-mcd-stepbtn 須符合 44x44px 觸控目標",
  );
  assert.match(
    css,
    /\.ns-tk-panel\s+\.ns-tk-cdp-backbar\s*\{[^}]*--color-paper-high[^}]*backdrop-filter:\s*var\(--float-blur\)/,
    "桌機 .ns-tk-cdp-backbar 須與 .panel-sheet 的 --color-paper-high 融合無深色塊色差",
  );
  assert.match(
    css,
    /\.ns-tk-cdp-foot\s*\{[^}]*--color-paper-high[^}]*backdrop-filter:\s*var\(--float-blur\)/,
    "桌機 .ns-tk-cdp-foot 須與 .panel-sheet 的 --color-paper-high 融合無深色塊色差",
  );
});
