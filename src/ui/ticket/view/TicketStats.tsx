/**
 * TicketStats —— 售票口桌機統計視圖（《回饋專卷二》4B-1 / 4B-2 / 4B-3 · D-1.47-7）。
 *
 * 三大升級：
 *   1. 4B-1「收支統計 ｜ 資產與淨值」雙視角切換（聯動上方五段期間 日｜週｜月｜年｜自訂）：
 *      - 頂部總覽四數：期初淨資產、期末淨資產（附 ▲/▼ 淨變化）、期末總資產、期末總負債（若側欄篩單一帳戶則聚焦該帳戶餘額與流入流出）
 *      - 帶左側 Y 軸 Nice Ticks 與水平參考格線之「淨資產／總資產／總負債」SVG 走勢圖＋頂部互動讀數列
 *      - 按帳戶群組排列之期間期初期末消長對帳總表（點擊任一帳戶列原地手風琴展開該帳戶當期明細，含轉帳與貸款還本）
 *   2. 4B-2 四大占比分頁（分類・帳戶・路線・荷札，含未掛荷札／無路線／未分類／未細分／已刪除）100% 統一「點擊原地手風琴展開明細」：
 *      - 有子層先列子層占比（子層點擊同樣原地展開該子層明細；點「進入 ›」以該分類為根下鑽），下方直列當期明細（20 筆分頁、點單筆 openEntry、角落「在帳簿查看 ›」）
 *   3. 4B-3 收支趨勢圖升級為「頂部互動讀數列＋左側 Y 軸 Nice Ticks＋水平參考細線」，淘汰柱頂擠描邊字；橫向比例條統一 6px / --radius-ctl。
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { isTicketAmountMasked, useTicketStore } from "../../../store/ticketStore";
import { runAtomicNav } from "../../../store/navHistoryStore";
import { useUiStore } from "../../../store/uiStore";
import { useNodeStore } from "../../../store/nodeStore";
import { useTagStore } from "../../../store/tagStore";
import { todayKey } from "../../../lib/date";
import {
  MASK_STARS,
  UNCAT_EXPENSE_ID,
  UNCAT_INCOME_ID,
  categoryLabel,
  currencySymbol,
  formatDisplayMoney,
  mainCurrencyOf,
  maskedMoneyText,
  monthOf,
  moneyText,
  rowAmount,
  type EntryRow,
} from "../../../domain/ticket";
import {
  GONE_KEY,
  NO_ROUTE_KEY,
  NO_TAG_KEY,
  UNSPLIT_KEY,
  VIEW_TEXT,
  breakdownRowEntries,
  dayStep,
  periodRange,
  resolveTicketStatsRange,
  routeCtx,
  shareText,
  shortDay,
  statsCrumbs,
  weekStartOfDayKey,
  type BreakdownRow,
  type BreakdownSort,
  type EntryFilter,
  type Facet,
  type ResolvedTicketStatsRange,
  type StatsData,
  type TicketStatsMode,
  type TicketStatsSpec,
  type TicketTrendBar,
  type ViewCtx,
} from "../../../domain/ticketView";
import {
  accountPeriodEntries,
  axisTickMoneyText,
  computePositiveMoneyAxis,
  computeSignedMoneyAxis,
  describeNetChange,
  type AccountPeriodStatement,
  type NetWorthBucket,
  type NetWorthReport,
  type TicketStatsLens,
} from "../../../domain/ticketNetWorth";
import { TK_TAG_ENTRY, entityTagMap, tagNameOf } from "../../../domain/ticketTags";
import type { NodeRow } from "../../../domain/node";
import { acctLabel, TkIcon, TkRoundel } from "../TicketLedger";
import { BudgetCard } from "../plan/BudgetCard";
import { DateNav } from "../../common/DateNav";
import { DatePicker, type DateQuick } from "../../common/DatePicker";
import { IconCalendar } from "../../common/icons";
import { PeriodJump } from "../../common/periodJump/PeriodJump";
import { Segmented, type SegmentedOption } from "../../common/Segmented";
import { Tabs, type TabItem } from "../../common/Tabs";
import { TagPills, useEnsureTagIndex } from "../../common/TagPills";
import "../ticket-4-extras.css";
import "../ticket-4b.css";

const DRAWER_PAGE_SIZE = 20;

const LENS_OPTIONS: readonly SegmentedOption<TicketStatsLens>[] = [
  { value: "cashflow", label: "收支統計" },
  { value: "networth", label: "資產與淨值" },
];

const FACETS: readonly [Facet, string][] = [
  ["category", "分類"],
  ["account", "帳戶"],
  ["route", "路線"],
  ["tag", "荷札"],
];

const KINDS: readonly ["expense" | "income", string][] = [
  ["expense", "支出"],
  ["income", "收入"],
];

const SORTS: readonly [BreakdownSort, string][] = [
  ["amount", "依金額"],
  ["count", "依筆數"],
];

const isUncat = (k: string): boolean => k === UNCAT_EXPENSE_ID || k === UNCAT_INCOME_ID;

function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

function defaultBarIndex(bars: readonly { isCurrent: boolean; future: boolean }[]): number {
  if (!bars.length) return 0;
  const curIdx = bars.findIndex((b) => b.isCurrent);
  if (curIdx >= 0) return curIdx;
  for (let i = bars.length - 1; i >= 0; i--) {
    if (!bars[i].future) return i;
  }
  return bars.length - 1;
}

/* ───────── 共用：原地手風琴帳目明細抽屜（4B-2 四大分頁 ＋ 4B-1 資產帳戶列共用） ───────── */

