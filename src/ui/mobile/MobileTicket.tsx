/**
 * MobileTicket——手機的一列車票（v1.1.0 WP1 起；主線車次① 改吃票卡模型）。
 *
 * 為什麼另寫一支、不沿用桌機 TodayRow：桌機那一列是 `.ticket` 三欄票券（票根／票面／検印欄）＋
 *   hover 才現身的控件（執行日 chip、票種小字＝側板入口）＋拖曳把手；在 375px 寬的單欄裡
 *   票根 84px＋検印欄 76px 會把標題擠成兩三個字，而 hover 在觸控裝置上根本不存在。
 *   手機改成「一條票根色帶＋兩行文字＋右側 44px 印章區＋44px ⋯」，**語彙照搬、版面重排**：
 *     票根色＝route.color（無路線＝--route-none、虛線「臨」）、票號 No.MMDD-NN、
 *     誤點＝赭（--color-late）左緣＋「原定 M/D」＋「延誤 N 天」、繰越＝既有的繰越角印（SealCarryOver）、
 *     運休＝運休角印（SealSuspended）蓋在検印位、済＝済章（SealDone small，朱肉 filter 由 stamps.css 給）。
 *
 * 已知取捨（與桌機的差別，刻意）：
 *   - **延着蓋在 meta 行內、不蓋在検印位**（磨光① N8、D-主-52）：検印位被済／運休佔著、右側還有 ⋯，第三枚角印在 375px
 *     裡只會疊字——所以誤點卡（誤點區的 `late === "carry"`，同桌機 `.late-seal` 的條件）的延着跟繰越一樣縮成行內小章
 *     （`m-tk-seal-inline`），排在 meta 尾端、繰越之前（兩枚章收在一起）；済蓋下後同繰越淡到 .38（結局上前、來歷退後）。
 *     締切浮上來的那一段（`late === "due"`）照桌機不蓋，只給赭 chip。
 *   - **不蓋途中下車角印**：暫停（paused）只留 `.is-paused` 的整列退淡，検印位保持「検印」字樣＝還能蓋（別把入口藏掉）。
 *   - **不畫車廂格**（.cars 的小方格）：格子 ≤5 個在手機是 5 個 3px 的點，看不出來——只留「車票 n/N」數字。
 *   - **不開側板／完成卡**：票種小字（乘車券／定期券／臨時券）退成 meta 裡的純文字，不是按鈕。
 *
 * **主線車次①（契約 §3.7）**：props 改吃 `TicketCardModel`——今日子頁（`cardFromTodayRow`）與行程表串流
 *   （`cardFromDayRow`／`cardFromDue`）共用同一支，口徑全在 ticketCard.ts；本檔只畫欄位。DOM 與 class 與 v1.1.0 一個都不改，差別只有：
 *     - `card.serial === null` 不畫票號那一項（手機沒載過票號表，§0-1 第 12 條）
 *     - `card.late === "inday"`（串流原日的誤點票）畫「誤點中」chip＋「延誤 N 天」（原型 ticketEl :1016-1018）
 *     - `card.readOnly`（定期券歷史班次）⇒ 根 `.is-ro`、検印鈕 disabled（有章畫章、沒章畫「—」）、⋯ disabled
 *     - `!card.stampable && !card.readOnly` ⇒ 検印鈕仍可按，按了由 actions 吐 `card.stampHint`（toast）
 *
 * **回饋乙（D-主-152）**：`dragId`＝li 上的 `data-drag-id`（共用拖曳元件找列用）；`selecting`／`picked`／`onPick`＝多選——
 *   多選中整張卡是一顆勾選框（左邊多一欄勾選圈、⋯ 收起、検印不吃點；樣式在 mobile-select.css），點哪都是 onPick。
 *
 * **⑫ 篩選清單**：`hideFare`＝不寫票種（看一群票時是雜訊）、`metaExtra`＝路線名後面多幾項（路徑、現況）。荷札不畫：票卡三行太擠（定案）。
 *
 * **主線②（契約 §4.5-1、D-主-12）**：meta 第一格是預定時刻 `span.tm`——`14:00 発・90 分`（沒填預計＝`14:00 発`）、
 *   跨日加緊湊小字「隔天01:00」、逐班覆寫加靛字「本班」。已過時刻、沒入鋏也沒蓋済（運休也算交代）⇒ `.tm.past` 轉赭
 *   （只換字色；誤點卡照印原時刻、多半就是赭，§0-1 第 19 條）。`now` 由呼叫端的 `useMinuteTick()` 給——一頁一個節拍，
 *   不每張卡各掛計時器。有時刻就不另印「預計 N 分」（併進 `.hz`）；本元件原本就不印預計，所以沒有要拿掉的項。
 */
