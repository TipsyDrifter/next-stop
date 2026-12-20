/**
 * TicketCalendarDayPanel——售票口桌機右側 340px 常駐「一日帳目側板」（《回饋專卷二》4A-2 · D-1.47-7）。
 *
 * 對齊行程表 `CalendarDayPanel` 與《視覺規範》§2.4 `SidePanelFrame`：
 *   1. 頂部抬頭：日期＋星期（襯線 `--fs-title`）、`‹`／`›` 前後翻日微按鈕（跨帳務月自動 `setMonth` 載入，不中斷側板）、
 *      右上 `×`（`SidePanelFrame` 提供），以及低調次要入口 `在帳簿查看 ›`（點此才呼叫 `jumpToDay` 切往清單頁）。
 *      若目前篩選單一帳戶（`filterAccountId !== null`），清楚標示「目前篩選：{帳戶名}」。
 *   2. 當日收支小計帶：列出當日 **支出**、**收入**（`>0` 暖金 `＋`）、**淨額** 與總筆數（含轉帳／精算提示），
 *      100% 遵守 `isTicketAmountMasked` 隱私遮罩（`NT$ ****`）與主幣別折算口徑。
 *   3. 當日帳目明細清單：按帳簿日分組順序完整列出每一筆帳目（支出／收入／轉帳 `A → B`／餘額精算），
 *      點擊任一筆於同一具 340px 側板切換為大票詳情編輯（頂部附 `‹ 回 M/D 帳目` 返回列）；空日顯示溫和空狀態。
 *   4. 底端常駐動作列：`＋ 補記這一天`（`.ns-btn.btn-ghost`），一鍵預填該日日期與當前篩選／預設帳戶。
 */
import { useCallback, useMemo, useRef, type KeyboardEvent } from "react";
import { attachmentEntityKey } from "../../../domain/attachments";
import type { NodeRow } from "../../../domain/node";
import {
  UNCAT_EXPENSE_ID,
  UNCAT_INCOME_ID,
  currencySymbol,
  localTime,
  maskedMoneyText,
  moneyText,
  rowAmount,
  type AccountRow,
  type CategoryRow,
  type CurrencyRow,
  type EntryRow,
} from "../../../domain/ticket";
import {
  buildCalendarDaySummary,
  formatCalendarDayHeader,
  type CalendarDaySummary,
} from "../../../domain/ticketCalendarDay";
import { installmentBadgeText } from "../../../domain/ticketInstallment";
import { TK_TAG_ENTRY, TK_TAG_REPEAT } from "../../../domain/ticketTags";
import { todayKey } from "../../../lib/date";
import { useAttachmentStore } from "../../../store/attachmentStore";
import { useNodeStore } from "../../../store/nodeStore";
import { isTicketAmountMasked, useTicketStore } from "../../../store/ticketStore";
import { useUiStore } from "../../../store/uiStore";
import { AttachmentCountBadge } from "../../common/attachments/AttachmentCountBadge";
import { IconPlus } from "../../common/icons";
import { SidePanelFrame } from "../../common/SidePanelFrame";
import { TagPills, useMergedEntityTagKeys } from "../../common/TagPills";
import { EntryCat, TkRoundel, acctLabel, entryCatTitle } from "../TicketLedger";
import { focusPanelAmount } from "../useTicketKeyboard";
import {
  jumpFromCalendarDayToLedger,
  openNewForCalendarDay,
  stepCalendarOpenDay,
  useCalFocus,
} from "./TicketCalendar";

const isUncat = (id: string | null): boolean => id === UNCAT_INCOME_ID || id === UNCAT_EXPENSE_ID;

/* ───────── 桌機與手機抽屜共用的當日小計帶 ───────── */

