/**
 * AccountBalanceStatement —— 雙端共用「帳戶餘額走勢圖（帶金額參考刻度＋互動月份讀數）＋期初期末消長對帳表」（4B-1 · D-1.47-7）。
 *
 * 用途與掛載點：
 *   1. `<AccountBalanceStatement accountId={acc.id} shell="desktop" | "mobile" />`：
 *      完整詳情版（上：近 6 個月帶 Y 軸金額刻度與節點讀數之餘額走勢圖；下：當月「期初 → 流入（收＋轉入）→ 流出（支＋轉出）→ 期末（淨變化 ▲▼）」對帳表）。
 *      已直接掛入 `MobileAccountPage.tsx`，並可供桌機 `TicketPanel.tsx` 的 `AcctCard` 一行掛入：
 *      `<AccountBalanceStatement accountId={acc.id} shell="desktop" />`
 *   2. `<AccountBalanceSparkChart accountId={a.id} shell="desktop" | "mobile" />`：
 *      帳戶清單卡內嵌走勢圖（取代舊版無數字 26px 折線，具備高低／起訖金額參考刻度、水平基準虛線與 hover／點選月份節點顯示 `YYYY/MM 月底餘額`）。
 *   3. `<AccountStatementStrip accountId={a.id} shell="desktop" | "mobile" />`：
 *      帳戶清單卡內嵌當月極簡符號增減列（跟隨當前帳務月 `month`：`＋流入  −流出  ▲/▼ 淨變化`，滑過提示期初期末）。
 *
 * 隱私封條鐵律：
 *   `isTicketAmountMasked` 開啟時，所有金額、刻度與讀數一律遮罩為 `****`，且走勢圖改畫水平中性示意線，絕不以高低起伏洩漏資產規模。
 */
import { useEffect, useRef, useState, type MouseEvent, type KeyboardEvent } from "react";
import { isTicketAmountMasked, useTicketStore } from "../../../store/ticketStore";
import {
  MASK_STARS,
  currencySymbol,
  isLiability,
  maskedMoneyText,
  moneyText,
  monthRangeLabel,
} from "../../../domain/ticket";
import { compactMoney } from "../../../domain/ticketView";
import {
  axisTickMoneyText,
  computeSignedMoneyAxis,
  describeNetChange,
  type AccountMonthTrendPoint,
  type AccountPeriodStatement,
} from "../../../domain/ticketNetWorth";
import "../ticket-4b.css";

export interface AccountBalanceStatementProps {
  accountId: string;
  shell: "desktop" | "mobile";
}

