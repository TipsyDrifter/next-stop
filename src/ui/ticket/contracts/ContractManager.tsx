/**
 * ContractManager——管帳視窗〈合約〉分籤本體（v1.43 · 4A；雙端共用）。
 *
 * 採用共用 ManagerList ＋ ManagerRow ＋ useDragReorder：
 *   - 進行中合約支援拖曳或 Alt+↑/↓ 調整順序、行內改名、一鍵「結算…／編輯／封存／刪除」
 *   - 下方收合抽屜列出已結清與封存合約（可重新啟用或刪除）
 *   - 底部提供「＋ 新增定期存款 ／ ＋ 新增保險合約 ／ ＋ 新增分期貸款」快捷入口
 */
import { useMemo, useState } from "react";
import { isTicketAmountMasked, useTicketStore } from "../../../store/ticketStore";
import { useNodeStore } from "../../../store/nodeStore";
import { useUiStore } from "../../../store/uiStore";
import { todayKey } from "../../../lib/date";
import { CONTRACT_KIND_LABEL, CONTRACT_STATUS_LABEL, type ContractRow } from "../../../domain/ticketContract";
import { ManagerList, ManagerRow, type PopMenuItem } from "../../common/ManagerRow";
import { indexOfAnchor, useDragReorder } from "../../common/dragReorder";
import { RouteRoundel } from "../../common/RouteRoundel";
import { IconPlus } from "../../common/icons";
import { contractDueMeta, formatContractMoney } from "./contractUiHelpers";
import "../ticket-contracts.css";

export interface ContractManagerProps {
  shell: "desktop" | "mobile";
  onDone(): void;
}