export function CalendarDaySubtotalStrip({
  summary,
  masked,
}: {
  summary: CalendarDaySummary;
  masked: boolean;
}) {
  const hasIncomePos = !masked && summary.income > 0;
  const hasNetPos = !masked && summary.net > 0;
  const isZeroDay = summary.totalCount === 0;

  return (
    <section className="ns-tk-cdp-sum" aria-label="當日收支小計">
      <div className="ns-tk-cdp-sum-grid">
        <div className={"ns-tk-cdp-metric" + (isZeroDay && !masked ? " is-muted" : "")}>
          <span>支出</span>
          <b title={summary.expenseText}>{summary.expenseText}</b>
        </div>
        <div
          className={
            "ns-tk-cdp-metric" +
            (hasIncomePos ? " is-pos" : isZeroDay && !masked ? " is-muted" : "")
          }
        >
          <span>收入</span>
          <b title={summary.incomeText}>{summary.incomeText}</b>
        </div>
        <div
          className={
            "ns-tk-cdp-metric" +
            (hasNetPos ? " is-pos" : isZeroDay && !masked ? " is-muted" : "")
          }
        >
          <span>淨額</span>
          <b title={summary.netText}>{summary.netText}</b>
        </div>
      </div>
      <div className="ns-tk-cdp-sum-foot">
        <span>{summary.totalCount > 0 ? `共 ${summary.totalCount} 筆帳目` : "尚無帳目紀錄"}</span>
        {summary.nonFlowNote && <span className="ns-tk-cdp-sum-nonflow">{summary.nonFlowNote}</span>}
      </div>
    </section>
  );
}

/* ───────── 桌機與手機抽屜共用的當日帳目明細清單 ───────── */

export function CalendarDayEntryList({
  entries,
  filterAccountId,
  filterAccName,
  accounts,
  accById,
  catById,
  curByCode,
  mainCode,
  mainDec,
  masked,
  routeById,
  onOpenEntry,
}: {
  entries: readonly EntryRow[];
  filterAccountId: string | null;
  filterAccName: string | null;
  accounts: readonly AccountRow[];
  accById: Readonly<Record<string, AccountRow>>;
  catById: Readonly<Record<string, CategoryRow>>;
  curByCode: Readonly<Record<string, CurrencyRow>>;
  mainCode: string;
  mainDec: number;
  masked: boolean;
  routeById: Readonly<Record<string, NodeRow>>;
  onOpenEntry(id: string): void;
}) {
  if (entries.length === 0) {
    return (
      <div className="ns-tk-cdp-empty" role="status">
        <p>這一天還沒有帳目紀錄</p>
        <small>
          {filterAccName ? `目前篩選「${filterAccName}」無當日帳目` : "點下方「＋ 補記這一天」即可直接入帳"}
        </small>
      </div>
    );
  }

  const mainSym = currencySymbol(mainCode);

  return (
    <ul className="ns-tk-cdp-list" aria-label="當日帳目明細">
      {entries.map((e) => (
        <CalendarDayEntryItem
          key={e.id}
          e={e}
          filterAccountId={filterAccountId}
          accounts={accounts}
          accById={accById}
          catById={catById}
          curByCode={curByCode}
          mainCode={mainCode}
          mainDec={mainDec}
          mainSym={mainSym}
          masked={masked}
          route={e.route_id ? routeById[e.route_id] : undefined}
          onOpen={() => onOpenEntry(e.id)}
        />
      ))}
    </ul>
  );
}

