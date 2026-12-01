/**
 * ContractEditor——長線金融合約新建與編輯面板（v1.43 · 4A）。
 *
 * 宿主：桌機 DesktopDialogHost（DialogShell size="L" 黏底 foot）＆ 手機 MobileSheetHost（MSheet height="full" 黏底 foot）。
 * 支援：
 *   - 新建時 Segmented 切換「定期存款 ｜ 保險週期 ｜ 分期貸款」；編輯時唯讀顯示種類與狀態
 *   - 貼心預設「✨ 順手建立同名定存／貸款負債帳戶（自動帶入本金／剩餘欠款）」一氣呵成建戶入帳
 *   - 存期快選膠囊（1m..3y）與貸款期數快選膠囊（12..360 期）、PMT 即時月付試算、嚴守隱私遮罩與自訂日曆挑選器
 */
import { useId, useMemo, useState } from "react";
import { isTicketAmountMasked, useTicketStore } from "../../../store/ticketStore";
import { useNodeStore } from "../../../store/nodeStore";
import { useUiStore } from "../../../store/uiStore";
import { addDays, todayKey } from "../../../lib/date";
import {
  defaultAccountId,
  isLiability,
  mainCurrencyOf,
  orderAccounts,
  UNCAT_EXPENSE_ID,
  UNCAT_INCOME_ID,
  type AccountRow,
} from "../../../domain/ticket";
import {
  addMonthsClamp,
  buildContractRow,
  CONTRACT_STATUS_LABEL,
  estimateDepositSettlement,
  estimateLoanSettlement,
  normalizeRateText,
  type AmortizationKind,
  type ContractKind,
  type ContractRow,
  type DepositRenewalMode,
} from "../../../domain/ticketContract";
import { RouteRoundel } from "../../common/RouteRoundel";
import { Segmented } from "../../common/Segmented";
import { Select, type SelectOption } from "../../common/Select";
import { DialogFoot } from "../dialogs/DialogFoot";
import { acctLabel } from "../TicketLedger";
import {
  buildCategorySelectOptions,
  buildRouteSelectOptions,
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

const AUTO_CREATE_VAL = "__auto_create__";

const KIND_SEG_OPTS: readonly { value: ContractKind; label: string }[] = [
  { value: "deposit", label: "定期存款" },
  { value: "insurance", label: "保險週期" },
  { value: "loan", label: "分期貸款" },
];

const RENEWAL_SEG_OPTS: readonly { value: DepositRenewalMode; label: string }[] = [
  { value: "return", label: "到期轉回活存" },
  { value: "rollover_all", label: "本利續存" },
  { value: "rollover_principal", label: "本金續存" },
];

const INS_CYCLE_SEG_OPTS: readonly { value: string; label: string }[] = [
  { value: "12", label: "年繳" },
  { value: "6", label: "半年繳" },
  { value: "3", label: "季繳" },
  { value: "1", label: "月繳" },
];

const LOAN_AMORT_SEG_OPTS: readonly { value: AmortizationKind; label: string }[] = [
  { value: "equal_payment", label: "本息平均" },
  { value: "equal_principal", label: "本金平均" },
  { value: "manual", label: "自訂" },
];

const DEPOSIT_TERM_PILLS: readonly { months: number; label: string }[] = [
  { months: 1, label: "1 個月" },
  { months: 3, label: "3 個月" },
  { months: 6, label: "6 個月" },
  { months: 12, label: "1 年" },
  { months: 24, label: "2 年" },
  { months: 36, label: "3 年" },
];

const LOAN_PERIOD_PILLS: readonly number[] = [12, 36, 60, 84, 240, 360];

const PAYMENT_DAY_OPTS: readonly SelectOption[] = [
  { value: "", label: "依起算日對日" },
  ...Array.from({ length: 31 }, (_, i) => {
    const d = i + 1;
    return { value: String(d), label: `每月 ${d} 日` };
  }),
];

export interface ContractEditorProps {
  onDone(): void;
}

export function ContractEditor({ onDone }: ContractEditorProps) {
  const dialog = useTicketStore((s) => s.dialog);
  const contracts = useTicketStore((s) => s.contracts);
  const editId = dialog?.kind === "contract" ? dialog.id : null;
  const presetKind = dialog?.kind === "contract" ? dialog.presetKind : undefined;
  const existing = editId ? (contracts.find((c) => c.id === editId && c.deleted_at === null) ?? null) : null;

  if (editId !== null && !existing) return null;
  return (
    <EditorBody
      key={editId ?? `new-${presetKind ?? "deposit"}`}
      existing={existing}
      presetKind={presetKind}
      onDone={onDone}
    />
  );
}

function EditorBody({
  existing,
  presetKind,
  onDone,
}: {
  existing: ContractRow | null;
  presetKind?: ContractKind;
  onDone(): void;
}) {
  const currencies = useTicketStore((s) => s.currencies);
  const curByCode = useTicketStore((s) => s.curByCode);
  const accounts = useTicketStore((s) => s.accounts);
  const accById = useTicketStore((s) => s.accById);
  const categories = useTicketStore((s) => s.categories);
  const catById = useTicketStore((s) => s.catById);
  const lastAccountId = useTicketStore((s) => s.lastAccountId);
  const masked = useTicketStore(isTicketAmountMasked);
  const createContract = useTicketStore((s) => s.createContract);
  const updateContract = useTicketStore((s) => s.updateContract);
  const archiveContract = useTicketStore((s) => s.archiveContract);
  const unarchiveContract = useTicketStore((s) => s.unarchiveContract);
  const deleteContract = useTicketStore((s) => s.deleteContract);

  const liveRoutes = useNodeStore((s) => s.liveRoutes);
  const liveLines = useNodeStore((s) => s.liveLines);
  const allRoutes = useNodeStore((s) => s.routes);
  const showToast = useUiStore((s) => s.showToast);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const today = todayKey(dayStartHour);
  const formId = useId();

  const isNew = existing === null;
  const mainCode = mainCurrencyOf(currencies);
  const initialCurrency = existing?.currency ?? mainCode;
  const initDec = curByCode[initialCurrency]?.decimals ?? 0;

  const [kind, setKind] = useState<ContractKind>(() => existing?.kind ?? presetKind ?? "deposit");
  const [name, setName] = useState<string>(() => existing?.name ?? "");
  const [currency, setCurrency] = useState<string>(() => initialCurrency);
  const cur = curByCode[currency];
  const dec = cur?.decimals ?? 0;

  const liveAccounts = useMemo(
    () => orderAccounts(accounts.filter((a) => a.deleted_at === null && a.archived_at === null)),
    [accounts],
  );
  const defaultLinked = useMemo(() => {
    const sameCurAsset = liveAccounts.find((a) => a.currency === currency && !isLiability(a.group_key));
    if (sameCurAsset) return sameCurAsset.id;
    return defaultAccountId(liveAccounts, lastAccountId) ?? "";
  }, [liveAccounts, currency, lastAccountId]);

  const hadDeletedBoundAcct = Boolean(
    existing &&
      ((existing.contract_account_id && (!accById[existing.contract_account_id] || accById[existing.contract_account_id]?.deleted_at !== null)) ||
        (existing.linked_account_id && (!accById[existing.linked_account_id] || accById[existing.linked_account_id]?.deleted_at !== null))),
  );

  // 對應合約帳戶：新建定存與貸款預設「✨ 順手建立同名帳戶」，保單預設不綁獨立帳戶；已軟刪除帳戶自動淨化為未綁定
  const [contractAccountChoice, setContractAccountChoice] = useState<string>(() => {
    if (!isNew) {
      const id = existing.contract_account_id;
      return id && accById[id]?.deleted_at === null ? id : "";
    }
    const k = presetKind ?? "deposit";
    return k === "deposit" || k === "loan" ? AUTO_CREATE_VAL : "";
  });
  const [contractAcctTouched, setContractAcctTouched] = useState(false);

  const [linkedAccountId, setLinkedAccountId] = useState<string>(() => {
    if (existing) {
      const id = existing.linked_account_id;
      return id && accById[id]?.deleted_at === null ? id : "";
    }
    return defaultLinked;
  });
  const [categoryId, setCategoryId] = useState<string>(() => {
    if (existing?.category_id && catById[existing.category_id]?.deleted_at === null) {
      return existing.category_id;
    }
    return (existing?.kind ?? presetKind ?? "deposit") === "deposit" ? UNCAT_INCOME_ID : UNCAT_EXPENSE_ID;
  });
  const [routeId, setRouteId] = useState<string>(() =>
    existing?.route_id && allRoutes.some((r) => r.id === existing.route_id && r.deleted_at === null)
      ? existing.route_id
      : "",
  );
  const [note, setNote] = useState<string>(() => existing?.note ?? "");

  // 金額與利率欄
  const [principalText, setPrincipalText] = useState<string>(() =>
    existing ? minorToPlainInput(existing.principal_minor, initDec) : "",
  );
  const [remainingText, setRemainingText] = useState<string>(() =>
    existing ? minorToPlainInput(existing.remaining_principal_minor, initDec) : "",
  );
  const [remainingTouched, setRemainingTouched] = useState<boolean>(() =>
    existing !== null && existing.remaining_principal_minor !== existing.principal_minor,
  );
  const [paymentText, setPaymentText] = useState<string>(() =>
    existing ? minorToPlainInput(existing.payment_minor, initDec) : "",
  );
  const [rateText, setRateText] = useState<string>(() => existing?.rate_text ?? "");

  // 週期、起算與到期／下次扣款日
  const [cycleMonths, setCycleMonths] = useState<number>(() => {
    if (existing) return existing.cycle_months;
    const k = presetKind ?? "deposit";
    return k === "loan" ? 1 : 12;
  });
  const [startOn, setStartOn] = useState<string>(() => existing?.start_on ?? today);
  const [maturityOn, setMaturityOn] = useState<string>(() =>
    existing?.maturity_on ?? addMonthsClamp(today, 12),
  );
  const [maturityCustom, setMaturityCustom] = useState<boolean>(() => {
    if (!existing || existing.kind !== "deposit" || !existing.maturity_on) return false;
    return existing.maturity_on !== addMonthsClamp(existing.start_on, existing.cycle_months);
  });
  const [renewalMode, setRenewalMode] = useState<DepositRenewalMode>(
    () => existing?.renewal_mode ?? "return",
  );

  // 保單與貸款期數／扣款日
  const [paymentDay, setPaymentDay] = useState<string>(() =>
    existing?.payment_day !== null && existing?.payment_day !== undefined
      ? String(existing.payment_day)
      : String(Number(today.slice(8, 10))),
  );
  const [nextOn, setNextOn] = useState<string>(() => {
    if (existing?.next_on) return existing.next_on;
    const initCycle = (presetKind ?? "deposit") === "loan" ? 1 : 12;
    return addMonthsClamp(today, initCycle, Number(today.slice(8, 10)));
  });
  const [nextOnTouched, setNextOnTouched] = useState<boolean>(() => existing !== null);

  const [totalPeriodsText, setTotalPeriodsText] = useState<string>(() =>
    existing?.total_periods !== null && existing?.total_periods !== undefined
      ? String(existing.total_periods)
      : (presetKind ?? "deposit") === "loan"
        ? "84"
        : "",
  );
  const [paidPeriodsText, setPaidPeriodsText] = useState<string>(() =>
    existing ? String(existing.paid_periods) : "0",
  );
  const [amortizationKind, setAmortizationKind] = useState<AmortizationKind>(
    () => existing?.amortization_kind ?? "equal_payment",
  );
  const [busy, setBusy] = useState(false);

  // 切換新建種類時同步調整預設值
  const switchKind = (nextKind: ContractKind) => {
    setKind(nextKind);
    setCategoryId(nextKind === "deposit" ? UNCAT_INCOME_ID : UNCAT_EXPENSE_ID);
    if (!contractAcctTouched) {
      setContractAccountChoice(
        nextKind === "deposit" || nextKind === "loan" ? AUTO_CREATE_VAL : "",
      );
    }
    const nextCycle = nextKind === "loan" ? 1 : 12;
    setCycleMonths(nextCycle);
    if (nextKind === "deposit") {
      setMaturityOn(addMonthsClamp(startOn, nextCycle));
      setMaturityCustom(false);
    } else {
      const pDay = paymentDay ? Number(paymentDay) : null;
      if (!nextOnTouched) {
        setNextOn(addMonthsClamp(startOn, nextCycle, pDay));
      }
      if (nextKind === "loan" && totalPeriodsText === "") {
        setTotalPeriodsText("84");
      }
    }
  };

  // 下拉選單：對應定存／貸款／保單帳戶（含貼心一鍵建戶）
  const contractAccountOptions = useMemo<SelectOption[]>(() => {
    const opts: SelectOption[] = [];
    if (isNew) {
      const autoLabel =
        kind === "deposit"
          ? "✨ 順手建立同名定存帳戶（自動帶入本金）"
          : kind === "loan"
            ? "✨ 順手建立同名貸款負債帳戶（自動帶入剩餘欠款）"
            : "✨ 順手建立同名保單價值帳戶（儲蓄險資產）";
      opts.push({ value: AUTO_CREATE_VAL, label: autoLabel });
    }
    opts.push({
      value: "",
      label:
        kind === "insurance"
          ? "不綁定保單資產帳戶（純保障保費支出）"
          : "不綁定獨立帳戶（僅由合約匣追蹤）",
    });

    const preferGroups =
      kind === "deposit" ? ["deposit", "bank"] : kind === "loan" ? ["loan", "credit"] : ["insurance", "investment"];
    const sameCur = liveAccounts.filter((a) => a.currency === currency);
    const preferred: AccountRow[] = [];
    const others: AccountRow[] = [];
    for (const a of sameCur) {
      if (preferGroups.includes(a.group_key)) preferred.push(a);
      else others.push(a);
    }
    for (const a of [...preferred, ...others]) {
      opts.push({ value: a.id, label: acctLabel(a, accounts) });
    }
    if (
      contractAccountChoice &&
      contractAccountChoice !== AUTO_CREATE_VAL &&
      !opts.some((o) => o.value === contractAccountChoice)
    ) {
      const curAcc = accById[contractAccountChoice];
      if (curAcc && curAcc.deleted_at === null) {
        opts.push({
          value: curAcc.id,
          label: `${acctLabel(curAcc, accounts)}${curAcc.archived_at ? "（已封存）" : ""}`,
        });
      }
    }
    return opts;
  }, [isNew, kind, liveAccounts, currency, accounts, contractAccountChoice, accById]);

  const linkedAccountOptions = useMemo<SelectOption[]>(() => {
    const opts: SelectOption[] = [{ value: "", label: "暫不指定（入帳時再選）" }];
    const preferGroups = kind === "insurance" ? ["card", "bank", "cash"] : ["bank", "cash"];
    const preferred: AccountRow[] = [];
    const others: AccountRow[] = [];
    for (const a of liveAccounts) {
      if (a.id === contractAccountChoice) continue;
      if (preferGroups.includes(a.group_key)) preferred.push(a);
      else others.push(a);
    }
    for (const a of [...preferred, ...others]) {
      const sfx = a.currency !== currency ? ` (${a.currency})` : "";
      opts.push({ value: a.id, label: `${acctLabel(a, accounts)}${sfx}` });
    }
    if (linkedAccountId && !opts.some((o) => o.value === linkedAccountId)) {
      const curAcc = accById[linkedAccountId];
      if (curAcc && curAcc.deleted_at === null) {
        opts.push({ value: curAcc.id, label: `${acctLabel(curAcc, accounts)}（已封存）` });
      }
    }
    return opts;
  }, [kind, liveAccounts, contractAccountChoice, currency, accounts, linkedAccountId, accById]);

  const catKind = kind === "deposit" ? "income" : "expense";
  const categoryOptions = useMemo(
    () => buildCategorySelectOptions(categories, catById, catKind, categoryId),
    [categories, catById, catKind, categoryId],
  );

  const routeOptions = useMemo(
    () => buildRouteSelectOptions(liveRoutes, liveLines, allRoutes, routeId || null),
    [liveRoutes, liveLines, allRoutes, routeId],
  );
  const selectedRoute = routeId ? (allRoutes.find((r) => r.id === routeId && r.deleted_at === null) ?? null) : null;

  // 定存即時預覽毛利
  const depositPreview = useMemo(() => {
    if (kind !== "deposit") return null;
    try {
      const pMinor = tryParseNonNegMinor(principalText, cur, 0);
      if (pMinor <= 0) return null;
      const fake = buildContractRow(
        {
          kind: "deposit",
          name: name.trim() || "預覽",
          currency,
          principalMinor: pMinor,
          rateText,
          cycleMonths,
          renewalMode,
          startOn,
          maturityOn,
        },
        { id: "preview", position: 0, nowIso: new Date().toISOString() },
      );
      return estimateDepositSettlement(fake, maturityOn || today);
    } catch {
      return null;
    }
  }, [kind, principalText, cur, name, currency, rateText, cycleMonths, renewalMode, startOn, maturityOn, today]);

  // 貸款 PMT 即時試算預覽
  const loanPreview = useMemo(() => {
    if (kind !== "loan") return null;
    try {
      const pMinor = tryParseNonNegMinor(principalText, cur, 0);
      const rMinor = isNew && !remainingTouched ? pMinor : tryParseNonNegMinor(remainingText, cur, pMinor);
      const payMinor = tryParseNonNegMinor(paymentText, cur, 0);
      const totP = totalPeriodsText.trim() ? Math.max(1, parseInt(totalPeriodsText, 10) || 1) : null;
      const paidP = paidPeriodsText.trim() ? Math.max(0, parseInt(paidPeriodsText, 10) || 0) : 0;
      if (rMinor <= 0) return null;
      const fake = buildContractRow(
        {
          kind: "loan",
          name: name.trim() || "預覽",
          currency,
          principalMinor: pMinor,
          remainingPrincipalMinor: rMinor,
          paymentMinor: payMinor,
          rateText,
          cycleMonths: 1,
          amortizationKind,
          startOn,
          nextOn,
          paymentDay: paymentDay ? Number(paymentDay) : null,
          totalPeriods: totP,
          paidPeriods: paidP,
        },
        { id: "preview", position: 0, nowIso: new Date().toISOString() },
      );
      return estimateLoanSettlement(fake, nextOn || today);
    } catch {
      return null;
    }
  }, [
    kind,
    principalText,
    remainingText,
    remainingTouched,
    paymentText,
    totalPeriodsText,
    paidPeriodsText,
    cur,
    isNew,
    name,
    currency,
    rateText,
    amortizationKind,
    startOn,
    nextOn,
    paymentDay,
    today,
  ]);

  const handleSubmit = async () => {
    if (busy) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      showToast({ message: "請填寫合約名稱" });
      return;
    }

    setBusy(true);
    try {
      const normRate = normalizeRateText(rateText);
      const parsedPaid = paidPeriodsText.trim() === "" ? 0 : parseInt(paidPeriodsText, 10);
      if (!Number.isInteger(parsedPaid) || parsedPaid < 0) {
        throw new RangeError("已繳／已還期數請填 0 以上的整數");
      }
      const parsedTotal =
        totalPeriodsText.trim() === "" ? null : parseInt(totalPeriodsText, 10);
      if (parsedTotal !== null && (!Number.isInteger(parsedTotal) || parsedTotal < 1 || parsedTotal > 1200)) {
        throw new RangeError("總期數請填 1～1200 期之間的整數");
      }

      let principalMinor = 0;
      let remainingPrincipalMinor = 0;
      let paymentMinor = 0;

      if (kind === "deposit") {
        principalMinor = parseNonNegMinorInput(principalText, cur, "定存本金");
        if (principalMinor <= 0) throw new RangeError("請填寫大於 0 的定存本金");
      } else if (kind === "insurance") {
        paymentMinor = parseNonNegMinorInput(paymentText, cur, "每期保費");
        if (paymentMinor <= 0) throw new RangeError("請填寫大於 0 的每期保費");
      } else {
        principalMinor = parseNonNegMinorInput(principalText, cur, "貸款總本金");
        remainingPrincipalMinor =
          isNew && !remainingTouched
            ? principalMinor
            : parseNonNegMinorInput(remainingText, cur, "目前剩餘本金");
        if (principalMinor <= 0 && remainingPrincipalMinor <= 0) {
          throw new RangeError("請填寫貸款本金");
        }
        paymentMinor = parseNonNegMinorInput(paymentText, cur, "核定每期應繳總額");
      }

      const wantAutoCreate = isNew && contractAccountChoice === AUTO_CREATE_VAL;
      const resolvedContractAccountId =
        wantAutoCreate || contractAccountChoice === "" ? null : contractAccountChoice;

      const payload = {
        kind,
        name: trimmedName,
        currency,
        contractAccountId: resolvedContractAccountId,
        linkedAccountId: linkedAccountId || null,
        categoryId: categoryId || null,
        routeId: routeId || null,
        principalMinor,
        remainingPrincipalMinor,
        paymentMinor,
        rateText: normRate,
        cycleMonths: kind === "loan" ? 1 : cycleMonths,
        amortizationKind,
        renewalMode,
        startOn,
        maturityOn: kind === "deposit" ? maturityOn : null,
        nextOn: kind === "deposit" ? maturityOn : nextOn || null,
        paymentDay: kind === "deposit" ? null : paymentDay ? Number(paymentDay) : null,
        totalPeriods: kind === "deposit" ? null : parsedTotal,
        paidPeriods: kind === "deposit" ? (existing?.paid_periods ?? 0) : parsedPaid,
        note: note.trim(),
      };

      if (isNew) {
        await createContract({
          ...payload,
          ...(wantAutoCreate
            ? {
                autoCreateContractAccount: {
                  name: trimmedName,
                  groupKey: kind,
                  initialBalanceMinor:
                    kind === "loan"
                      ? remainingPrincipalMinor
                      : kind === "deposit"
                        ? principalMinor
                        : 0,
                },
              }
            : {}),
        });
      } else {
        const shouldReactivate =
          existing.status === "settled" &&
          Boolean(payload.nextOn) &&
          (kind !== "loan" || remainingPrincipalMinor > 0);
        await updateContract(existing.id, {
          ...payload,
          ...(shouldReactivate ? { status: "active" as const } : {}),
        });
      }
    } catch (err) {
      showToast({ message: err instanceof Error ? err.message : "欄位格式有誤，請檢查後重試" });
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
      {isNew ? (
        <Segmented
          aria-label="合約種類"
          options={KIND_SEG_OPTS}
          value={kind}
          onChange={switchKind}
        />
      ) : (
        <div className="tk-ct-ro-head">
          <div className="tk-ct-title-grp">
            <span className={`tk-ct-kind-tag is-${existing.kind}`}>{KIND_UI_TAG[existing.kind]}</span>
            <span className="tk-ct-chip">{CONTRACT_STATUS_LABEL[existing.status]}</span>
          </div>
          {existing.last_settled_on && (
            <span className="tk-ct-hint">上次入帳：{formatYmdSlash(existing.last_settled_on)}</span>
          )}
        </div>
      )}

      {!isNew && hadDeletedBoundAcct && (
        <p className="tk-ct-banner">
          原綁定的帳戶已刪除，欄位已自動還原為未指定；請確認下方帳戶設定後儲存。
        </p>
      )}

      {/* ───────── 基本名稱與幣別 ───────── */}
      <div className="tk-ct-fieldset">
        <p className="tk-ct-sec-lbl">基本識別</p>
        <div className="tk-ct-grid2">
          <div className="tk-ct-field">
            <label className="tk-ct-lbl" htmlFor={`${formId}-name`}>
              <span>
                {kind === "deposit" ? "定存名稱" : kind === "insurance" ? "保單名稱" : "貸款名稱"}
              </span>
            </label>
            <input
              id={`${formId}-name`}
              type="text"
              autoFocus={isNew}
              autoComplete="off"
              className="techo-input tk-ct-in"
              placeholder={
                kind === "deposit"
                  ? "例：台銀一年期定存"
                  : kind === "insurance"
                    ? "例：實支實付醫療險"
                    : "例：青安房屋貸款、信貸"
              }
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="tk-ct-field">
            <span className="tk-ct-lbl">幣別</span>
            <Select
              aria-label="合約幣別"
              value={currency}
              options={currencies.map((c) => ({
                value: c.code,
                label: `${c.code} · ${c.name}`,
              }))}
              onChange={(nextCur) => {
                setCurrency(nextCur);
                if (
                  contractAccountChoice &&
                  contractAccountChoice !== AUTO_CREATE_VAL &&
                  accById[contractAccountChoice]?.currency !== nextCur
                ) {
                  setContractAccountChoice("");
                }
              }}
            />
          </div>
        </div>
      </div>

      {/* ───────── 1. 定期存款專屬欄 ───────── */}
      {kind === "deposit" && (
        <div className="tk-ct-fieldset">
          <p className="tk-ct-sec-lbl">定存條件與存期</p>
          <div className="tk-ct-grid2">
            <div className="tk-ct-field">
              <label className="tk-ct-lbl" htmlFor={`${formId}-dep-prin`}>
                <span>定存本金</span>
              </label>
              <MaskedMoneyInput
                id={`${formId}-dep-prin`}
                ariaLabel="定存本金"
                value={principalText}
                onChange={setPrincipalText}
                currency={currency}
                decimals={dec}
                masked={masked}
              />
            </div>

            <div className="tk-ct-field">
              <label className="tk-ct-lbl" htmlFor={`${formId}-dep-rate`}>
                <span>年利率 %</span>
              </label>
              <input
                id={`${formId}-dep-rate`}
                type="text"
                inputMode="decimal"
                autoComplete="off"
                className="techo-input tk-ct-in is-latin"
                placeholder="例：1.725"
                value={rateText}
                onChange={(e) => setRateText(e.target.value)}
              />
            </div>

            <div className="tk-ct-field">
              <span className="tk-ct-lbl">起存日</span>
              <ContractDateButton
                label="定存起存日"
                value={startOn}
                quick={[
                  { label: "今天", day: today },
                  { label: "昨天", day: addDays(today, -1) },
                ]}
                onChange={(day) => {
                  setStartOn(day);
                  if (!maturityCustom) {
                    setMaturityOn(addMonthsClamp(day, cycleMonths));
                  }
                }}
              />
            </div>

            <div className="tk-ct-field">
              <span className="tk-ct-lbl">到期日</span>
              <ContractDateButton
                label="定存到期日"
                value={maturityOn}
                min={startOn}
                onChange={(day) => {
                  setMaturityOn(day);
                  setMaturityCustom(day !== addMonthsClamp(startOn, cycleMonths));
                }}
              />
            </div>

            <div className="tk-ct-field is-full">
              <span className="tk-ct-lbl">存期快選（自動推算到期日）</span>
              <div className="tk-ct-pills" role="group" aria-label="存期快選">
                {DEPOSIT_TERM_PILLS.map((t) => {
                  const targetMat = addMonthsClamp(startOn, t.months);
                  const on = !maturityCustom && cycleMonths === t.months && maturityOn === targetMat;
                  return (
                    <button
                      key={t.months}
                      type="button"
                      className={"tk-ct-pill" + (on ? " is-on" : "")}
                      aria-pressed={on}
                      onClick={() => {
                        setCycleMonths(t.months);
                        setMaturityOn(addMonthsClamp(startOn, t.months));
                        setMaturityCustom(false);
                      }}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="tk-ct-field is-full">
              <span className="tk-ct-lbl">預設到期動作</span>
              <Segmented
                aria-label="預設到期動作"
                options={RENEWAL_SEG_OPTS}
                value={renewalMode}
                onChange={setRenewalMode}
              />
            </div>
          </div>

          {depositPreview && depositPreview.interestMinor > 0 && (
            <p className="tk-ct-hint">
              預估到期毛利：{" "}
              <b>
                {formatContractMoney(depositPreview.interestMinor, currency, dec, masked, {
                  prefix: "＋",
                })}
              </b>
              （到期結算時仍可微調稅後實領金額）
            </p>
          )}
        </div>
      )}

      {/* ───────── 2. 保險週期專屬欄 ───────── */}
      {kind === "insurance" && (
        <div className="tk-ct-fieldset">
          <p className="tk-ct-sec-lbl">保費與繳費週期</p>
          <div className="tk-ct-grid2">
            <div className="tk-ct-field">
              <label className="tk-ct-lbl" htmlFor={`${formId}-ins-pay`}>
                <span>每期保費</span>
              </label>
              <MaskedMoneyInput
                id={`${formId}-ins-pay`}
                ariaLabel="每期保費"
                value={paymentText}
                onChange={setPaymentText}
                currency={currency}
                decimals={dec}
                masked={masked}
              />
            </div>

            <div className="tk-ct-field">
              <span className="tk-ct-lbl">繳別</span>
              <Segmented
                aria-label="保單繳別"
                options={INS_CYCLE_SEG_OPTS}
                value={String(INS_CYCLE_SEG_OPTS.some((o) => Number(o.value) === cycleMonths) ? cycleMonths : 12)}
                onChange={(v) => {
                  const m = Number(v);
                  setCycleMonths(m);
                  if (!nextOnTouched) {
                    setNextOn(addMonthsClamp(startOn, m, paymentDay ? Number(paymentDay) : null));
                  }
                }}
              />
            </div>

            <div className="tk-ct-field">
              <span className="tk-ct-lbl">生效起日</span>
              <ContractDateButton
                label="保單生效起日"
                value={startOn}
                quick={[{ label: "今天", day: today }]}
                onChange={(day) => {
                  setStartOn(day);
                  const dNum = Number(day.slice(8, 10));
                  setPaymentDay(String(dNum));
                  if (!nextOnTouched) {
                    setNextOn(addMonthsClamp(day, cycleMonths, dNum));
                  }
                }}
              />
            </div>

            <div className="tk-ct-field">
              <span className="tk-ct-lbl">下次扣款日</span>
              <ContractDateButton
                label="下次保費扣款日"
                value={nextOn}
                quick={[{ label: "今天", day: today }]}
                onChange={(day) => {
                  setNextOn(day);
                  setNextOnTouched(true);
                }}
              />
            </div>

            <div className="tk-ct-field">
              <label className="tk-ct-lbl" htmlFor={`${formId}-ins-tot`}>
                <span>總繳費期數</span>
                <em>留空＝持續續保／終身</em>
              </label>
              <input
                id={`${formId}-ins-tot`}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                className="techo-input tk-ct-in is-latin"
                placeholder="留空代表無固定終期"
                value={totalPeriodsText}
                onChange={(e) => setTotalPeriodsText(e.target.value.replace(/[^\d]/g, ""))}
              />
            </div>

            <div className="tk-ct-field">
              <label className="tk-ct-lbl" htmlFor={`${formId}-ins-paid`}>
                <span>目前已繳期數</span>
              </label>
              <input
                id={`${formId}-ins-paid`}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                className="techo-input tk-ct-in is-latin"
                placeholder="0"
                value={paidPeriodsText}
                onChange={(e) => setPaidPeriodsText(e.target.value.replace(/[^\d]/g, ""))}
              />
            </div>
          </div>
        </div>
      )}

      {/* ───────── 3. 分期貸款專屬欄 ───────── */}
      {kind === "loan" && (
        <div className="tk-ct-fieldset">
          <p className="tk-ct-sec-lbl">貸款本息與攤還設定</p>
          <div className="tk-ct-grid2">
            <div className="tk-ct-field">
              <label className="tk-ct-lbl" htmlFor={`${formId}-loan-prin`}>
                <span>貸款總本金</span>
              </label>
              <MaskedMoneyInput
                id={`${formId}-loan-prin`}
                ariaLabel="貸款總本金"
                value={principalText}
                onChange={(v) => {
                  setPrincipalText(v);
                  if (isNew && !remainingTouched) {
                    setRemainingText(v);
                  }
                }}
                currency={currency}
                decimals={dec}
                masked={masked}
              />
            </div>

            <div className="tk-ct-field">
              <label className="tk-ct-lbl" htmlFor={`${formId}-loan-rem`}>
                <span>目前剩餘本金</span>
                <em>中途建檔可直接改填</em>
              </label>
              <MaskedMoneyInput
                id={`${formId}-loan-rem`}
                ariaLabel="目前剩餘本金"
                value={isNew && !remainingTouched ? principalText : remainingText}
                onChange={(v) => {
                  setRemainingTouched(true);
                  setRemainingText(v);
                }}
                currency={currency}
                decimals={dec}
                masked={masked}
              />
            </div>

            <div className="tk-ct-field">
              <label className="tk-ct-lbl" htmlFor={`${formId}-loan-rate`}>
                <span>年利率 %</span>
              </label>
              <input
                id={`${formId}-loan-rate`}
                type="text"
                inputMode="decimal"
                autoComplete="off"
                className="techo-input tk-ct-in is-latin"
                placeholder="例：2.185（零利率填 0）"
                value={rateText}
                onChange={(e) => setRateText(e.target.value)}
              />
            </div>

            <div className="tk-ct-field">
              <span className="tk-ct-lbl">攤還方式</span>
              <Segmented
                aria-label="貸款攤還方式"
                options={LOAN_AMORT_SEG_OPTS}
                value={amortizationKind}
                onChange={setAmortizationKind}
              />
            </div>

            <div className="tk-ct-field">
              <label className="tk-ct-lbl" htmlFor={`${formId}-loan-tot`}>
                <span>總期數（月）</span>
              </label>
              <input
                id={`${formId}-loan-tot`}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                className="techo-input tk-ct-in is-latin"
                placeholder="例：84、240、360"
                value={totalPeriodsText}
                onChange={(e) => setTotalPeriodsText(e.target.value.replace(/[^\d]/g, ""))}
              />
              <div className="tk-ct-pills" role="group" aria-label="總期數快選">
                {LOAN_PERIOD_PILLS.map((p) => {
                  const on = totalPeriodsText === String(p);
                  return (
                    <button
                      key={p}
                      type="button"
                      className={"tk-ct-pill" + (on ? " is-on" : "")}
                      aria-pressed={on}
                      onClick={() => setTotalPeriodsText(String(p))}
                    >
                      {p} 期
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="tk-ct-field">
              <label className="tk-ct-lbl" htmlFor={`${formId}-loan-paid`}>
                <span>已還期數</span>
              </label>
              <input
                id={`${formId}-loan-paid`}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                className="techo-input tk-ct-in is-latin"
                placeholder="0"
                value={paidPeriodsText}
                onChange={(e) => setPaidPeriodsText(e.target.value.replace(/[^\d]/g, ""))}
              />
            </div>

            <div className="tk-ct-field">
              <span className="tk-ct-lbl">每月固定繳款日</span>
              <Select
                aria-label="每月固定繳款日"
                value={paymentDay}
                options={PAYMENT_DAY_OPTS}
                onChange={(v) => {
                  setPaymentDay(v);
                  if (v && !nextOnTouched) {
                    setNextOn(addMonthsClamp(startOn, 1, Number(v)));
                  }
                }}
              />
            </div>

            <div className="tk-ct-field">
              <span className="tk-ct-lbl">下次繳款日</span>
              <ContractDateButton
                label="下次貸款繳款日"
                value={nextOn}
                quick={[{ label: "今天", day: today }]}
                onChange={(day) => {
                  setNextOn(day);
                  setNextOnTouched(true);
                }}
              />
            </div>

            <div className="tk-ct-field">
              <span className="tk-ct-lbl">撥款／起算日</span>
              <ContractDateButton
                label="貸款起算日"
                value={startOn}
                quick={[{ label: "今天", day: today }]}
                onChange={setStartOn}
              />
            </div>

            <div className="tk-ct-field">
              <label className="tk-ct-lbl" htmlFor={`${formId}-loan-pmt`}>
                <span>核定每期應繳總額（選填）</span>
                <em>留空自動依公式試算</em>
              </label>
              <MaskedMoneyInput
                id={`${formId}-loan-pmt`}
                ariaLabel="核定每期應繳總額"
                value={paymentText}
                onChange={setPaymentText}
                currency={currency}
                decimals={dec}
                masked={masked}
                placeholder="選填"
              />
            </div>
          </div>

          {loanPreview && (
            <p className="tk-ct-hint" aria-live="polite">
              即時試算下期約繳：{" "}
              <b>{formatContractMoney(loanPreview.totalOutflowMinor, currency, dec, masked)}</b>
              {!masked && (
                <>
                  （本金 {formatContractMoney(loanPreview.principalMinor, currency, dec, false)} ＋ 利息{" "}
                  {formatContractMoney(loanPreview.interestMinor, currency, dec, false)}）
                </>
              )}
            </p>
          )}
        </div>
      )}

      {/* ───────── 帳戶連動、收支分類、路線與備註 ───────── */}
      <div className="tk-ct-fieldset">
        <p className="tk-ct-sec-lbl">帳戶連動與歸屬</p>
        <div className="tk-ct-grid2">
          <div className="tk-ct-field is-full">
            <span className="tk-ct-lbl">
              <span>
                {kind === "deposit"
                  ? "對應定存帳戶"
                  : kind === "loan"
                    ? "對應貸款負債帳戶"
                    : "保單價值帳戶（儲蓄險選填）"}
              </span>
            </span>
            <Select
              aria-label="對應合約帳戶"
              value={contractAccountChoice}
              options={contractAccountOptions}
              onChange={(v) => {
                setContractAcctTouched(true);
                setContractAccountChoice(v);
              }}
            />
          </div>

          <div className="tk-ct-field">
            <span className="tk-ct-lbl">
              {kind === "deposit"
                ? "往來／轉入活存帳戶"
                : kind === "insurance"
                  ? "保費扣款帳戶"
                  : "還款扣款帳戶"}
            </span>
            <Select
              aria-label="往來或扣款帳戶"
              value={linkedAccountId}
              options={linkedAccountOptions}
              onChange={setLinkedAccountId}
            />
          </div>

          <div className="tk-ct-field">
            <span className="tk-ct-lbl">
              {kind === "deposit" ? "利息收入分類" : kind === "insurance" ? "保費支出分類" : "貸款利息分類"}
            </span>
            <Select
              aria-label="收支分類"
              value={categoryId}
              options={categoryOptions}
              onChange={setCategoryId}
            />
          </div>

          <div className="tk-ct-field">
            <span className="tk-ct-lbl">關聯路線（選填）</span>
            <div className="tk-ct-route-row">
              {selectedRoute && <RouteRoundel route={selectedRoute} size={20} />}
              <Select
                aria-label="關聯路線"
                value={routeId}
                options={routeOptions}
                onChange={setRouteId}
              />
            </div>
          </div>

          <div className="tk-ct-field">
            <label className="tk-ct-lbl" htmlFor={`${formId}-memo`}>
              <span>備註（選填）</span>
            </label>
            <input
              id={`${formId}-memo`}
              type="text"
              autoComplete="off"
              className="techo-input tk-ct-in"
              placeholder="合約字號、優惠條件或提醒事項…"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
        </div>
      </div>

      {/* ───────── 編輯既有合約：封存與刪除 ───────── */}
      {!isNew && existing && (
        <div className="tk-ct-danger-zone">
          {existing.status === "active" ? (
            <button
              type="button"
              className="ns-btn btn-ghost ns-btn--sm"
              onClick={() => {
                onDone();
                void archiveContract(existing.id);
              }}
            >
              封存合約
            </button>
          ) : (
            <button
              type="button"
              className="ns-btn btn-ghost ns-btn--sm"
              onClick={() => {
                onDone();
                void unarchiveContract(existing.id);
              }}
            >
              {existing.status === "settled" ? "重新啟用合約" : "取消封存"}
            </button>
          )}

          <button
            type="button"
            className="ns-btn btn-ghost ns-btn-danger ns-btn--sm"
            onClick={() => {
              onDone();
              void deleteContract(existing.id);
            }}
          >
            刪除合約
          </button>
        </div>
      )}

      <DialogFoot>
        <button type="button" className="ns-btn btn-ghost ns-tk-dbtn" onClick={onDone}>
          取消
        </button>
        <button type="submit" form={formId} className="ns-btn btn-seal ns-tk-dbtn" disabled={busy}>
          {isNew ? "建立合約" : existing?.status === "settled" ? "儲存並重新啟用" : "儲存變更"}
        </button>
      </DialogFoot>
    </form>
  );
}
