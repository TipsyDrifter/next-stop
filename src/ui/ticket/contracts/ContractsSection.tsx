/**
 * ContractsSection——帳戶頁〈長線合約匣〉雙殼主區塊（v1.43 · 4A）。
 *
 * 落點：桌機 AccountsView 與手機 MobileAccountsView，「帳戶群組」下方、「已封存帳戶」上方。
 * 嚴守：
 *   - 平面手帳紙卡、襯線金額大字 tabular-nums、零 hover 上浮位移
 *   - 嚴守金額隱私遮罩（isTicketAmountMasked → maskedMoneyText）
 *   - 支援 focusedContractId 自動展開收合區、平滑捲動與溫和高亮聚焦動畫
 */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { isTicketAmountMasked, useTicketStore } from "../../../store/ticketStore";
import { useNodeStore } from "../../../store/nodeStore";
import { useUiStore } from "../../../store/uiStore";
import { todayKey } from "../../../lib/date";
import {
  bareName,
  categoryLabel,
  mainCurrencyOf,
  maskedMoneyText,
  moneyText,
  UNCAT_EXPENSE_ID,
  UNCAT_INCOME_ID,
} from "../../../domain/ticket";
import {
  CONTRACT_STATUS_LABEL,
  cycleMonthsLabel,
  estimateDepositSettlement,
  estimateLoanSettlement,
  type ContractKind,
  type ContractRow,
} from "../../../domain/ticketContract";
import { RouteRoundel } from "../../common/RouteRoundel";
import { PopMenu, type PopMenuItem } from "../../common/PopMenu";
import { MSheet, MSheetItem } from "../../common/MSheet";
import { rowContextMenu } from "../../common/contextMenu";
import { IconDots, IconPlus } from "../../common/icons";
import { acctLabel } from "../TicketLedger";
import {
  AMORTIZATION_SHORT_LABEL,
  contractDueMeta,
  contractProgressMeta,
  formatContractMoney,
  KIND_UI_TAG,
  RENEWAL_SHORT_LABEL,
} from "./contractUiHelpers";
import "../ticket-contracts.css";

type FilterKey = "all" | ContractKind;

const FILTER_TABS: readonly { key: FilterKey; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "deposit", label: "定期存款" },
  { key: "insurance", label: "保險週期" },
  { key: "loan", label: "分期貸款" },
];

export interface ContractsSectionProps {
  shell: "desktop" | "mobile";
}