function useContainerWidth(fallback: number): [(el: HTMLDivElement | null) => void, number] {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [w, setW] = useState(fallback);
  useEffect(() => {
    if (!el) return;
    const measure = () => {
      const cw = Math.floor(el.clientWidth);
      if (cw > 0) setW(cw);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, w];
}

function formatMonthTag(ym: string): string {
  const m = parseInt(ym.slice(5, 7), 10);
  return `${m}月`;
}

function formatYearMonthTitle(ym: string, startDay: number): string {
  const y = parseInt(ym.slice(0, 4), 10);
  const m = parseInt(ym.slice(5, 7), 10);
  const sub = monthRangeLabel(ym, startDay);
  return sub ? `${y} 年 ${m} 月（${sub}）` : `${y} 年 ${m} 月`;
}

function formatInflowDetail(st: AccountPeriodStatement, dec: number, masked: boolean): string | null {
  if (masked) return null;
  if (st.income === 0 && st.transferIn === 0) return null;
  const parts: string[] = [];
  if (st.income !== 0) parts.push(`收 ${moneyText(st.income, dec)}`);
  if (st.transferIn !== 0) parts.push(`轉入 ${moneyText(st.transferIn, dec)}`);
  return parts.join(" · ");
}

function formatOutflowDetail(st: AccountPeriodStatement, dec: number, masked: boolean): string | null {
  if (masked) return null;
  if (st.expense === 0 && st.transferOut === 0) return null;
  const parts: string[] = [];
  if (st.expense !== 0) parts.push(`支 ${moneyText(st.expense, dec)}`);
  if (st.transferOut !== 0) parts.push(`轉出 ${moneyText(st.transferOut, dec)}`);
  return parts.join(" · ");
}

/* ───────── 1. 帳戶清單卡內嵌：帶高低刻度與節點讀數的餘額走勢圖 ───────── */

export function AccountBalanceSparkChart({ accountId, shell }: AccountBalanceStatementProps) {
  const acc = useTicketStore((s) => s.accById[accountId] ?? null);
  const trendFromStore = useTicketStore((s) => s.accountTrendPoints?.[accountId] ?? null);
  const card = useTicketStore((s) => s.accountCards?.[accountId] ?? null);
  const dec = useTicketStore((s) => (acc ? (s.curByCode[acc.currency]?.decimals ?? 2) : 2));
  const masked = useTicketStore(isTicketAmountMasked);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  const pts: AccountMonthTrendPoint[] =
    trendFromStore ??
    (card
      ? card.trend.map((t) => ({
          month: t.month,
          label: `${parseInt(t.month.slice(5, 7), 10)}月`,
          fullLabel: `${t.month.slice(0, 4)}/${t.month.slice(5, 7)} 月底`,
          toExcl: "",
          balance: t.balance,
        }))
      : []);

  if (!acc || pts.length === 0) {
    return <span className="ns-tk-ac-spark2 is-empty" aria-hidden="true" />;
  }

  const values = pts.map((p) => p.balance);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const flat = masked || hi === lo;

  const W = shell === "desktop" ? 136 : 112;
  const H = shell === "desktop" ? 40 : 36;
  const padL = 4;
  const padR = 4;
  const padT = 6;
  const padB = 6;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const xOf = (i: number) => (pts.length <= 1 ? padL + plotW : padL + (i / (pts.length - 1)) * plotW);
  const yOf = (v: number) => (flat ? padT + plotH / 2 : padT + (1 - (v - lo) / (hi - lo)) * plotH);
  const zeroInRange = !flat && lo <= 0 && hi >= 0;
  const refY = zeroInRange ? yOf(0) : padT + plotH / 2;

  const pathD = pts.map((p, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)} ${yOf(p.balance).toFixed(1)}`).join(" ");
  const selIdx = activeIdx !== null && activeIdx < pts.length ? activeIdx : null;
  const selPt = selIdx !== null ? pts[selIdx] : null;
  const firstM = parseInt(pts[0].month.slice(5, 7), 10);
  const lastM = parseInt(pts[pts.length - 1].month.slice(5, 7), 10);

  const hiTick = masked ? MASK_STARS : axisTickMoneyText(hi, dec, false);
  const loTick = masked ? MASK_STARS : axisTickMoneyText(lo, dec, false);

  const stopCardClick = (e: MouseEvent | KeyboardEvent) => {
    e.stopPropagation();
  };

  return (
    <div
      className={"ns-tk-ac-spark2" + (shell === "mobile" ? " is-mob" : "")}
      onMouseLeave={shell === "desktop" ? () => setActiveIdx(null) : undefined}
    >
      <div className="sp2-main">
        <div className="sp2-ticks" aria-hidden="true">
          <span>{hiTick}</span>
          {!flat && hiTick !== loTick && <span>{loTick}</span>}
        </div>
        <svg
          className="sp2-svg"
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={masked ? `${acc.name} 近六個月月底餘額走勢（已遮罩）` : `${acc.name} 近六個月月底餘額走勢`}
        >
          <line className={"sp2-ref" + (zeroInRange ? " is-zero" : "")} x1={padL} x2={W - padR} y1={refY} y2={refY} />
          <path className={"sp2-ln" + (flat ? " is-flat" : "")} d={pathD} />
          {pts.map((p, i) => {
            const cx = xOf(i);
            const cy = yOf(p.balance);
            const isSel = selIdx === i;
            const isEnd = i === pts.length - 1;
            const slotW = pts.length > 1 ? plotW / (pts.length - 1) : plotW;
            return (
              <g key={p.month}>
                {(isSel || isEnd || i === 0) && (
                  <circle className={"sp2-pt" + (isSel ? " is-sel" : isEnd ? " is-end" : "")} cx={cx} cy={cy} r={isSel ? 3 : 2} />
                )}
                <rect
                  className="sp2-hit"
                  x={Math.max(0, cx - slotW / 2)}
                  y={0}
                  width={slotW}
                  height={H}
                  onMouseEnter={shell === "desktop" ? () => setActiveIdx(i) : undefined}
                  onClick={(e) => {
                    stopCardClick(e);
                    setActiveIdx((cur) => (cur === i ? null : i));
                  }}
                />
              </g>
            );
          })}
        </svg>
      </div>
      <div className="sp2-foot" aria-live="polite">
        {selPt ? (
          <span className="sp2-read">
            {selPt.fullLabel}{" "}
            <b>{masked ? MASK_STARS : compactMoney(selPt.balance, dec)}</b>
          </span>
        ) : (
          <span className="sp2-range">
            {firstM}–{lastM}月
          </span>
        )}
      </div>
    </div>
  );
}

/* ───────── 2. 帳戶清單卡內嵌：當月純符號「＋流入  −流出  ▲/▼ 淨變化」增減列 ───────── */

export function AccountStatementStrip({ accountId, shell }: AccountBalanceStatementProps) {
  const acc = useTicketStore((s) => s.accById[accountId] ?? null);
  const st = useTicketStore((s) => s.accountStatements?.[accountId] ?? null);
  const month = useTicketStore((s) => s.accountStatementMonth ?? s.month);
  const dec = useTicketStore((s) => (acc ? (s.curByCode[acc.currency]?.decimals ?? 2) : 2));
  const masked = useTicketStore(isTicketAmountMasked);

  if (!acc || !st) {
    return <div className="ns-tk-ac-stmtstrip is-loading" />;
  }

  if (masked) {
    return (
      <div
        className={"ns-tk-ac-stmtstrip" + (shell === "mobile" ? " is-mob" : "")}
        aria-label="本月帳戶增減"
      >
        <span className="st-flow">{MASK_STARS}</span>
        <span className="st-delta">Δ {MASK_STARS}</span>
      </div>
    );
  }

  const lia = isLiability(acc.group_key);
  const delta = describeNetChange(st.netChange, lia);
  const inflowTitle = formatInflowDetail(st, dec, false);
  const outflowTitle = formatOutflowDetail(st, dec, false);
  const tip = `${formatMonthTag(month)}：期初 ${moneyText(st.opening, dec)} → 期末 ${moneyText(st.closing, dec)}`;
  const hasFlow = st.inflow > 0 || st.outflow > 0 || st.adjust !== 0;
  const isIdle = !hasFlow && st.netChange === 0;

  return (
    <div
      className={"ns-tk-ac-stmtstrip" + (shell === "mobile" ? " is-mob" : "")}
      title={tip}
      aria-label="本月帳戶增減"
    >
      {isIdle ? (
        <span className="st-idle">—</span>
      ) : (
        <>
          {st.inflow > 0 && (
            <span className="st-flow is-in" title={inflowTitle ?? undefined}>
              ＋{moneyText(st.inflow, dec)}
            </span>
          )}
          {st.outflow > 0 && (
            <span className="st-flow" title={outflowTitle ?? undefined}>
              −{moneyText(st.outflow, dec)}
            </span>
          )}
          {st.adjust !== 0 && (
            <span className="st-flow">
              {moneyText(st.adjust, dec, st.adjust > 0 ? { prefix: "＋" } : undefined)}
            </span>
          )}
          {delta.arrow !== "—" && (
            <span className="st-delta">
              {delta.arrow} {moneyText(delta.absMinor, dec)}
            </span>
          )}
        </>
      )}
    </div>
  );
}

/* ───────── 3. 帳戶詳情完整版（供 MobileAccountPage 與桌機 TicketPanel 帳戶版一行掛載） ───────── */

export function AccountBalanceStatement({ accountId, shell }: AccountBalanceStatementProps) {
  const acc = useTicketStore((s) => s.accById[accountId] ?? null);
  const month = useTicketStore((s) => s.month);
  const monthStartDay = useTicketStore((s) => s.monthStartDay);
  const stmtMonth = useTicketStore((s) => s.accountStatementMonth);
  const st = useTicketStore((s) => s.accountStatements?.[accountId] ?? null);
  const pts = useTicketStore((s) => s.accountTrendPoints?.[accountId] ?? null);
  const dec = useTicketStore((s) => (acc ? (s.curByCode[acc.currency]?.decimals ?? 2) : 2));
  const masked = useTicketStore(isTicketAmountMasked);
  const ensureAccountStatements = useTicketStore((s) => s.ensureAccountStatements);

  const [setBoxEl, W] = useContainerWidth(shell === "desktop" ? 286 : 320);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [pickedIdx, setPickedIdx] = useState<number | null>(null);
  const prevMonthRef = useRef(month);

  useEffect(() => {
    if (st === null || stmtMonth !== month) {
      void ensureAccountStatements();
    }
  }, [st, stmtMonth, month, ensureAccountStatements]);

  useEffect(() => {
    if (prevMonthRef.current !== month) {
      prevMonthRef.current = month;
      setHoverIdx(null);
      setPickedIdx(null);
    }
  }, [month, accountId]);

  if (!acc) return null;

  const sym = currencySymbol(acc.currency);
  const lia = isLiability(acc.group_key);
  const fmtMoney = (minor: number, prefix?: "＋" | "−") => {
    if (masked) return maskedMoneyText(acc.currency);
    const body = moneyText(Math.abs(minor), dec);
    const neg = minor < 0 ? "−" : "";
    if (prefix) return `${prefix}${sym} ${moneyText(minor, dec)}`;
    return `${neg}${sym} ${body}`;
  };

  const trend = pts ?? [];
  const n = trend.length;
  const selIdx = hoverIdx ?? (pickedIdx !== null && pickedIdx < n ? pickedIdx : Math.max(0, n - 1));
  const selPt = trend[selIdx] ?? null;

  const axis = computeSignedMoneyAxis(
    masked ? [0, 100] : trend.map((p) => p.balance),
    dec,
    3,
  );
  const H = shell === "desktop" ? 132 : 142;
  const padL = 46;
  const padR = 12;
  const padT = 12;
  const padB = 22;
  const ih = H - padT - padB;
  const iw = Math.max(10, W - padL - padR);
  const xOf = (i: number) => (n <= 1 ? padL + iw / 2 : padL + (i / (n - 1)) * iw);
  const yOf = (v: number) => {
    if (masked) return padT + ih / 2;
    const span = axis.max - axis.min || 1;
    return padT + ih - ((v - axis.min) / span) * ih;
  };
  const linePath = trend.map((p, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)} ${yOf(p.balance).toFixed(1)}`).join(" ");
  const baseFillY = !masked && axis.min <= 0 && axis.max >= 0 ? yOf(0) : padT + ih;
  const areaPath =
    !masked && n >= 2
      ? `${linePath} L${xOf(n - 1).toFixed(1)} ${baseFillY.toFixed(1)} L${xOf(0).toFixed(1)} ${baseFillY.toFixed(1)} Z`
      : "";

  const delta = st ? describeNetChange(st.netChange, lia) : null;
  const inflowSub = st ? formatInflowDetail(st, dec, masked) : null;
  const outflowSub = st ? formatOutflowDetail(st, dec, masked) : null;
  const activeMonth = stmtMonth ?? month;

  return (
    <section
      className={"ns-tk-balstmt" + (shell === "desktop" ? " is-desk" : " is-mob")}
      aria-label="餘額走勢與當月期初期末對帳"
    >
      <div className="bs-head">
        <span className="bs-over">{lia ? "月底欠款／餘額走勢" : "近 6 個月月底餘額走勢"}</span>
        {selPt && (
          <span className="bs-readout" aria-live="polite">
            <em>{selPt.fullLabel}</em>
            <b>{fmtMoney(selPt.balance)}</b>
          </span>
        )}
      </div>

      <div
        ref={setBoxEl}
        className="bs-chartbox"
        onMouseLeave={shell === "desktop" ? () => setHoverIdx(null) : undefined}
      >
        {n > 0 ? (
          <svg
            className="bs-svg"
            width={W}
            height={H}
            viewBox={`0 0 ${W} ${H}`}
            role="group"
            aria-label={`${acc.name} 近六個月月底餘額走勢`}
          >
            {axis.ticks.map((tk) => {
              const y = masked
                ? padT + ih - ((tk - axis.min) / (axis.max - axis.min || 1)) * ih
                : yOf(tk);
              const isZero = !masked && tk === 0;
              return (
                <g key={tk}>
                  <line
                    className={"bs-grid" + (isZero ? " is-zero" : "")}
                    x1={padL}
                    x2={W - padR + 2}
                    y1={y}
                    y2={y}
                  />
                  <text className="bs-y" x={padL - 6} y={y + 3.5} textAnchor="end">
                    {axisTickMoneyText(tk, dec, masked)}
                  </text>
                </g>
              );
            })}
            {areaPath && <path className="bs-area" d={areaPath} />}
            <path className={"bs-line" + (masked ? " is-masked" : "")} d={linePath} />
            {trend.map((p, i) => {
              const cx = xOf(i);
              const cy = yOf(p.balance);
              const isSel = i === selIdx;
              const slotW = n > 1 ? iw / (n - 1) : iw;
              return (
                <g key={p.month}>
                  {isSel && <line className="bs-guide" x1={cx} x2={cx} y1={padT} y2={padT + ih} />}
                  <circle className={"bs-dot" + (isSel ? " is-sel" : "")} cx={cx} cy={cy} r={isSel ? 3.5 : 2.3} />
                  <text className={"bs-x" + (isSel ? " is-sel" : "")} x={cx} y={H - 5} textAnchor="middle">
                    {p.label}
                  </text>
                  <rect
                    className="bs-hit"
                    x={Math.max(padL - 6, cx - slotW / 2)}
                    y={padT - 6}
                    width={slotW}
                    height={ih + 24}
                    onMouseEnter={shell === "desktop" ? () => setHoverIdx(i) : undefined}
                    onClick={() => setPickedIdx(i)}
                  />
                </g>
              );
            })}
          </svg>
        ) : (
          <p className="bs-wait">正在計算走勢…</p>
        )}
      </div>

      <div className="bs-stmt">
        <div className="bs-stmt-hd">
          <span className="bs-over">期初期末對帳</span>
          <span className="bs-period">{formatYearMonthTitle(activeMonth, monthStartDay)}</span>
        </div>
        {st ? (
          <dl className="bs-rows">
            <div className="bs-row">
              <dt>期初</dt>
              <dd>{fmtMoney(st.opening)}</dd>
            </div>
            <div className="bs-row is-in">
              <dt>
                ＋ 流入
                {inflowSub && <small>{inflowSub}</small>}
              </dt>
              <dd className={!masked && st.inflow > 0 ? "pos" : undefined}>
                {st.inflow > 0 ? fmtMoney(st.inflow, "＋") : fmtMoney(st.inflow)}
              </dd>
            </div>
            <div className="bs-row is-out">
              <dt>
                − 流出
                {outflowSub && <small>{outflowSub}</small>}
              </dt>
              <dd>{st.outflow > 0 ? fmtMoney(st.outflow, "−") : fmtMoney(st.outflow)}</dd>
            </div>
            {st.adjust !== 0 && (
              <div className="bs-row">
                <dt>± 調整</dt>
                <dd>{st.adjust > 0 ? fmtMoney(st.adjust, "＋") : fmtMoney(st.adjust)}</dd>
              </div>
            )}
            <div className="bs-row is-close">
              <dt>期末</dt>
              <dd>
                <b>{fmtMoney(st.closing)}</b>
                {delta && (
                  <span className="bs-net">
                    {masked
                      ? `Δ ${MASK_STARS}`
                      : delta.arrow === "—"
                        ? "—"
                        : `${delta.arrow} ${sym} ${moneyText(delta.absMinor, dec)}`}
                  </span>
                )}
              </dd>
            </div>
          </dl>
        ) : (
          <p className="bs-wait">正在對帳…</p>
        )}
      </div>
    </section>
  );
}
