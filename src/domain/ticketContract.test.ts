import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  CURRENCY_TWD_ID,
  STARTER_CATEGORIES,
  STARTER_CURRENCY,
  UNCAT_EXPENSE_ID,
  UNCAT_INCOME_ID,
  adjustRow,
  balancesOf,
  entryExpenseMain,
  type AccountRow,
  type CategoryRow,
  type CurrencyRow,
  type EntryCtx,
} from "./ticket.ts";
import {
  addMonthsClamp,
  applyContractPatch,
  buildContractRow,
  contractOrder,
  diffDaysYmd,
  estimateDepositSettlement,
  estimateInsuranceSettlement,
  estimateLoanSettlement,
  normalizeRateText,
  parseRatePercent,
  planContractSettle,
} from "./ticketContract.ts";

const NOW = "2026-12-01T08:00:00.000Z";

function makeCtx(): {
  ctx: EntryCtx;
  bankAcc: AccountRow;
  depAcc: AccountRow;
  insAcc: AccountRow;
  loanAcc: AccountRow;
  expCat: CategoryRow;
  incCat: CategoryRow;
} {
  const twd: CurrencyRow = {
    ...STARTER_CURRENCY,
    id: CURRENCY_TWD_ID,
    device_id: null,
    created_at: NOW,
    updated_at: NOW,
    synced_at: null,
    deleted_at: null,
  };
  const makeAcc = (id: string, name: string, group_key: string): AccountRow => ({
    id,
    name,
    group_key,
    currency: "TWD",
    position: 0,
    archived_at: null,
    statement_day: null,
    payment_due_day: null,
    auto_pay_account_id: null,
    device_id: null,
    created_at: NOW,
    updated_at: NOW,
    synced_at: null,
    deleted_at: null,
  });
  const bankAcc = makeAcc("acc-bank", "薪轉活存", "bank");
  const depAcc = makeAcc("acc-dep", "一年期定存戶", "deposit");
  const insAcc = makeAcc("acc-ins", "儲蓄險保單戶", "insurance");
  const loanAcc = makeAcc("acc-loan", "信貸負債戶", "loan");

  const incCat: CategoryRow = {
    id: "cat-inc-interest",
    kind: "income",
    name: "利息收入",
    parent_id: null,
    position: 0,
    archived_at: null,
    device_id: null,
    created_at: NOW,
    updated_at: NOW,
    synced_at: null,
    deleted_at: null,
  };
  const expCat: CategoryRow = {
    id: "cat-exp-fin",
    kind: "expense",
    name: "保險與利息",
    parent_id: null,
    position: 0,
    archived_at: null,
    device_id: null,
    created_at: NOW,
    updated_at: NOW,
    synced_at: null,
    deleted_at: null,
  };
  const uncatInc: CategoryRow = {
    ...STARTER_CATEGORIES[0],
    archived_at: null,
    device_id: null,
    created_at: NOW,
    updated_at: NOW,
    synced_at: null,
    deleted_at: null,
  };
  const uncatExp: CategoryRow = {
    ...STARTER_CATEGORIES[1],
    archived_at: null,
    device_id: null,
    created_at: NOW,
    updated_at: NOW,
    synced_at: null,
    deleted_at: null,
  };

  return {
    bankAcc,
    depAcc,
    insAcc,
    loanAcc,
    expCat,
    incCat,
    ctx: {
      accById: {
        [bankAcc.id]: bankAcc,
        [depAcc.id]: depAcc,
        [insAcc.id]: insAcc,
        [loanAcc.id]: loanAcc,
      },
      catById: {
        [UNCAT_INCOME_ID]: uncatInc,
        [UNCAT_EXPENSE_ID]: uncatExp,
        [incCat.id]: incCat,
        [expCat.id]: expCat,
      },
      curByCode: { TWD: twd },
    },
  };
}

function idSeq() {
  let i = 0;
  return () => `ent-${++i}`;
}

