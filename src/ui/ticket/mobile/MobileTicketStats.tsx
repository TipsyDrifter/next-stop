/**
 * MobileTicketStats —— 售票口手機統計視圖（《回饋專卷二》4B-1 / 4B-2 / 4B-3 · D-1.47-7）。
 *
 * 與桌機 `TicketStats` 雙端同等：
 *   1. 4B-1「收支統計 ｜ 資產與淨值」雙視角（Segmented），聯動五段期間（日｜週｜月｜年｜自訂）：
 *      頂部四數總覽 ＋ 帶左側 Y 軸 Nice Ticks 之淨資產／資產／負債 SVG 走勢圖（點節點看讀數、再點跳子期）＋ 各帳戶期間消長對帳總表（點帳戶列原地展開明細）
 *   2. 4B-2 四大占比分頁（分類・帳戶・路線・荷札，含未掛荷札／無路線／未分類／未細分／已刪除）100% 統一原地手風琴展開明細（20 筆分頁、點單筆 openEntry、角落「在帳簿查看 ›」）
 *   3. 4B-3 收支趨勢圖升級為「頂部互動讀數列＋左側 Y 軸 Nice Ticks＋水平參考細線」；橫向比例條統一 6px 高度、`--radius-ctl` 與一致底軌。
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useBackLayer } from "../../mobile/backStack";
import { revealOnRouteMap } from "../../mobile/routeMapReveal";
import { runAtomicNav } from "../../../store/navHistoryStore";
import { isTicketAmountMasked, useTicketStore } from "../../../store/ticketStore";
import { useNodeStore } from "../../../store/nodeStore";
import { useUiStore } from "../../../store/uiStore";
import { useTagStore } from "../../../store/tagStore";
import { todayKey } from "../../../lib/date";
import { RouteRoundel } from "../../common/RouteRoundel";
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
  compactMoney,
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
import { IconLeft, IconRight } from "./mobileBits";
import { useViewSwipe } from "./MobileViewBar";
import { MobileBudgetCard } from "./plan/MobileBudgetCard";
import { DateNav } from "../../common/DateNav";
import { type DateQuick } from "../../common/DatePicker";
import { IconCalendar } from "../../common/icons";
import { MobileDatePicker } from "../../common/MobileDatePicker";
import { PeriodJump } from "../../common/periodJump/PeriodJump";
import { Segmented, type SegmentedOption } from "../../common/Segmented";
import { Tabs, type TabItem } from "../../common/Tabs";
import { TagPills, useEnsureTagIndex } from "../../common/TagPills";
import "../ticket-4-extras.css";

const DRAWER_PAGE_SIZE = 20;

const LENS_OPTIONS: readonly SegmentedOption<TicketStatsLens>[] = [
  { value: "cashflow", label: "收支統計" },
  { value: "networth", label: "資產與淨值" },
];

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

function defaultBarIndex(bars: readonly { isCurrent: boolean; future: boolean }[]): number {
  if (!bars.length) return 0;
  const curIdx = bars.findIndex((b) => b.isCurrent);
  if (curIdx >= 0) return curIdx;
  for (let i = bars.length - 1; i >= 0; i--) {
    if (!bars[i].future) return i;
  }
  return bars.length - 1;
}

function MobileStatsPeriodBar({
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
    <div className="ns-tk-mst-pbar" role="region" aria-label="統計期間與視角控制列">
      <Tabs
        items={STATS_MODE_TABS}
        value={statsSpec.mode}
        onChange={(m) => void store().setStatsMode(m)}
        scroll
        aria-label="統計期間"
      />
      {statsSpec.mode !== "custom" ? (
        <div className="ns-tk-mst-psub">
          <DateNav
            className="ns-tk-mdnav"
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
            <span className="ns-tk-mst-pspan">
              {shortDay(rangeInfo.from)} – {shortDay(rangeInfo.to)}
            </span>
          )}
        </div>
      ) : (
        <div className="ns-tk-mst-psub is-custom">
          <div className="ns-tk-mst-presets">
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
            type="button"
            className={"chip ns-chip ns-tk-mst-datebtn" + (pickSide === "from" ? " is-on" : "")}
            aria-haspopup="dialog"
            aria-expanded={pickSide === "from"}
            onClick={() => setPickSide((s) => (s === "from" ? null : "from"))}
          >
            <IconCalendar size={13} />
            <span>起 {rangeInfo.from}</span>
          </button>
          <span className="ns-tk-mst-tilde" aria-hidden>
            ～
          </span>
          <button
            type="button"
            className={"chip ns-chip ns-tk-mst-datebtn" + (pickSide === "to" ? " is-on" : "")}
            aria-haspopup="dialog"
            aria-expanded={pickSide === "to"}
            onClick={() => setPickSide((s) => (s === "to" ? null : "to"))}
          >
            <IconCalendar size={13} />
            <span>迄 {rangeInfo.to}</span>
          </button>
        </div>
      )}

      <Segmented<TicketStatsLens>
        options={LENS_OPTIONS}
        value={statsLens}
        onChange={(v) => store().setStatsLens(v)}
        compact
        aria-label="統計視角"
        className="ns-tk-mst-lens"
      />

      {jumpAnchor !== null && statsSpec.mode === "day" && (
        <PeriodJump
          unit="day"
          anchor={jumpAnchor}
          value={rangeInfo.from}
          today={today}
          maxDate={today}
          onPickDay={(d) => void store().jumpStatsPeriod({ mode: "day", day: d })}
          onClose={() => setJumpAnchor(null)}
          shell="mobile"
          backId="ticket.stats.periodJump"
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
          shell="mobile"
          backId="ticket.stats.periodJump"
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
          shell="mobile"
          backId="ticket.stats.periodJump"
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
          shell="mobile"
          backId="ticket.stats.periodJump"
        />
      )}

      {statsSpec.mode === "custom" && pickSide === "from" && (
        <MobileDatePicker
          title="選擇起始日"
          value={rangeInfo.from}
          max={rangeInfo.to}
          today={today}
          quick={quickFrom}
          backId="ticket.stats.customFrom"
          backKind="sheet"
          onPick={(d) => {
            void store().setStatsCustomRange(d, rangeInfo.to);
            setPickSide(null);
          }}
          onClose={() => setPickSide(null)}
        />
      )}
      {statsSpec.mode === "custom" && pickSide === "to" && (
        <MobileDatePicker
          title="選擇結束日"
          value={rangeInfo.to}
          min={rangeInfo.from}
          max={today}
          today={today}
          quick={quickTo}
          backId="ticket.stats.customTo"
          backKind="sheet"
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

export function MobileTicketStats() {
  const stats = useTicketStore((s) => s.stats);
  const statsLens = useTicketStore((s) => s.statsLens);
  const statsNetWorth = useTicketStore((s) => s.statsNetWorth);
  const statsSpec = useTicketStore((s) => s.statsSpec);
  const monthStartDay = useTicketStore((s) => s.monthStartDay);
  const mainCur = useTicketStore((s) => mainCurrencyOf(s.curByCode));
  const masked = useTicketStore(isTicketAmountMasked);
  const dec = mainCur.decimals;
  const mainCode = mainCur.code;
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const weekStart = useUiStore((s) => s.weekStart);
  const today = todayKey(dayStartHour);
  const thisMonth = monthOf(today, monthStartDay);
  const ref = useRef<HTMLDivElement | null>(null);
  useViewSwipe(ref);

  const rangeInfo = stats?.rangeInfo ?? resolveTicketStatsRange(statsSpec, today, weekStart, monthStartDay);
  const trendTitle =
    statsSpec.mode === "day"
      ? "近期趨勢"
      : statsSpec.mode === "week"
        ? "各週比較"
        : statsSpec.mode === "custom"
          ? "區間趨勢"
          : "各月比較";

  return (
    <div className="ns-tk-mstats" ref={ref}>
      <MobileStatsPeriodBar
        statsSpec={statsSpec}
        statsLens={statsLens}
        rangeInfo={rangeInfo}
        today={today}
        thisMonth={thisMonth}
        weekStart={weekStart}
      />
      {stats === null ? (
        <p className="ns-tk-mnone" aria-busy="true">
          正在算…
        </p>
      ) : statsLens === "networth" && statsNetWorth ? (
        <>
          <MobileNetWorthOverview report={statsNetWorth} masked={masked} />
          <MobileNetWorthTrendChart report={statsNetWorth} statsMode={statsSpec.mode} masked={masked} />
          <MobileNetWorthAccountsTable report={statsNetWorth} mainCode={mainCode} mainDec={dec} masked={masked} />
        </>
      ) : (
        <>
          <Overview stats={stats} dec={dec} mainCode={mainCode} masked={masked} />
          {statsSpec.mode === "month" && <MobileBudgetCard />}
          <section className="ns-tk-mst-card">
            <div className="ns-tk-mst-cardh">
              <b>{trendTitle}</b>
              <span className="ns-tk-mst-legend" aria-hidden>
                <i className="sw exp" />
                支出
                <i className="sw inc" />
                收入
              </span>
            </div>
            <Trend stats={stats} dec={dec} mainCode={mainCode} masked={masked} />
          </section>
          <Facets />
          <section className="ns-tk-mst-card">
            <Breakdown stats={stats} dec={dec} mainCode={mainCode} masked={masked} />
          </section>
        </>
      )}
    </div>
  );
}

/* ───────── 手機共用：原地手風琴帳目明細抽屜 ───────── */

