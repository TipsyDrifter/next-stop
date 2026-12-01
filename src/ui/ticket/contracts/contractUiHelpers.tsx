/**
 * contractUiHelpers——長線金融合約匣雙端共用視覺小工具、日期挑選器與隱私遮罩輸入框（v1.43 · 4A）。
 *
 * 嚴守：
 *   - 嚴禁原生 <input type="date">：桌機走共用 <DatePicker anchor />，手機走共用 <MobileDatePicker /> 並掛 useBackLayer
 *   - 嚴守金額隱私遮罩（isTicketAmountMasked → maskedMoneyText）
 */
import { useId, useRef, useState, type KeyboardEvent } from "react";
import {
  categoryForest,
  categoryPath,
  currencySymbol,
  flattenForest,
  maskedMoneyText,
  moneyText,
  parseAmount,
  UNCAT_EXPENSE_ID,
  UNCAT_INCOME_ID,
  type CategoryKind,
  type CategoryRow,
  type CurrencyRow,
} from "../../../domain/ticket";
import { commitCalcInput, hasCalcOperator } from "../../../domain/ticketCalc";
import {
  CONTRACT_KIND_LABEL,
   CONTRACT_STATUS_LABEL,
  DEPOSIT_RENEWAL_LABEL,
  diffDaysYmd,
  type AmortizationKind,
  type ContractKind,
  type ContractRow,
  type DepositRenewalMode,
} from "../../../domain/ticketContract";
import { shortDay } from "../../../domain/ticketView";
import type { NodeRow } from "../../../domain/node";
import { groupRoutesByLine } from "../../notes/useAttachOptions";
import { DatePicker, type DateQuick } from "../../common/DatePicker";
import { MobileDatePicker } from "../../common/MobileDatePicker";
import type { SelectOption } from "../../common/Select";
import { useShell } from "../../mobile/useShell";
import { useBackLayer } from "../../mobile/backStack";
import { TkIcon } from "../TicketLedger";

export const KIND_UI_TAG: Readonly<Record<ContractKind, string>> = {
  deposit: "定期存款",
  insurance: "保險週期",
  loan: "分期貸款",
};

export const AMORTIZATION_SHORT_LABEL: Readonly<Record<AmortizationKind, string>> = {
  equal_payment: "本息平均",
  equal_principal: "本金平均",
  manual: "自訂",
};

export const RENEWAL_SHORT_LABEL: Readonly<Record<DepositRenewalMode, string>> = {
  return: "到期轉回活存",
  rollover_all: "本利續存",
  rollover_principal: "本金續存",
};

export { CONTRACT_KIND_LABEL, CONTRACT_STATUS_LABEL, DEPOSIT_RENEWAL_LABEL };

export function formatYmdSlash(ymd: string | null | undefined): string {
  if (!ymd) return "—";
  return ymd.replace(/-/g, "/");
}

/** 顯示金額（含幣別符號）：遮罩時一律回傳 `NT$ ****` 等標準遮罩字串 */
export function formatContractMoney(
  minor: number,
  currency: string,
  decimals: number,
  masked: boolean,
  opts?: { prefix?: string; withSymbol?: boolean },
): string {
  const withSymbol = opts?.withSymbol ?? true;
  if (masked) {
    return maskedMoneyText(currency, { withSymbol });
  }
  const num = moneyText(Math.abs(minor), decimals);
  const sign = minor < 0 ? "−" : (opts?.prefix ?? "");
  if (!withSymbol) return `${sign}${num}`;
  return `${sign}${currencySymbol(currency)} ${num}`;
}

/** 將最小單位非負整數轉為乾淨的可編輯字串（無千分位逗號） */
export function minorToPlainInput(minor: number, decimals: number): string {
  if (minor <= 0) return "";
  return moneyText(minor, decimals).replace(/,/g, "");
}

