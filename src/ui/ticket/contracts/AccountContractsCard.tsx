/**
 * AccountContractsCard——單一帳戶詳情「關聯金融合約」小卡（v1.43 · 4A）。
 *
 * 僅掛入：
 *   - 桌機 TicketPanel.tsx 的 AcctCard（單一帳戶檢視側板）
 *   - 手機 MobileAccountPage.tsx（單一帳戶全螢幕詳情頁）
 * 絕對與日常記帳表單（BigTicket ／ MobileEntryForm）100% 隔離。
 */
import { useMemo } from "react";
import { isTicketAmountMasked, useTicketStore } from "../../../store/ticketStore";
import { useUiStore } from "../../../store/uiStore";
import { todayKey } from "../../../lib/date";
import { CONTRACT_KIND_LABEL, contractDueMeta, formatContractMoney } from "./contractUiHelpers";
import "../ticket-contracts.css";

export interface AccountContractsCardProps {
  accountId: string;
  shell: "desktop" | "mobile";
}

export function AccountContractsCard({ accountId, shell }: AccountContractsCardProps) {
  const contracts = useTicketStore((s) => s.contracts);
  const curByCode = useTicketStore((s) => s.curByCode);
  const masked = useTicketStore(isTicketAmountMasked);
  const openContractSettle = useTicketStore((s) => s.openContractSettle);
  const openContractEditor = useTicketStore((s) => s.openContractEditor);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const today = todayKey(dayStartHour);

  const related = useMemo(
    () =>
      contracts.filter(
        (c) =>
          c.deleted_at === null &&
          c.status === "active" &&
          (c.contract_account_id === accountId || c.linked_account_id === accountId),
      ),
    [contracts, accountId],
  );

  if (related.length === 0) return null;

  return (
    <section
      className={"tk-ct-acct-sec" + (shell === "desktop" ? " is-desk" : "")}
      aria-label="關聯金融合約"
    >
      <div className="tk-ct-acct-hd">
        <span className="tk-ct-acct-over">關聯金融合約</span>
        <span className="tk-ct-count">{related.length}</span>
      </div>
      <ul className="tk-ct-acct-items">
        {related.map((c) => {
          const dec = curByCode[c.currency]?.decimals ?? 0;
          const due = contractDueMeta(c, today);
          const amtMinor =
            c.kind === "loan"
              ? c.remaining_principal_minor
              : c.kind === "deposit"
                ? c.principal_minor
                : c.payment_minor;
          const amtLabel =
            c.kind === "loan" ? "剩餘本金" : c.kind === "deposit" ? "定存本金" : "每期保費";

          return (
            <li key={c.id} className="tk-ct-acct-item">
              <div className="tk-ct-acct-row1">
                <span className={`tk-ct-kind-tag is-${c.kind}`}>{CONTRACT_KIND_LABEL[c.kind]}</span>
                <span className="nm" title={c.name}>
                  {c.name}
                </span>
                {c.rate_text && <span className="tk-ct-chip is-rate">{c.rate_text}%</span>}
              </div>
              <div className="tk-ct-acct-row2">
                <span>
                  {amtLabel} <b>{formatContractMoney(amtMinor, c.currency, dec, masked)}</b>
                </span>
                <span className={due.isUrgent ? "tk-ct-due-txt is-urgent" : "tk-ct-due-txt"}>
                  {due.countdownText}
                </span>
              </div>
              <div className="tk-ct-acct-acts">
                <button
                  type="button"
                  className="ns-btn ns-btn--sm btn-ghost"
                  onClick={() => openContractEditor(c.id)}
                >
                  編輯
                </button>
                <button
                  type="button"
                  className={`ns-btn ns-btn--sm ${due.isUrgent ? "btn-seal" : "btn-ghost"}`}
                  onClick={() => openContractSettle(c.id)}
                >
                  {due.actionLabel}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