describe("ticketContract — 利率解析與月曆推進", () => {
  test("parseRatePercent 與 normalizeRateText 支援百分比與合理範圍驗證", () => {
    assert.equal(parseRatePercent(""), 0);
    assert.equal(parseRatePercent("1.725"), 1.725);
    assert.equal(parseRatePercent(" 2.185% "), 2.185);
    assert.equal(parseRatePercent("2.5％"), 2.5);
    assert.equal(parseRatePercent("-3"), 0);
    assert.equal(parseRatePercent("120"), 100);

    assert.equal(normalizeRateText("  "), "");
    assert.equal(normalizeRateText("1.725"), "1.725");
    assert.equal(normalizeRateText("02.1850%"), "2.185");
    assert.equal(normalizeRateText("2.00％"), "2");
    assert.throws(() => normalizeRateText("-0.5"), RangeError);
    assert.throws(() => normalizeRateText("100.5"), RangeError);
    assert.throws(() => normalizeRateText("abc"), RangeError);
  });

  test("addMonthsClamp 正確處理平閏年 2 月底與固定扣款日 anchorDay", () => {
    assert.equal(addMonthsClamp("2026-01-31", 1), "2026-02-28");
    assert.equal(addMonthsClamp("2024-01-31", 1), "2024-02-29");
    // 若合約每月 31 號扣款，2 月夾到 28 號後，3 月應自動恢復 31 號！
    assert.equal(addMonthsClamp("2026-02-28", 1, 31), "2026-03-31");
    assert.equal(addMonthsClamp("2026-03-31", 1, 31), "2026-04-30");
    assert.equal(diffDaysYmd("2025-12-01", "2026-12-01"), 365);
    assert.equal(diffDaysYmd("2024-01-01", "2025-01-01"), 366);
  });
});