export function ContractsSection({ shell }: ContractsSectionProps) {
  const contracts = useTicketStore((s) => s.contracts);
  const focusedContractId = useTicketStore((s) => s.focusedContractId);
  const focusContract = useTicketStore((s) => s.focusContract);
  const openContractEditor = useTicketStore((s) => s.openContractEditor);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const today = todayKey(dayStartHour);

  const [filter, setFilter] = useState<FilterKey>("all");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const secRef = useRef<HTMLElement>(null);

  const aliveContracts = useMemo(
    () => contracts.filter((c) => c.deleted_at === null),
    [contracts],
  );
  const activeContracts = useMemo(
    () => aliveContracts.filter((c) => c.status === "active"),
    [aliveContracts],
  );
  const inactiveContracts = useMemo(
    () => aliveContracts.filter((c) => c.status === "settled" || c.status === "archived"),
    [aliveContracts],
  );

  const kindCounts = useMemo(() => {
    const counts: Record<ContractKind, number> = { deposit: 0, insurance: 0, loan: 0 };
    for (const c of activeContracts) counts[c.kind]++;
    return counts;
  }, [activeContracts]);

  const distinctKinds = useMemo(
    () => (["deposit", "insurance", "loan"] as const).filter((k) => kindCounts[k] > 0).length,
    [kindCounts],
  );
  const showFilterRow = activeContracts.length >= 2 || distinctKinds >= 2;

  const effectiveFilter: FilterKey =
    filter !== "all" && kindCounts[filter] === 0 ? "all" : filter;

  const visibleActive = useMemo(
    () =>
      effectiveFilter === "all"
        ? activeContracts
        : activeContracts.filter((c) => c.kind === effectiveFilter),
    [activeContracts, effectiveFilter],
  );

  const urgentCount = useMemo(
    () => activeContracts.filter((c) => contractDueMeta(c, today).isUrgent).length,
    [activeContracts, today],
  );

  // 提醒與同步跳轉聚焦：自動展開已結清區、解除過濾並平滑捲動＋溫和高亮
  useEffect(() => {
    if (!focusedContractId) return;
    const target = aliveContracts.find((c) => c.id === focusedContractId);
    if (!target) {
      focusContract(null);
      return;
    }
    if (target.status !== "active") {
      setDrawerOpen(true);
    } else if (effectiveFilter !== "all" && target.kind !== effectiveFilter) {
      setFilter("all");
    }
    setHighlightId(target.id);
    focusContract(null);

    const scrollTimer = window.setTimeout(() => {
      const el = secRef.current?.querySelector<HTMLElement>(`[data-contract-id="${target.id}"]`);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 60);
    const clearTimer = window.setTimeout(() => {
      setHighlightId((cur) => (cur === target.id ? null : cur));
    }, 2300);
    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(clearTimer);
    };
  }, [focusedContractId, aliveContracts, effectiveFilter, focusContract]);

  const presetKind = effectiveFilter === "all" ? undefined : effectiveFilter;

  return (
    <section ref={secRef} className="tk-ct-sec" aria-label="長線合約匣">
      <div className="tk-ct-head">
        <div className="tk-ct-title-grp">
          <h3 className="tk-ct-title">長線合約匣</h3>
          {activeContracts.length > 0 && (
            <span className="tk-ct-count" aria-label={`進行中 ${activeContracts.length} 份`}>
              {activeContracts.length}
            </span>
          )}
          {urgentCount > 0 && (
            <span className="tk-ct-urgent-pill">
              {urgentCount} 份近期到期／待扣款
            </span>
          )}
        </div>
        <div className="tk-ct-head-right">
          <button
            type="button"
            className="ns-btn btn-ghost ns-btn--sm"
            onClick={() => openContractEditor(null, presetKind)}
          >
            <IconPlus size={13} />
            新增合約
          </button>
        </div>
      </div>

      {showFilterRow && (
        <div className="tk-ct-filters" role="group" aria-label="篩選合約種類">
          {FILTER_TABS.map((t) => {
            const cnt = t.key === "all" ? activeContracts.length : kindCounts[t.key];
            if (t.key !== "all" && cnt === 0) return null;
            const on = effectiveFilter === t.key;
            return (
              <button
                key={t.key}
                type="button"
                className={"tk-ct-fchip" + (on ? " is-on" : "")}
                aria-pressed={on}
                onClick={() => setFilter(t.key)}
              >
                {t.label}
                <small>{cnt}</small>
              </button>
            );
          })}
        </div>
      )}

      {activeContracts.length === 0 ? (
        <div className="tk-ct-empty-strip">
          <p>集中管理長年期定存到期、保單續期與貸款本息攤還，不干擾日常記帳</p>
          <button
            type="button"
            className="ns-btn btn-ghost ns-btn--sm"
            onClick={() => openContractEditor(null)}
          >
            <IconPlus size={13} />
            新增定存／保單／貸款
          </button>
        </div>
      ) : (
        <ul className="tk-ct-list">
          {visibleActive.map((c) => (
            <li key={c.id}>
              <ContractCard
                contract={c}
                shell={shell}
                today={today}
                highlighted={highlightId === c.id}
              />
            </li>
          ))}
        </ul>
      )}

      {inactiveContracts.length > 0 && (
        <div className="tk-ct-drawer">
          <button
            type="button"
            className="tk-ct-drawer-tog"
            aria-expanded={drawerOpen}
            onClick={() => setDrawerOpen((o) => !o)}
          >
            已結清與封存合約（{inactiveContracts.length}） {drawerOpen ? "▾" : "▸"}
          </button>
          {drawerOpen && (
            <ul className="tk-ct-list">
              {inactiveContracts.map((c) => (
                <li key={c.id}>
                  <ContractCard
                    contract={c}
                    shell={shell}
                    today={today}
                    highlighted={highlightId === c.id}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

/* ───────── 單張手帳質感合約卡 ───────── */

interface ContractCardProps {
  contract: ContractRow;
  shell: "desktop" | "mobile";
  today: string;
  highlighted: boolean;
}

function ContractCard({ contract: c, shell, today, highlighted }: ContractCardProps) {
  const accounts = useTicketStore((s) => s.accounts);
  const accById = useTicketStore((s) => s.accById);
  const catById = useTicketStore((s) => s.catById);
  const curByCode = useTicketStore((s) => s.curByCode);
  const currencies = useTicketStore((s) => s.currencies);
  const masked = useTicketStore(isTicketAmountMasked);
  const routes = useNodeStore((s) => s.routes);
  const store = useTicketStore.getState;

  const [menuAt, setMenuAt] = useState<HTMLElement | null>(null);
  const menuBackId = "ticket.contract.cardmenu." + useId();

  const mainCode = mainCurrencyOf(currencies);
  const dec = curByCode[c.currency]?.decimals ?? 0;
  const isActive = c.status === "active";
  const due = contractDueMeta(c, today);
  const prog = contractProgressMeta(c, today);
  const route = c.route_id ? (routes.find((r) => r.id === c.route_id && r.deleted_at === null) ?? null) : null;

  const contractAcc = c.contract_account_id ? accById[c.contract_account_id] : undefined;
  const linkedAcc = c.linked_account_id ? accById[c.linked_account_id] : undefined;
  const contractAccName =
    contractAcc && contractAcc.deleted_at === null ? acctLabel(contractAcc, accounts) : null;
  const linkedAccName =
    linkedAcc && linkedAcc.deleted_at === null ? acctLabel(linkedAcc, accounts) : null;

  const cat = c.category_id && c.category_id !== UNCAT_EXPENSE_ID && c.category_id !== UNCAT_INCOME_ID
    ? catById[c.category_id]
    : undefined;
  const catText = cat && cat.deleted_at === null ? categoryLabel(cat, catById) || bareName(cat.name) : null;

  // 三種卡片專屬數字與副標
  const headline = (() => {
    if (c.kind === "deposit") {
      const plan = estimateDepositSettlement(c, today);
      const acctDesc =
        contractAccName && linkedAccName && contractAcc?.id !== linkedAcc?.id
          ? `${contractAccName} → ${linkedAccName}`
          : contractAccName ?? linkedAccName ?? "合約匣獨立追蹤";
      return {
        amountLabel: "定存本金",
        primaryMinor: c.principal_minor,
        subNode:
          plan.interestMinor > 0 ? (
            <span className="tk-ct-sub-amt">
              預計到期毛利{" "}
              <b className={!masked ? "is-pos" : undefined}>
                {formatContractMoney(plan.interestMinor, c.currency, dec, masked, { prefix: "＋" })}
              </b>
            </span>
          ) : null,
        acctDesc,
        btnHint: null as string | null,
      };
    }

    if (c.kind === "insurance") {
      const acctDesc =
        linkedAccName && contractAccName && linkedAcc?.id !== contractAcc?.id
          ? `${linkedAccName} → ${contractAccName}`
          : [linkedAccName ?? contractAccName ?? "未指定扣款戶", catText].filter(Boolean).join(" · ");
      return {
        amountLabel: "每期保費",
        primaryMinor: c.payment_minor,
        subNode: null,
        acctDesc,
        btnHint: null as string | null,
      };
    }

    // loan
    const loanPlan = estimateLoanSettlement(c, today);
    const acctDesc = contractAccName
      ? linkedAccName
        ? `${linkedAccName} → ${contractAccName}`
        : contractAccName
      : linkedAccName
        ? `${linkedAccName} · 獨立追蹤`
        : "獨立追蹤";
    const splitHint = masked
      ? `本期約 ${maskedMoneyText(c.currency)}`
      : `本期約 本金 ${moneyText(loanPlan.principalMinor, dec)} ＋ 利息 ${moneyText(loanPlan.interestMinor, dec)}`;
    return {
      amountLabel: "剩餘本金",
      primaryMinor: c.remaining_principal_minor,
      subNode: (
        <span className="tk-ct-sub-amt">
          總本金 <b>{formatContractMoney(c.principal_minor, c.currency, dec, masked)}</b>
        </span>
      ),
      acctDesc,
      btnHint: isActive ? splitHint : null,
    };
  })();

  const items: PopMenuItem[] = isActive
    ? [
        { key: "settle", label: due.actionLabel, onSelect: () => store().openContractSettle(c.id) },
        { key: "edit", label: "編輯合約…", onSelect: () => store().openContractEditor(c.id) },
        { key: "archive", label: "封存合約", cut: true, onSelect: () => void store().archiveContract(c.id) },
        { key: "delete", label: "刪除合約", danger: true, onSelect: () => void store().deleteContract(c.id) },
      ]
      : [
          { key: "edit", label: c.status === "settled" ? "重新設定…" : "檢視／編輯…", onSelect: () => store().openContractEditor(c.id) },
          ...(c.status === "archived"
            ? [{ key: "unarchive", label: "取消封存", onSelect: () => void store().unarchiveContract(c.id) }]
            : []),
          { key: "delete", label: "刪除合約", cut: true, danger: true, onSelect: () => void store().deleteContract(c.id) },
        ];

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      store().openContractEditor(c.id);
    }
  };

  const primaryText = masked
    ? maskedMoneyText(c.currency)
    : moneyText(headline.primaryMinor, dec);

  return (
    <>
      <div
        data-contract-id={c.id}
        className={
          "tk-ct-card" +
          (!isActive ? " is-inactive" : "") +
          (highlighted ? " is-focused" : "")
        }
        role="button"
        tabIndex={0}
        aria-label={`${KIND_UI_TAG[c.kind]} ${c.name}：${headline.amountLabel} ${masked ? "已遮罩" : `${primaryText} ${c.currency}`}`}
        onClick={() => store().openContractEditor(c.id)}
        onKeyDown={onKeyDown}
        onContextMenu={
          shell === "desktop"
            ? rowContextMenu(() => ({
                overline: { zh: KIND_UI_TAG[c.kind], latin: "Contract" },
                label: `${c.name} 的動作`,
                items,
              }))
            : undefined
        }
      >
        {/* 頂列 */}
        <div className="tk-ct-top">
          <span className={`tk-ct-kind-tag is-${c.kind}`}>{KIND_UI_TAG[c.kind]}</span>
          <span className="tk-ct-name" title={c.name}>
            {c.name}
          </span>
          {c.kind === "deposit" && c.rate_text && (
            <span className="tk-ct-chip is-rate">{c.rate_text}%</span>
          )}
          {c.kind === "insurance" && (
            <span className="tk-ct-chip">{cycleMonthsLabel(c.cycle_months)}</span>
          )}
          {c.kind === "loan" && (
            <>
              {c.rate_text && <span className="tk-ct-chip is-rate">{c.rate_text}%</span>}
              <span className="tk-ct-chip">{AMORTIZATION_SHORT_LABEL[c.amortization_kind]}</span>
            </>
          )}
          {!isActive && (
            <span className="tk-ct-chip">{CONTRACT_STATUS_LABEL[c.status]}</span>
          )}
          <div className="tk-ct-top-end">
            {route && <RouteRoundel route={route} size={18} title={`關聯路線：${route.name}`} />}
            <button
              type="button"
              className="ns-iconbtn is-dim"
              aria-label={`更多動作：${c.name}`}
              title={items.map((it) => it.label).join("、")}
              aria-haspopup="menu"
              aria-expanded={menuAt !== null}
              onClick={(e) => {
                e.stopPropagation();
                const btn = e.currentTarget;
                setMenuAt((cur) => (cur ? null : btn));
              }}
              onKeyDown={(e) => e.stopPropagation()}
            >
              <IconDots />
            </button>
          </div>
        </div>

        {/* 主數字與動作鈕 */}
        <div className="tk-ct-main">
          <div className="tk-ct-nums">
            <div className="tk-ct-amt-line">
              <span className="tk-ct-amt-lbl">{headline.amountLabel}</span>
              <span className="tk-ct-amt">
                {primaryText}
                {!masked && (c.currency !== mainCode || c.kind === "deposit") && (
                  <small>{c.currency}</small>
                )}
              </span>
              {headline.subNode}
            </div>
            <div className="tk-ct-acct-line">
              <span>{headline.acctDesc}</span>
            </div>
          </div>

          <div className="tk-ct-act-col" onClick={(e) => e.stopPropagation()}>
            {isActive ? (
              <>
                {headline.btnHint && <span className="tk-ct-act-hint">{headline.btnHint}</span>}
                <button
                  type="button"
                  className={`ns-btn ns-btn--sm ${due.isUrgent ? "btn-seal" : "btn-ghost"}`}
                  title={headline.btnHint ?? due.actionLabel}
                  onClick={(e) => {
                    e.stopPropagation();
                    store().openContractSettle(c.id);
                  }}
                  onKeyDown={(e) => e.stopPropagation()}
                >
                  {due.actionLabel}
                </button>
              </>
            ) : c.status === "settled" ? (
              <button
                type="button"
                className="ns-btn ns-btn--sm btn-ghost"
                onClick={(e) => {
                  e.stopPropagation();
                  store().openContractEditor(c.id);
                }}
                onKeyDown={(e) => e.stopPropagation()}
              >
                重新設定
              </button>
            ) : (
              <button
                type="button"
                className="ns-btn ns-btn--sm btn-ghost"
                onClick={(e) => {
                  e.stopPropagation();
                  void store().unarchiveContract(c.id);
                }}
                onKeyDown={(e) => e.stopPropagation()}
              >
                取消封存
              </button>
            )}
          </div>
        </div>

        {/* 進度條與狀態底列 */}
        <div className="tk-ct-prog-wrap">
          <div
            className={
              "tk-ct-bar" +
              (c.kind === "deposit" ? " is-deposit" : "") +
              (due.isUrgent ? " is-urgent" : "")
            }
            role="progressbar"
            aria-valuenow={prog.pct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={prog.label}
          >
            <i style={{ width: `${prog.pct}%` }} />
          </div>
          <div className="tk-ct-foot-meta">
            <span>{prog.label}</span>
            <span className={"tk-ct-due-txt" + (due.isUrgent ? " is-urgent" : "")}>
              <span>{due.countdownText}</span>
              {c.kind === "deposit" && isActive && (
                <span className="tk-ct-renewal-badge">{RENEWAL_SHORT_LABEL[c.renewal_mode]}</span>
              )}
            </span>
          </div>
        </div>
      </div>

      {menuAt &&
        (shell === "mobile" ? (
          <MSheet
            list
            title={c.name}
            onClose={() => setMenuAt(null)}
            backId={menuBackId}
            backKind="sheet"
          >
            {items.map((it) => (
              <MSheetItem
                key={it.key}
                danger={it.danger}
                cut={it.cut}
                onClick={() => {
                  setMenuAt(null);
                  it.onSelect();
                }}
              >
                {it.label}
              </MSheetItem>
            ))}
          </MSheet>
        ) : (
          <PopMenu
            anchor={menuAt}
            overline={{ zh: KIND_UI_TAG[c.kind], latin: "Contract" }}
            label={`${c.name} 的動作`}
            items={items}
            onClose={() => setMenuAt(null)}
          />
        ))}
    </>
  );
}