function CalendarDayEntryItem({
  e,
  filterAccountId,
  accounts,
  accById,
  catById,
  curByCode,
  mainCode,
  mainDec,
  mainSym,
  masked,
  route,
  onOpen,
}: {
  e: EntryRow;
  filterAccountId: string | null;
  accounts: readonly AccountRow[];
  accById: Readonly<Record<string, AccountRow>>;
  catById: Readonly<Record<string, CategoryRow>>;
  curByCode: Readonly<Record<string, CurrencyRow>>;
  mainCode: string;
  mainDec: number;
  mainSym: string;
  masked: boolean;
  route: NodeRow | undefined;
  onOpen(): void;
}) {
  const tagRefs = useMemo(
    () =>
      e.repeat_id
        ? ([
            [TK_TAG_ENTRY, e.id],
            [TK_TAG_REPEAT, e.repeat_id],
          ] as const)
        : ([[TK_TAG_ENTRY, e.id]] as const),
    [e.id, e.repeat_id],
  );
  const tagKeys = useMergedEntityTagKeys(tagRefs);
  const attKey = attachmentEntityKey("ticket:entry", e.id);
  const attCount = useAttachmentStore((s) => s.counts[attKey] ?? 0);

  const amt = rowAmount(e, filterAccountId, accById, mainCode);
  const cur = curByCode[amt.currency];
  const foreign = amt.currency !== mainCode;
  const itemTrim = (e.item ?? "").trim();
  const noteTrim = (e.note ?? "").trim();
  const instBadge = installmentBadgeText(e);
  const feeMinor = e.fee_minor ?? 0;
  const hasFee = feeMinor > 0;
  const feeCurCode = accById[e.account_id]?.currency ?? e.currency;
  const feeDec = curByCode[feeCurCode]?.decimals ?? 2;

  const uncatEntry = (e.kind === "expense" || e.kind === "income") && (!e.category_id || isUncat(e.category_id));
  const useItemAsTitle = e.kind !== "adjust" && itemTrim !== "";
  const useNoteAsTitle = !useItemAsTitle && uncatEntry && noteTrim !== "";
  const showSubCat = useItemAsTitle && (e.kind === "transfer" || !uncatEntry);
  const tailNote = e.kind === "adjust" ? itemTrim || noteTrim : useNoteAsTitle ? "" : noteTrim;

  const acctName = e.kind === "expense" || e.kind === "income" ? acctLabel(accById[e.account_id], accounts) : null;
  const wallTime = localTime(e.occurred_at);
  const displayAmt = masked ? maskedMoneyText(amt.currency) : moneyText(amt.minor, cur?.decimals ?? 2);
  const titleForAria = useItemAsTitle ? itemTrim : useNoteAsTitle ? noteTrim : e.kind === "transfer" ? "轉帳" : e.kind === "adjust" ? "精算" : "帳目";

  return (
    <li className="ns-tk-cdp-item" data-kind={e.kind}>
      <button
        type="button"
        className="ns-tk-cdp-hit"
        aria-label={`${titleForAria} ${amt.prefix}${displayAmt}`}
        onClick={onOpen}
      />
      <div className="ns-tk-cdp-row">
        <span className="ns-tk-cdp-sign" aria-hidden>
          {amt.prefix}
        </span>
        <div className="ns-tk-cdp-main">
          <div className="ns-tk-cdp-line1">
            {useItemAsTitle ? (
              <span className="ns-tk-cdp-title" title={itemTrim}>
                {itemTrim}
              </span>
            ) : useNoteAsTitle ? (
              <span className="ns-tk-cdp-title" title={noteTrim}>
                {noteTrim}
              </span>
            ) : (
              <span className="ns-tk-cdp-title" title={entryCatTitle(e, catById)}>
                <EntryCat e={e} />
              </span>
            )}
            {showSubCat && (
              <span className="ns-tk-cdp-subcat" title={entryCatTitle(e, catById)}>
                <EntryCat e={e} />
              </span>
            )}
            {e.repeat_id && (
              <span className="ns-tk-cdp-badge" title="定期帳記的">
                定期
              </span>
            )}
            {instBadge && (
              <span className="ns-tk-cdp-badge" title="刷卡分期">
                {instBadge}
              </span>
            )}
            <AttachmentCountBadge count={attCount} />
          </div>

          <div className="ns-tk-cdp-line2">
            {acctName && (
              <span className="ns-tk-cdp-acct" title={acctName}>
                {acctName}
              </span>
            )}
            {wallTime && <span className="ns-tk-cdp-time">{wallTime}</span>}
            {route && (
              <span className="ns-tk-cdp-route" title={route.name}>
                <TkRoundel route={route} />
                <span>{route.code || route.name}</span>
              </span>
            )}
          </div>

          {tailNote && (
            <p className="ns-tk-cdp-note" title={tailNote}>
              {tailNote}
            </p>
          )}

          {tagKeys.length > 0 && <TagPills keys={tagKeys} max={3} compact className="ns-tk-cdp-tags" />}
        </div>

        <div className="ns-tk-cdp-amt">
          <span className="ns-tk-cdp-amt-top">
            <b>{displayAmt}</b>
            {!masked && foreign && <span className="cur">{amt.currency}</span>}
          </span>
          {!masked && foreign && amt.convMain !== null && (
            <span className="ns-tk-cdp-amt-sub">
              ≈ {mainSym} {moneyText(amt.convMain, mainDec, { whole: true })}
            </span>
          )}
          {hasFee && (
            <span className="ns-tk-cdp-amt-sub">
              手續費 {masked ? maskedMoneyText(feeCurCode) : `${currencySymbol(feeCurCode)} ${moneyText(feeMinor, feeDec)}`}
            </span>
          )}
        </div>
      </div>
    </li>
  );
}