/** 解析使用者輸入金額為非負最小單位整數；空白回傳 0，格式錯誤拋 RangeError */
export function parseNonNegMinorInput(
  raw: string,
  cur: Pick<CurrencyRow, "code" | "decimals"> | undefined,
  fieldLabel: string,
): number {
  const trimmed = raw.trim();
  if (trimmed === "") return 0;
  const decimals = cur?.decimals ?? 0;
  const code = cur?.code ?? "TWD";
  const resolved = hasCalcOperator(trimmed)
    ? commitCalcInput(trimmed, { allowNegative: false, decimals })
    : trimmed;
  try {
    const v = parseAmount(resolved, { code, decimals }, { allowNegative: false, allowZero: true });
    if (v < 0) throw new RangeError(`${fieldLabel}不能為負數`);
    return v;
  } catch {
    throw new RangeError(`${fieldLabel}格式有誤，請輸入有效金額`);
  }
}

/** 安全試算用解析：不拋錯，解析失敗時退回 fallback */
export function tryParseNonNegMinor(
  raw: string,
  cur: Pick<CurrencyRow, "code" | "decimals"> | undefined,
  fallback = 0,
): number {
  try {
    return parseNonNegMinorInput(raw, cur, "金額");
  } catch {
    return fallback;
  }
}

export interface ContractDueMeta {
  dueOn: string | null;
  daysUntil: number | null;
  isUrgent: boolean;
  countdownText: string;
  actionLabel: string;
}

/** 計算合約的下次到期／扣款／繳款狀態與按鈕文案 */
export function contractDueMeta(c: ContractRow, today: string): ContractDueMeta {
  const actionLabel =
    c.kind === "deposit" ? "到期入帳…" : c.kind === "insurance" ? "本期扣款…" : "本期還款…";

  if (c.status !== "active") {
    return {
      dueOn: c.maturity_on ?? c.next_on,
      daysUntil: null,
      isUrgent: false,
      countdownText: CONTRACT_STATUS_LABEL[c.status],
      actionLabel,
    };
  }

  const dueOn = c.kind === "deposit" ? (c.maturity_on ?? c.next_on) : c.next_on;
  if (!dueOn) {
    return {
      dueOn: null,
      daysUntil: null,
      isUrgent: false,
      countdownText: c.kind === "deposit" ? "未設到期日" : "未設下次日期",
      actionLabel,
    };
  }

  const days = diffDaysYmd(today, dueOn);
  const isUrgent = days <= 7;

  if (c.kind === "deposit") {
    const ymd = formatYmdSlash(dueOn);
    const countdownText =
      days < 0
        ? `${ymd} 到期 · 已到期 ${Math.abs(days)} 天`
        : days === 0
          ? `${ymd} · 今日到期`
          : `${ymd} 到期 · 剩 ${days} 天`;
    return { dueOn, daysUntil: days, isUrgent, countdownText, actionLabel };
  }

  const md = shortDay(dueOn);
  const verb = c.kind === "insurance" ? "扣款" : "繳款";
  const countdownText =
    days < 0
      ? `下次${verb} ${md}（已到 ${Math.abs(days)} 天）`
      : days === 0
        ? `今日${verb}（${md}）`
        : `下次${verb} ${md}（剩 ${days} 天）`;

  return { dueOn, daysUntil: days, isUrgent, countdownText, actionLabel };
}

export interface ContractProgressMeta {
  pct: number;
  label: string;
}