function MobileStatsEntriesDrawer({
  entries,
  label,
  perspectiveAccountId,
  drillTarget,
  mainCode,
  masked,
  nested = false,
}: {
  entries: readonly EntryRow[];
  label: string;
  perspectiveAccountId: string | null;
  drillTarget: Partial<EntryFilter> | null;
  mainCode: string;
  masked: boolean;
  nested?: boolean;
}) {
  const [limit, setLimit] = useState(DRAWER_PAGE_SIZE);
  const catById = useTicketStore((s) => s.catById);
  const accById = useTicketStore((s) => s.accById);
  const curByCode = useTicketStore((s) => s.curByCode);
  const stats = useTicketStore((s) => s.stats);
  const period = useTicketStore((s) => s.period);
  const openEntry = useTicketStore((s) => s.openEntry);
  const drillToList = useTicketStore((s) => s.drillToList);
  const tagIndex = useEnsureTagIndex();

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
    <div className={"ns-tk-mst-drawer" + (nested ? " is-nested" : "")}>
      {entries.length === 0 ? (
        <p className="ns-tk-mst-drempty">此期間沒有帳目明細</p>
      ) : (
        <ul className="ns-tk-mst-rtlist" aria-label={`「${label}」的帳目明細`}>
          {shown.map((e) => {
            const amt = rowAmount(e, perspectiveAccountId, accById, mainCode);
            const curDec = curByCode[amt.currency]?.decimals ?? 2;
            const foreign = amt.currency !== mainCode;
            const dateStr = withYear ? `${e.occurred_on.slice(0, 4)}/${shortDay(e.occurred_on)}` : shortDay(e.occurred_on);
            const catText =
              e.kind === "transfer"
                ? `${accById[e.account_id]?.name ?? "—"} → ${(e.to_account_id && accById[e.to_account_id]?.name) || "—"}`
                : e.kind === "adjust"
                  ? `精算 · ${accById[e.account_id]?.name ?? "—"}`
                  : `${categoryLabel(e.category_id ? (catById[e.category_id] ?? null) : null, catById, { short: true })}${
                      accById[e.account_id] ? ` · ${accById[e.account_id].name}` : ""
                    }`;
            const titleText = e.item && e.note ? `${e.item} · ${e.note}` : e.item || e.note || "";
            const tags = entryTags[e.id] ?? [];

            return (
              <li key={e.id}>
                <button
                  type="button"
                  className="ns-tk-mst-rtitem"
                  onClick={() => openEntry(e.id)}
                >
                  <span className="top">
                    <span className="dt">{dateStr}</span>
                    <span className="cat">{catText}</span>
                    <span className={"amt" + (!masked && e.kind === "income" ? " is-inc" : "")}>
                      {amt.prefix}
                      <b>{masked ? maskedMoneyText(amt.currency) : moneyText(amt.minor, curDec)}</b>
                      {!masked && foreign && <small className="cur">{amt.currency}</small>}
                    </span>
                  </span>
                  {(titleText || tags.length > 0) && (
                    <span className="nt">
                      {titleText && <span className="nt-txt">{titleText}</span>}
                      {tags.length > 0 && <TagPills keys={tags} max={2} compact onPick={false} />}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {(remain > 0 || (drillTarget && entries.length > 0)) && (
        <div className="ns-tk-mst-rtfoot">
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
              className="ns-btn btn-text ns-btn--sm ns-tk-mst-booklink"
              onClick={() => void drillToList(drillTarget)}
            >
              在帳簿查看 ›
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/* ───────── 手機收支三數卡 ───────── */

function Overview({ stats, dec, mainCode, masked }: { stats: StatsData; dec: number; mainCode: string; masked: boolean }) {
  const o = stats.overview;
  const rInfo = stats.rangeInfo;
  const prev = stats.prevOverview;
  const dailyAvg = stats.dailyAvgExpense ?? (rInfo ? Math.round(o.expense / Math.max(1, rInfo.elapsedDays)) : 0);
  const showDailyAvg = !!rInfo?.isMultiDay;
  const hasPrevCmp = !!rInfo && !!prev && (o.expense !== 0 || prev.expense !== 0);
  const expDiff = prev ? o.expense - prev.expense : 0;

  const incText = masked ? maskedMoneyText(mainCode, { prefix: "＋" }) : `＋${compactMoney(o.income, dec)}`;
  const expText = masked ? maskedMoneyText(mainCode) : compactMoney(o.expense, dec);
  const netAbs = compactMoney(Math.abs(o.net), dec);
  const netText = masked
    ? maskedMoneyText(mainCode, { prefix: o.net > 0 ? "＋" : undefined })
    : o.net < 0
      ? "−" + netAbs
      : o.net > 0
        ? "＋" + netAbs
        : netAbs;
  return (
    <div className="ns-tk-mst-over">
      <div className="num inc">
        <span>收入</span>
        <b>{incText}</b>
      </div>
      <div className="num">
        <span>支出</span>
        <b>{expText}</b>
      </div>
      <div className="num net">
        <span>淨額</span>
        <b>{netText}</b>
      </div>
      <small className="cnt">{o.count} 筆收支</small>
      {(showDailyAvg || hasPrevCmp) && (
        <div className="ns-tk-mst-meta">
          {showDailyAvg && rInfo && (
            <span>
              日均支出 <b>{masked ? maskedMoneyText(mainCode) : compactMoney(dailyAvg, dec)}</b>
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
                    {masked ? maskedMoneyText(mainCode) : compactMoney(Math.abs(expDiff), dec)}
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

/* ───────── 4B-3 手機收支區間趨勢長條（頂部互動讀數列 ＋ 左側 Y 軸 Nice Ticks ＋ 水平參考細線） ───────── */

const TREND_H = 164;

function Trend({ stats, dec, mainCode, masked }: { stats: StatsData; dec: number; mainCode: string; masked: boolean }) {
  const statsSpec = useTicketStore((s) => s.statsSpec);
  const monthStartDay = useTicketStore((s) => s.monthStartDay);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const thisMonth = monthOf(todayKey(dayStartHour), monthStartDay);
  const box = useRef<HTMLDivElement | null>(null);
  const [W, setW] = useState(320);
  const [pickedIdx, setPickedIdx] = useState<number | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const w = Math.floor(el.clientWidth);
      if (w > 0) setW(w);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const bars: readonly TicketTrendBar[] =
    stats.trendBars ??
    stats.trend.map((p, i) => ({
      key: p.month,
      label: String(Number(p.month.slice(5, 7))),
      subLabel: i === 0 || Number(p.month.slice(5, 7)) === 1 ? `'${p.month.slice(2, 4)}` : null,
      titlePrefix: `${p.month.slice(0, 4)} 年 ${Number(p.month.slice(5, 7))} 月`,
      income: p.income,
      expense: p.expense,
      isCurrent: statsSpec.mode === "month" && p.month === statsSpec.month,
      future: p.month > thisMonth,
      pickMode: "month",
      pickValue: p.month,
    }));

  const firstKey = bars[0]?.key ?? "";
  const lastKey = bars[bars.length - 1]?.key ?? "";
  useEffect(() => {
    setPickedIdx(null);
  }, [statsSpec.mode, firstKey, lastKey, bars.length]);

  const count = Math.max(1, bars.length);
  const defIdx = defaultBarIndex(bars);
  const selIdx = pickedIdx !== null && pickedIdx < count ? pickedIdx : defIdx;
  const sb = bars[selIdx] ?? bars[0];

  const canJump = (b: TicketTrendBar | undefined): boolean =>
    !!b && !b.future && !!b.pickMode && !!b.pickValue && !(b.pickMode === statsSpec.mode && b.isCurrent);

  const pick = (b: TicketTrendBar) => {
    if (b.future || !b.pickMode || !b.pickValue) return;
    const st = useTicketStore.getState();
    if (b.pickMode === "day") void st.jumpStatsPeriod({ mode: "day", day: b.pickValue });
    else if (b.pickMode === "week") void st.jumpStatsPeriod({ mode: "week", week: b.pickValue });
    else if (b.pickMode === "month") void st.jumpStatsPeriod({ mode: "month", month: b.pickValue });
  };

  const maxRaw = Math.max(0, ...bars.map((b) => Math.max(b.expense, b.income)));
  const axis = computePositiveMoneyAxis(masked ? 100 : maxRaw, dec, 3);

  const hasSub = bars.some((b) => !!b.subLabel);
  const padL = 40;
  const padR = 4;
  const padT = 10;
  const padB = hasSub ? 28 : 20;
  const ih = TREND_H - padT - padB;
  const iw = Math.max(10, W - padL - padR);
  const slot = iw / count;
  const bw = Math.min(10, Math.max(2.5, slot * 0.28));
  const gap = count > 18 ? 1 : 2;
  const labelStride = count > 12 ? Math.ceil(count / 7) : 1;

  const yOf = (v: number) => padT + ih - (Math.max(0, v) / (axis.max || 1)) * ih;
  const hOf = (v: number) => {
    if (v <= 0) return 0;
    if (masked) return ih * 0.28;
    return Math.max(1.5, (v / (axis.max || 1)) * ih);
  };

  const sbNet = sb ? sb.income - sb.expense : 0;

  return (
    <div className="ns-tk-mst-trendwrap">
      {sb && (
        <div className="ns-tk-mst-tdet" aria-live="polite">
          <span className="td-lbl">{sb.titlePrefix}</span>
          {canJump(sb) && (
            <button type="button" className="ns-btn btn-text ns-btn--sm td-jump" onClick={() => pick(sb)}>
              查看 ›
            </button>
          )}
          <div className="td-nums">
            <span>
              <em>支</em>
              <b>{formatDisplayMoney(sb.expense, dec, { whole: true, masked, currency: mainCode })}</b>
            </span>
            <span className="is-inc">
              <em>收</em>
              <b>{formatDisplayMoney(sb.income, dec, { prefix: sb.income > 0 ? "＋" : undefined, whole: true, masked, currency: mainCode })}</b>
            </span>
            <span className="is-net">
              <em>淨</em>
              <b>{formatDisplayMoney(sbNet, dec, { prefix: sbNet > 0 ? "＋" : undefined, whole: true, masked, currency: mainCode })}</b>
            </span>
          </div>
        </div>
      )}
      <div ref={box} className="ns-tk-mst-trendbox">
        <svg
          className="ns-tk-mst-trend"
          width={W}
          height={TREND_H}
          viewBox={`0 0 ${W} ${TREND_H}`}
          role="group"
          aria-label="趨勢比較：支出與收入"
        >
          {axis.ticks.map((tk) => {
            const y = yOf(tk);
            const isBase = tk === 0;
            return (
              <g key={tk}>
                <line className={"tr-grid" + (isBase ? " is-base" : "")} x1={padL} x2={W - padR} y1={y} y2={y} />
                <text className="tr-y" x={padL - 5} y={y + 3.5} textAnchor="end">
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
            const aria = `${b.titlePrefix}：支出 ${formatDisplayMoney(b.expense, dec, { whole: true, masked, currency: mainCode })}、收入 ${formatDisplayMoney(
              b.income,
              dec,
              { whole: true, masked, currency: mainCode },
            )}`;
            return (
              <g
                key={b.key}
                className={
                  "g" +
                  (isCur ? " is-cur" : "") +
                  (isSel ? " is-sel" : "") +
                  (!clickable ? " is-future" : "")
                }
                role={clickable ? "button" : undefined}
                tabIndex={clickable ? 0 : undefined}
                aria-label={aria}
                aria-pressed={clickable ? isSel : undefined}
                onClick={() => {
                  if (future) return;
                  if (pickedIdx === i && canJump(b)) pick(b);
                  else setPickedIdx(i);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    if (canJump(b)) pick(b);
                    else setPickedIdx(i);
                  }
                }}
              >
                <rect className="hit" x={padL + slot * i + 0.5} y={padT - 4} width={Math.max(0, slot - 1)} height={ih + 6} rx={2} />
                <rect className="exp" x={xe} y={base - he} width={bw} height={he} rx={1} />
                <rect className="inc" x={xi} y={base - hi} width={bw} height={hi} rx={1} />
                {showLabel && (
                  <text className="m" x={cx} y={hasSub ? TREND_H - 14 : TREND_H - 5} textAnchor="middle">
                    {b.label}
                  </text>
                )}
                {showLabel && b.subLabel && (
                  <text className="yr" x={cx} y={TREND_H - 3} textAnchor="middle">
                    {b.subLabel}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

/* ───────── 切面與排序 ───────── */

const FACETS: readonly { key: Facet; label: string }[] = [
  { key: "category", label: "分類" },
  { key: "account", label: "帳戶" },
  { key: "route", label: "路線" },
  { key: "tag", label: "荷札" },
];

const SORTS: readonly { key: BreakdownSort; label: string }[] = [
  { key: "amount", label: "依金額" },
  { key: "count", label: "依筆數" },
];

function Facets() {
  const facet = useTicketStore((s) => s.facet);
  const facetKind = useTicketStore((s) => s.facetKind);
  const statsSort = useTicketStore((s) => s.statsSort);
  const filterAccountId = useTicketStore((s) => s.filterAccountId);
  const setFacet = useTicketStore((s) => s.setFacet);
  const setFacetKind = useTicketStore((s) => s.setFacetKind);
  const setStatsSort = useTicketStore((s) => s.setStatsSort);
  const shown = FACETS.filter((f) => !(f.key === "account" && filterAccountId !== null));
  return (
    <div className="ns-tk-mst-facets">
      <span className={"ns-tk-mseg" + (shown.length > 3 ? " is-4" : "")} role="group" aria-label="切面">
        {shown.map((f) => (
          <button key={f.key} type="button" aria-pressed={facet === f.key} onClick={() => setFacet(f.key)}>
            {f.label}
          </button>
        ))}
      </span>
      <span className="ns-tk-mseg" role="group" aria-label="支出或收入">
        {(["expense", "income"] as const).map((k) => (
          <button key={k} type="button" aria-pressed={facetKind === k} onClick={() => setFacetKind(k)}>
            {k === "expense" ? "支出" : "收入"}
          </button>
        ))}
      </span>
      <span className="ns-tk-mseg ns-tk-mst-sortseg" role="group" aria-label="統計排序">
        {SORTS.map((s) => (
          <button key={s.key} type="button" aria-pressed={statsSort === s.key} onClick={() => setStatsSort(s.key)}>
            {s.label}
          </button>
        ))}
      </span>
    </div>
  );
}

/* ───────── 4B-2 手機四大分頁統一原地手風琴占比列 ───────── */

function Breakdown({ stats, dec, mainCode, masked }: { stats: StatsData; dec: number; mainCode: string; masked: boolean }) {
  const facet = useTicketStore((s) => s.facet);
  const facetKind = useTicketStore((s) => s.facetKind);
  const statsSort = useTicketStore((s) => s.statsSort);
  const drill = useTicketStore((s) => s.drill);
  const setDrill = useTicketStore((s) => s.setDrill);
  const drillToList = useTicketStore((s) => s.drillToList);
  const statsRoot = useTicketStore((s) => s.statsRoot);
  const setStatsRoot = useTicketStore((s) => s.setStatsRoot);
  const statsEntries = useTicketStore((s) => s.statsEntries);
  const period = useTicketStore((s) => s.period);
  const monthStartDay = useTicketStore((s) => s.monthStartDay);
  const accById = useTicketStore((s) => s.accById);
  const catById = useTicketStore((s) => s.catById);
  const curByCode = useTicketStore((s) => s.curByCode);
  const filterAccountId = useTicketStore((s) => s.filterAccountId);
  const routes = useNodeStore((s) => s.routes);
  const tagIndex = useTagStore((s) => s.index);
  const bd = stats.breakdown;

  const [childDrill, setChildDrill] = useState<string | null>(null);
  const root = facet === "category" ? statsRoot : null;

  useEffect(() => {
    setChildDrill(null);
  }, [drill, facet, facetKind, root, stats.rangeInfo?.from, stats.rangeInfo?.toExcl]);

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

  const crumbs = root !== null ? statsCrumbs(root, catById) : [];
  const upId = crumbs.length > 1 ? crumbs[crumbs.length - 2].id : null;
  useBackLayer("ticket.stats.root", root !== null, () => setStatsRoot(upId), "page");
  const crumbBar =
    root !== null ? (
      <div className="ns-tk-mst-crumb">
        <nav aria-label="分類的層">
          <button type="button" className="back" aria-label="回上一層" onClick={() => setStatsRoot(upId)}>
            <IconLeft size={15} />
          </button>
          {crumbs.map((c, i) =>
            i < crumbs.length - 1 ? (
              <span key={c.id ?? "all"} className="part">
                {i > 0 && (
                  <span className="sl" aria-hidden>
                    ›
                  </span>
                )}
                <button type="button" className="seg" onClick={() => setStatsRoot(c.id)}>
                  {c.label}
                </button>
              </span>
            ) : (
              <span key={c.id ?? "all"} className="part">
                <span className="sl" aria-hidden>
                  ›
                </span>
                <b aria-current="location">{c.label}</b>
              </span>
            ),
          )}
        </nav>
        <span className="sum">
          合計 {masked ? maskedMoneyText(mainCode) : compactMoney(bd.total, dec)}
          <button type="button" className="ns-btn btn-text ns-btn--sm" onClick={() => void drillToList({ categoryIds: [root], kinds: [facetKind] })}>
            在帳簿查看 ›
          </button>
        </span>
      </div>
    ) : null;

  if (!bd.rows.length && !bd.refunds.length)
    return (
      <>
        {crumbBar}
        <p className="ns-tk-mst-empty">{VIEW_TEXT.emptyStats}</p>
      </>
    );

  const maxShare = Math.max(0.0001, ...bd.rows.map((r) => r.share));
  const maxCount = Math.max(1, ...bd.rows.map((r) => r.count));

  const drillOf = (r: BreakdownRow, parentKey: string | null): Partial<EntryFilter> | null => {
    if (r.key === GONE_KEY) return null;
    const kinds = [facetKind] as const;
    if (facet === "category") {
      if (r.key === UNSPLIT_KEY) {
        const id = parentKey ?? root;
        return id && parentKey === null ? { categoryIds: [id], kinds } : null;
      }
      return { categoryIds: [r.key], kinds };
    }
    if (facet === "tag") {
      if (r.key === NO_TAG_KEY) return { tagKeys: [NO_TAG_KEY], kinds };
      if (r.key === UNSPLIT_KEY) return null;
      return { tagKeys: [r.key], kinds };
    }
    if (facet === "account") return { accountId: r.key, kinds };
    return { routeId: r.key === NO_ROUTE_KEY ? "none" : r.key, kinds };
  };

  const name = (r: BreakdownRow, child: boolean) => {
    const faint =
      r.key === UNSPLIT_KEY || r.key === GONE_KEY || r.key === NO_ROUTE_KEY || r.key === NO_TAG_KEY || r.key === UNCAT_EXPENSE_ID || r.key === UNCAT_INCOME_ID;
    if (facet === "route" && !child) {
      const rt = routes.find((x) => x.id === r.key && x.deleted_at === null);
      return (
        <>
          <RouteRoundel route={rt ?? null} size={18} fallback="initial" emptyMode="blank" />
          <span className={"t" + (faint ? " is-faint" : "")}>{r.label}</span>
        </>
      );
    }
    return <span className={"t" + (faint ? " is-faint" : "")}>{r.label}</span>;
  };

  const row = (r: BreakdownRow, child: boolean, parentKey: string | null) => {
    const expandable = r.count > 0;
    const open = child ? childDrill === r.key : drill === r.key;
    const enter =
      facet === "category" &&
      !!r.deeper &&
      r.key !== UNSPLIT_KEY &&
      r.key !== GONE_KEY &&
      r.key !== UNCAT_EXPENSE_ID &&
      r.key !== UNCAT_INCOME_ID;
    const liveRoute =
      facet === "route" && !child && r.key !== NO_ROUTE_KEY && r.key !== GONE_KEY
        ? routes.find((x) => x.id === r.key && x.deleted_at === null)
        : undefined;
    const w = statsSort === "count" ? (r.count / maxCount) * 100 : (r.share / maxShare) * 100;
    return (
      <li
        key={(child ? parentKey + "/" : "") + r.key}
        className={
          "row" +
          (expandable ? " is-parent" : "") +
          (open ? " is-open" : "") +
          (child ? " is-child" : "") +
          (enter ? " has-enter" : "") +
          (liveRoute ? " has-jump" : "")
        }
      >
        <button
          type="button"
          className="hit"
          aria-expanded={expandable ? open : undefined}
          disabled={!expandable}
          title={expandable ? `${open ? "收起" : "展開"}「${r.label}」的帳目明細` : undefined}
          onClick={() => {
            if (!expandable) return;
            if (child) setChildDrill((cur) => (cur === r.key ? null : r.key));
            else setDrill(open ? null : r.key);
          }}
        >
          <span className="c" aria-hidden>
            {expandable && <IconRight size={10} />}
          </span>
          <span className="n">{name(r, child)}</span>
          <span className="cnt">{r.count} 筆</span>
          <span className="v">{masked ? maskedMoneyText(mainCode) : compactMoney(r.minor, dec)}</span>
          <span className="p">{shareText(r.share)}</span>
          <span className="bar" aria-hidden>
            <i style={{ width: `${Math.min(100, w).toFixed(1)}%` }} />
          </span>
        </button>
        {enter && (
          <button
            type="button"
            className="ns-tk-mst-enterbtn"
            aria-label={`進入「${r.label}」`}
            onClick={() => setStatsRoot(r.key)}
          >
            進入
            <IconRight size={9} />
          </button>
        )}
        {liveRoute && (
          <button
            type="button"
            className="ns-tk-mst-jump"
            aria-label={`前往路線圖查看「${r.label}」`}
            title={`前往路線圖「${r.label}」`}
            onClick={() => {
              runAtomicNav(() => {
                revealOnRouteMap(r.key, null);
              });
            }}
          >
            ↗
          </button>
        )}
      </li>
    );
  };

  const items: ReactNode[] = [];
  for (const r of bd.rows) {
    items.push(row(r, false, null));
    if (drill === r.key) {
      const parentDrillTarget = drillOf(r, null);
      if (r.children && r.children.length > 0) {
        for (const k of r.children) {
          items.push(row(k, true, r.key));
          if (childDrill === k.key) {
            const kidEntries = breakdownRowEntries(statsEntries, curRange, facet, k.key, r.key, facetKind, viewCtx, { catRoot: root });
            items.push(
              <li key={`det-${r.key}/${k.key}`} className="ns-tk-mst-rtdetail is-child-detail">
                <MobileStatsEntriesDrawer
                  entries={kidEntries}
                  label={`${r.label} › ${k.label}`}
                  perspectiveAccountId={filterAccountId}
                  drillTarget={drillOf(k, r.key)}
                  mainCode={mainCode}
                  masked={masked}
                  nested
                />
              </li>,
            );
          }
        }
        if (childDrill === null) {
          const allParentEntries = breakdownRowEntries(statsEntries, curRange, facet, r.key, null, facetKind, viewCtx, { catRoot: root });
          items.push(
            <li key={`det-${r.key}`} className="ns-tk-mst-rtdetail">
              <MobileStatsEntriesDrawer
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
          items.push(
            <li key={`foot-${r.key}`} className="ns-tk-mst-rtdetail is-foot-only">
              <div className="ns-tk-mst-rtfoot">
                <button type="button" className="ns-btn btn-text ns-btn--sm" onClick={() => setChildDrill(null)}>
                  展開全部 {r.count} 筆
                </button>
                <button
                  type="button"
                  className="ns-btn btn-text ns-btn--sm ns-tk-mst-booklink"
                  onClick={() => void drillToList(parentDrillTarget)}
                >
                  在帳簿查看 ›
                </button>
              </div>
            </li>,
          );
        }
      } else {
        const rowEntries = breakdownRowEntries(statsEntries, curRange, facet, r.key, null, facetKind, viewCtx, { catRoot: root });
        items.push(
          <li key={`det-${r.key}`} className="ns-tk-mst-rtdetail">
            <MobileStatsEntriesDrawer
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
      {crumbBar}
      {facet === "tag" && bd.rows.length > 0 && <p className="ns-tk-mst-tagnote">{VIEW_TEXT.tagNote(facetKind)}</p>}
      {bd.rows.length > 0 ? (
        <ul className={"ns-tk-mst-rows is-" + facetKind} aria-label="占比">
          {items}
        </ul>
      ) : (
        <p className="ns-tk-mst-empty">{VIEW_TEXT.emptyStats}</p>
      )}
      {bd.refunds.length > 0 && (
        <div className="ns-tk-mst-refunds">
          <span className="hd">{VIEW_TEXT.refunds}</span>
          {bd.refunds.map((r) => (
            <span key={r.key} className="it">
              {r.label}（{r.count} 筆） <b>{formatDisplayMoney(r.minor, dec, { whole: true, masked, currency: mainCode })}</b>
            </span>
          ))}
        </div>
      )}
    </>
  );
}

/* ───────── 4B-1 手機「資產與淨值變化」視角 ───────── */

function MobileNetWorthOverview({ report, masked }: { report: NetWorthReport; masked: boolean }) {
  const { decimals: dec, currency: cur, focusedAccount } = report;
  const lia = focusedAccount ? report.statementsById[focusedAccount.id]?.liability ?? false : false;
  const delta = describeNetChange(report.netChange, lia);
  const focusedSt = focusedAccount ? report.statementsById[focusedAccount.id] : null;
  const fmt = (minor: number, prefix?: "＋" | "−") =>
    masked
      ? maskedMoneyText(cur)
      : `${prefix ?? ""}${compactMoney(prefix ? Math.abs(minor) : minor, dec)}`;

  return (
    <div className="ns-tk-mst-over ns-tk-mnw-over" aria-label={focusedAccount ? "帳戶期間餘額總覽" : "資產與淨值總覽"}>
      <div className="num">
        <span>{focusedAccount ? "期初餘額" : "期初淨資產"}</span>
        <b>{fmt(report.openingNet)}</b>
      </div>
      <div className="num net">
        <span>{focusedAccount ? "期末餘額" : "期末淨資產"}</span>
        <b>{fmt(report.closingNet)}</b>
      </div>
      {focusedSt ? (
        <>
          <div className="num inc">
            <span>本期流入</span>
            <b>{focusedSt.inflow > 0 ? fmt(focusedSt.inflow, "＋") : fmt(0)}</b>
          </div>
          <div className="num">
            <span>本期流出</span>
            <b>{focusedSt.outflow > 0 ? fmt(focusedSt.outflow, "−") : fmt(0)}</b>
          </div>
        </>
      ) : (
        <>
          <div className="num inc">
            <span>期末總資產</span>
            <b>{fmt(report.closingAsset)}</b>
          </div>
          <div className="num">
            <span>期末總負債</span>
            <b>{fmt(report.closingLiability)}</b>
          </div>
        </>
      )}
      <div className="ns-tk-mst-meta">
        <span>
          本期淨變化{" "}
          <b>
            {masked
              ? MASK_STARS
              : delta.arrow === "—"
                ? "持平"
                : `${delta.arrow} ${currencySymbol(cur)} ${compactMoney(delta.absMinor, dec)}${
                    delta.liabilityHint ? `（${delta.liabilityHint}）` : ""
                  }`}
          </b>
        </span>
      </div>
    </div>
  );
}

function MobileNetWorthTrendChart({
  report,
  statsMode,
  masked,
}: {
  report: NetWorthReport;
  statsMode: TicketStatsMode;
  masked: boolean;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const [W, setW] = useState(320);
  const [pickedIdx, setPickedIdx] = useState<number | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const w = Math.floor(el.clientWidth);
      if (w > 0) setW(w);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const buckets = report.buckets;
  const firstKey = buckets[0]?.key ?? "";
  const lastKey = buckets[buckets.length - 1]?.key ?? "";
  useEffect(() => {
    setPickedIdx(null);
  }, [statsMode, firstKey, lastKey, buckets.length, report.focusedAccount?.id]);

  const n = Math.max(1, buckets.length);
  const defIdx = defaultBarIndex(buckets);
  const selIdx = pickedIdx !== null && pickedIdx < n ? pickedIdx : defIdx;
  const sb: NetWorthBucket | undefined = buckets[selIdx] ?? buckets[0];
  const { decimals: dec, currency: cur, focusedAccount } = report;
  const showBreakdownLines = !focusedAccount && buckets.some((b) => b.liability !== 0);

  const plotted = buckets.filter((b) => !b.future);
  const activeList = plotted.length > 0 ? plotted : buckets;
  const scaleValues: number[] = [];
  for (const b of activeList) {
    scaleValues.push(b.net);
    if (showBreakdownLines) scaleValues.push(b.asset, b.liability);
  }
  const axis = computeSignedMoneyAxis(masked ? [0, 100] : scaleValues, dec, 3);

  const H = 168;
  const hasSub = buckets.some((b) => !!b.subLabel);
  const padL = 44;
  const padR = 8;
  const padT = 12;
  const padB = hasSub ? 28 : 20;
  const ih = H - padT - padB;
  const iw = Math.max(10, W - padL - padR);
  const slot = iw / n;
  const labelStride = n > 12 ? Math.ceil(n / 7) : 1;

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

  return (
    <section className="ns-tk-mst-card ns-tk-mnw-chart">
      <div className="ns-tk-mst-cardh">
        <b>{focusedAccount ? `${focusedAccount.name}餘額走勢` : "淨資產走勢"}</b>
        <span className="ns-tk-mst-legend" aria-hidden>
          <i className="sw nw-net" />
          {focusedAccount ? "餘額" : "淨值"}
          {showBreakdownLines && (
            <>
              <i className="sw nw-asset" />
              資產
              <i className="sw nw-lia" />
              負債
            </>
          )}
        </span>
      </div>
      {sb && (
        <div className="ns-tk-mst-tdet" aria-live="polite">
          <span className="td-lbl">{sb.titlePrefix}</span>
          {canJump(sb) && (
            <button type="button" className="ns-btn btn-text ns-btn--sm td-jump" onClick={() => jumpToBucket(sb)}>
              查看 ›
            </button>
          )}
          <div className="td-nums">
            <span className="is-net">
              <em>{focusedAccount ? "餘額" : "淨值"}</em>
              <b>{formatDisplayMoney(sb.net, dec, { whole: true, masked, currency: cur })}</b>
            </span>
            {!focusedAccount && (
              <>
                <span className="is-inc">
                  <em>資產</em>
                  <b>{formatDisplayMoney(sb.asset, dec, { whole: true, masked, currency: cur })}</b>
                </span>
                <span>
                  <em>負債</em>
                  <b>{formatDisplayMoney(sb.liability, dec, { whole: true, masked, currency: cur })}</b>
                </span>
              </>
            )}
          </div>
        </div>
      )}
      <div ref={box} className="ns-tk-mst-trendbox">
        <svg className="ns-tk-mst-trend ns-tk-mnw-svg" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="group" aria-label="淨資產走勢">
          {axis.ticks.map((tk) => {
            const y = masked
              ? padT + ih - ((tk - axis.min) / (axis.max - axis.min || 1)) * ih
              : yOf(tk);
            const isBase = !masked && tk === 0;
            return (
              <g key={tk}>
                <line className={"tr-grid" + (isBase ? " is-base" : "")} x1={padL} x2={W - padR} y1={y} y2={y} />
                <text className="tr-y" x={padL - 5} y={y + 3.5} textAnchor="end">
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
              <g key={b.key} className={"g" + (isCur ? " is-cur" : "") + (b.future ? " is-future" : "")}>
                {isSel && !b.future && <line className="nw-guide" x1={cx} x2={cx} y1={padT} y2={padT + ih} />}
                {!b.future && (
                  <circle
                    className={"nw-dot" + (isSel ? " is-sel" : isCur ? " is-cur" : "")}
                    cx={cx}
                    cy={cy}
                    r={isSel ? 3.5 : 2.2}
                  />
                )}
                {showLabel && (
                  <text className="m" x={cx} y={hasSub ? H - 14 : H - 5} textAnchor="middle">
                    {b.label}
                  </text>
                )}
                {showLabel && b.subLabel && (
                  <text className="yr" x={cx} y={H - 3} textAnchor="middle">
                    {b.subLabel}
                  </text>
                )}
                <rect
                  className="hit"
                  x={padL + slot * i + 0.5}
                  y={padT - 4}
                  width={Math.max(0, slot - 1)}
                  height={ih + 8}
                  rx={2}
                  onClick={() => {
                    if (b.future) return;
                    if (pickedIdx === i && canJump(b)) jumpToBucket(b);
                    else setPickedIdx(i);
                  }}
                />
              </g>
            );
          })}
        </svg>
      </div>
    </section>
  );
}

function MobileNetWorthAccountsTable({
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
    const body = compactMoney(Math.abs(minor), dec);
    return `${prefix ?? neg}${foreign ? `${currencySymbol(st.currency)} ` : ""}${body}`;
  };

  return (
    <section className="ns-tk-mst-card ns-tk-mnw-table" aria-label="各帳戶期間餘額變動對帳">
      <div className="ns-tk-mst-cardh">
        <b>各帳戶期間餘額對帳</b>
        <small className="ns-tk-mnw-sub">點帳戶展開明細</small>
      </div>
      {report.groups.length === 0 ? (
        <p className="ns-tk-mst-empty">尚無帳戶資料</p>
      ) : (
        <div className="ns-tk-mnw-groups">
          {report.groups.map((grp) => (
            <div key={grp.groupKey} className="ns-tk-mnw-grp">
              <div className="ns-tk-mnw-grphd">
                <span>
                  {grp.label}
                  {grp.liability && <em className="lia">負債</em>}
                </span>
                {!report.focusedAccount && grp.rows.length > 1 && (
                  <span className="s">
                    期末 {masked ? maskedMoneyText(mainCode) : compactMoney(grp.closingMain, mainDec)}
                  </span>
                )}
              </div>
              <ul className="ns-tk-mnw-list">
                {grp.rows.map(({ account: a, statement: st }) => {
                  const expandable = st.entryCount > 0;
                  const open = expandable && openAccId === a.id;
                  const dec = curByCode[a.currency]?.decimals ?? 2;
                  const delta = describeNetChange(st.netChange, st.liability);
                  const rowEntries = open ? accountPeriodEntries(statsNetWorthEntries, periodRangeObj, a.id) : [];

                  return (
                    <li key={a.id} className={"ns-tk-mnw-item" + (open ? " is-open" : "")}>
                      <button
                        type="button"
                        className="ns-tk-mnw-row"
                        disabled={!expandable}
                        aria-expanded={expandable ? open : undefined}
                        onClick={() => {
                          if (!expandable) return;
                          setOpenAccId((cur) => (cur === a.id ? null : a.id));
                        }}
                      >
                        <div className="r1">
                          <span className="c" aria-hidden="true">
                            {expandable && <IconRight size={10} />}
                          </span>
                          <span className="nm">
                            {a.name}
                            {a.currency !== mainCode && <small className="cur">{a.currency}</small>}
                          </span>
                          <span className="bal-pair">
                            <span className="open">{fmtOwn(st, st.opening)}</span>
                            <span className="arr" aria-hidden="true">
                              →
                            </span>
                            <span className="close">{fmtOwn(st, st.closing)}</span>
                          </span>
                        </div>
                        <div className="r2">
                          {masked ? (
                            <span className="flow">{MASK_STARS}</span>
                          ) : (
                            <>
                              {st.inflow !== 0 && (
                                <span className={"flow" + (st.inflow > 0 ? " is-in" : "")}>
                                  {st.inflow > 0 ? fmtOwn(st, st.inflow, "＋") : fmtOwn(st, st.inflow, "−")}
                                </span>
                              )}
                              {st.outflow !== 0 && (
                                <span className="flow">
                                  {st.outflow > 0 ? fmtOwn(st, st.outflow, "−") : fmtOwn(st, st.outflow, "＋")}
                                </span>
                              )}
                              {st.adjust !== 0 && (
                                <span className="flow">
                                  ± {st.adjust > 0 ? fmtOwn(st, st.adjust, "＋") : fmtOwn(st, st.adjust)}
                                </span>
                              )}
                              {st.inflow === 0 && st.outflow === 0 && st.adjust === 0 && <span className="idle">—</span>}
                            </>
                          )}
                          <span className="delta">
                            {masked
                              ? `Δ ${MASK_STARS}`
                              : delta.arrow === "—"
                                ? "—"
                                : `${delta.arrow} ${compactMoney(delta.absMinor, dec)}`}
                          </span>
                        </div>
                      </button>
                      {open && (
                        <MobileStatsEntriesDrawer
                          entries={rowEntries}
                          label={a.name}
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
