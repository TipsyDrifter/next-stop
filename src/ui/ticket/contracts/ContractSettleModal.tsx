/**
 * ContractSettleModal——長線金融合約入帳試算與微調對話框（v1.43 · 4A）。
 *
 * 宿主：桌機 DesktopDialogHost（DialogShell size="M" 黏底 foot）＆ 手機 MobileSheetHost（MSheet height="full" 黏底 foot）。
 * 涵蓋：
 *   1. 分期貸款「本期還款（本息拆算）」：本金轉帳扣減欠款＋利息單獨列支出，支援 1～2 元銀行四捨五入尾差微調
 *   2. 定期存款「到期入帳／續存結算」：當場切換轉回活存／本利續存／本金續存，支援稅後實領利息與下期到期日微調
 *   3. 保險合約「本期保費扣款入帳」：支援活存或信用卡扣款、一般保費支出或儲蓄險保單價值轉帳
 */
import { useId, useMemo, useState } from "react";
import { isTicketAmountMasked, useTicketStore } from "../../../store/ticketStore";
import { useUiStore } from "../../../store/uiStore";
import { todayKey } from "../../../lib/date";
import {
  defaultAccountId,
  isLiability,
  moneyText,
  orderAccounts,
  UNCAT_EXPENSE_ID,
  UNCAT_INCOME_ID,
  type AccountRow,
} from "../../../domain/ticket";
import {
  estimateDepositSettlement,
  estimateInsuranceSettlement,
  estimateLoanSettlement,
  type ContractRow,
  type DepositRenewalMode,
  type InsuranceSettleMode,
  type StandaloneLoanEntryMode,
} from "../../../domain/ticketContract";
import { Segmented } from "../../common/Segmented";
import { Select, type SelectOption } from "../../common/Select";
import { DialogFoot } from "../dialogs/DialogFoot";
import { acctLabel } from "../TicketLedger";
import {
  buildCategorySelectOptions,
  ContractDateButton,
  formatContractMoney,
  formatYmdSlash,
  KIND_UI_TAG,
  MaskedMoneyInput,
  minorToPlainInput,
  parseNonNegMinorInput,
  tryParseNonNegMinor,
} from "./contractUiHelpers";
import "../ticket-contracts.css";

const DEPOSIT_RENEWAL_OPTS: readonly { value: DepositRenewalMode; label: string }[] = [
  { value: "return", label: "到期轉回活存" },
  { value: "rollover_all", label: "本利續存" },
  { value: "rollover_principal", label: "本金續存（領息）" },
];

const STANDALONE_LOAN_OPTS: readonly { value: Exclude<StandaloneLoanEntryMode, "none">; label: string }[] = [
  { value: "interest_only", label: "僅記利息支出並扣減剩餘本金" },
  { value: "total_expense", label: "本息合計記為支出" },
];

const INSURANCE_SETTLE_OPTS: readonly { value: InsuranceSettleMode; label: string }[] = [
  { value: "expense", label: "記為保費支出" },
  { value: "transfer", label: "轉帳入保單價值帳戶" },
];

export interface ContractSettleModalProps {
  onDone(): void;
}

export function ContractSettleModal({ onDone }: ContractSettleModalProps) {
  const dialog = useTicketStore((s) => s.dialog);
  const contracts = useTicketStore((s) => s.contracts);
  const contractId = dialog?.kind === "contractSettle" ? dialog.contractId : null;
  const contract = contractId ? (contracts.find((c) => c.id === contractId && c.deleted_at === null) ?? null) : null;

  if (!contract) return null;
  return <SettleForm key={contract.id} contract={contract} onDone={onDone} />;
}

