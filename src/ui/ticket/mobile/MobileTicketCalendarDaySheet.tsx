/**
 * MobileTicketCalendarDaySheet——售票口手機 `MSheet`「一日帳目底部抽屜」（《回饋專卷二》4A-2 · D-1.47-7）。
 *
 * 對齊桌機 `TicketCalendarDayPanel` 與《視覺規範》§2.4 `MSheet`：
 *   1. 使用共用 `MSheet`（`backId="ticket.cal.day"`、`backKind="sheet"`，z-index 45）並登記 `useBackLayer`：
 *      當點擊單筆帳目或「＋ 補記這一天」彈出全螢幕 `MobileEntryForm`（`MFullPage`、`kind="full"`，z-index 46）時，
 *      按 Android 系統返回鍵或左上 `‹ 回 M/D 帳目` 會先退回本一日帳目抽屜，再按一次返回鍵才收起抽屜。
 *   2. 抬頭具備日期＋星期、`‹`／`›` 前後翻日微按鈕（跨帳務月自動 `setMonth` 載入）、帳戶篩選標示與 `在帳簿查看 ›`。
 *   3. 內文複用 `CalendarDaySubtotalStrip` 與 `CalendarDayEntryList`（100% 遵守隱私遮罩與帳簿排序），黏底按鈕 `＋ 補記這一天`。
 */
import { useCallback, useMemo } from "react";
import type { NodeRow } from "../../../domain/node";
import { buildCalendarDaySummary, formatCalendarDayHeader } from "../../../domain/ticketCalendarDay";
import { todayKey } from "../../../lib/date";
import { useNodeStore } from "../../../store/nodeStore";
import { isTicketAmountMasked, useTicketStore } from "../../../store/ticketStore";
import { useUiStore } from "../../../store/uiStore";
import { IconPlus } from "../../common/icons";
import { MSheet } from "../../common/MSheet";
import { useBackLayer } from "../../mobile/backStack";
import { acctLabel } from "../TicketLedger";
import {
  jumpFromCalendarDayToLedger,
  openNewForCalendarDay,
  stepCalendarOpenDay,
  useCalFocus,
} from "../view/TicketCalendar";
import {
  CalendarDayEntryList,
  CalendarDaySubtotalStrip,
} from "../view/TicketCalendarDayPanel";
import "../ticket-cal-panel.css";

const BACK_ID = "ticket.cal.day";

export function MobileTicketCalendarDaySheet() {
  const view = useTicketStore((s) => s.view);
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

  const active = view === "calendar" && openDay !== null;
  const handleClose = useCallback(() => {
    useCalFocus.getState().closeOpenDay();
  }, []);

  // 與 MSheet backId="ticket.cal.day" 同 id refcount 合併為單一 sheet 層（weight=1 < MobileEntryForm full weight=2）
  useBackLayer(BACK_ID, active, handleClose, "sheet");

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

  if (!active || !openDay || !summary) return null;

  const today = todayKey(dayStartHour);
  const refYear = parseInt(today.slice(0, 4), 10);
  const hdr = formatCalendarDayHeader(openDay, refYear);
  const isToday = openDay === today;
  const filterAcc = filterAccountId !== null ? accById[filterAccountId] : undefined;
  const filterAccName = filterAcc ? acctLabel(filterAcc, accounts) : null;

  return (
    <MSheet
      overline="一日帳目"
      ariaLabel={`${hdr.title}一日帳目`}
      title={
        <span className="ns-tk-mcd-titlebar">
          <span className="ns-tk-mcd-titlemain">
            <span>{hdr.title}</span>
            {isToday && <span className="ns-tk-cdp-today">今天</span>}
          </span>
          <span className="ns-tk-mcd-stepnav" role="group" aria-label="切換前後日">
            <button
              type="button"
              className="ns-tk-mcd-stepbtn"
              aria-label="前一天"
              onClick={() => void stepCalendarOpenDay(-1)}
            >
              ‹
            </button>
            <button
              type="button"
              className="ns-tk-mcd-stepbtn"
              aria-label="後一天"
              onClick={() => void stepCalendarOpenDay(1)}
            >
              ›
            </button>
          </span>
        </span>
      }
      height="half"
      backId={BACK_ID}
      backKind="sheet"
      className="ns-tk-mcd-sheet"
      onClose={handleClose}
      foot={
        <button
          type="button"
          className="ns-btn btn-ghost ns-tk-mcd-footbtn"
          onClick={() => openNewForCalendarDay(openDay)}
        >
          <IconPlus size={16} />
          <span>補記這一天</span>
        </button>
      }
    >
      <div>
        <div className="ns-tk-mcd-subbar">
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
            onClick={() => void jumpFromCalendarDayToLedger(openDay, "mobile")}
          >
            在帳簿查看 ›
          </button>
        </div>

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
          onOpenEntry={(id) => useTicketStore.getState().openEntry(id)}
        />
      </div>
    </MSheet>
  );
}