describe("ticketContract — 定期存款（deposit）試算與三種續存結算", () => {
  test("return（到期轉回活存）：同時產生本金 transfer + 利息 income，並支援微調實領稅後利息", () => {
    const { ctx, bankAcc, depAcc, incCat } = makeCtx();
    const row = buildContractRow(
      {
        kind: "deposit",
        name: "台銀一年期定存",
        currency: "TWD",
        contractAccountId: depAcc.id,
        linkedAccountId: bankAcc.id,
        categoryId: incCat.id,
        principalMinor: 10_000_000, // NT$100,000.00
        rateText: "1.725%",
        cycleMonths: 12,
        renewalMode: "return",
        startOn: "2025-12-01",
        maturityOn: "2026-12-01",
      },
      { id: "con-dep-1", position: 0, nowIso: NOW },
    );

    const est = estimateDepositSettlement(row, "2026-12-01");
    assert.equal(est.interestMinor, 172_500); // NT$1,725.00
    assert.equal(est.nextStatus, "settled");
    assert.equal(est.nextOn, null);

    // 使用者微調扣稅後實領利息為 NT$1,700.00（170_000 minor）
    const res = planContractSettle(
      row,
      {
        contractId: row.id,
        occurredOn: "2026-12-01",
        interestMinor: 170_000,
      },
      ctx,
      { nextId: idSeq(), nowIso: NOW },
    );

    assert.equal(res.entries.length, 2);
    assert.equal(res.entries[0].kind, "transfer");
    assert.equal(res.entries[0].account_id, depAcc.id);
    assert.equal(res.entries[0].to_account_id, bankAcc.id);
    assert.equal(res.entries[0].amount_minor, 10_000_000);

    assert.equal(res.entries[1].kind, "income");
    assert.equal(res.entries[1].account_id, bankAcc.id);
    assert.equal(res.entries[1].category_id, incCat.id);
    assert.equal(res.entries[1].amount_minor, 170_000);

    assert.equal(res.updatedContract.status, "settled");
    assert.equal(res.updatedContract.next_on, null);
    assert.equal(res.updatedContract.last_settled_on, "2026-12-01");
  });

  test("自訂非整月天數定存（100 天）走 days / 365 公式", () => {
    const row = buildContractRow(
      {
        kind: "deposit",
        name: "百日優利定存",
        currency: "TWD",
        principalMinor: 36_500_000, // NT$365,000.00
        rateText: "2.0",
        cycleMonths: 3,
        startOn: "2026-01-01",
        maturityOn: "2026-04-11", // 100 天
      },
      { id: "con-dep-100d", position: 0, nowIso: NOW },
    );
    const est = estimateDepositSettlement(row, "2026-04-11");
    assert.equal(est.usedFullMonthFormula, false);
    assert.equal(est.daysElapsed, 100);
    assert.equal(est.interestMinor, 200_000); // 365,000 * 2% * 100/365 = NT$2,000.00
  });

  test("rollover_all（本利續存）與 rollover_principal（本金續存領息）推進下一期", () => {
    const { ctx, bankAcc, depAcc, incCat } = makeCtx();
    const row = buildContractRow(
      {
        kind: "deposit",
        name: "本利續存定存",
        currency: "TWD",
        contractAccountId: depAcc.id,
        linkedAccountId: bankAcc.id,
        categoryId: incCat.id,
        principalMinor: 10_000_000,
        rateText: "2",
        cycleMonths: 6,
        renewalMode: "rollover_all",
        startOn: "2026-06-01",
        maturityOn: "2026-12-01",
      },
      { id: "con-dep-roll", position: 0, nowIso: NOW },
    );

    const rAll = planContractSettle(
      row,
      { contractId: row.id, occurredOn: "2026-12-01" },
      ctx,
      { nextId: idSeq(), nowIso: NOW },
    );
    // 半年 2% -> 100,000 * 0.02 * 0.5 = 1,000 (100_000 minor) 滾入定存戶
    assert.equal(rAll.entries.length, 1);
    assert.equal(rAll.entries[0].kind, "income");
    assert.equal(rAll.entries[0].account_id, depAcc.id);
    assert.equal(rAll.entries[0].amount_minor, 100_000);
    assert.equal(rAll.updatedContract.principal_minor, 10_100_000);
    assert.equal(rAll.updatedContract.start_on, "2026-12-01");
    assert.equal(rAll.updatedContract.maturity_on, "2027-06-01");
    assert.equal(rAll.updatedContract.next_on, "2027-06-01");
    assert.equal(rAll.updatedContract.status, "active");

    // 改選 rollover_principal：本金不變，利息進活存戶，並自訂下一期新到期日（單一交易原子寫入）
    const rPrin = planContractSettle(
      row,
      {
        contractId: row.id,
        occurredOn: "2026-12-01",
        renewalMode: "rollover_principal",
        nextMaturityOn: "2027-06-03",
      },
      ctx,
      { nextId: idSeq(), nowIso: NOW },
    );
    assert.equal(rPrin.entries.length, 1);
    assert.equal(rPrin.entries[0].account_id, bankAcc.id);
    assert.equal(rPrin.updatedContract.principal_minor, 10_000_000);
    assert.equal(rPrin.updatedContract.maturity_on, "2027-06-03");
    assert.equal(rPrin.updatedContract.next_on, "2027-06-03");
  });
});

