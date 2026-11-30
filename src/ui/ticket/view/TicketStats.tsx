/**
 * TicketStats——售票口桌機的統計視圖（②契約 §5.1【統計】、0-1、0-6～0-9；v1.33 3B 增列各切面「筆數」＆「依金額｜依筆數」排序＆「依路線」原地手風琴展開明細與 ↗ 跳路線圖）。
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { isTicketAmountMasked, useTicketStore } from "../../../store/ticketStore";
import { runAtomicNav } from "../../../store/navHistoryStore";
import { useUiStore } from "../../../store/uiStore";
import { useNodeStore } from "../../../store/nodeStore";
import { todayKey } from "../../../lib/date";
import {
  MASK_STARS,
  UNCAT_EXPENSE_ID,
  UNCAT_INCOME_ID,
  categoryLabel,
  formatDisplayMoney,
  mainCurrencyOf,
  maskedMoneyText,
  monthOf,
  moneyText,
  rowAmount,
} from "../../../domain/ticket";
import {
  GONE_KEY,
  NO_ROUTE_KEY,
  NO_TAG_KEY,
  UNSPLIT_KEY,
  VIEW_TEXT,
  compactMoney,
  dayStep,
  periodRange,
  resolveTicketStatsRange,
  routeBreakdownEntries,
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
} from "../../../domain/ticketView";
import type { NodeRow } from "../../../domain/node";
import { TkIcon, TkRoundel } from "../TicketLedger";
import { BudgetCard } from "../plan/BudgetCard";
import { DateNav } from "../../common/DateNav";
import { DatePicker, type DateQuick } from "../../common/DatePicker";
import { IconCalendar } from "../../common/icons";
import { PeriodJump } from "../../common/periodJump/PeriodJump";
import { Tabs, type TabItem } from "../../common/Tabs";
import "../ticket-4-extras.css";
import "../ticket-4b.css";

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

/* ───────── 總覽三數＋多日日均支出與前期對比 ───────── */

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

/* ───────── 區間趨勢長條（日／週／月／年／自訂） ───────── */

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