import { useState, type ReactNode } from "react";
import type { NodeRow } from "../../domain";
import { formatDateRangeBadge, formatMultiDayLabel } from "../../domain/dateRange";
import { isClockPast, nextDayNote } from "../../lib/date";
import { SealCarryOver, SealDone, SealLate, SealStopover, SealSuspended } from "../stamps";
import type { TicketCardModel } from "../schedule/ticketCard";
import { lineTodayRowActions } from "../../lines/runtime";
import { SelectCheck } from "./mobileSelect";
import { useMobileDetailStore } from "./detail/mobileDetailStore";
import { PriorityMark } from "../common/PriorityMark";
import { RouteRoundel } from "../common/RouteRoundel";
import { NodeCrumb } from "../common/NodeCrumb";
import { EntityTagPills } from "../common/TagPills";
import { toggleStopoverFlow } from "../outline/nodeFlows";
import { SubTicketsDrawer } from "../today/SubTicketsDrawer";
import { MobileSeatSheet, formatRunOriginText, formatSeatBadgeText, releaseSeatedFlow } from "../common/seating";
import "../common/seating/flexible-seating.css";

/** YYYY-MM-DD → M/D（票面 chip 用） */
function mmdd(key: string): string {
  const p = key.split("-");
  return p.length === 3 ? `${Number(p[1])}/${Number(p[2])}` : key;
}

/** 兩個日期 key 相差幾天（a − b）；不經 Date.parse，避免 date-only 被當 UTC 而跨日 */
function diffDays(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round((new Date(ay, am - 1, ad).getTime() - new Date(by, bm - 1, bd).getTime()) / 86_400_000);
}

export interface MobileTicketProps {
  card: TicketCardModel;
  /** 票根的路線（代碼／色／名）；undefined＝無路線的臨時車票 */
  route: NodeRow | undefined;
  /** 「延誤 N 天」的基準（日界線今天） */
  today: string;
  /** 剛蓋章 → 播 stampIn */
  fresh: boolean;
  /** 「指出這張票」→ 閃一下底色（磨光① A7；今日子頁才給） */
  flash?: boolean;
  onComplete(card: TicketCardModel): void;
  /** ⋯＝開底部 sheet */
  onMore(card: TicketCardModel): void;
  /** useMinuteTick() 的現在（已過時刻轉赭用；主線② 契約 §3.7） */
  now: number;
  /** 拖曳用的列 id（共用元件 useDragReorder 找 `data-drag-id`；回饋乙）；沒給＝這張不能拖 */
  dragId?: string;
  /** 這一頁在多選中（回饋乙 D-主-152）：左邊出勾選圈、⋯ 收起、點卡片任何地方＝onPick */
  selecting?: boolean;
  /** 這張被選中 */
  picked?: boolean;
  onPick?(): void;
  /** 不寫票種那一項（⑫ 篩選清單） */
  hideFare?: boolean;
  /** 路線名後面多幾項（⑫ 篩選清單的路徑、現況） */
  metaExtra?: ReactNode[];
  /** v1.37 2A-2：是否為「多日乘車日」票（true＝於今日主清單顯示「10/2–10/4 · 第 2/3 日」，不顯示「期間」） */
  isMultiDay?: boolean;
  /** 4B：期間自由券抽屜附加動作（排今天／発車） */
  rangeActions?: {
    remDays: number;
    onPullToday(): void;
    onDepart?(): void;
  };
}

/**
 * 票面時刻（D-主-12；結構同桌機 §4.3 的 `.tm`）。`card.time === null` ⇒ 不畫。
 * 赭的條件（自決）：沒交代（済／運休）、沒入鋏、`now ≥ 執行日＋時刻`。執行日＝`card.railDate`（誤點卡＝原定那天）。
 */