function SettleForm({ contract, onDone }: { contract: ContractRow; onDone(): void }) {
  const accounts = useTicketStore((s) => s.accounts);
  const accById = useTicketStore((s) => s.accById);
  const categories = useTicketStore((s) => s.categories);
  const catById = useTicketStore((s) => s.catById);
  const curByCode = useTicketStore((s) => s.curByCode);
  const lastAccountId = useTicketStore((s) => s.lastAccountId);
  const masked = useTicketStore(isTicketAmountMasked);
  const settleContract = useTicketStore((s) => s.settleContract);
  const showToast = useUiStore((s) => s.showToast);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const today = todayKey(dayStartHour);
  const formId = useId();

  const cur = curByCode[contract.currency];
  const dec = cur?.decimals ?? 0;

  // 預設日期：若有到期／應繳日且已到（<= today）可預設今天或讓快選一鍵切換，預設今天最貼近實際扣款入帳習慣
  const scheduledDay = contract.kind === "deposit" ? (contract.maturity_on ?? contract.next_on) : contract.next_on;
  const [occurredOn, setOccurredOn] = useState<string>(() => today);

  // 預設試算基線
  const initialDepPlan = useMemo(() => estimateDepositSettlement(contract, today), [contract, today]);
  const initialInsPlan = useMemo(() => estimateInsuranceSettlement(contract, today), [contract, today]);
  const initialLoanPlan = useMemo(() => estimateLoanSettlement(contract, today), [contract, today]);

  // 帳戶預設值推導
  const liveAccounts = useMemo(
    () => orderAccounts(accounts.filter((a) => a.deleted_at === null && a.archived_at === null)),
    [accounts],
  );
  const fallbackAssetId = useMemo(() => {
    const sameCurBank = liveAccounts.find(
      (a) => a.currency === contract.currency && !isLiability(a.group_key) && a.id !== contract.contract_account_id,
    );
    if (sameCurBank) return sameCurBank.id;
    return defaultAccountId(liveAccounts, lastAccountId) ?? "";
  }, [liveAccounts, contract.currency, contract.contract_account_id, lastAccountId]);

  const hadDeletedBoundAcct = Boolean(
    (contract.contract_account_id &&
      (!accById[contract.contract_account_id] || accById[contract.contract_account_id]?.deleted_at !== null)) ||
      (contract.linked_account_id &&
        (!accById[contract.linked_account_id] || accById[contract.linked_account_id]?.deleted_at !== null)),
  );

  const [contractAccountId, setContractAccountId] = useState<string>(() =>
    contract.contract_account_id && accById[contract.contract_account_id]?.deleted_at === null
      ? contract.contract_account_id
      : "",
  );
  const [linkedAccountId, setLinkedAccountId] = useState<string>(() =>
    contract.linked_account_id && accById[contract.linked_account_id]?.deleted_at === null
      ? contract.linked_account_id
      : fallbackAssetId,
  );
  const [categoryId, setCategoryId] = useState<string>(() => {
    if (contract.category_id && catById[contract.category_id]?.deleted_at === null) {
      return contract.category_id;
    }
    return contract.kind === "deposit" ? UNCAT_INCOME_ID : UNCAT_EXPENSE_ID;
  });
  const [note, setNote] = useState<string>("");

  // 定存專屬狀態
  const [renewalMode, setRenewalMode] = useState<DepositRenewalMode>(() => contract.renewal_mode);
  const [depInterestText, setDepInterestText] = useState<string>(() =>
    minorToPlainInput(initialDepPlan.interestMinor, dec),
  );
  const [customNextMaturity, setCustomNextMaturity] = useState<string | null>(null);

  // 保單專屬狀態
  const [insSettleMode, setInsSettleMode] = useState<InsuranceSettleMode>(() =>
    contract.contract_account_id !== null ? "transfer" : "expense",
  );
  const [insPaymentText, setInsPaymentText] = useState<string>(() =>
    minorToPlainInput(initialInsPlan.paymentMinor, dec),
  );

  // 貸款專屬狀態
  const [loanPrincipalText, setLoanPrincipalText] = useState<string>(() =>
    minorToPlainInput(initialLoanPlan.principalMinor, dec),
  );
  const [loanInterestText, setLoanInterestText] = useState<string>(() =>
    initialLoanPlan.interestMinor > 0 ? minorToPlainInput(initialLoanPlan.interestMinor, dec) : "0",
  );
  const [feeText, setFeeText] = useState<string>("");
  const [standaloneMode, setStandaloneMode] = useState<Exclude<StandaloneLoanEntryMode, "none">>("interest_only");
  const [busy, setBusy] = useState(false);

  // 帳戶選項組裝
  const buildAcctOptions = (opts: {
    includeNoneLabel?: string;
    preferGroups?: readonly string[];
    excludeId?: string;
  }): SelectOption[] => {
    const out: SelectOption[] = [];
    if (opts.includeNoneLabel) {
      out.push({ value: "", label: opts.includeNoneLabel });
    }
    const pool = liveAccounts.filter((a) => a.id !== opts.excludeId);
    const preferred: AccountRow[] = [];
    const rest: AccountRow[] = [];
    for (const a of pool) {
      if (opts.preferGroups?.includes(a.group_key)) preferred.push(a);
      else rest.push(a);
    }
    for (const a of [...preferred, ...rest]) {
      const curSuffix = a.currency !== contract.currency ? ` (${a.currency})` : "";
      out.push({
        value: a.id,
        label: `${acctLabel(a, accounts)}${curSuffix}`,
      });
    }
    for (const keepId of [contractAccountId, linkedAccountId]) {
      if (keepId && keepId !== opts.excludeId && !out.some((o) => o.value === keepId)) {
        const found = accById[keepId];
        if (found && found.deleted_at === null) {
          out.push({ value: found.id, label: `${acctLabel(found, accounts)}（已封存）` });
        }
      }
    }
    return out;
  };

  const dateQuicks = useMemo(() => {
    const qs = [{ label: "今天", day: today }];
    if (scheduledDay && scheduledDay !== today) {
      const lbl =
        contract.kind === "deposit" ? "原到期日" : contract.kind === "insurance" ? "原定扣款日" : "原定繳款日";
      qs.push({ label: lbl, day: scheduledDay });
    }
    return qs;
  }, [today, scheduledDay, contract.kind]);

  const incomeCatOpts = useMemo(
    () => buildCategorySelectOptions(categories, catById, "income", categoryId),
    [categories, catById, categoryId],
  );
  const expenseCatOpts = useMemo(
    () => buildCategorySelectOptions(categories, catById, "expense", categoryId),
    [categories, catById, categoryId],
  );

  // 扣款／轉入帳戶與手續費幣別（tk_entries.fee_minor 一律以實際扣款來源帳戶幣別計價）
  const linkedAccount = linkedAccountId ? (accById[linkedAccountId] ?? null) : null;
  const contractAccount = contractAccountId ? (accById[contractAccountId] ?? null) : null;
  const feeAccount =
    contract.kind === "deposit"
      ? contractAccount ?? linkedAccount
      : linkedAccount ?? contractAccount;
  const feeCurrency = feeAccount?.currency ?? contract.currency;
  const feeCur = curByCode[feeCurrency] ?? cur;
  const feeDec = feeCur?.decimals ?? dec;
  const parsedFeeMinor = useMemo(
    () => tryParseNonNegMinor(feeText, feeCur, 0),
    [feeText, feeCur],
  );

  // 即時試算計畫
  const depPlan = useMemo(
    () =>
      estimateDepositSettlement(contract, occurredOn, {
        renewalMode,
        interestMinorOverride: tryParseNonNegMinor(depInterestText, cur, initialDepPlan.interestMinor),
      }),
    [contract, occurredOn, renewalMode, depInterestText, cur, initialDepPlan.interestMinor],
  );

  const effectiveInsMode: InsuranceSettleMode = contractAccountId ? insSettleMode : "expense";
  const insPlan = useMemo(
    () =>
      estimateInsuranceSettlement(contract, occurredOn, {
        paymentMinorOverride: tryParseNonNegMinor(insPaymentText, cur, initialInsPlan.paymentMinor),
        settleMode: effectiveInsMode,
      }),
    [contract, occurredOn, insPaymentText, cur, initialInsPlan.paymentMinor, effectiveInsMode],
  );

  const loanPlan = useMemo(
    () =>
      estimateLoanSettlement(contract, occurredOn, {
        principalMinorOverride: tryParseNonNegMinor(loanPrincipalText, cur, initialLoanPlan.principalMinor),
        interestMinorOverride: tryParseNonNegMinor(loanInterestText, cur, initialLoanPlan.interestMinor),
        feeMinorOverride: parsedFeeMinor,
        standaloneMode,
      }),
    [
      contract,
      occurredOn,
      loanPrincipalText,
      loanInterestText,
      parsedFeeMinor,
      standaloneMode,
      cur,
      initialLoanPlan.principalMinor,
      initialLoanPlan.interestMinor,
    ],
  );

  const effectiveNextMaturity =
    renewalMode === "return" ? null : (customNextMaturity ?? depPlan.nextMaturityOn);

  const confirmLabel =
    contract.kind === "loan"
      ? "確認還款入帳"
      : contract.kind === "deposit"
        ? "確認到期入帳"
        : "確認扣款入帳";

  const handleSubmit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (contract.kind === "deposit") {
        const interestMinor = parseNonNegMinorInput(depInterestText, cur, "實領利息");
        const feeMinor = feeText.trim() ? parseNonNegMinorInput(feeText, feeCur, "手續費") : null;
        await settleContract({
          contractId: contract.id,
          occurredOn,
          contractAccountId: contractAccountId || null,
          linkedAccountId: linkedAccountId || null,
          categoryId: categoryId || UNCAT_INCOME_ID,
          note: note.trim(),
          renewalMode,
          interestMinor,
          feeMinor,
          nextMaturityOn:
            renewalMode !== "return" && customNextMaturity && customNextMaturity !== depPlan.nextMaturityOn
              ? customNextMaturity
              : null,
        });
        return;
      }

      if (contract.kind === "insurance") {
        const paymentMinor = parseNonNegMinorInput(insPaymentText, cur, "本期實扣保費");
        const feeMinor = feeText.trim() ? parseNonNegMinorInput(feeText, feeCur, "手續費") : null;
        await settleContract({
          contractId: contract.id,
          occurredOn,
          contractAccountId: contractAccountId || null,
          linkedAccountId: linkedAccountId || null,
          categoryId: categoryId || UNCAT_EXPENSE_ID,
          note: note.trim(),
          paymentMinor,
          settleMode: effectiveInsMode,
          feeMinor,
        });
        return;
      }

      // loan
      const principalMinor = parseNonNegMinorInput(loanPrincipalText, cur, "本期攤還本金");
      const interestMinor = parseNonNegMinorInput(loanInterestText, cur, "本期貸款利息");
      const feeMinor = feeText.trim() ? parseNonNegMinorInput(feeText, feeCur, "匯款手續費") : 0;
      await settleContract({
        contractId: contract.id,
        occurredOn,
        contractAccountId: contractAccountId || null,
        linkedAccountId: linkedAccountId || null,
        categoryId: categoryId || UNCAT_EXPENSE_ID,
        note: note.trim(),
        principalMinor,
        interestMinor,
        feeMinor,
        standaloneMode,
      });
    } catch (err) {
      showToast({ message: err instanceof Error ? err.message : "入帳欄位格式有誤" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      id={formId}
      className="tk-ct-form"
      onSubmit={(e) => {
        e.preventDefault();
        void handleSubmit();
      }}
    >
      <div className="tk-ct-ro-head">
        <div className="tk-ct-title-grp">
          <span className={`tk-ct-kind-tag is-${contract.kind}`}>{KIND_UI_TAG[contract.kind]}</span>
          <strong className="tk-ct-name">{contract.name}</strong>
          {contract.rate_text && <span className="tk-ct-chip is-rate">{contract.rate_text}%</span>}
        </div>
        <span className="tk-ct-chip">{contract.currency}</span>
      </div>

      {hadDeletedBoundAcct && (
        <p className="tk-ct-banner">
          原綁定帳戶已刪除，已自動改選可用帳戶，請確認下方入帳帳戶後再送出。
        </p>
      )}

      {/* ───────── 1. 分期貸款面板 ───────── */}
      {contract.kind === "loan" && (
        <>
          <p className="tk-ct-banner">
            {contractAccountId ? (
              <>
                本金將以「<b>轉帳</b>」扣減貸款欠款（<b>不虛增當月消費支出與預算</b>），利息單獨列為當月支出。
              </>
            ) : standaloneMode === "interest_only" ? (
              <>
                目前未綁定貸款負債帳戶：系統將<b>僅把利息列為當月支出</b>（避免本金重複虛增消費），並自動扣減合約剩餘本金。
              </>
            ) : (
              <>
                目前未綁定貸款負債帳戶：本次還款之<b>本金與利息合計將記為一筆支出</b>，並同步扣減合約剩餘本金。
              </>
            )}
          </p>

          <div className="tk-ct-fieldset">
            <p className="tk-ct-sec-lbl">本期本息拆算（可微調尾差）</p>
            <div className="tk-ct-grid3">
              <div className="tk-ct-field">
                <label className="tk-ct-lbl" htmlFor={`${formId}-prin`}>
                  <span>本期攤還本金</span>
                </label>
                <MaskedMoneyInput
                  id={`${formId}-prin`}
                  ariaLabel="本期攤還本金"
                  value={loanPrincipalText}
                  onChange={setLoanPrincipalText}
                  currency={contract.currency}
                  decimals={dec}
                  masked={masked}
                />
              </div>

              <div className="tk-ct-field">
                <label className="tk-ct-lbl" htmlFor={`${formId}-int`}>
                  <span>本期貸款利息</span>
                </label>
                <MaskedMoneyInput
                  id={`${formId}-int`}
                  ariaLabel="本期貸款利息"
                  value={loanInterestText}
                  onChange={setLoanInterestText}
                  currency={contract.currency}
                  decimals={dec}
                  masked={masked}
                  placeholder="0"
                />
              </div>

              <div className="tk-ct-field">
                <label className="tk-ct-lbl" htmlFor={`${formId}-fee`}>
                  <span>
                    匯款手續費（{feeCurrency !== contract.currency ? `${feeCurrency}，` : ""}選填）
                  </span>
                </label>
                <MaskedMoneyInput
                  id={`${formId}-fee`}
                  ariaLabel="匯款手續費"
                  value={feeText}
                  onChange={setFeeText}
                  currency={feeCurrency}
                  decimals={feeDec}
                  masked={masked}
                  placeholder="0"
                />
              </div>
            </div>
          </div>

          <div className="tk-ct-summary" aria-live="polite">
            <div className="tk-ct-sum-grid">
              <div className="tk-ct-sum-cell">
                <span>本期本息扣款</span>
                <b>
                  {feeCurrency === contract.currency
                    ? formatContractMoney(
                        loanPlan.totalOutflowMinor + parsedFeeMinor,
                        contract.currency,
                        dec,
                        masked,
                      )
                    : `${formatContractMoney(loanPlan.totalOutflowMinor, contract.currency, dec, masked)}${
                        parsedFeeMinor > 0
                          ? ` ＋ 手續費 ${formatContractMoney(parsedFeeMinor, feeCurrency, feeDec, masked)}`
                          : ""
                      }`}
                </b>
              </div>
              <div className="tk-ct-sum-cell">
                <span>
                  還款後剩餘本金（推進至第 {loanPlan.nextPaidPeriods}
                  {loanPlan.totalPeriods ? `/${loanPlan.totalPeriods}` : ""} 期）
                </span>
                <b>
                  {formatContractMoney(loanPlan.nextRemainingPrincipalMinor, contract.currency, dec, masked)}
                  {loanPlan.nextStatus === "settled" ? " · 已結清" : ""}
                </b>
              </div>
            </div>
            <p className="tk-ct-sum-note">
              若銀行帳單有 1～2 元四捨五入尾差，可直接微調本金或利息。
              {linkedAccount && linkedAccount.currency !== contract.currency
                ? ` 還款扣款帳戶為 ${linkedAccount.currency}，本息將依目前匯率自動折算扣款。`
                : ""}
              {loanPlan.nextOn ? ` 下期繳款日將推進至 ${formatYmdSlash(loanPlan.nextOn)}。` : ""}
            </p>
          </div>

          <div className="tk-ct-fieldset">
            <p className="tk-ct-sec-lbl">入帳帳戶與日期</p>
            <div className="tk-ct-grid2">
              <div className="tk-ct-field">
                <span className="tk-ct-lbl">入帳日期</span>
                <ContractDateButton
                  label="還款入帳日期"
                  value={occurredOn}
                  onChange={setOccurredOn}
                  quick={dateQuicks}
                />
              </div>

              <div className="tk-ct-field">
                <span className="tk-ct-lbl">還款扣款帳戶</span>
                <Select
                  aria-label="還款扣款帳戶"
                  value={linkedAccountId}
                  options={buildAcctOptions({
                    preferGroups: ["bank", "cash"],
                    excludeId: contractAccountId || undefined,
                  })}
                  onChange={setLinkedAccountId}
                />
              </div>

              <div className="tk-ct-field">
                <span className="tk-ct-lbl">對應貸款負債帳戶</span>
                <Select
                  aria-label="對應貸款負債帳戶"
                  value={contractAccountId}
                  options={buildAcctOptions({
                    includeNoneLabel: "不綁定負債帳戶（獨立追蹤）",
                    preferGroups: ["loan", "credit"],
                    excludeId: linkedAccountId || undefined,
                  })}
                  onChange={setContractAccountId}
                />
              </div>

              <div className="tk-ct-field">
                <span className="tk-ct-lbl">利息支出分類</span>
                <Select
                  aria-label="利息支出分類"
                  value={categoryId}
                  options={expenseCatOpts}
                  onChange={setCategoryId}
                />
              </div>

              {!contractAccountId && (
                <div className="tk-ct-field is-full">
                  <span className="tk-ct-lbl">獨立追蹤入帳方式</span>
                  <Segmented
                    aria-label="獨立追蹤入帳方式"
                    options={STANDALONE_LOAN_OPTS}
                    value={standaloneMode}
                    onChange={setStandaloneMode}
                  />
                </div>
              )}

              <div className="tk-ct-field is-full">
                <label className="tk-ct-lbl" htmlFor={`${formId}-note`}>
                  <span>隨筆備註（選填）</span>
                </label>
                <input
                  id={`${formId}-note`}
                  type="text"
                  className="techo-input tk-ct-in"
                  placeholder="例：第 12 期房貸自動扣繳"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </div>
            </div>
          </div>
        </>
      )}

      {/* ───────── 2. 定期存款面板 ───────── */}
      {contract.kind === "deposit" && (
        <>
          <div className="tk-ct-field">
            <span className="tk-ct-lbl">本次到期結算動作</span>
            <Segmented
              aria-label="定存到期動作"
              options={DEPOSIT_RENEWAL_OPTS}
              value={renewalMode}
              onChange={(m) => {
                setRenewalMode(m);
                setCustomNextMaturity(null);
              }}
            />
          </div>

          <div className="tk-ct-fieldset">
            <p className="tk-ct-sec-lbl">利息試算與結算日期</p>
            <div className="tk-ct-grid2">
              <div className="tk-ct-field">
                <label className="tk-ct-lbl" htmlFor={`${formId}-dep-int`}>
                  <span>實領稅後利息</span>
                  <em>
                    {depPlan.usedFullMonthFormula
                      ? `${contract.cycle_months} 個月整月試算`
                      : `${depPlan.daysElapsed} 天計息`}
                  </em>
                </label>
                <MaskedMoneyInput
                  id={`${formId}-dep-int`}
                  ariaLabel="實領稅後利息"
                  value={depInterestText}
                  onChange={setDepInterestText}
                  currency={contract.currency}
                  decimals={dec}
                  masked={masked}
                  placeholder="0"
                />
              </div>

              <div className="tk-ct-field">
                <span className="tk-ct-lbl">結算入帳日期</span>
                <ContractDateButton
                  label="定存結算日期"
                  value={occurredOn}
                  onChange={setOccurredOn}
                  quick={dateQuicks}
                />
              </div>
            </div>
            <p className="tk-ct-hint">
              已預填試算毛利；若有扣繳所得稅或二代健保補充保費，可直接微調為存摺實領金額。
            </p>
          </div>

          <div className="tk-ct-summary" aria-live="polite">
            <div className="tk-ct-sum-grid">
              <div className="tk-ct-sum-cell">
                <span>原定存本金</span>
                <b>{formatContractMoney(depPlan.principalMinor, contract.currency, dec, masked)}</b>
              </div>
              <div className="tk-ct-sum-cell">
                <span>本次入帳利息</span>
                <b className={!masked && depPlan.interestMinor > 0 ? "is-pos" : undefined}>
                  {formatContractMoney(depPlan.interestMinor, contract.currency, dec, masked, {
                    prefix: depPlan.interestMinor > 0 ? "＋" : "",
                  })}
                </b>
              </div>
              {renewalMode === "return" ? (
                <div className="tk-ct-sum-cell">
                  <span>本利合計入帳</span>
                  <b>
                    {formatContractMoney(
                      depPlan.principalMinor + depPlan.interestMinor,
                      contract.currency,
                      dec,
                      masked,
                    )}
                  </b>
                </div>
              ) : (
                <div className="tk-ct-sum-cell">
                  <span>續存後新本金</span>
                  <b>{formatContractMoney(depPlan.nextPrincipalMinor, contract.currency, dec, masked)}</b>
                </div>
              )}
            </div>
            <p className="tk-ct-sum-note">
              {renewalMode === "return"
                ? contractAccountId && linkedAccountId && contractAccountId !== linkedAccountId
                  ? "系統將同時記一筆「定存本金轉回活存（轉帳）」與一筆「定存利息收入」，並將合約標為已結清。"
                  : "系統將記一筆「定存利息收入」，並將這份定存合約標為已結清。"
                : renewalMode === "rollover_all"
                  ? `利息將滾入定存新本金，合約續存至 ${formatYmdSlash(effectiveNextMaturity)}。`
                  : `利息轉入領息活存帳戶，本金維持 ${
                      masked ? "已遮罩" : `${moneyText(depPlan.nextPrincipalMinor, dec)} ${contract.currency}`
                    } 續存至 ${formatYmdSlash(effectiveNextMaturity)}。`}
              {renewalMode !== "rollover_all" && linkedAccount && linkedAccount.currency !== contract.currency
                ? ` 轉入帳戶為 ${linkedAccount.currency}，將依目前匯率自動折算入帳。`
                : ""}
            </p>
          </div>

          <div className="tk-ct-fieldset">
            <p className="tk-ct-sec-lbl">入帳帳戶與分類</p>
            <div className="tk-ct-grid2">
              <div className="tk-ct-field">
                <span className="tk-ct-lbl">對應定存帳戶</span>
                <Select
                  aria-label="對應定存帳戶"
                  value={contractAccountId}
                  options={buildAcctOptions({
                    includeNoneLabel: "未綁定獨立定存戶",
                    preferGroups: ["deposit", "bank"],
                  })}
                  onChange={setContractAccountId}
                />
              </div>

              {(renewalMode !== "rollover_all" || !contractAccountId) && (
                <div className="tk-ct-field">
                  <span className="tk-ct-lbl">
                    {renewalMode === "return" ? "轉入活存帳戶" : "領息入帳活存帳戶"}
                  </span>
                  <Select
                    aria-label="轉入活存帳戶"
                    value={linkedAccountId}
                    options={buildAcctOptions({
                      preferGroups: ["bank", "cash"],
                      excludeId: renewalMode === "return" && contractAccountId ? contractAccountId : undefined,
                    })}
                    onChange={setLinkedAccountId}
                  />
                </div>
              )}

              <div className="tk-ct-field">
                <span className="tk-ct-lbl">利息收入分類</span>
                <Select
                  aria-label="利息收入分類"
                  value={categoryId}
                  options={incomeCatOpts}
                  onChange={setCategoryId}
                />
              </div>

              {renewalMode !== "return" && (
                <div className="tk-ct-field">
                  <span className="tk-ct-lbl">下一期新到期日（可微調）</span>
                  <ContractDateButton
                    label="下一期新到期日"
                    value={effectiveNextMaturity}
                    min={occurredOn}
                    onChange={(d) => setCustomNextMaturity(d)}
                  />
                </div>
              )}

              <div className="tk-ct-field is-full">
                <label className="tk-ct-lbl" htmlFor={`${formId}-dep-note`}>
                  <span>隨筆備註（選填）</span>
                </label>
                <input
                  id={`${formId}-dep-note`}
                  type="text"
                  className="techo-input tk-ct-in"
                  placeholder="例：一年期定存到期續存"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </div>
            </div>
          </div>
        </>
      )}

      {/* ───────── 3. 保險合約面板 ───────── */}
      {contract.kind === "insurance" && (
        <>
          {contractAccountId && (
            <div className="tk-ct-field">
              <span className="tk-ct-lbl">本次保費入帳方式</span>
              <Segmented
                aria-label="保費入帳方式"
                options={INSURANCE_SETTLE_OPTS}
                value={effectiveInsMode}
                onChange={setInsSettleMode}
              />
            </div>
          )}

          <div className="tk-ct-fieldset">
            <p className="tk-ct-sec-lbl">本期保費與扣款設定</p>
            <div className="tk-ct-grid2">
              <div className="tk-ct-field">
                <label className="tk-ct-lbl" htmlFor={`${formId}-ins-pay`}>
                  <span>本期實扣保費</span>
                </label>
                <MaskedMoneyInput
                  id={`${formId}-ins-pay`}
                  ariaLabel="本期實扣保費"
                  value={insPaymentText}
                  onChange={setInsPaymentText}
                  currency={contract.currency}
                  decimals={dec}
                  masked={masked}
                />
              </div>

              <div className="tk-ct-field">
                <span className="tk-ct-lbl">扣款日期</span>
                <ContractDateButton
                  label="保費扣款日期"
                  value={occurredOn}
                  onChange={setOccurredOn}
                  quick={dateQuicks}
                />
              </div>

              <div className="tk-ct-field">
                <span className="tk-ct-lbl">扣款帳戶（活存／信用卡）</span>
                <Select
                  aria-label="保費扣款帳戶"
                  value={linkedAccountId}
                  options={buildAcctOptions({
                    preferGroups: ["card", "bank", "cash"],
                    excludeId: effectiveInsMode === "transfer" && contractAccountId ? contractAccountId : undefined,
                  })}
                  onChange={setLinkedAccountId}
                />
              </div>

              {effectiveInsMode === "transfer" ? (
                <div className="tk-ct-field">
                  <span className="tk-ct-lbl">轉入保單資產帳戶</span>
                  <Select
                    aria-label="保單資產帳戶"
                    value={contractAccountId}
                    options={buildAcctOptions({
                      includeNoneLabel: "不綁定（改記為一般保費支出）",
                      preferGroups: ["insurance", "investment"],
                      excludeId: linkedAccountId || undefined,
                    })}
                    onChange={setContractAccountId}
                  />
                </div>
              ) : (
                <div className="tk-ct-field">
                  <span className="tk-ct-lbl">保費支出分類</span>
                  <Select
                    aria-label="保費支出分類"
                    value={categoryId}
                    options={expenseCatOpts}
                    onChange={setCategoryId}
                  />
                </div>
              )}

              <div className="tk-ct-field is-full">
                <label className="tk-ct-lbl" htmlFor={`${formId}-ins-note`}>
                  <span>隨筆備註（選填）</span>
                </label>
                <input
                  id={`${formId}-ins-note`}
                  type="text"
                  className="techo-input tk-ct-in"
                  placeholder="例：轉帳 1% 保費折扣後實扣"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </div>
            </div>
          </div>

          <div className="tk-ct-summary" aria-live="polite">
            <div className="tk-ct-sum-grid">
              <div className="tk-ct-sum-cell">
                <span>本次扣款金額</span>
                <b>{formatContractMoney(insPlan.paymentMinor, contract.currency, dec, masked)}</b>
              </div>
              <div className="tk-ct-sum-cell">
                <span>扣款後期數</span>
                <b>
                  第 {insPlan.nextPaidPeriods}
                  {insPlan.totalPeriods ? ` / ${insPlan.totalPeriods}` : ""} 期
                </b>
              </div>
              <div className="tk-ct-sum-cell">
                <span>下次扣款日</span>
                <b>{insPlan.nextOn ? formatYmdSlash(insPlan.nextOn) : "繳費期滿結清"}</b>
              </div>
            </div>
            <p className="tk-ct-sum-note">
              {insPlan.nextStatus === "settled"
                ? "本期為最後一期，入帳後保單繳費合約將自動標記為已結清。"
                : effectiveInsMode === "transfer"
                  ? "本次保費將以「轉帳」累積至保單價值帳戶，不計入當月消費支出。"
                  : "若有自動轉帳或信用卡回饋折抵，可直接微調上方實扣保費。"}
              {linkedAccount && linkedAccount.currency !== contract.currency
                ? ` 扣款帳戶為 ${linkedAccount.currency}，將依目前匯率自動折算扣款。`
                : ""}
            </p>
          </div>
        </>
      )}

      <DialogFoot>
        <button type="button" className="ns-btn btn-ghost ns-tk-dbtn" onClick={onDone}>
          取消
        </button>
        <button type="submit" form={formId} className="ns-btn btn-seal ns-tk-dbtn" disabled={busy}>
          {confirmLabel}
        </button>
      </DialogFoot>
    </form>
  );
}