export function ContractManager({ shell: _shell, onDone: _onDone }: ContractManagerProps) {
  const contracts = useTicketStore((s) => s.contracts);
  const curByCode = useTicketStore((s) => s.curByCode);
  const masked = useTicketStore(isTicketAmountMasked);
  const openContractEditor = useTicketStore((s) => s.openContractEditor);
  const openContractSettle = useTicketStore((s) => s.openContractSettle);
  const updateContract = useTicketStore((s) => s.updateContract);
  const moveContractTo = useTicketStore((s) => s.moveContractTo);
  const archiveContract = useTicketStore((s) => s.archiveContract);
  const unarchiveContract = useTicketStore((s) => s.unarchiveContract);
  const deleteContract = useTicketStore((s) => s.deleteContract);
  const routes = useNodeStore((s) => s.routes);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const today = todayKey(dayStartHour);

  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [inactiveOpen, setInactiveOpen] = useState(false);

  const alive = useMemo(() => contracts.filter((c) => c.deleted_at === null), [contracts]);
  const activeList = useMemo(() => alive.filter((c) => c.status === "active"), [alive]);
  const inactiveList = useMemo(
    () => alive.filter((c) => c.status === "settled" || c.status === "archived"),
    [alive],
  );

  useDragReorder({
    root,
    items: activeList.map((c) => ({ id: c.id })),
    onDrop: (ids, place) => {
      if (place.kind !== "slot") return;
      const latest = useTicketStore
        .getState()
        .contracts.filter((c) => c.deleted_at === null && c.status === "active")
        .map((c) => c.id);
      const at = indexOfAnchor(latest, ids[0], place);
      if (at === null) return;
      void moveContractTo(ids[0], at);
    },
  });

  const summaryTextOf = (c: ContractRow): string => {
    const dec = curByCode[c.currency]?.decimals ?? 0;
    const amtMinor =
      c.kind === "loan"
        ? c.remaining_principal_minor
        : c.kind === "deposit"
          ? c.principal_minor
          : c.payment_minor;
    const amt = formatContractMoney(amtMinor, c.currency, dec, masked);
    if (c.status !== "active") {
      return `${amt} · ${CONTRACT_STATUS_LABEL[c.status]}`;
    }
    const due = contractDueMeta(c, today);
    return `${amt} · ${due.countdownText}`;
  };

  const activeMenuOf = (c: ContractRow): PopMenuItem[] => {
    const due = contractDueMeta(c, today);
    return [
      { key: "settle", label: due.actionLabel, onSelect: () => openContractSettle(c.id) },
      { key: "edit", label: "編輯設定…", onSelect: () => openContractEditor(c.id) },
      { key: "archive", label: "封存", cut: true, onSelect: () => void archiveContract(c.id) },
      { key: "delete", label: "刪除", danger: true, onSelect: () => void deleteContract(c.id) },
    ];
  };

  const inactiveMenuOf = (c: ContractRow): PopMenuItem[] => [
    {
      key: "edit",
      label: c.status === "settled" ? "重新設定…" : "編輯設定…",
      onSelect: () => openContractEditor(c.id),
    },
    ...(c.status === "archived"
      ? [
          {
            key: "unarchive",
            label: "取消封存",
            onSelect: () => void unarchiveContract(c.id),
          },
        ]
      : []),
    { key: "delete", label: "刪除", danger: true, cut: true, onSelect: () => void deleteContract(c.id) },
  ];

  return (
    <div className="ns-tk-dialog tk-ct-mgr">
      {activeList.length === 0 ? (
        <p className="ns-tk-dhint">
          尚無進行中的金融合約。可將長年期定存、年繳保單或分期貸款收納於此，到期或扣款時一鍵試算入帳。
        </p>
      ) : (
        <div ref={setRoot}>
          <ManagerList label="進行中金融合約">
            {activeList.map((c, i) => {
              const due = contractDueMeta(c, today);
              const route = c.route_id
                ? (routes.find((r) => r.id === c.route_id && r.deleted_at === null) ?? null)
                : null;
              return (
                <ManagerRow
                  key={c.id}
                  dragId={c.id}
                  dataId={c.id}
                  name={c.name}
                  onRename={async (next) => {
                    const updated = await updateContract(c.id, { name: next });
                    return updated !== null;
                  }}
                  lead={
                    <span className="tk-ct-mgr-lead">
                      <span className={`tk-ct-kind-tag is-${c.kind}`}>
                        {CONTRACT_KIND_LABEL[c.kind]}
                      </span>
                      {route && <RouteRoundel route={route} size={16} />}
                    </span>
                  }
                  note={
                    <span className="tk-ct-mgr-note">
                      <span className="tk-ct-mgr-note-txt" title={summaryTextOf(c)}>
                        {summaryTextOf(c)}
                      </span>
                      <button
                        type="button"
                        className={`ns-btn ns-btn--sm ${due.isUrgent ? "btn-seal" : "btn-ghost"} tk-ct-mgr-settle`}
                        onClick={(e) => {
                          e.stopPropagation();
                          openContractSettle(c.id);
                        }}
                      >
                        結算…
                      </button>
                    </span>
                  }
                  onUp={i > 0 ? () => void moveContractTo(c.id, i - 1) : undefined}
                  onDown={i < activeList.length - 1 ? () => void moveContractTo(c.id, i + 1) : undefined}
                  menu={activeMenuOf(c)}
                />
              );
            })}
          </ManagerList>
        </div>
      )}

      <div className="tk-ct-mgr-adds">
        <button
          type="button"
          className="ns-btn btn-ghost ns-btn--sm"
          onClick={() => openContractEditor(null, "deposit")}
        >
          <IconPlus size={13} />
          新增定期存款
        </button>
        <button
          type="button"
          className="ns-btn btn-ghost ns-btn--sm"
          onClick={() => openContractEditor(null, "insurance")}
        >
          <IconPlus size={13} />
          新增保險合約
        </button>
        <button
          type="button"
          className="ns-btn btn-ghost ns-btn--sm"
          onClick={() => openContractEditor(null, "loan")}
        >
          <IconPlus size={13} />
          新增分期貸款
        </button>
      </div>

      {inactiveList.length > 0 && (
        <div className="tk-ct-drawer">
          <button
            type="button"
            className="tk-ct-drawer-tog"
            aria-expanded={inactiveOpen}
            onClick={() => setInactiveOpen((o) => !o)}
          >
            已結清與封存（{inactiveList.length}） {inactiveOpen ? "▾" : "▸"}
          </button>
          {inactiveOpen && (
            <ManagerList label="已結清與封存合約">
              {inactiveList.map((c) => (
                <ManagerRow
                  key={c.id}
                  dataId={c.id}
                  name={c.name}
                  archived
                  lead={
                    <span className="tk-ct-mgr-lead">
                      <span className={`tk-ct-kind-tag is-${c.kind}`}>
                        {CONTRACT_KIND_LABEL[c.kind]}
                      </span>
                    </span>
                  }
                  note={summaryTextOf(c)}
                  menu={inactiveMenuOf(c)}
                />
              ))}
            </ManagerList>
          )}
        </div>
      )}
    </div>
  );
}