function StatsEntriesDrawer({
  entries,
  label,
  perspectiveAccountId,
  drillTarget,
  drillLabel,
  mainCode,
  masked,
  nested = false,
}: {
  entries: readonly EntryRow[];
  label: string;
  perspectiveAccountId: string | null;
  drillTarget: Partial<EntryFilter> | null;
  drillLabel?: string;
  mainCode: string;
  masked: boolean;
  nested?: boolean;
}) {
  const [limit, setLimit] = useState(DRAWER_PAGE_SIZE);
  const accounts = useTicketStore((s) => s.accounts);
  const accById = useTicketStore((s) => s.accById);
  const catById = useTicketStore((s) => s.catById);
  const curByCode = useTicketStore((s) => s.curByCode);
  const stats = useTicketStore((s) => s.stats);
  const period = useTicketStore((s) => s.period);
  const tagIndex = useEnsureTagIndex();
  const store = useTicketStore.getState;

  useEffect(() => {
    setLimit(DRAWER_PAGE_SIZE);
  }, [label, entries.length]);

  const entryTags = useMemo(() => entityTagMap(tagIndex, TK_TAG_ENTRY), [tagIndex]);
  const withYear =
    stats?.statsMode === "year" ||
    period.span === "year" ||
    new Set(entries.map((e) => e.occurred_on.slice(0, 4))).size > 1;
  const shown = entries.slice(0, limit);
  const remain = Math.max(0, entries.length - shown.length);

  return (
    <div className={"ns-tk-st-drawer" + (nested ? " is-nested" : "")}>
      {entries.length === 0 ? (
        <p className="ns-tk-st-drempty">此期間沒有帳目明細</p>
      ) : (
        <ul className="ns-tk-st-rtlist" aria-label={`「${label}」的帳目明細`}>
          {shown.map((e) => {
            const amt = rowAmount(e, perspectiveAccountId, accById, mainCode);
            const curDec = curByCode[amt.currency]?.decimals ?? 2;
            const foreign = amt.currency !== mainCode;
            const dateStr = withYear ? `${e.occurred_on.slice(0, 4)}/${shortDay(e.occurred_on)}` : shortDay(e.occurred_on);
            const catText =
              e.kind === "transfer"
                ? `${acctLabel(accById[e.account_id], accounts)} → ${acctLabel(e.to_account_id ? accById[e.to_account_id] : undefined, accounts)}`
                : e.kind === "adjust"
                  ? `精算 · ${acctLabel(accById[e.account_id], accounts)}`
                  : categoryLabel(e.category_id ? (catById[e.category_id] ?? null) : null, catById, { short: true });
            const accText = e.kind === "transfer" || e.kind === "adjust" ? null : acctLabel(accById[e.account_id], accounts);
            const titleText = e.item && e.note ? `${e.item} · ${e.note}` : e.item || e.note || "";
            const tags = entryTags[e.id] ?? [];

            return (
              <li key={e.id}>
                <button
                  type="button"
                  className="ns-tk-st-rtitem"
                  title="查看或修改這一筆帳目"
                  onClick={() => store().openEntry(e.id)}
                >
                  <span className="dt">{dateStr}</span>
                  <span className="cat" title={accText ? `${catText} · ${accText}` : catText}>
                    {catText}
                    {accText && <small className="acc"> · {accText}</small>}
                  </span>
                  <span className={"nt" + (titleText ? "" : " is-empty")}>
                    <span className="nt-txt">{titleText || "—"}</span>
                    {tags.length > 0 && <TagPills keys={tags} max={2} compact onPick={false} />}
                  </span>
                  <span className={"amt" + (!masked && e.kind === "income" ? " is-inc" : "")}>
                    {amt.prefix}
                    <b>{masked ? maskedMoneyText(amt.currency) : moneyText(amt.minor, curDec)}</b>
                    {!masked && foreign && <small className="cur">{amt.currency}</small>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {(remain > 0 || (drillTarget && entries.length > 0)) && (
        <div className="ns-tk-st-rtfoot">
          {remain > 0 && (
            <button
              type="button"
              className="ns-btn btn-ghost ns-btn--sm"
              onClick={() => setLimit((c) => c + DRAWER_PAGE_SIZE)}
            >
              再顯示更多（剩 {remain} 筆）
            </button>
          )}
          {drillTarget && entries.length > 0 && (
            <button
              type="button"
              className="ns-btn btn-text ns-btn--sm ns-tk-st-booklink"
              onClick={() => void store().drillToList(drillTarget)}
            >
              {drillLabel ?? `在帳簿查看 ›`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/* ───────── 收支總覽三數＋多日日均支出與前期對比 ───────── */

function Overview({ stats, dec, mainCode, masked }: { stats: StatsData; dec: number; mainCode: string; masked: boolean }) {
  const o = stats.overview;
  const rInfo = stats.rangeInfo;
  const prev = stats.prevOverview;
  const dailyAvg = stats.dailyAvgExpense ?? (rInfo ? Math.round(o.expense / Math.max(1, rInfo.elapsedDays)) : 0);
  const showDailyAvg = !!rInfo?.isMultiDay;
  const hasPrevCmp = !!rInfo && !!prev && (o.expense !== 0 || prev.expense !== 0);
  const expDiff = prev ? o.expense - prev.expense : 0;

  return (
    <div className="ns-tk-st-over" aria-label="總覽">
      <div className="ns-tk-st-num inc">
        <span>收入</span>
        <b>{formatDisplayMoney(o.income, dec, { prefix: o.income > 0 ? "＋" : undefined, masked, currency: mainCode })}</b>
      </div>
      <div className="ns-tk-st-num">
        <span>支出</span>
        <b>{formatDisplayMoney(o.expense, dec, { masked, currency: mainCode })}</b>
      </div>
      <div className="ns-tk-st-num net">
        <span>淨額</span>
        <b>{formatDisplayMoney(o.net, dec, { prefix: o.net > 0 ? "＋" : undefined, masked, currency: mainCode })}</b>
      </div>
      <small className="cnt">{o.count} 筆收支</small>
      {(showDailyAvg || hasPrevCmp) && (
        <div className="ns-tk-st-meta">
          {showDailyAvg && rInfo && (
            <span>
              日均支出 <b>{formatDisplayMoney(dailyAvg, dec, { masked, currency: mainCode })}</b>
              {rInfo.isOngoingPartial && <span className="sub">（按已過 {rInfo.elapsedDays} 日計）</span>}
            </span>
          )}
          {hasPrevCmp && rInfo && (
            <span>
              {expDiff === 0 ? (
                `${rInfo.cmpLabel}支出持平`
              ) : (
                <>
                  {rInfo.cmpLabel}支出{" "}
                  <b>
                    {expDiff > 0 ? "＋" : "−"}
                    {formatDisplayMoney(Math.abs(expDiff), dec, { masked, currency: mainCode })}
                  </b>
                </>
              )}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/* ───────── 4B-3 升級版收支區間趨勢長條（頂部互動讀數列 ＋ 左側 Y 軸 Nice Ticks ＋ 水平參考細線） ───────── */

function Trend({
  bars,
  statsMode,
  dec,
  mainCode,
  masked,
}: {
  bars: readonly TicketTrendBar[];
  statsMode: TicketStatsMode;
  dec: number;
  mainCode: string;
  masked: boolean;
}) {
  const [boxRef, W] = useWidth<HTMLDivElement>();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [pickedIdx, setPickedIdx] = useState<number | null>(null);

  const firstKey = bars[0]?.key ?? "";
  const lastKey = bars[bars.length - 1]?.key ?? "";
  useEffect(() => {
    setHoverIdx(null);
    setPickedIdx(null);
  }, [statsMode, firstKey, lastKey, bars.length]);

  const count = Math.max(1, bars.length);
  const defIdx = defaultBarIndex(bars);
  const selIdx = hoverIdx ?? (pickedIdx !== null && pickedIdx < count ? pickedIdx : defIdx);
  const sb = bars[selIdx] ?? bars[0];

  const maxRaw = Math.max(0, ...bars.map((b) => Math.max(b.expense, b.income)));
  const axis = computePositiveMoneyAxis(masked ? 100 : maxRaw, dec, 3);

  const H = 186;
  const hasSub = bars.some((b) => !!b.subLabel);
  const padL = 44;
  const padR = 6;
  const padT = 12;
  const padB = hasSub ? 30 : 22;
  const ih = H - padT - padB;
  const iw = Math.max(10, W - padL - padR);
  const slot = iw / count;
  const bw = Math.min(16, Math.max(3, slot * 0.28));
  const gap = count > 20 ? 1.5 : 3;
  const labelStride = count > 18 ? Math.ceil(count / 10) : 1;

  const yOf = (v: number) => padT + ih - (Math.max(0, v) / (axis.max || 1)) * ih;
  const hOf = (v: number) => {
    if (v <= 0) return 0;
    if (masked) return ih * 0.28;
    return Math.max(1.5, (v / (axis.max || 1)) * ih);
  };

  const canJump = (b: TicketTrendBar | undefined): boolean =>
    !!b && !b.future && !!b.pickMode && !!b.pickValue && !(b.pickMode === statsMode && b.isCurrent);

  const jumpToBar = (b: TicketTrendBar) => {
    if (!b.future && b.pickMode && b.pickValue) {
      const st = useTicketStore.getState();
      if (b.pickMode === "day") void st.jumpStatsPeriod({ mode: "day", day: b.pickValue });
      else if (b.pickMode === "week") void st.jumpStatsPeriod({ mode: "week", week: b.pickValue });
      else if (b.pickMode === "month") void st.jumpStatsPeriod({ mode: "month", month: b.pickValue });
    }
  };

  const onKey = (e: KeyboardEvent<SVGGElement>, b: TicketTrendBar, idx: number) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    e.stopPropagation();
    setPickedIdx(idx);
    if (canJump(b)) jumpToBar(b);
  };

  const sbNet = sb ? sb.income - sb.expense : 0;

  return (
    <div className="ns-tk-st-trendwrap">
      {sb && (
        <div className="ns-tk-st-tdet" aria-live="polite">
          <span className="td-lbl">{sb.titlePrefix}</span>
          <span className="td-item">
            <em>支出</em>
            <b>{formatDisplayMoney(sb.expense, dec, { masked, currency: mainCode })}</b>
          </span>
          <span className="td-item is-inc">
            <em>收入</em>
            <b>{formatDisplayMoney(sb.income, dec, { prefix: sb.income > 0 ? "＋" : undefined, masked, currency: mainCode })}</b>
          </span>
          <span className="td-item is-net">
            <em>淨額</em>
            <b>{formatDisplayMoney(sbNet, dec, { prefix: sbNet > 0 ? "＋" : undefined, masked, currency: mainCode })}</b>
          </span>
          {canJump(sb) && (
            <button type="button" className="ns-btn btn-text ns-btn--sm td-jump" onClick={() => jumpToBar(sb)}>
              切到該期 ›
            </button>
          )}
        </div>
      )}
      <div
        ref={boxRef}
        className="ns-tk-st-trendbox"
        onMouseLeave={() => setHoverIdx(null)}
      >
        {W > 0 && (
          <svg className="ns-tk-st-trend" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="group" aria-label="趨勢比較：支出與收入">
            {axis.ticks.map((tk) => {
              const y = yOf(tk);
              const isBase = tk === 0;
              return (
                <g key={tk}>
                  <line className={"tr-grid" + (isBase ? " is-base" : "")} x1={padL} x2={W - padR} y1={y} y2={y} />
                  <text className="tr-y" x={padL - 6} y={y + 3.5} textAnchor="end">
                    {axisTickMoneyText(tk, dec, masked)}
                  </text>
                </g>
              );
            })}
            {bars.map((b, i) => {
              const cx = padL + slot * i + slot / 2;
              const isCur = b.isCurrent;
              const isSel = i === selIdx;
              const future = b.future;
              const clickable = !future && !!b.pickMode && !!b.pickValue;
              const showLabel = i === 0 || i === count - 1 || isCur || (count - 1 - i) % labelStride === 0;
              const xe = cx - bw - gap / 2;
              const xi = cx + gap / 2;
              const he = future ? 0 : hOf(b.expense);
              const hi = future ? 0 : hOf(b.income);
              const base = padT + ih;
              const title = `${b.titlePrefix}：支出 ${formatDisplayMoney(b.expense, dec, { masked, currency: mainCode })}、收入 ${formatDisplayMoney(
                b.income,
                dec,
                { masked, currency: mainCode },
              )}`;
              return (
                <g
                  key={b.key}
                  className={
                    "tr-g" +
                    (isCur ? " is-cur" : "") +
                    (isSel ? " is-sel" : "") +
                    (!clickable ? " is-future" : "")
                  }
                  role={clickable ? "button" : undefined}
                  tabIndex={clickable ? 0 : undefined}
                  aria-label={clickable ? title : undefined}
                  aria-pressed={clickable ? isCur : undefined}
                  onMouseEnter={() => setHoverIdx(i)}
                  onClick={() => {
                    setPickedIdx(i);
                    if (canJump(b)) jumpToBar(b);
                  }}
                  onKeyDown={(e) => onKey(e, b, i)}
                >
                  <rect className="tr-hit" x={padL + slot * i + 1} y={padT - 4} width={Math.max(0, slot - 2)} height={ih + 6} rx={2} />
                  <rect className="tr-exp" x={xe} y={base - he} width={bw} height={he} rx={1.5} />
                  <rect className="tr-inc" x={xi} y={base - hi} width={bw} height={hi} rx={1.5} />
                  {showLabel && (
                    <text className="tr-m" x={cx} y={hasSub ? H - 15 : H - 5} textAnchor="middle">
                      {b.label}
                    </text>
                  )}
                  {showLabel && b.subLabel && (
                    <text className="tr-sub" x={cx} y={H - 3} textAnchor="middle">
                      {b.subLabel}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        )}
      </div>
    </div>
  );
}

/* ───────── 4B-2 四大分頁統一原地手風琴占比橫條 ───────── */

function drillOf(facet: Facet, key: string, parentKey: string | null): Partial<EntryFilter> | null {
  if (key === GONE_KEY) return null;
  if (facet === "category") {
    if (key === UNSPLIT_KEY) return parentKey ? { categoryIds: [parentKey] } : null;
    return { categoryIds: [key] };
  }
  if (facet === "tag") {
    if (key === NO_TAG_KEY) return { tagKeys: [NO_TAG_KEY] };
    if (key === UNSPLIT_KEY) return parentKey ? { tagKeys: [parentKey] } : null;
    return { tagKeys: [key] };
  }
  if (facet === "account") return { accountId: key };
  return { routeId: key === NO_ROUTE_KEY ? "none" : key };
}

const FACET_NOUN: Record<Facet, string> = { category: "分類", account: "帳戶", route: "路線", tag: "荷札" };

function RowName({ row, facet, routeById }: { row: BreakdownRow; facet: Facet; routeById: Record<string, NodeRow> }) {
  const faint = row.key === UNSPLIT_KEY || row.key === GONE_KEY || row.key === NO_TAG_KEY || isUncat(row.key);
  if (facet === "route") {
    return (
      <>
        <TkRoundel route={row.key === NO_ROUTE_KEY || row.key === GONE_KEY ? null : routeById[row.key]} />
        <span className={"t" + (faint || row.key === NO_ROUTE_KEY ? " is-faint" : "")}>{row.label}</span>
      </>
    );
  }
  return <span className={"t" + (faint ? " is-faint" : "")}>{row.label}</span>;
}

function canEnter(r: BreakdownRow, _parent: BreakdownRow | null): boolean {
  if (r.key === UNSPLIT_KEY || r.key === GONE_KEY || isUncat(r.key)) return false;
  return !!r.deeper;
}

function Crumbs({
  root,
  total,
  what,
  dec,
  mainCode,
  masked,
}: {
  root: string | null;
  total: number;
  what: string;
  dec: number;
  mainCode: string;
  masked: boolean;
}) {
  const catById = useTicketStore((s) => s.catById);
  const crumbs = statsCrumbs(root, catById);
  const store = useTicketStore.getState;
  const last = crumbs[crumbs.length - 1];
  const here = useRef<HTMLElement>(null);
  const prevRoot = useRef(root);
  useEffect(() => {
    if (prevRoot.current === root) return;
    prevRoot.current = root;
    const a = document.activeElement;
    if (!a || a === document.body) here.current?.focus({ preventScroll: true });
  }, [root]);
  return (
    <nav className="ns-tk-st-crumbs" aria-label="分類層級">
      {crumbs.length > 1 && (
        <button
          type="button"
          className="ns-iconbtn back"
          aria-label={`回上一層：${crumbs[crumbs.length - 2].label}`}
          title="回上一層"
          onClick={() => store().setStatsRoot(crumbs[crumbs.length - 2].id)}
        >
          <TkIcon name="left" size={13} />
        </button>
      )}
      {crumbs.map((c, i) =>
        i < crumbs.length - 1 ? (
          <span key={c.id ?? "all"} className="seg">
            <button type="button" className="lk" onClick={() => store().setStatsRoot(c.id)}>
              {c.label}
            </button>
            <span className="sl" aria-hidden>
              ›
            </span>
          </span>
        ) : (
          <b key={c.id ?? "all"} ref={here} tabIndex={-1} aria-current="location">
            {c.label}
          </b>
        ),
      )}
      <span className="note">
        比例＝占{last.id === null ? what : `「${last.label}」`} {formatDisplayMoney(total, dec, { masked, currency: mainCode })}
      </span>
    </nav>
  );
}

function Bars({
  stats,
  facet,
  kind,
  drill,
  statsSort,
  dec,
  mainCode,
  masked,
  root,
  what,
}: {
  stats: StatsData;
  facet: Facet;
  kind: "expense" | "income";
  drill: string | null;
  statsSort: BreakdownSort;
  dec: number;
  mainCode: string;
  masked: boolean;
  root: string | null;
  what: string;
}) {
  const routes = useNodeStore((s) => s.routes);
  const statsEntries = useTicketStore((s) => s.statsEntries);
  const period = useTicketStore((s) => s.period);
  const monthStartDay = useTicketStore((s) => s.monthStartDay);
  const accById = useTicketStore((s) => s.accById);
  const catById = useTicketStore((s) => s.catById);
  const curByCode = useTicketStore((s) => s.curByCode);
  const filterAccountId = useTicketStore((s) => s.filterAccountId);
  const tagIndex = useTagStore((s) => s.index);

  const [childDrill, setChildDrill] = useState<string | null>(null);
  useEffect(() => {
    setChildDrill(null);
  }, [drill, facet, kind, root, stats.rangeInfo?.from, stats.rangeInfo?.toExcl]);

  const routeById = useMemo(() => {
    const m: Record<string, NodeRow> = {};
    for (const r of routes) if (r.deleted_at === null) m[r.id] = r;
    return m;
  }, [routes]);

  const viewCtx: ViewCtx = useMemo(
    () => ({
      accById,
      catById,
      curByCode,
      ...routeCtx(routes),
      entryTags: entityTagMap(tagIndex, TK_TAG_ENTRY),
      tagName: tagNameOf(tagIndex),
    }),
    [accById, catById, curByCode, routes, tagIndex],
  );

  const curRange = useMemo(
    () => (stats.rangeInfo ? { from: stats.rangeInfo.from, toExcl: stats.rangeInfo.toExcl } : periodRange(period, monthStartDay)),
    [stats.rangeInfo, period, monthStartDay],
  );

  const bd = stats.breakdown;
  const store = useTicketStore.getState;
  const showCrumbs = facet === "category" && (root !== null || bd.rows.some((r) => canEnter(r, null) || !!r.children?.some((k) => canEnter(k, r))));
  const crumbs = showCrumbs ? <Crumbs root={root} total={bd.total} what={what} dec={dec} mainCode={mainCode} masked={masked} /> : null;

  if (!bd.rows.length && !bd.refunds.length)
    return (
      <>
        {crumbs}
        <p className="ns-tk-empty">{VIEW_TEXT.emptyStats}</p>
      </>
    );

  const maxShare = Math.max(0.0001, ...bd.rows.map((r) => r.share));
  const maxCount = Math.max(1, ...bd.rows.map((r) => r.count));

  const renderRow = (r: BreakdownRow, parent: BreakdownRow | null) => {
    const expandable = r.count > 0;
    const open = parent ? childDrill === r.key : drill === r.key;
    const go = facet === "category" && canEnter(r, parent);
    const liveRoute = facet === "route" && !parent && r.key !== NO_ROUTE_KEY && r.key !== GONE_KEY ? routeById[r.key] : undefined;
    const barPct = statsSort === "count" ? (r.count / maxCount) * 100 : (r.share / maxShare) * 100;

    return (
      <li
        key={(parent ? parent.key + "/" : "") + r.key}
        className={
          "ns-tk-st-row" +
          (expandable ? " is-parent" : "") +
          (open ? " is-open" : "") +
          (parent ? " is-child" : "") +
          (go ? " has-go" : "") +
          (liveRoute ? " has-jump" : "")
        }
      >
        <button
          type="button"
          aria-expanded={expandable ? open : undefined}
          disabled={!expandable}
          title={expandable ? `${open ? "收起" : "展開"}「${r.label}」的帳目明細` : undefined}
          onClick={() => {
            if (!expandable) return;
            if (parent) {
              setChildDrill((cur) => (cur === r.key ? null : r.key));
            } else {
              store().setDrill(open ? null : r.key);
            }
          }}
        >
          <span className="c">{expandable && <TkIcon name="right" size={10} />}</span>
          <span className="n">
            <RowName row={r} facet={facet} routeById={routeById} />
          </span>
          <span className="bar" aria-hidden>
            <i style={{ width: `${Math.min(100, barPct).toFixed(1)}%` }} />
          </span>
          <span className="cnt">{r.count} 筆</span>
          <span className="v">{formatDisplayMoney(r.minor, dec, { masked, currency: mainCode })}</span>
          <span className="p">{shareText(r.share)}</span>
        </button>
        {go && (
          <button
            type="button"
            className="ns-tk-st-go"
            aria-label={`進入「${r.label}」`}
            title={`以「${r.label}」為根查看子分類占比`}
            onClick={() => store().setStatsRoot(r.key)}
          >
            進入
            <TkIcon name="right" size={9} />
          </button>
        )}
        {liveRoute && (
          <button
            type="button"
            className="ns-tk-st-jump"
            aria-label={`前往路線圖查看「${r.label}」`}
            title={`前往路線圖「${r.label}」`}
            onClick={() => {
              runAtomicNav(async () => {
                await useNodeStore.getState().openRoute(r.key);
                const ui = useUiStore.getState();
                ui.setPage("routemap");
                ui.setZoom(null);
                ui.select(null);
              });
            }}
          >
            ↗
          </button>
        )}
      </li>
    );
  };

  const renderedRows: ReactNode[] = [];
  for (const r of bd.rows) {
    renderedRows.push(renderRow(r, null));
    if (drill === r.key) {
      const parentTarget = drillOf(facet, r.key, root);
      const parentDrillTarget = parentTarget ? { ...parentTarget, kinds: [kind] } : null;
      if (r.children && r.children.length > 0) {
        for (const k of r.children) {
          renderedRows.push(renderRow(k, r));
          if (childDrill === k.key) {
            const kidEntries = breakdownRowEntries(statsEntries, curRange, facet, k.key, r.key, kind, viewCtx, { catRoot: root });
            const kidTarget = k.key === UNSPLIT_KEY ? null : drillOf(facet, k.key, r.key);
            renderedRows.push(
              <li key={`det-${r.key}/${k.key}`} className="ns-tk-st-rtdetail is-child-detail">
                <StatsEntriesDrawer
                  entries={kidEntries}
                  label={`${r.label} › ${k.label}`}
                  perspectiveAccountId={filterAccountId}
                  drillTarget={kidTarget ? { ...kidTarget, kinds: [kind] } : null}
                  mainCode={mainCode}
                  masked={masked}
                  nested
                />
              </li>,
            );
          }
        }
        if (childDrill === null) {
          const allParentEntries = breakdownRowEntries(statsEntries, curRange, facet, r.key, null, kind, viewCtx, { catRoot: root });
          renderedRows.push(
            <li key={`det-${r.key}`} className="ns-tk-st-rtdetail">
              <StatsEntriesDrawer
                entries={allParentEntries}
                label={r.label}
                perspectiveAccountId={filterAccountId}
                drillTarget={parentDrillTarget}
                mainCode={mainCode}
                masked={masked}
              />
            </li>,
          );
        } else if (parentDrillTarget) {
          renderedRows.push(
            <li key={`foot-${r.key}`} className="ns-tk-st-rtdetail is-foot-only">
              <div className="ns-tk-st-rtfoot">
                <button type="button" className="ns-btn btn-text ns-btn--sm" onClick={() => setChildDrill(null)}>
                  展開「{r.label}」全部 {r.count} 筆
                </button>
                <button
                  type="button"
                  className="ns-btn btn-text ns-btn--sm ns-tk-st-booklink"
                  onClick={() => void store().drillToList(parentDrillTarget)}
                >
                  在帳簿查看 ›
                </button>
              </div>
            </li>,
          );
        }
      } else {
        const rowEntries = breakdownRowEntries(statsEntries, curRange, facet, r.key, null, kind, viewCtx, { catRoot: root });
        renderedRows.push(
          <li key={`det-${r.key}`} className="ns-tk-st-rtdetail">
            <StatsEntriesDrawer
              entries={rowEntries}
              label={r.label}
              perspectiveAccountId={facet === "account" && r.key !== GONE_KEY ? r.key : filterAccountId}
              drillTarget={parentDrillTarget}
              mainCode={mainCode}
              masked={masked}
            />
          </li>,
        );
      }
    }
  }

  return (
    <>
      {crumbs}
      <ul className={"ns-tk-st-rows is-" + kind}>{renderedRows}</ul>
      {bd.refunds.length > 0 && (
        <div className="ns-tk-st-refunds">
          <span className="hd">{VIEW_TEXT.refunds}</span>
          {bd.refunds.map((r) => (
            <span key={r.key} className="it">
              {r.label}（{r.count} 筆） <b>{formatDisplayMoney(r.minor, dec, { masked, currency: mainCode })}</b>
            </span>
          ))}
          <small>退款大於支出的{FACET_NOUN[facet]}不計入圖表與總額</small>
        </div>
      )}
    </>
  );
}

/* ───────── 4B-1 統計頁「資產與淨值變化」視角 ───────── */

function NetWorthOverview({ report, masked }: { report: NetWorthReport; masked: boolean }) {
  const { decimals: dec, currency: cur, focusedAccount } = report;
  const lia = focusedAccount ? report.statementsById[focusedAccount.id]?.liability ?? false : false;
  const delta = describeNetChange(report.netChange, lia);
  const focusedSt = focusedAccount ? report.statementsById[focusedAccount.id] : null;

  return (
    <div className="ns-tk-st-over ns-tk-nw-over" aria-label={focusedAccount ? "帳戶期間餘額總覽" : "資產與淨值總覽"}>
      <div className="ns-tk-st-num">
        <span>{focusedAccount ? "期初餘額" : "期初淨資產"}</span>
        <b>{formatDisplayMoney(report.openingNet, dec, { masked, currency: cur })}</b>
      </div>
      <div className="ns-tk-st-num net">
        <span>{focusedAccount ? "期末餘額" : "期末淨資產"}</span>
        <b>{formatDisplayMoney(report.closingNet, dec, { masked, currency: cur })}</b>
        <small className="nw-delta">
          {masked ? (
            `本期變化 ${MASK_STARS}`
          ) : delta.arrow === "—" ? (
            "本期持平"
          ) : (
            <>
              {delta.arrow} {currencySymbol(cur)} {moneyText(delta.absMinor, dec)}
              {delta.liabilityHint ? `（${delta.liabilityHint}）` : ""}
            </>
          )}
        </small>
      </div>
      {focusedSt ? (
        <>
          <div className="ns-tk-st-num inc">
            <span>本期流入</span>
            <b>
              {formatDisplayMoney(focusedSt.inflow, dec, {
                prefix: !masked && focusedSt.inflow > 0 ? "＋" : undefined,
                masked,
                currency: cur,
              })}
            </b>
          </div>
          <div className="ns-tk-st-num">
            <span>本期流出</span>
            <b>
              {formatDisplayMoney(focusedSt.outflow, dec, {
                prefix: !masked && focusedSt.outflow > 0 ? "−" : undefined,
                masked,
                currency: cur,
              })}
            </b>
          </div>
        </>
      ) : (
        <>
          <div className="ns-tk-st-num inc">
            <span>期末總資產</span>
            <b>{formatDisplayMoney(report.closingAsset, dec, { masked, currency: cur })}</b>
          </div>
          <div className="ns-tk-st-num">
            <span>期末總負債</span>
            <b>{formatDisplayMoney(report.closingLiability, dec, { masked, currency: cur })}</b>
          </div>
        </>
      )}
    </div>
  );
}

function NetWorthTrendChart({
  report,
  statsMode,
  masked,
}: {
  report: NetWorthReport;
  statsMode: TicketStatsMode;
  masked: boolean;
}) {
  const [boxRef, W] = useWidth<HTMLDivElement>();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [pickedIdx, setPickedIdx] = useState<number | null>(null);
  const buckets = report.buckets;
  const firstKey = buckets[0]?.key ?? "";
  const lastKey = buckets[buckets.length - 1]?.key ?? "";

  useEffect(() => {
    setHoverIdx(null);
    setPickedIdx(null);
  }, [statsMode, firstKey, lastKey, buckets.length, report.focusedAccount?.id]);

  const n = Math.max(1, buckets.length);
  const defIdx = defaultBarIndex(buckets);
  const selIdx = hoverIdx ?? (pickedIdx !== null && pickedIdx < n ? pickedIdx : defIdx);
  const sb: NetWorthBucket | undefined = buckets[selIdx] ?? buckets[0];
  const { decimals: dec, currency: cur, focusedAccount } = report;
  const showBreakdownLines = !focusedAccount && buckets.some((b) => b.liability !== 0);

  const plottedBuckets = buckets.filter((b) => !b.future);
  const activeList = plottedBuckets.length > 0 ? plottedBuckets : buckets;
  const scaleValues: number[] = [];
  for (const b of activeList) {
    scaleValues.push(b.net);
    if (showBreakdownLines) {
      scaleValues.push(b.asset, b.liability);
    }
  }
  const axis = computeSignedMoneyAxis(masked ? [0, 100] : scaleValues, dec, 3);

  const H = 192;
  const hasSub = buckets.some((b) => !!b.subLabel);
  const padL = 48;
  const padR = 12;
  const padT = 14;
  const padB = hasSub ? 30 : 22;
  const ih = H - padT - padB;
  const iw = Math.max(10, W - padL - padR);
  const slot = iw / n;
  const labelStride = n > 18 ? Math.ceil(n / 10) : 1;

  const xOf = (i: number) => padL + slot * i + slot / 2;
  const yOf = (v: number) => {
    if (masked) return padT + ih / 2;
    const span = axis.max - axis.min || 1;
    return padT + ih - ((v - axis.min) / span) * ih;
  };

  let lastLiveIdx = buckets.length - 1;
  while (lastLiveIdx > 0 && buckets[lastLiveIdx].future) lastLiveIdx--;
  const liveSlice = buckets.slice(0, lastLiveIdx + 1);

  const buildPath = (pickVal: (b: NetWorthBucket) => number, list: readonly NetWorthBucket[]) =>
    list.map((b, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)} ${yOf(pickVal(b)).toFixed(1)}`).join(" ");

  const netLine = buildPath((b) => b.net, liveSlice);
  const assetLine = showBreakdownLines && !masked ? buildPath((b) => b.asset, liveSlice) : "";
  const liaLine = showBreakdownLines && !masked ? buildPath((b) => b.liability, liveSlice) : "";
  const zeroY = !masked && axis.min <= 0 && axis.max >= 0 ? yOf(0) : padT + ih;
  const netArea =
    !masked && liveSlice.length >= 2
      ? `${netLine} L${xOf(liveSlice.length - 1).toFixed(1)} ${zeroY.toFixed(1)} L${xOf(0).toFixed(1)} ${zeroY.toFixed(1)} Z`
      : "";

  const canJump = (b: NetWorthBucket | undefined): boolean =>
    !!b && !b.future && !!b.pickMode && !!b.pickValue && !(b.pickMode === statsMode && b.isCurrent);

  const jumpToBucket = (b: NetWorthBucket) => {
    if (!b.future && b.pickMode && b.pickValue) {
      const st = useTicketStore.getState();
      if (b.pickMode === "day") void st.jumpStatsPeriod({ mode: "day", day: b.pickValue });
      else if (b.pickMode === "week") void st.jumpStatsPeriod({ mode: "week", week: b.pickValue });
      else if (b.pickMode === "month") void st.jumpStatsPeriod({ mode: "month", month: b.pickValue });
    }
  };

  const chartHeading = focusedAccount ? `「${focusedAccount.name}」餘額走勢` : "淨資產與資產負債走勢";

  return (
    <section className="ns-tk-st-card ns-tk-nw-chartcard" aria-label={chartHeading}>
      <div className="ns-tk-st-h">
        <h2>{chartHeading}</h2>
        <small>滑過或點擊節點查看期末讀數</small>
        <span className="ns-tk-st-legend" aria-hidden>
          <i className="sw nw-net" />
          {focusedAccount ? "帳戶餘額" : "淨資產"}
          {showBreakdownLines && (
            <>
              <i className="sw nw-asset" />
              總資產
              <i className="sw nw-lia" />
              總負債
            </>
          )}
        </span>
      </div>

      {sb && (
        <div className="ns-tk-st-tdet" aria-live="polite">
          <span className="td-lbl">{sb.titlePrefix}</span>
          <span className="td-item is-net">
            <em>{focusedAccount ? "餘額" : "淨資產"}</em>
            <b>{formatDisplayMoney(sb.net, dec, { masked, currency: cur })}</b>
          </span>
          {!focusedAccount && (
            <>
              <span className="td-item is-inc">
                <em>總資產</em>
                <b>{formatDisplayMoney(sb.asset, dec, { masked, currency: cur })}</b>
              </span>
              <span className="td-item">
                <em>總負債</em>
                <b>{formatDisplayMoney(sb.liability, dec, { masked, currency: cur })}</b>
              </span>
            </>
          )}
          {canJump(sb) && (
            <button type="button" className="ns-btn btn-text ns-btn--sm td-jump" onClick={() => jumpToBucket(sb)}>
              切到該期 ›
            </button>
          )}
        </div>
      )}

      <div ref={boxRef} className="ns-tk-st-trendbox" onMouseLeave={() => setHoverIdx(null)}>
        {W > 0 && (
          <svg className="ns-tk-st-trend ns-tk-nw-svg" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="group" aria-label={chartHeading}>
            {axis.ticks.map((tk) => {
              const y = masked
                ? padT + ih - ((tk - axis.min) / (axis.max - axis.min || 1)) * ih
                : yOf(tk);
              const isBase = !masked && tk === 0;
              return (
                <g key={tk}>
                  <line className={"tr-grid" + (isBase ? " is-base" : "")} x1={padL} x2={W - padR} y1={y} y2={y} />
                  <text className="tr-y" x={padL - 6} y={y + 3.5} textAnchor="end">
                    {axisTickMoneyText(tk, dec, masked)}
                  </text>
                </g>
              );
            })}
            {netArea && <path className="nw-area" d={netArea} />}
            {assetLine && <path className="nw-line is-asset" d={assetLine} />}
            {liaLine && <path className="nw-line is-lia" d={liaLine} />}
            {netLine && <path className={"nw-line is-net" + (masked ? " is-masked" : "")} d={netLine} />}
            {buckets.map((b, i) => {
              const cx = xOf(i);
              const cy = yOf(b.net);
              const isSel = i === selIdx;
              const isCur = b.isCurrent;
              const showLabel = i === 0 || i === n - 1 || isCur || (n - 1 - i) % labelStride === 0;
              return (
                <g key={b.key} className={"nw-pt-g" + (isCur ? " is-cur" : "") + (b.future ? " is-future" : "")}>
                  {isSel && !b.future && <line className="nw-guide" x1={cx} x2={cx} y1={padT} y2={padT + ih} />}
                  {!b.future && (
                    <circle
                      className={"nw-dot" + (isSel ? " is-sel" : isCur ? " is-cur" : "")}
                      cx={cx}
                      cy={cy}
                      r={isSel ? 3.8 : isCur ? 3 : 2.2}
                    />
                  )}
                  {showLabel && (
                    <text className={"tr-m" + (isCur ? " is-cur" : "")} x={cx} y={hasSub ? H - 15 : H - 5} textAnchor="middle">
                      {b.label}
                    </text>
                  )}
                  {showLabel && b.subLabel && (
                    <text className="tr-sub" x={cx} y={H - 3} textAnchor="middle">
                      {b.subLabel}
                    </text>
                  )}
                  <rect
                    className="tr-hit"
                    x={padL + slot * i + 1}
                    y={padT - 4}
                    width={Math.max(0, slot - 2)}
                    height={ih + 10}
                    rx={2}
                    onMouseEnter={() => {
                      if (!b.future) setHoverIdx(i);
                    }}
                    onClick={() => {
                      if (b.future) return;
                      setPickedIdx(i);
                      if (canJump(b)) jumpToBucket(b);
                    }}
                  />
                </g>
              );
            })}
          </svg>
        )}
      </div>
    </section>
  );
}

function NetWorthAccountsTable({
  report,
  mainCode,
  mainDec,
  masked,
}: {
  report: NetWorthReport;
  mainCode: string;
  mainDec: number;
  masked: boolean;
}) {
  const accounts = useTicketStore((s) => s.accounts);
  const curByCode = useTicketStore((s) => s.curByCode);
  const statsNetWorthEntries = useTicketStore((s) => s.statsNetWorthEntries);
  const [openAccId, setOpenAccId] = useState<string | null>(null);

  useEffect(() => {
    setOpenAccId(null);
  }, [report.rangeInfo.from, report.rangeInfo.toExcl, report.focusedAccount?.id]);

  const periodRangeObj = useMemo(
    () => ({ from: report.rangeInfo.from, toExcl: report.rangeInfo.toExcl }),
    [report.rangeInfo.from, report.rangeInfo.toExcl],
  );

  const fmtOwn = (st: AccountPeriodStatement, minor: number, prefix?: "＋" | "−") => {
    const dec = curByCode[st.currency]?.decimals ?? 2;
    const foreign = st.currency !== mainCode;
    if (masked) return maskedMoneyText(foreign ? st.currency : undefined, { withSymbol: foreign });
    const neg = !prefix && minor < 0 ? "−" : "";
    const body = moneyText(Math.abs(minor), dec);
    return `${prefix ?? neg}${foreign ? `${currencySymbol(st.currency)} ` : ""}${body}`;
  };

  return (
    <section className="ns-tk-st-card ns-tk-nw-tablecard" aria-label="各帳戶期間餘額變動對帳總表">
      <div className="ns-tk-st-h">
        <h2>各帳戶期間餘額變動對帳</h2>
        <small>點任一有進出的帳戶列可原地展開當期明細（含轉帳、繳卡費與貸款還本）</small>
      </div>

      {report.groups.length === 0 ? (
        <p className="ns-tk-empty">尚無帳戶資料</p>
      ) : (
        <div className="ns-tk-nw-groups">
          <div className="ns-tk-nw-thead" aria-hidden="true">
            <span className="c-name">帳戶</span>
            <span className="c-num">期初</span>
            <span className="c-num">＋</span>
            <span className="c-num">−</span>
            <span className="c-num">期末</span>
            <span className="c-delta">Δ</span>
          </div>
          {report.groups.map((grp) => (
            <div key={grp.groupKey} className="ns-tk-nw-grp">
              <div className="ns-tk-nw-grphd">
                <span className="g-title">
                  {grp.label}
                  {grp.liability && <em className="lia">負債</em>}
                </span>
                {!report.focusedAccount && grp.rows.length > 1 && (
                  <span className="g-sum">
                    期末合計 <b>{formatDisplayMoney(grp.closingMain, mainDec, { masked, currency: mainCode })}</b>
                  </span>
                )}
              </div>
              <ul className="ns-tk-nw-list">
                {grp.rows.map(({ account: a, statement: st }) => {
                  const expandable = st.entryCount > 0;
                  const open = expandable && openAccId === a.id;
                  const dec = curByCode[a.currency]?.decimals ?? 2;
                  const delta = describeNetChange(st.netChange, st.liability);
                  const label = acctLabel(a, accounts);
                  const rowEntries = open ? accountPeriodEntries(statsNetWorthEntries, periodRangeObj, a.id) : [];

                  return (
                    <li key={a.id} className={"ns-tk-nw-item" + (open ? " is-open" : "")}>
                      <button
                        type="button"
                        className="ns-tk-nw-row"
                        disabled={!expandable}
                        aria-expanded={expandable ? open : undefined}
                        onClick={() => {
                          if (!expandable) return;
                          setOpenAccId((cur) => (cur === a.id ? null : a.id));
                        }}
                      >
                        <span className="c-name">
                          <span className="chev" aria-hidden="true">
                            {expandable && <TkIcon name="right" size={10} />}
                          </span>
                          <span className="nm">{label}</span>
                          {a.currency !== mainCode && <small className="cur">{a.currency}</small>}
                        </span>
                        <span className="c-num">{fmtOwn(st, st.opening)}</span>
                        <span className={"c-num" + (!masked && st.inflow > 0 ? " is-in" : !masked && st.inflow === 0 ? " is-flat" : "")}>
                          {masked
                            ? fmtOwn(st, 0)
                            : st.inflow > 0
                              ? fmtOwn(st, st.inflow, "＋")
                              : st.inflow < 0
                                ? fmtOwn(st, st.inflow, "−")
                                : "—"}
                        </span>
                        <span className={"c-num" + (!masked && st.outflow === 0 && st.adjust === 0 ? " is-flat" : "")}>
                          {masked
                            ? fmtOwn(st, 0)
                            : st.outflow > 0
                              ? fmtOwn(st, st.outflow, "−")
                              : st.outflow < 0
                                ? fmtOwn(st, st.outflow, "＋")
                                : st.adjust === 0
                                  ? "—"
                                  : null}
                          {!masked && st.adjust !== 0 && (
                            <small className="adj">
                              ± {moneyText(st.adjust, dec, st.adjust > 0 ? { prefix: "＋" } : undefined)}
                            </small>
                          )}
                        </span>
                        <span className="c-num is-close">{fmtOwn(st, st.closing)}</span>
                        <span className="c-delta">
                          {masked ? (
                            `Δ ${MASK_STARS}`
                          ) : delta.arrow === "—" ? (
                            <span className="is-flat">—</span>
                          ) : (
                            <b>
                              {delta.arrow} {moneyText(delta.absMinor, dec)}
                            </b>
                          )}
                        </span>
                      </button>
                      {open && (
                        <StatsEntriesDrawer
                          entries={rowEntries}
                          label={label}
                          perspectiveAccountId={a.id}
                          drillTarget={{ accountId: a.id }}
                          mainCode={mainCode}
                          masked={masked}
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/* ───────── 期間控制列 ───────── */

const STATS_MODE_TABS: readonly TabItem<TicketStatsMode>[] = [
  { key: "day", label: "日" },
  { key: "week", label: "週" },
  { key: "month", label: "月" },
  { key: "year", label: "年" },
  { key: "custom", label: "自訂" },
];

const TODAY_LABEL: Record<Exclude<TicketStatsMode, "custom">, string> = {
  day: "今天",
  week: "本週",
  month: "本月",
  year: "今年",
};

function TicketStatsPeriodBar({
  statsSpec,
  statsLens,
  rangeInfo,
  today,
  thisMonth,
  weekStart,
}: {
  statsSpec: TicketStatsSpec;
  statsLens: TicketStatsLens;
  rangeInfo: ResolvedTicketStatsRange;
  today: string;
  thisMonth: string;
  weekStart: 0 | 1;
}) {
  const store = useTicketStore.getState;
  const [jumpAnchor, setJumpAnchor] = useState<HTMLElement | null>(null);
  const [pickSide, setPickSide] = useState<"from" | "to" | null>(null);
  const fromBtnRef = useRef<HTMLButtonElement>(null);
  const toBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setJumpAnchor(null);
    setPickSide(null);
  }, [statsSpec.mode]);

  const thisYear = thisMonth.slice(0, 4);
  const thisWeek = weekStartOfDayKey(today, weekStart);
  const preset7From = dayStep(today, -6);
  const preset30From = dayStep(today, -29);
  const isPreset7 = statsSpec.mode === "custom" && rangeInfo.from === preset7From && rangeInfo.to === today;
  const isPreset30 = statsSpec.mode === "custom" && rangeInfo.from === preset30From && rangeInfo.to === today;

  const nextDisabled =
    statsSpec.mode === "day"
      ? rangeInfo.from >= today
      : statsSpec.mode === "week"
        ? rangeInfo.from >= thisWeek
        : statsSpec.mode === "month"
          ? statsSpec.month >= thisMonth
          : statsSpec.mode === "year"
            ? statsSpec.year >= thisYear
            : true;

  const quickFrom: readonly DateQuick[] = [
    { label: "近 7 天起", day: preset7From },
    { label: "近 30 天起", day: preset30From },
    { label: "今天", day: today },
  ];
  const quickTo: readonly DateQuick[] = [
    { label: "今天", day: today },
    { label: "昨天", day: dayStep(today, -1) },
  ];

  return (
    <div className="ns-tk-st-pbar" role="region" aria-label="統計期間與視角控制列">
      <div className="ns-tk-st-pbar-left">
        <Tabs
          items={STATS_MODE_TABS}
          value={statsSpec.mode}
          onChange={(m) => void store().setStatsMode(m)}
          size="md"
          aria-label="統計期間"
          className="ns-tk-st-span"
        />
        <Segmented<TicketStatsLens>
          options={LENS_OPTIONS}
          value={statsLens}
          onChange={(v) => store().setStatsLens(v)}
          compact
          aria-label="統計視角"
          className="ns-tk-st-lens"
        />
      </div>
      {statsSpec.mode !== "custom" ? (
        <div className="ns-tk-st-psub">
          <DateNav
            unit={statsSpec.mode}
            title={rangeInfo.title}
            todayLabel={TODAY_LABEL[statsSpec.mode]}
            isToday={rangeInfo.isCurrent}
            nextDisabled={nextDisabled}
            onPrev={() => void store().stepStatsPeriod(-1)}
            onNext={() => void store().stepStatsPeriod(1)}
            onToday={() => void store().resetStatsToCurrent()}
            onTitle={(el) => setJumpAnchor(el)}
            titleExpanded={jumpAnchor !== null}
          />
          {statsSpec.mode !== "day" && (
            <span className="ns-tk-st-pspan">
              {shortDay(rangeInfo.from)} – {shortDay(rangeInfo.to)}
            </span>
          )}
        </div>
      ) : (
        <div className="ns-tk-st-psub is-custom">
          <div className="ns-tk-st-presets">
            <button
              type="button"
              className={"chip ns-chip" + (isPreset7 ? " is-on" : "")}
              aria-pressed={isPreset7}
              onClick={() => void store().setStatsCustomRange(preset7From, today)}
            >
              近 7 天
            </button>
            <button
              type="button"
              className={"chip ns-chip" + (isPreset30 ? " is-on" : "")}
              aria-pressed={isPreset30}
              onClick={() => void store().setStatsCustomRange(preset30From, today)}
            >
              近 30 天
            </button>
          </div>
          <button
            ref={fromBtnRef}
            type="button"
            className={"chip ns-chip ns-tk-st-datebtn" + (pickSide === "from" ? " is-on" : "")}
            aria-haspopup="dialog"
            aria-expanded={pickSide === "from"}
            onClick={() => setPickSide((s) => (s === "from" ? null : "from"))}
          >
            <IconCalendar size={13} />
            <span>起 {rangeInfo.from}</span>
          </button>
          <span className="ns-tk-st-tilde" aria-hidden>
            ～
          </span>
          <button
            ref={toBtnRef}
            type="button"
            className={"chip ns-chip ns-tk-st-datebtn" + (pickSide === "to" ? " is-on" : "")}
            aria-haspopup="dialog"
            aria-expanded={pickSide === "to"}
            onClick={() => setPickSide((s) => (s === "to" ? null : "to"))}
          >
            <IconCalendar size={13} />
            <span>迄 {rangeInfo.to}</span>
          </button>
        </div>
      )}

      {jumpAnchor !== null && statsSpec.mode === "day" && (
        <PeriodJump
          unit="day"
          anchor={jumpAnchor}
          value={rangeInfo.from}
          today={today}
          maxDate={today}
          onPickDay={(d) => void store().jumpStatsPeriod({ mode: "day", day: d })}
          onClose={() => setJumpAnchor(null)}
          shell="desktop"
        />
      )}
      {jumpAnchor !== null && statsSpec.mode === "week" && (
        <PeriodJump
          unit="week"
          anchor={jumpAnchor}
          value={rangeInfo.from}
          today={today}
          weekStart={weekStart}
          maxDate={today}
          onPickWeek={(wk) => void store().jumpStatsPeriod({ mode: "week", week: wk })}
          onToday={() => void store().jumpStatsPeriod({ mode: "week", week: thisWeek })}
          onClose={() => setJumpAnchor(null)}
          shell="desktop"
        />
      )}
      {jumpAnchor !== null && statsSpec.mode === "month" && (
        <PeriodJump
          unit="month"
          anchor={jumpAnchor}
          value={statsSpec.month}
          currentMonth={thisMonth}
          today={today}
          maxMonth={thisMonth}
          onPickMonth={(ym) => void store().jumpStatsPeriod({ mode: "month", month: ym })}
          onToday={() => void store().jumpStatsPeriod({ mode: "month", month: thisMonth })}
          onClose={() => setJumpAnchor(null)}
          shell="desktop"
        />
      )}
      {jumpAnchor !== null && statsSpec.mode === "year" && (
        <PeriodJump
          unit="year"
          anchor={jumpAnchor}
          value={Number(statsSpec.year)}
          currentYear={Number(thisYear)}
          maxYear={Number(thisYear)}
          onPickYear={(y) => void store().jumpStatsPeriod({ mode: "year", year: String(y).padStart(4, "0") })}
          onToday={() => void store().jumpStatsPeriod({ mode: "year", year: thisYear })}
          onClose={() => setJumpAnchor(null)}
          shell="desktop"
        />
      )}

      {statsSpec.mode === "custom" && pickSide === "from" && (
        <DatePicker
          label="選擇起始日"
          value={rangeInfo.from}
          max={rangeInfo.to}
          today={today}
          quick={quickFrom}
          markValue
          anchor={fromBtnRef.current}
          onPick={(d) => {
            void store().setStatsCustomRange(d, rangeInfo.to);
            setPickSide(null);
          }}
          onClose={() => setPickSide(null)}
        />
      )}
      {statsSpec.mode === "custom" && pickSide === "to" && (
        <DatePicker
          label="選擇結束日"
          value={rangeInfo.to}
          min={rangeInfo.from}
          max={today}
          today={today}
          quick={quickTo}
          markValue
          anchor={toBtnRef.current}
          onPick={(d) => {
            void store().setStatsCustomRange(rangeInfo.from, d);
            setPickSide(null);
          }}
          onClose={() => setPickSide(null)}
        />
      )}
    </div>
  );
}

/* ───────── 視圖主體 ───────── */

export function TicketStats() {
  const stats = useTicketStore((s) => s.stats);
  const statsLens = useTicketStore((s) => s.statsLens);
  const statsNetWorth = useTicketStore((s) => s.statsNetWorth);
  const statsSpec = useTicketStore((s) => s.statsSpec);
  const monthStartDay = useTicketStore((s) => s.monthStartDay);
  const facet = useTicketStore((s) => s.facet);
  const facetKind = useTicketStore((s) => s.facetKind);
  const statsSort = useTicketStore((s) => s.statsSort);
  const drill = useTicketStore((s) => s.drill);
  const statsRoot = useTicketStore((s) => s.statsRoot);
  const filterAccountId = useTicketStore((s) => s.filterAccountId);
  const mainCur = useTicketStore((s) => mainCurrencyOf(s.curByCode));
  const masked = useTicketStore(isTicketAmountMasked);
  const dec = mainCur.decimals;
  const mainCode = mainCur.code;
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const weekStart = useUiStore((s) => s.weekStart);
  const today = todayKey(dayStartHour);
  const thisMonth = monthOf(today, monthStartDay);
  const store = useTicketStore.getState;

  if (!stats) {
    return (
      <div className="ns-tk-stats is-loading" aria-busy="true">
        <p className="ns-tk-empty">正在算…</p>
      </div>
    );
  }
  const facets = FACETS.filter(([k]) => !(k === "account" && filterAccountId !== null));
  const rangeInfo = stats.rangeInfo ?? resolveTicketStatsRange(statsSpec, today, weekStart, monthStartDay);
  const trendBars: readonly TicketTrendBar[] =
    stats.trendBars ??
    stats.trend.map((p, i) => ({
      key: p.month,
      label: String(Number(p.month.slice(5, 7))),
      subLabel: i === 0 || p.month.slice(5, 7) === "01" ? `'${p.month.slice(2, 4)}` : null,
      titlePrefix: `${Number(p.month.slice(0, 4))} 年 ${Number(p.month.slice(5, 7))} 月`,
      income: p.income,
      expense: p.expense,
      isCurrent: statsSpec.mode === "month" && p.month === statsSpec.month,
      future: p.month > thisMonth,
      pickMode: "month",
      pickValue: p.month,
    }));

  const trendHeading =
    statsSpec.mode === "day"
      ? { title: "近期趨勢", sub: "近 14 日・滑過看明細，點長條切到該日" }
      : statsSpec.mode === "week"
        ? { title: "各週比較", sub: "近 8 週・滑過看明細，點長條切到該週" }
        : statsSpec.mode === "year"
          ? { title: "各月比較", sub: "這一年 1–12 月・滑過看明細，點長條切到該月" }
          : statsSpec.mode === "custom"
            ? { title: "區間趨勢", sub: `${rangeInfo.title}（共 ${rangeInfo.totalDays} 日）` }
            : { title: "各月比較", sub: "近 12 個月・滑過看明細，點長條切到該月" };

  return (
    <div className="ns-tk-stats">
      <TicketStatsPeriodBar
        statsSpec={statsSpec}
        statsLens={statsLens}
        rangeInfo={rangeInfo}
        today={today}
        thisMonth={thisMonth}
        weekStart={weekStart}
      />

      {statsLens === "networth" && statsNetWorth ? (
        <>
          <div className="ns-tk-st-top">
            <NetWorthOverview report={statsNetWorth} masked={masked} />
          </div>
          <NetWorthTrendChart report={statsNetWorth} statsMode={statsSpec.mode} masked={masked} />
          <NetWorthAccountsTable report={statsNetWorth} mainCode={mainCode} mainDec={dec} masked={masked} />
        </>
      ) : (
        <>
          <div className="ns-tk-st-top">
            <Overview stats={stats} dec={dec} mainCode={mainCode} masked={masked} />
          </div>

          {statsSpec.mode === "month" && <BudgetCard />}

          <section className="ns-tk-st-card" aria-label={trendHeading.title}>
            <div className="ns-tk-st-h">
              <h2>{trendHeading.title}</h2>
              <small>{trendHeading.sub}</small>
              <span className="ns-tk-st-legend" aria-hidden>
                <i className="sw exp" />
                支出
                <i className="sw inc" />
                收入
              </span>
            </div>
            <Trend bars={trendBars} statsMode={statsSpec.mode} dec={dec} mainCode={mainCode} masked={masked} />
          </section>

          <section className="ns-tk-st-card" aria-label="占比">
            <div className="ns-tk-st-h">
              <h2>占比</h2>
              <small>
                {facet === "route"
                  ? "點任一列原地展開當期明細，點 ↗ 前往路線圖"
                  : facet === "category"
                    ? "點任一列原地展開子層與當期明細，點「進入 ›」下鑽分類層級"
                    : "點任一列原地展開當期帳目明細"}
              </small>
            </div>
            <div className="ns-tk-st-facets">
              <span className="ns-tk-seg" role="group" aria-label="切面">
                {facets.map(([k, l]) => (
                  <button key={k} type="button" aria-pressed={facet === k} onClick={() => store().setFacet(k)}>
                    {l}
                  </button>
                ))}
              </span>
              <span className="ns-tk-seg" role="group" aria-label="支出或收入">
                {KINDS.map(([k, l]) => (
                  <button key={k} type="button" aria-pressed={facetKind === k} onClick={() => store().setFacetKind(k)}>
                    {l}
                  </button>
                ))}
              </span>
              <span className="ns-tk-seg ns-tk-st-sortseg" role="group" aria-label="統計排序">
                {SORTS.map(([k, l]) => (
                  <button key={k} type="button" aria-pressed={statsSort === k} onClick={() => store().setStatsSort(k)}>
                    {l}
                  </button>
                ))}
              </span>
            </div>
            {facet === "tag" && stats.breakdown.rows.length > 0 && <p className="ns-tk-st-tagnote">{VIEW_TEXT.tagNote(facetKind)}</p>}
            <Bars
              stats={stats}
              facet={facet}
              kind={facetKind}
              drill={drill}
              statsSort={statsSort}
              dec={dec}
              mainCode={mainCode}
              masked={masked}
              root={statsRoot}
              what={rangeInfo.tag + (facetKind === "expense" ? "支出" : "收入")}
            />
          </section>
        </>
      )}
    </div>
  );
}