export function TicketTime({ card, today, now }: { card: TicketCardModel; today: string; now: number }) {
  const t = card.time;
  if (t === null) return null;
  const settled = card.done || card.suspended || card.paused;
  const past = !settled && !card.doing && isClockPast(card.railDate ?? today, t, now);
  const nx = nextDayNote(t);
  const est = card.estimateMin !== null && card.estimateMin > 0 ? card.estimateMin : null;
  return (
    <span className={"tm" + (past ? " past" : "")} title={past ? "已過發車時刻、還沒入鋏也沒蓋済" : "預定時刻"}>
      <span className="hm">{t}</span>
      <span className="hz">発{est !== null && `・${est} 分`}</span>
      {/* 手機用緊湊寫法「隔天01:00」（原型 timeHTML compactNx） */}
      {nx && <span className="nx">{nx.replace(" ", "")}</span>}
      {card.timeOverridden && (
        <span className="once" title="只改了這一班的時刻">
          本班
        </span>
      )}
    </span>
  );
}

export function MobileTicket({
  card,
  route,
  today,
  fresh,
  flash = false,
  onComplete,
  onMore,
  now,
  dragId,
  selecting = false,
  picked = false,
  onPick,
  hideFare = false,
  metaExtra,
  isMultiDay = false,
  rangeActions,
}: MobileTicketProps) {
  const { done, suspended, paused, late, railDate, readOnly } = card;
  const [kidsOpen, setKidsOpen] = useState(false);
  const [seatOpen, setSeatOpen] = useState(false);
  const settled = done || suspended || paused;
  const canSeatHere = Boolean(card.isPlaceholder && !card.seatedInto && !settled && !selecting && !readOnly);
  const hasRange = Boolean(!card.isRepeat && card.scheduledOn && card.scheduledEnd && card.scheduledEnd > card.scheduledOn);

  const accent = route?.color ?? "var(--route-none)";
  const lineName = route?.name ?? "無路線";

  /* meta 第二行：路線名 ・ 票號 ・（誤點語彙／規則／子項）；用陣列串「・」，空項不留分隔 */
  const meta: ReactNode[] = [];
  if (card.time !== null) meta.push(<TicketTime card={card} today={today} now={now} />);
  meta.push(<span className="m-tk-line">{lineName}</span>);
  if (card.serial !== null) meta.push(<span className="m-tk-serial">No.{card.serial}</span>);
  if (metaExtra) meta.push(...metaExtra);
  if (!hideFare) meta.push(<span>{card.isRepeat && card.isPlaceholder ? "定期・預留席" : card.fare}</span>);
  if (card.seatedInto) {
    meta.push(<span className="ns-seat-badge">{formatSeatBadgeText(card.seatedInto)}</span>);
  }
  if (rangeActions && card.scheduledOn && card.scheduledEnd) {
    meta.push(<span>期間 {formatDateRangeBadge(card.scheduledOn, card.scheduledEnd)}</span>);
    meta.push(
      <span className={"m-tk-chip" + (rangeActions.remDays <= 0 ? " is-late" : "")}>
        {rangeActions.remDays <= 0 ? "今天到期" : `剩 ${rangeActions.remDays} 天`}
      </span>,
    );
  } else if (hasRange && late !== "carry" && card.scheduledOn && card.scheduledEnd) {
    if (isMultiDay) {
      meta.push(<span className="m-tk-chip">{formatMultiDayLabel(card.scheduledOn, card.scheduledEnd, today)}</span>);
    } else {
      meta.push(<span>期間 {formatDateRangeBadge(card.scheduledOn, card.scheduledEnd)}</span>);
    }
  }
  if (late === "carry" && railDate) {
    meta.push(
      <span className="m-tk-chip is-late">
        原定 {hasRange && card.scheduledOn ? formatDateRangeBadge(card.scheduledOn, card.scheduledEnd) : mmdd(railDate)}
      </span>,
    );
    if (!settled) meta.push(<span className="m-tk-late-note">延誤 {diffDays(today, railDate)} 天</span>);
  }
  if (late === "inday" && railDate) {
    meta.push(<span className="m-tk-chip is-late">誤點中</span>);
    meta.push(<span className="m-tk-late-note">延誤 {diffDays(today, railDate)} 天</span>);
  }
  // 締切浮上來的那一段（D-③-7）：沒排執行日、締切已到／已過；不蓋延着、只給赭 chip
  if (late === "due" && card.dueOn) meta.push(<span className="m-tk-chip is-late">締切 {mmdd(card.dueOn)}</span>);
  if (late !== "carry" && late !== "due" && card.dueOn) {
    meta.push(<span className={"m-tk-chip" + (card.dueOn <= today ? " is-late" : "")}>締切 {mmdd(card.dueOn)}</span>);
  }
  if (card.ruleText) meta.push(<span>{card.ruleText}</span>);
  if (card.children) {
    meta.push(
      <button
        type="button"
        className="m-tk-cars-btn"
        aria-expanded={kidsOpen}
        aria-label={`${card.kind === "train" ? "車廂" : "車票"} ${card.children.done}/${card.children.total}——點擊${kidsOpen ? "收合" : "展開"}子車票`}
        onClick={(e) => {
          e.stopPropagation();
          setKidsOpen((v) => !v);
        }}
      >
        <span>
          {card.kind === "train" ? "車廂" : "車票"} {card.children.done}/{card.children.total}
        </span>
        <span aria-hidden>{kidsOpen ? "▴" : "▾"}</span>
      </button>,
    );
  }
  // 延着＝誤點區的票（同桌機 .late-seal 的條件；締切那段不蓋）。行內小章，形制同繰越；済蓋下後一樣淡到 .38
  if (late === "carry") meta.push(<SealLate className="m-tk-seal-inline" title="延着（誤點）" />);
  // 繰越＝來歷不是結局：済蓋下後由 CSS 淡到 .38（沿桌機 .ticket.done .carry-seal 的規則）
  if (card.carriedFrom) {
    meta.push(<SealCarryOver className="m-tk-seal-inline" title={`自 ${mmdd(card.carriedFrom)} 繰越`} />);
  }

  return (
    // data-node-id：今日頁「指出這張票」用來找卡（磨光① A7）；data-drag-id：長按拖曳／選取（回饋乙）
    // 多選中整張卡＝一顆勾選框（role checkbox；検印與 ⋯ 不吃點，見 mobile-select.css）
    <li
      className={"m-tk-li" + (flash ? " is-reveal" : "")}
      data-node-id={card.nodeId}
      data-drag-id={dragId}
      role={selecting ? "checkbox" : undefined}
      aria-checked={selecting ? picked : undefined}
      aria-label={selecting ? card.name : undefined}
      tabIndex={selecting ? 0 : undefined}
      onClick={selecting ? onPick : undefined}
      onKeyDown={
        selecting
          ? (e) => {
              if (e.key === " " || e.key === "Enter") {
                e.preventDefault();
                onPick?.();
              }
            }
          : undefined
      }
    >
      <article
        // 回饋甲 D-主-132：點票卡本體＝開詳情頁（⋯「詳情…」同一條路）；検印、⋯ 與別線的鈕自己處理、不開。
        // 多選中整張卡是勾選框（li 的 onClick）；唯讀列（⋯ 也停用）不開。拖曳／滑動後的那一下由 useDragReorder 吞掉
        onClick={
          selecting || readOnly
            ? undefined
            : (e) => {
                if ((e.target as HTMLElement).closest("button, a, input")) return;
                useMobileDetailStore.getState().open(card.nodeId, card.isRepeat ? card.railDate : null);
              }
        }
        className={
          "m-tk" +
          (card.isPlaceholder ? " is-placeholder" : "") +
          (selecting ? " is-selecting" : "") +
          (picked ? " is-picked" : "") +
          (late !== null && !settled ? " is-late-t" : "") +
          (done ? " is-done" : "") +
          (suspended ? " is-suspended" : "") +
          (paused ? " is-paused" : "") +
          (readOnly ? " is-ro" : "")
        }
      >
        {selecting && <SelectCheck picked={picked} />}
        {/* 票根：路線色帶＋正圓襯線番號章（桌機那一欄的路線名／票號移到 meta 行） */}
        <span className="m-tk-stub" style={{ color: accent }} aria-hidden>
          <RouteRoundel route={route ?? null} size={21} variant="outline" fallback="initial" emptyMode="temp" className="m-tk-roundel" />
        </span>

        <div className="m-tk-body">
          {!hideFare && card.parentId && (
            <NodeCrumb parentId={card.parentId} compact className="m-tk-crumb" />
          )}
          {/* 標題在手機一律排印：桌機「臨時券＝手寫體」那條有 [data-theme="dark"] 的退回規則（銀河不手寫），
              手機要複製就得在 mobile.css 寫主題覆寫——違反 WP0「本檔不寫 [data-theme] 覆寫」的紀律；
              而 375px 寬的兩行標題用手寫體本來就難讀。臨時券的身分由 meta 的「臨時券」與虛線「臨」票根承擔。 */}
          <p className="m-tk-title">
            {/* 回饋甲 D-主-133：優先「高」＝票名前赭色小點 */}
            <PriorityMark priority={card.priority} />
            {card.customTitle || card.name}
            {card.customTitle && (
              <span className="m-tk-origin">（{formatRunOriginText(card.name, card.estimateMin)}）</span>
            )}
          </p>
          <div className="m-tk-meta">
            {/* 分隔的「・」跟在**前**一項後面（不是下一項前面）：meta 在 375px 常常換行，
                分隔號放前綴時換行後的第二行會以「・」開頭；放後綴則是上一行以「・」收尾＝續行的提示。 */}
            {meta.map((it, i) => (
              <span key={i} className="m-tk-mi">
                {it}
                {i < meta.length - 1 && (
                  <span className="m-tk-sep" aria-hidden>
                    ・
                  </span>
                )}
              </span>
            ))}
          </div>
          <EntityTagPills entityType="node" entityId={card.nodeId} max={3} compact className="m-tk-tags" />
          {!settled && !selecting && (rangeActions || card.seatedInto || canSeatHere) && (
            <div className="ns-mrange-bar">
              {rangeActions && (
                <>
                  <button
                    type="button"
                    className="ns-mrange-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      rangeActions.onPullToday();
                    }}
                  >
                    排今天
                  </button>
                  {rangeActions.onDepart && (
                    <button
                      type="button"
                      className="ns-mrange-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        rangeActions.onDepart?.();
                      }}
                    >
                      ▶ 発車
                    </button>
                  )}
                </>
              )}
              {canSeatHere && (
                <button
                  type="button"
                  className="ns-seat-dropbtn"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSeatOpen(true);
                  }}
                >
                  ⇄ 待辦入座
                </button>
              )}
              {card.seatedInto && (
                <button
                  type="button"
                  className="ns-seat-release"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (card.seatedInto) {
                      void releaseSeatedFlow(card.seatedInto.slotNodeId, card.seatedInto.dueOn, card.nodeId);
                    }
                  }}
                >
                  釋出預留席
                </button>
              )}
            </div>
          )}
          {seatOpen && (
            <MobileSeatSheet
              slotId={card.nodeId}
              slotName={card.customTitle || card.name}
              dueOn={card.railDate ?? card.scheduledOn ?? today}
              backId={`core.ticketSeat.${card.nodeId}`}
              onClose={() => setSeatOpen(false)}
            />
          )}
          {/* 別線的票卡標記（插槽 todayRowActions，接縫 #66）：今日子頁與行程表串流共用，畫不畫由元件看 readOnly／railDate 自己決定；沒有線填＝不出 DOM */}
          {lineTodayRowActions("mobile").map(({ id, Mobile }) =>
            Mobile ? (
              <Mobile key={id} nodeId={card.nodeId} name={card.name} readOnly={card.readOnly} railDate={card.railDate} today={today} />
            ) : null,
          )}
        </div>

        {/* 検印區＝44px 觸控目標（鐵則 5）。単擊＝済／取消済／取消運休／解除途中下車；唯讀列不可按 */}
        <button
          type="button"
          aria-label={readOnly ? "唯讀" : suspended ? "取消本班運休" : paused ? "解除途中下車" : done ? "取消完成" : "蓋章完成"}
          aria-pressed={done}
          disabled={readOnly}
          tabIndex={selecting ? -1 : undefined}
          onClick={() => {
            if (paused && !suspended && !done) {
              void toggleStopoverFlow(card.nodeId);
              return;
            }
            onComplete(card);
          }}
          className="m-tk-stamp"
        >
          {suspended ? (
            <SealSuspended className="m-tk-seal-zone" title="運休（本班暫停）" />
          ) : paused ? (
            <SealStopover className="m-tk-seal-zone m-tk-seal-stopover" title="途中下車（點擊解除）" />
          ) : done ? (
            <SealDone small fresh={fresh} className="m-tk-seal-zone" title="済" />
          ) : (
            <span className="m-tk-hint" aria-hidden>
              {readOnly ? "—" : "検印"}
            </span>
          )}
        </button>

        {/* ⋯＝底部 sheet（四項＋定期券運休，P11）；唯讀列不開 */}
        <button
          type="button"
          aria-label={`更多動作——${card.name}`}
          disabled={readOnly}
          onClick={() => onMore(card)}
          className="m-tk-more"
        >
          <span aria-hidden>⋯</span>
        </button>
      </article>
      {!selecting && kidsOpen && card.children && card.children.total > 0 && (
        <SubTicketsDrawer
          parentId={card.nodeId}
          childDone={card.children.done}
          childTotal={card.children.total}
          mobile
          onOpenChild={(id) => useMobileDetailStore.getState().open(id)}
        />
      )}
    </li>
  );
}