/* ───────── 桌機 340px 常駐「一日帳目側板」本體 ───────── */

export function TicketCalendarDayPanel() {
  const view = useTicketStore((s) => s.view);
  const panel = useTicketStore((s) => s.panel);
  const entries = useTicketStore((s) => s.entries);
  const entriesVersion = useTicketStore((s) => s.entriesVersion);
  const accounts = useTicketStore((s) => s.accounts);
  const accById = useTicketStore((s) => s.accById);
  const catById = useTicketStore((s) => s.catById);
  const curByCode = useTicketStore((s) => s.curByCode);
  const filterAccountId = useTicketStore((s) => s.filterAccountId);
  const masked = useTicketStore(isTicketAmountMasked);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const routes = useNodeStore((s) => s.routes);
  const openDay = useCalFocus((s) => s.openDay);

  const bodyRef = useRef<HTMLDivElement>(null);

  const routeById = useMemo(() => {
    const m: Record<string, NodeRow> = {};
    for (let i = 0; i < routes.length; i++) {
      const r = routes[i];
      m[r.id] = r;
    }
    return m;
  }, [routes]);

  const summary = useMemo(() => {
    void entriesVersion;
    if (!openDay) return null;
    return buildCalendarDaySummary(entries, openDay, {
      filterAccountId,
      curByCode,
      masked,
    });
  }, [entries, entriesVersion, openDay, filterAccountId, curByCode, masked]);

  const handleClose = useCallback(() => {
    const closingDay = useCalFocus.getState().openDay;
    useCalFocus.getState().closeOpenDay();
    if (closingDay) {
      setTimeout(() => {
        const hit = document.querySelector<HTMLElement>(`.ns-tk-cal-grid [data-day="${closingDay}"] .ns-daycell-hit`);
        const page = document.querySelector<HTMLElement>(".page.ns-tk");
        (hit ?? page)?.focus({ preventScroll: true });
      }, 0);
    }
  }, []);

  // 當 panel.kind !== "none"（正在看單筆大票或新票）時，交由 TicketPanel 接手同一具 340px 側板位
  if (view !== "calendar" || openDay === null || panel.kind !== "none" || !summary) {
    return null;
  }

  const today = todayKey(dayStartHour);
  const refYear = parseInt(today.slice(0, 4), 10);
  const hdr = formatCalendarDayHeader(openDay, refYear);
  const isToday = openDay === today;
  const filterAcc = filterAccountId !== null ? accById[filterAccountId] : undefined;
  const filterAccName = filterAcc ? acctLabel(filterAcc, accounts) : null;

  const openEntryFromDay = (id: string) => {
    useTicketStore.getState().openEntry(id);
    const pageRoot = bodyRef.current?.closest<HTMLElement>(".page.ns-tk") ?? null;
    focusPanelAmount(pageRoot);
  };

  const openNewFromDay = () => {
    const pageRoot = bodyRef.current?.closest<HTMLElement>(".page.ns-tk") ?? null;
    openNewForCalendarDay(openDay);
    focusPanelAmount(pageRoot);
  };

  const onBodyKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const container = bodyRef.current;
    if (!container) return;

    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const hits = Array.from(container.querySelectorAll<HTMLButtonElement>(".ns-tk-cdp-hit"));
      if (hits.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const idx = hits.indexOf(document.activeElement as HTMLButtonElement);
      const nextIdx =
        idx < 0
          ? e.key === "ArrowDown"
            ? 0
            : hits.length - 1
          : (idx + (e.key === "ArrowDown" ? 1 : hits.length - 1)) % hits.length;
      hits[nextIdx]?.focus();
      return;
    }

    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      e.preventDefault();
      e.stopPropagation();
      void stepCalendarOpenDay(e.key === "ArrowLeft" ? -1 : 1);
    }
  };

  return (
    <SidePanelFrame
      className="ns-tk-panel is-day-panel"
      ariaLabel={`${hdr.title}一日帳目`}
      closeLabel="關閉一日帳目側板"
      focusKey={`tk-day:${openDay}`}
      onClose={handleClose}
      onEscape={handleClose}
    >
      <div ref={bodyRef} className="ns-tk-cdp" onKeyDown={onBodyKeyDown}>
        <header className="ns-tk-cdp-head">
          <p className="ns-tk-cdp-overline">
            <span>一日帳目</span>
            <span aria-hidden>—</span>
            <span className="latin">Daily Ledger</span>
          </p>
          <div className="ns-tk-cdp-titlebar">
            <div className="ns-tk-cdp-titlewrap">
              <h2 className={"ns-tk-cdp-date" + (isToday ? " is-today" : "")}>{hdr.dateTitle}</h2>
              <span className="ns-tk-cdp-dow">{hdr.weekdayText}</span>
              {isToday && <span className="ns-tk-cdp-today">今天</span>}
            </div>
            <div className="ns-tk-cdp-stepnav" role="group" aria-label="切換前後日">
              <button
                type="button"
                className="ns-tk-cdp-stepbtn"
                aria-label="前一天"
                title="前一天"
                onClick={() => void stepCalendarOpenDay(-1)}
              >
                ‹
              </button>
              <button
                type="button"
                className="ns-tk-cdp-stepbtn"
                aria-label="後一天"
                title="後一天"
                onClick={() => void stepCalendarOpenDay(1)}
              >
                ›
              </button>
            </div>
          </div>

          <div className="ns-tk-cdp-subhead">
            {filterAccName ? (
              <span className="ns-tk-cdp-filter" title={`目前篩選：${filterAccName}`}>
                <span>目前篩選：</span>
                <b>{filterAccName}</b>
              </span>
            ) : (
              <span className="ns-tk-cdp-accthint">全部帳戶</span>
            )}
            <button
              type="button"
              className="ns-tk-cdp-jump"
              onClick={() => void jumpFromCalendarDayToLedger(openDay, "desktop")}
            >
              在帳簿查看 ›
            </button>
          </div>
        </header>

        <CalendarDaySubtotalStrip summary={summary} masked={masked} />

        <CalendarDayEntryList
          entries={summary.entries}
          filterAccountId={filterAccountId}
          filterAccName={filterAccName}
          accounts={accounts}
          accById={accById}
          catById={catById}
          curByCode={curByCode}
          mainCode={summary.mainCode}
          mainDec={summary.mainDecimals}
          masked={masked}
          routeById={routeById}
          onOpenEntry={openEntryFromDay}
        />

        <footer className="ns-tk-cdp-foot">
          <button type="button" className="ns-btn btn-ghost ns-tk-cdp-addbtn" onClick={openNewFromDay}>
            <IconPlus size={14} />
            <span>補記這一天</span>
          </button>
        </footer>
      </div>
    </SidePanelFrame>
  );
}