function Trend({
  bars,
  dec,
  mainCode,
  masked,
}: {
  bars: readonly TicketTrendBar[];
  dec: number;
  mainCode: string;
  masked: boolean;
}) {
  const [boxRef, W] = useWidth<HTMLDivElement>();
  const H = 182;
  const hasSub = bars.some((b) => !!b.subLabel);
  const base = H - (hasSub ? 28 : 22);
  const top = 30;
  const fs = 10;
  const count = Math.max(1, bars.length);
  const max = Math.max(1, ...bars.map((b) => Math.max(b.expense, b.income)));
  const gw = W / count;
  const bw = Math.min(18, Math.max(3, gw * 0.3));
  const gap = count > 20 ? 1.5 : 3;
  const labelStride = count > 20 ? Math.ceil(count / 10) : 1;
  const hOf = (v: number) => Math.max(v > 0 ? 1.5 : 0, (Math.max(0, v) / max) * (base - top));

  const pick = (b: TicketTrendBar) => {
    if (b.future || !b.pickMode || !b.pickValue) return;
    const st = useTicketStore.getState();
    if (b.pickMode === "day") void st.jumpStatsPeriod({ mode: "day", day: b.pickValue });
    else if (b.pickMode === "week") void st.jumpStatsPeriod({ mode: "week", week: b.pickValue });
    else if (b.pickMode === "month") void st.jumpStatsPeriod({ mode: "month", month: b.pickValue });
  };
  const onKey = (e: KeyboardEvent<SVGGElement>, b: TicketTrendBar) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    e.stopPropagation();
    pick(b);
  };

  return (
    <div ref={boxRef} className="ns-tk-st-trendbox">
      {W > 0 && (
        <svg className="ns-tk-st-trend" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="group" aria-label="趨勢比較：支出與收入">
          <line className="tr-base" x1={0} x2={W} y1={base + 0.5} y2={base + 0.5} />
          {bars.map((b, i) => {
            const cx = gw * i + gw / 2;
            const isCur = b.isCurrent;
            const future = b.future;
            const clickable = !future && !!b.pickMode && !!b.pickValue;
            const showLabel = i === 0 || i === count - 1 || isCur || i % labelStride === 0;
            const showValues = count <= 16;
            const xe = cx - bw - gap / 2;
            const xi = cx + gap / 2;
            const he = hOf(b.expense);
            const hi = hOf(b.income);
            let ye = base - he - 4;
            let yi = base - hi - 4;
            if (b.income && b.expense && Math.abs(ye - yi) < fs + 2) {
              if (yi <= ye) yi = ye - (fs + 2);
              else ye = yi - (fs + 2);
            }
            const title = `${b.titlePrefix}：支出 ${formatDisplayMoney(b.expense, dec, { masked, currency: mainCode })}、收入 ${formatDisplayMoney(
              b.income,
              dec,
              { masked, currency: mainCode },
            )}`;
            return (
              <g
                key={b.key}
                className={"tr-g" + (isCur ? " is-cur" : "") + (!clickable ? " is-future" : "")}
                role={clickable ? "button" : undefined}
                tabIndex={clickable ? 0 : undefined}
                aria-label={clickable ? title : undefined}
                aria-pressed={clickable ? isCur : undefined}
                onClick={() => pick(b)}
                onKeyDown={(e) => onKey(e, b)}
              >
                <title>{title}</title>
                <rect className="tr-hit" x={gw * i + 1} y={0} width={Math.max(0, gw - 2)} height={H} rx={2} />
                {showLabel && (
                  <text className="tr-m" x={cx} y={hasSub ? H - 15 : H - 6} textAnchor="middle">
                    {b.label}
                  </text>
                )}
                {showLabel && b.subLabel && (
                  <text className="tr-sub" x={cx} y={H - 3} textAnchor="middle">
                    {b.subLabel}
                  </text>
                )}
                <rect className="tr-exp" x={xe} y={base - he} width={bw} height={he} rx={1} />
                <rect className="tr-inc" x={xi} y={base - hi} width={bw} height={hi} rx={1} />
                {showValues && !future && b.expense !== 0 && (!masked || isCur) && (
                  <text className="tr-v" x={xe + bw / 2} y={ye} textAnchor="middle">
                    {masked ? MASK_STARS : compactMoney(b.expense, dec)}
                  </text>
                )}
                {showValues && !future && !masked && b.income !== 0 && (
                  <text className="tr-v is-inc" x={xi + bw / 2} y={yi} textAnchor="middle">
                    {compactMoney(b.income, dec)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

/* ───────── 占比橫條 ───────── */

function drillOf(facet: Facet, key: string, parentKey: string | null): Partial<EntryFilter> | null {
  if (key === GONE_KEY) return null;
  if (facet === "category") {
    if (key === UNSPLIT_KEY) return parentKey ? { categoryIds: [parentKey] } : null;
    return { categoryIds: [key] };
  }
  if (facet === "tag") {
    if (key === NO_TAG_KEY) return null;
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

function canEnter(r: BreakdownRow, parent: BreakdownRow | null): boolean {
  if (!parent || r.key === UNSPLIT_KEY || r.key === GONE_KEY || isUncat(r.key)) return false;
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

function RouteEntriesAccordion({
  routeKey,
  routeLabel,
  kind,
  target,
  mainCode,
  masked,
}: {
  routeKey: string;
  routeLabel: string;
  kind: "expense" | "income";
  target: Partial<EntryFilter> | null;
  mainCode: string;
  masked: boolean;
}) {
  const statsEntries = useTicketStore((s) => s.statsEntries);
  const stats = useTicketStore((s) => s.stats);
  const period = useTicketStore((s) => s.period);
  const monthStartDay = useTicketStore((s) => s.monthStartDay);
  const catById = useTicketStore((s) => s.catById);
  const accById = useTicketStore((s) => s.accById);
  const curByCode = useTicketStore((s) => s.curByCode);
  const filterAccountId = useTicketStore((s) => s.filterAccountId);
  const routes = useNodeStore((s) => s.routes);
  const store = useTicketStore.getState;

  const list = useMemo(() => {
    const r = stats?.rangeInfo ? { from: stats.rangeInfo.from, toExcl: stats.rangeInfo.toExcl } : periodRange(period, monthStartDay);
    return routeBreakdownEntries(statsEntries, r, routeKey, kind, routeCtx(routes));
  }, [statsEntries, stats?.rangeInfo, period, monthStartDay, routeKey, kind, routes]);

  const withYear = stats?.statsMode === "year" || period.span === "year" || new Set(list.map((e) => e.occurred_on.slice(0, 4))).size > 1;

  return (
    <li className="ns-tk-st-rtdetail">
      <ul className="ns-tk-st-rtlist" aria-label={`「${routeLabel}」的帳目明細`}>
        {list.map((e) => {
          const amt = rowAmount(e, filterAccountId, accById, mainCode);
          const curDec = curByCode[amt.currency]?.decimals ?? 2;
          const foreign = amt.currency !== mainCode;
          const catText = categoryLabel(e.category_id ? (catById[e.category_id] ?? null) : null, catById, { short: true });
          const dateStr = withYear ? `${e.occurred_on.slice(0, 4)}/${shortDay(e.occurred_on)}` : shortDay(e.occurred_on);
          return (
            <li key={e.id}>
              <button
                type="button"
                className="ns-tk-st-rtitem"
                title="在帳簿開啟這一筆"
                onClick={() => {
                  runAtomicNav(() => {
                    void store().jumpToEntry(e.id);
                  });
                }}
              >
                <span className="dt">{dateStr}</span>
                <span className="cat">{catText}</span>
                <span className={"nt" + (e.note ? "" : " is-empty")}>{e.note || "—"}</span>
                <span className="amt">
                  {amt.prefix}
                  <b>{masked ? maskedMoneyText(amt.currency) : moneyText(amt.minor, curDec)}</b>
                  {!masked && foreign && <small className="cur">{amt.currency}</small>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {target && list.length > 0 && (
        <div className="ns-tk-st-rtfoot">
          <button
            type="button"
            className="ns-btn btn-text ns-btn--sm"
            onClick={() => void store().drillToList({ ...target, kinds: [kind] })}
          >
            在帳簿篩選全部（{list.length} 筆）›
          </button>
        </div>
      )}
    </li>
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
  const routeById = useMemo(() => {
    const m: Record<string, NodeRow> = {};
    for (const r of routes) if (r.deleted_at === null) m[r.id] = r;
    return m;
  }, [routes]);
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

  const li = (r: BreakdownRow, parent: BreakdownRow | null) => {
    const isRouteAccordion = facet === "route" && !parent;
    const isParent = (!parent && !!r.children && r.children.length > 0) || isRouteAccordion;
    const open = isParent && drill === r.key;
    const target = drillOf(facet, r.key, parent ? parent.key : root);
    const kindLabel = kind === "expense" ? "支出" : "收入";
    const go = facet === "category" && canEnter(r, parent);
    const liveRoute = isRouteAccordion && r.key !== NO_ROUTE_KEY && r.key !== GONE_KEY ? routeById[r.key] : undefined;
    const barPct = statsSort === "count" ? (r.count / maxCount) * 100 : (r.share / maxShare) * 100;

    return (
      <li
        key={(parent ? parent.key + "/" : "") + r.key}
        className={
          "ns-tk-st-row" +
          (isParent ? " is-parent" : "") +
          (open ? " is-open" : "") +
          (parent ? " is-child" : "") +
          (go ? " has-go" : "") +
          (liveRoute ? " has-jump" : "")
        }
      >
        <button
          type="button"
          aria-expanded={isParent ? open : undefined}
          disabled={!isParent && target === null}
          title={
            isRouteAccordion
              ? `${open ? "收起" : "展開"}「${r.label}」的帳目明細`
              : isParent
                ? `${open ? "收起" : "展開"}子${FACET_NOUN[facet]}`
                : target
                  ? `到清單看這些帳（${kindLabel}）`
                  : r.key === NO_TAG_KEY
                    ? "沒掛荷札的帳沒辦法用荷札篩選"
                    : "這些帳的分類、帳戶或路線已刪除，無法篩選"
          }
          onClick={() => {
            if (isParent) store().setDrill(open ? null : r.key);
            else if (target) void store().drillToList({ ...target, kinds: [kind] });
          }}
        >
          <span className="c">{isParent && <TkIcon name="right" size={10} />}</span>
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
            title={`看「${r.label}」底下的分類`}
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
    renderedRows.push(li(r, null));
    if (facet === "route" && drill === r.key) {
      renderedRows.push(
        <RouteEntriesAccordion
          key={`rt-det-${r.key}`}
          routeKey={r.key}
          routeLabel={r.label}
          kind={kind}
          target={drillOf("route", r.key, null)}
          mainCode={mainCode}
          masked={masked}
        />,
      );
    } else if (drill === r.key && r.children) {
      for (const k of r.children) renderedRows.push(li(k, r));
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
  rangeInfo,
  today,
  thisMonth,
  weekStart,
}: {
  statsSpec: TicketStatsSpec;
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
    <div className="ns-tk-st-pbar" role="region" aria-label="統計期間控制列">
      <Tabs
        items={STATS_MODE_TABS}
        value={statsSpec.mode}
        onChange={(m) => void store().setStatsMode(m)}
        size="md"
        aria-label="統計期間"
        className="ns-tk-st-span"
      />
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

/* ───────── 視圖 ───────── */

export function TicketStats() {
  const stats = useTicketStore((s) => s.stats);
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
      ? { title: "近期趨勢", sub: "近 14 日・點長條切到該日" }
      : statsSpec.mode === "week"
        ? { title: "各週比較", sub: "近 8 週・點長條切到該週" }
        : statsSpec.mode === "year"
          ? { title: "各月比較", sub: "這一年 1–12 月・點長條切到該月" }
          : statsSpec.mode === "custom"
            ? { title: "區間趨勢", sub: `${rangeInfo.title}（共 ${rangeInfo.totalDays} 日）` }
            : { title: "各月比較", sub: "近 12 個月・點長條切到該月" };

  return (
    <div className="ns-tk-stats">
      <TicketStatsPeriodBar
        statsSpec={statsSpec}
        rangeInfo={rangeInfo}
        today={today}
        thisMonth={thisMonth}
        weekStart={weekStart}
      />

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
        <Trend bars={trendBars} dec={dec} mainCode={mainCode} masked={masked} />
      </section>

      <section className="ns-tk-st-card" aria-label="占比">
        <div className="ns-tk-st-h">
          <h2>占比</h2>
          <small>
            {facet === "category"
              ? "點主分類可展開，點子分類可看明細"
              : facet === "route"
                ? "點路線列原地展開當期明細，點 ↗ 前往路線圖"
                : facet === "tag"
                  ? "點上層荷札可展開，點子荷札可看明細"
                  : "點任一列可看明細"}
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
    </div>
  );
}