/** 計算三種合約的進度條百分比與說明字 */
export function contractProgressMeta(c: ContractRow, today: string): ContractProgressMeta {
  if (c.kind === "deposit") {
    const end = c.maturity_on ?? c.next_on;
    if (!end) {
      return { pct: 0, label: `起存 ${formatYmdSlash(c.start_on)}` };
    }
    const totalDays = Math.max(1, diffDaysYmd(c.start_on, end));
    const elapsed = Math.min(totalDays, Math.max(0, diffDaysYmd(c.start_on, today)));
    const pct = c.status === "settled" ? 100 : Math.min(100, Math.max(0, Math.round((elapsed / totalDays) * 100)));
    return {
      pct,
      label: `${formatYmdSlash(c.start_on)} → ${formatYmdSlash(end)}`,
    };
  }

  if (c.kind === "insurance") {
    if (c.total_periods !== null && c.total_periods > 0) {
      const pct = Math.min(100, Math.max(0, Math.round((c.paid_periods / c.total_periods) * 100)));
      return {
        pct,
        label: `已繳 ${c.paid_periods} / ${c.total_periods} 期`,
      };
    }
    return {
      pct: c.paid_periods > 0 ? 100 : 18,
      label: `已繳 ${c.paid_periods} 期 · 續期中`,
    };
  }

  // loan
  const paidMinor = Math.max(0, c.principal_minor - c.remaining_principal_minor);
  const pctByPrincipal =
    c.principal_minor > 0 ? Math.min(100, Math.max(0, Math.round((paidMinor / c.principal_minor) * 100))) : null;
  const pctByPeriods =
    c.total_periods !== null && c.total_periods > 0
      ? Math.min(100, Math.max(0, Math.round((c.paid_periods / c.total_periods) * 100)))
      : 0;
  const pct = c.status === "settled" ? 100 : (pctByPrincipal ?? pctByPeriods);
  const periodPart =
    c.total_periods !== null && c.total_periods > 0
      ? `已還 ${c.paid_periods} / ${c.total_periods} 期`
      : `已還 ${c.paid_periods} 期`;
  return {
    pct,
    label: `${periodPart} · 已清償 ${pct}%`,
  };
}

/** 建立收支分類下拉選單選項（含多層路徑縮排，保留當前已選分類） */
export function buildCategorySelectOptions(
  categories: readonly CategoryRow[],
  catById: Readonly<Record<string, CategoryRow>>,
  kind: CategoryKind,
  currentId: string | null,
): SelectOption[] {
  const uncatId = kind === "income" ? UNCAT_INCOME_ID : UNCAT_EXPENSE_ID;
  const nodes = flattenForest(categoryForest(categories, kind, { includeArchived: false }));
  const opts: SelectOption[] = nodes.map((n) => {
    const path = categoryPath(n.cat, catById).map((x) => x.name).join(" › ");
    const indent = n.depth > 0 ? `${"　".repeat(n.depth)}› ` : "";
    return {
      value: n.cat.id,
      label: `${indent}${n.cat.name}`,
      title: path,
    };
  });
  if (!opts.some((o) => o.value === uncatId)) {
    opts.push({ value: uncatId, label: "未分類" });
  }
  if (currentId && !opts.some((o) => o.value === currentId)) {
    const cur = catById[currentId];
    if (cur && cur.deleted_at === null && cur.kind === kind) {
      const path = categoryPath(cur, catById).map((x) => x.name).join(" › ");
      opts.push({ value: cur.id, label: `${path}（已封存）` });
    }
  }
  return opts;
}

/** 建立關聯路線下拉選單選項（依幹線分組，保留當前已選路線） */
export function buildRouteSelectOptions(
  liveRoutes: readonly NodeRow[],
  liveLines: readonly NodeRow[],
  allRoutes: readonly NodeRow[],
  currentRouteId: string | null,
): SelectOption[] {
  const opts: SelectOption[] = [{ value: "", label: "不掛載路線" }];
  const groups = groupRoutesByLine(liveRoutes, liveLines);
  for (const g of groups) {
    for (const r of g.routes) {
      opts.push({
        value: r.id,
        label: r.code ? `${r.code} · ${r.name}` : r.name,
        group: g.header,
      });
    }
  }
  if (currentRouteId && !opts.some((o) => o.value === currentRouteId)) {
    const cur = allRoutes.find((r) => r.id === currentRouteId && r.deleted_at === null);
    if (cur) {
      opts.push({
        value: cur.id,
        label: `${cur.code ? `${cur.code} · ` : ""}${cur.name}（已到站）`,
      });
    }
  }
  return opts;
}

/* ───────── 雙端共用自訂日曆挑選按鈕（零原生 input[type="date"]） ───────── */