describe("ticketContract — 保險合約（insurance）週期與滿期結清", () => {
  test("一般保障險列 expense，儲蓄險列 transfer，繳滿最後一期自動轉 settled", () => {
    const { ctx, bankAcc, insAcc, expCat } = makeCtx();
    const row = buildContractRow(
      {
        kind: "insurance",
        name: "醫療實支實付年繳",
        currency: "TWD",
        linkedAccountId: bankAcc.id,
        categoryId: expCat.id,
        paymentMinor: 2_400_000, // NT$24,000
        cycleMonths: 12,
        startOn: "2025-12-15",
        nextOn: "2026-12-15",
        paymentDay: 15,
        totalPeriods: 2,
        paidPeriods: 0,
      },
      { id: "con-ins-1", position: 0, nowIso: NOW },
    );

    const est = estimateInsuranceSettlement(row, "2026-12-15");
    assert.equal(est.settleMode, "expense");
    assert.equal(est.paymentMinor, 2_400_000);
    assert.equal(est.nextOn, "2027-12-15");

    // 第 1 期
    const p1 = planContractSettle(
      row,
      { contractId: row.id, occurredOn: "2026-12-15" },
      ctx,
      { nextId: idSeq(), nowIso: NOW },
    );
    assert.equal(p1.entries.length, 1);
    assert.equal(p1.entries[0].kind, "expense");
    assert.equal(p1.entries[0].amount_minor, 2_400_000);
    assert.equal(p1.updatedContract.paid_periods, 1);
    assert.equal(p1.updatedContract.next_on, "2027-12-15");
    assert.equal(p1.updatedContract.status, "active");

    // 第 2 期（滿期！）且切換為儲蓄險 transfer 入保單戶
    const p2 = planContractSettle(
      p1.updatedContract,
      {
        contractId: row.id,
        occurredOn: "2027-12-15",
        contractAccountId: insAcc.id,
        settleMode: "transfer",
      },
      ctx,
      { nextId: idSeq(), nowIso: NOW },
    );
    assert.equal(p2.entries.length, 1);
    assert.equal(p2.entries[0].kind, "transfer");
    assert.equal(p2.entries[0].account_id, bankAcc.id);
    assert.equal(p2.entries[0].to_account_id, insAcc.id);
    assert.equal(p2.updatedContract.paid_periods, 2);
    assert.equal(p2.updatedContract.status, "settled");
    assert.equal(p2.updatedContract.next_on, null);
  });
});

describe("ticketContract — 分期貸款（loan）本息拆算、尾差微調與負債戶隔離", () => {
  test("綁定貸款負債帳戶：本金走 transfer 扣減負債、利息走 expense 計入支出，完全不虛增當月消費支出", () => {
    const { ctx, bankAcc, loanAcc, expCat } = makeCtx();
    // 建立初始活存 NT$100,000 與初始貸款欠款 -NT$120,000
    const openBank = adjustRow({
      account: bankAcc,
      amountMinor: 10_000_000,
      occurredOn: "2026-11-01",
      nowIso: NOW,
      note: "期初",
      id: "open-bank",
      curByCode: ctx.curByCode,
    });
    const openLoan = adjustRow({
      account: loanAcc,
      amountMinor: -12_000_000, // 負債 NT$120,000
      occurredOn: "2026-11-01",
      nowIso: NOW,
      note: "撥款欠款",
      id: "open-loan",
      curByCode: ctx.curByCode,
    });

    const loan = buildContractRow(
      {
        kind: "loan",
        name: "青年信貸",
        currency: "TWD",
        contractAccountId: loanAcc.id,
        linkedAccountId: bankAcc.id,
        categoryId: expCat.id,
        principalMinor: 12_000_000, // NT$120,000.00
        remainingPrincipalMinor: 12_000_000,
        rateText: "2.4%", // 月利率 0.2% -> 首期利息 NT$240.00 (24_000 minor)
        amortizationKind: "equal_principal",
        startOn: "2026-11-10",
        nextOn: "2026-12-10",
        paymentDay: 10,
        totalPeriods: 12,
        paidPeriods: 0,
      },
      { id: "con-loan-1", position: 0, nowIso: NOW },
    );

    const est = estimateLoanSettlement(loan, "2026-12-10");
    assert.equal(est.interestMinor, 24_000); // NT$240
    assert.equal(est.principalMinor, 1_000_000); // NT$10,000
    assert.equal(est.totalOutflowMinor, 1_024_000); // NT$10,240

    // 模擬銀行對帳單有 +NT$1 四捨五入尾差（本金 10,001 元、利息 239 元）
    const settled = planContractSettle(
      loan,
      {
        contractId: loan.id,
        occurredOn: "2026-12-10",
        principalMinor: 1_000_100,
        interestMinor: 23_900,
      },
      ctx,
      { nextId: idSeq(), nowIso: NOW },
    );

    assert.equal(settled.entries.length, 2);
    const [prinTransfer, intExpense] = settled.entries;
    assert.equal(prinTransfer.kind, "transfer");
    assert.equal(prinTransfer.account_id, bankAcc.id);
    assert.equal(prinTransfer.to_account_id, loanAcc.id);
    assert.equal(prinTransfer.amount_minor, 1_000_100);

    assert.equal(intExpense.kind, "expense");
    assert.equal(intExpense.account_id, bankAcc.id);
    assert.equal(intExpense.category_id, expCat.id);
    assert.equal(intExpense.amount_minor, 23_900);

    // 關鍵驗證 1：當月總消費支出只算利息 NT$239，本金攤還完全不計入消費支出！
    const monthExpense = settled.entries.reduce((acc, e) => acc + entryExpenseMain(e), 0);
    assert.equal(monthExpense, 23_900);

    // 關鍵驗證 2：活存扣減 NT$10,240 → 剩 NT$89,760；貸款欠款由 -NT$120,000 收斂至 -NT$109,999！
    const balances = balancesOf([openBank, openLoan, ...settled.entries]);
    assert.equal(balances[bankAcc.id], 10_000_000 - 1_000_100 - 23_900);
    assert.equal(balances[loanAcc.id], -12_000_000 + 1_000_100);

    // 關鍵驗證 3：合約剩餘本金精準扣減、期數 +1、推進下次繳款日
    assert.equal(settled.updatedContract.remaining_principal_minor, 12_000_000 - 1_000_100);
    assert.equal(settled.updatedContract.paid_periods, 1);
    assert.equal(settled.updatedContract.next_on, "2027-01-10");
    assert.equal(settled.updatedContract.status, "active");
  });

  test("本息平均（equal_payment）PMT 與最後一期自動收斂清零、獨立追蹤模式支援只記利息或本息合計", () => {
    const { ctx, bankAcc, expCat } = makeCtx();
    const loan = buildContractRow(
      {
        kind: "loan",
        name: "機車分期（未綁負債戶）",
        currency: "TWD",
        contractAccountId: null,
        linkedAccountId: bankAcc.id,
        categoryId: expCat.id,
        principalMinor: 6_000_000, // NT$60,000
        remainingPrincipalMinor: 1_000_500, // 最後一期剩 NT$10,005
        paymentMinor: 1_010_000,
        rateText: "2.4",
        amortizationKind: "equal_payment",
        startOn: "2026-07-05",
        nextOn: "2026-12-05",
        paymentDay: 5,
        totalPeriods: 6,
        paidPeriods: 5, // 最後第 6 期
      },
      { id: "con-loan-last", position: 1, nowIso: NOW },
    );

    const estLast = estimateLoanSettlement(loan, "2026-12-05");
    // 最後一期本金自動收斂為剩餘全部本金 1,000,500
    assert.equal(estLast.principalMinor, 1_000_500);
    assert.equal(estLast.nextRemainingPrincipalMinor, 0);
    assert.equal(estLast.nextStatus, "settled");
    assert.equal(estLast.nextOn, null);

    // 獨立追蹤模式：選 total_expense 記本息合計支出，同時將合約轉 settled
    const res = planContractSettle(
      loan,
      {
        contractId: loan.id,
        occurredOn: "2026-12-05",
        standaloneMode: "total_expense",
      },
      ctx,
      { nextId: idSeq(), nowIso: NOW },
    );
    assert.equal(res.entries.length, 1);
    assert.equal(res.entries[0].kind, "expense");
    assert.equal(res.entries[0].amount_minor, estLast.principalMinor + estLast.interestMinor);
    assert.equal(res.updatedContract.remaining_principal_minor, 0);
    assert.equal(res.updatedContract.status, "settled");
    assert.equal(res.updatedContract.next_on, null);
  });

  test("跨幣別貸款還款：手續費（feeMinor）以實際扣款來源帳戶幣別計價，不混入合約原幣 totalOutflowMinor", () => {
    const { ctx, bankAcc, expCat } = makeCtx();
    const jpyCur: CurrencyRow = {
      id: "cur-jpy",
      code: "JPY",
      name: "日圓",
      decimals: 0,
      is_main: 0,
      rate_to_main: "0.22",
      position: 1,
      device_id: null,
      created_at: NOW,
      updated_at: NOW,
      synced_at: null,
      deleted_at: null,
    };
    const jpyLoanAcc: AccountRow = {
      ...bankAcc,
      id: "acc-jpy-loan",
      name: "日圓貸款戶",
      group_key: "loan",
      currency: "JPY",
    };
    const multiCtx: EntryCtx = {
      accById: { ...ctx.accById, [jpyLoanAcc.id]: jpyLoanAcc },
      catById: ctx.catById,
      curByCode: { ...ctx.curByCode, JPY: jpyCur },
    };
    const jpyLoan = buildContractRow(
      {
        kind: "loan",
        name: "留學日圓貸款",
        currency: "JPY",
        contractAccountId: jpyLoanAcc.id,
        linkedAccountId: bankAcc.id, // TWD 活存（2 位小數：NT$15 = 1500 minor）
        categoryId: expCat.id,
        principalMinor: 1_200_000,
        remainingPrincipalMinor: 1_200_000,
        rateText: "1.2",
        amortizationKind: "equal_principal",
        startOn: "2026-11-10",
        nextOn: "2026-12-10",
        paymentDay: 10,
        totalPeriods: 12,
        paidPeriods: 0,
      },
      { id: "con-jpy-loan", position: 2, nowIso: NOW },
    );

    const est = estimateLoanSettlement(jpyLoan, "2026-12-10", { feeMinorOverride: 1500 });
    assert.equal(est.principalMinor, 100_000); // ¥100,000
    assert.equal(est.interestMinor, 1_200); // ¥1,200
    // totalOutflowMinor 只含日圓本息 ¥101,200，不混入 TWD 手續費 1500 minor
    assert.equal(est.totalOutflowMinor, 101_200);

    const settled = planContractSettle(
      jpyLoan,
      {
        contractId: jpyLoan.id,
        occurredOn: "2026-12-10",
        feeMinor: 1500, // NT$15.00
      },
      multiCtx,
      { nextId: idSeq(), nowIso: NOW },
    );
    assert.equal(settled.entries.length, 2);
    // 本金轉帳：從 TWD 活存扣款（100,000 * 0.22 = NT$22,000.00 = 2_200_000 minor）＋ NT$15.00 手續費（1500 minor），轉入日圓貸款戶 100,000 JPY
    assert.equal(settled.entries[0].currency, "TWD");
    assert.equal(settled.entries[0].amount_minor, 2_200_000);
    assert.equal(settled.entries[0].to_amount_minor, 100_000);
    assert.equal(settled.entries[0].fee_minor, 1500);
    // 貸款欠款精準減少 ¥100,000
    const bals = balancesOf(settled.entries);
    assert.equal(bals[jpyLoanAcc.id], 100_000);
  });

  test("applyContractPatch 與 contractOrder 排序穩定", () => {
    const a = buildContractRow(
      { kind: "deposit", name: "A", currency: "TWD", startOn: "2026-01-01", status: "settled" },
      { id: "a", position: 0, nowIso: NOW },
    );
    const b = buildContractRow(
      { kind: "loan", name: "B", currency: "TWD", startOn: "2026-01-01", status: "active" },
      { id: "b", position: 2, nowIso: NOW },
    );
    const patched = applyContractPatch(b, { name: " B2 ", rateText: "1.95%" }, "2026-12-02T00:00:00.000Z");
    assert.equal(patched.row.name, "B2");
    assert.equal(patched.row.rate_text, "1.95");
    assert.equal(patched.cols.name, "B2");
    const sorted = [a, patched.row].sort(contractOrder);
    assert.equal(sorted[0].id, "b"); // active 排在 settled 之前
  });
});