export interface ContractDateButtonProps {
  label: string;
  value: string | null;
  onChange(day: string): void;
  onClear?(): void;
  clearLabel?: string;
  min?: string;
  max?: string;
  quick?: readonly DateQuick[];
  placeholder?: string;
}

export function ContractDateButton({
  label,
  value,
  onChange,
  onClear,
  clearLabel = "清除",
  min,
  max,
  quick = [],
  placeholder = "選擇日期",
}: ContractDateButtonProps) {
  const shell = useShell();
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const backId = "ticket.contract.date." + useId();

  useBackLayer(
    backId,
    open && shell === "mobile",
    () => setOpen(false),
    "dialog",
  );

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={"tk-ct-datebtn" + (!value ? " is-empty" : "")}
        aria-label={`${label}：${value ? formatYmdSlash(value) : placeholder}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-pop-toggle
        onClick={() => setOpen((o) => !o)}
      >
        <span>{value ? formatYmdSlash(value) : placeholder}</span>
        <TkIcon name="caret" size={11} />
      </button>

      {open &&
        (shell === "mobile" ? (
          <MobileDatePicker
            title={label}
            value={value}
            min={min}
            max={max}
            quick={quick}
            backId={backId}
            backKind="dialog"
            onPick={(day) => {
              setOpen(false);
              if (day) onChange(day);
            }}
            onClear={
              onClear
                ? () => {
                    setOpen(false);
                    onClear();
                  }
                : undefined
            }
            clearLabel={clearLabel}
            onClose={() => setOpen(false)}
          />
        ) : (
          <DatePicker
            label={label}
            value={value}
            markValue
            min={min}
            max={max}
            quick={quick}
            anchor={btnRef.current}
            onPick={(day) => {
              setOpen(false);
              if (day) onChange(day);
            }}
            onClear={
              onClear
                ? () => {
                    setOpen(false);
                    onClear();
                  }
                : undefined
            }
            clearLabel={clearLabel}
            onClose={() => setOpen(false)}
          />
        ))}
    </>
  );
}

/* ───────── 支援隱私遮罩與算式求值的金額輸入框 ───────── */

export interface MaskedMoneyInputProps {
  value: string;
  onChange(next: string): void;
  currency: string;
  decimals: number;
  masked: boolean;
  ariaLabel: string;
  placeholder?: string;
  autoFocus?: boolean;
  id?: string;
}

export function MaskedMoneyInput({
  value,
  onChange,
  currency,
  decimals,
  masked,
  ariaLabel,
  placeholder = "0",
  autoFocus = false,
  id,
}: MaskedMoneyInputProps) {
  const [focused, setFocused] = useState(false);

  const displayValue = (() => {
    if (focused) return value;
    if (masked && value.trim() !== "") return maskedMoneyText(currency, { withSymbol: false });
    if (value.trim() === "") return "";
    try {
      const v = parseAmount(value, { code: currency, decimals }, { allowNegative: false, allowZero: true });
      return moneyText(v, decimals);
    } catch {
      return value;
    }
  })();

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "=" && hasCalcOperator(value)) {
      e.preventDefault();
      e.stopPropagation();
      onChange(commitCalcInput(value, { allowNegative: false, decimals }));
    }
  };

  return (
    <input
      id={id}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      autoFocus={autoFocus}
      className="techo-input tk-ct-in is-money"
      aria-label={ariaLabel}
      placeholder={masked && !focused ? maskedMoneyText(currency, { withSymbol: false }) : placeholder}
      value={displayValue}
      onFocus={(e) => {
        setFocused(true);
        const raw = value;
        requestAnimationFrame(() => {
          if (document.activeElement === e.target && raw) {
            (e.target as HTMLInputElement).select?.();
          }
        });
      }}
      onBlur={() => {
        setFocused(false);
        if (hasCalcOperator(value)) {
          onChange(commitCalcInput(value, { allowNegative: false, decimals }));
        }
      }}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
    />
  );
}
