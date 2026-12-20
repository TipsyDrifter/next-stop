/**
 * MobileDatePicker——手機的「挑一天」底部面板（旅客筆記車次② D-筆-30 抽出的共用元件；桌機版＝同目錄 `DatePicker`）。
 * 底子是旅客筆記車次①的 MobileDatePick。
 *
 * 長相：拉柄＋標題（虛線底）＋快選 chip 一排（與 `value` 同日的亮起）＋自畫月格 `DayGrid`（格高 44px）＋整寬「取消」。
 * 磨光⑤ S8（D-主-54：日期挑選統一成 App 自畫）起**一律**畫月格、不再退回原生日期欄；`marks` 只決定有沒有記號點
 * （旅客筆記車次③ 0-6 甲、D-筆-46 修訂：日記傳）。實體鍵盤的 Esc＝取消（返回鍵由呼叫端的 useBackLayer 管）。
 * 為什麼是底部面板而不是錨定小浮層：拇指按得到、暗幕點哪都關得掉；「取消」是清清楚楚的一格。
 * 樣式在 `./datepicker.css`（`.ns-mdatepick*`，每條掛 `[data-shell="mobile"]`；不依賴任何一條線的 class）。
 *
 * **殼＝共用 `MSheet`（UI 丙-4 C6；視覺規範 §2.4「手機底部 sheet」）**：拉柄、襯線標題、內容可捲、黏底「取消」＝殼的 foot；
 * 拖把手下滑／點暗幕／Esc 都是取消。`backId`＝呼叫端**已經用 useBackLayer 登記的那一層 id**、`backKind`＝它登記時的 kind：
 * MSheet 用同一個 id 登記 ⇒ backStack refcount 合併成一層，返回鍵按一次就關（不給會變兩層，契約 §7-2）。kind 以**第一次登記**
 * 為準（backStackCore push），而子元件 MSheet 的 effect 比呼叫端先跑——所以 backKind 一定要跟呼叫端那一行一樣，
 * 不然 z 序（sheet 45／dialog 47）與返回鍵的先後會跟呼叫端以為的不同。
 * UI 丙-7 T5：呼叫端全數補上 backId，舊殼（`.ns-mdatepick-veil > .ns-mdatepick`、自管 Esc）與它的 css 一起刪掉，backId 改成必填。
 */
import { useEffect, useState, type ReactNode } from "react";
import { formatDateRangeBadge } from "../../domain/dateRange";
import { MSheet } from "./MSheet";
import { Segmented } from "./Segmented";
import { useUiStore } from "../../store/uiStore";
import { todayKey } from "../../lib/date";
import { dateRangeQuickSet, shortDayKey, type DateQuick, type DateRangeQuick } from "./DatePicker";
import { DayGrid } from "./DayGrid";
import { isPickableDay, stepRangePick } from "./datePickRules";
import "./datepicker.css";

export type { DateQuick, DateRangeQuick } from "./DatePicker";

const RANGE_MODE_OPTS = [
  { value: "single" as const, label: "乘車日" },
  { value: "range" as const, label: "期間自由券" },
];

export interface MobileDatePickerProps {
  /** 面板標題（也是 dialog 的 aria-label） */
  title: string;
  /** 目前的值（同日的 chip 亮起；不在 chip 裡＝日期欄預填並亮起）；null＝沒有 */
  value: string | null;
  /** 跨日訖日（有值且 > value 時顯示區間連帶；僅 allowRange 時使用） */
  endValue?: string | null;
  /** 目前跨日區間是否為「多日乘車日」（true＝開啟時落在乘車日分頁；false＝落在期間自由券分頁） */
  isMultiDay?: boolean;
  /** YYYY-MM-DD；含 */
  min?: string;
  /** YYYY-MM-DD；含 */
  max?: string;
  quick: readonly DateQuick[];
  /** 是否允許「乘車日（含多日滑動與＋訖日）｜期間自由券」雙軌切換 */
  allowRange?: boolean;
  rangeQuick?: readonly DateRangeQuick[];
  onPick(day: string): void;
  /** 區間選取回呼（end === null 表示單日；isMultiDay === true 表示多日乘車日，false 表示期間自由券） */
  onPickRange?(start: string, end: string | null, isMultiDay?: boolean): void;
  onClose(): void;
  /** 舊的原生日期欄前的小字；磨光⑤ S8 起一律畫月格、不再顯示（保留 prop 免得呼叫端跟著改） */
  fieldLabel?: string;
  /** 有記號的日子（YYYY-MM-DD）；省略＝月格沒有記號點 */
  marks?: ReadonlySet<string>;
  /** 月格掛上時一次、之後每次換月：YYYY-MM（呼叫端補查那個月的記號） */
  onMonthChange?(month: string): void;
  /** 記號的意思（月格下的圖例與讀屏字，例「寫過日記」） */
  marksLabel?: string;
  /** 今天（月格的外框）；省略＝依 uiStore.dayStartHour 算的今天 */
  today?: string;
  /** 呼叫端已用 useBackLayer 登記的返回層 id（UI 丙-4 C6）：MSheet 用這個 id 登記 ⇒ 合併成同一層 */
  backId: string;
  /** 呼叫端登記那一層時的 kind（預設 "sheet"）；疊在全螢幕頁上的（DateChip）是 "dialog"。必須跟呼叫端一樣 */
  backKind?: "sheet" | "dialog";
  /** 給了＝foot「取消」旁多一顆清除鈕（可清空的欄位用；同桌機 DatePicker 的 onClear）。呼叫端自己收起面板 */
  onClear?(): void;
  /** 清除鈕的字（預設「清除」；票卡 ⋯ 的日期面板＝「清除乘車日」） */
  clearLabel?: string;
  /** 選填底部附屬區插槽（例如建票列乘車日面板的「↻ 設為定期…」折疊列；不傳時對其他呼叫端零影響） */
  footer?: ReactNode;
}

export function MobileDatePicker({
  title,
  value,
  endValue,
  isMultiDay = false,
  min,
  max,
  quick,
  allowRange = false,
  rangeQuick,
  onPick,
  onPickRange,
  onClose,
  marks,
  onMonthChange,
  marksLabel,
  today,
  backId,
  backKind = "sheet",
  onClear,
  clearLabel = "清除",
  footer,
}: MobileDatePickerProps) {
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const weekStart = useUiStore((s) => s.weekStart);
  const effToday = today ?? todayKey(dayStartHour);
  const hasRangeVal = Boolean(value && endValue && endValue > value);
  const [mode, setMode] = useState<"single" | "range">(() => (allowRange && hasRangeVal && !isMultiDay ? "range" : "single"));
  const [pickingEnd, setPickingEnd] = useState(false);
  const [draftStart, setDraftStart] = useState<string | null>(null);
  useEffect(() => {
    if (!allowRange) {
      setMode("single");
      setPickingEnd(false);
      setDraftStart(null);
    }
  }, [allowRange]);
  const effRangeQuick = allowRange
    ? (rangeQuick ?? dateRangeQuickSet(effToday, weekStart)).filter(
        (rq) => (!min || rq.to >= min) && (!max || rq.from <= max),
      )
    : [];

  const togglePickEnd = () => {
    if (pickingEnd) {
      setPickingEnd(false);
      setDraftStart(null);
      return;
    }
    setPickingEnd(true);
    setDraftStart(value && isPickableDay(value, min, max) ? value : null);
  };

  const handleDayPick = (day: string) => {
    if (allowRange && mode === "range") {
      const step = stepRangePick(draftStart, day);
      if (step.kind === "start") {
        setDraftStart(step.draftStart);
        return;
      }
      setDraftStart(null);
      if (onPickRange) onPickRange(step.start, step.end, false);
      else onPick(step.start);
      return;
    }
    if (allowRange && mode === "single" && pickingEnd) {
      const step = stepRangePick(draftStart, day);
      if (step.kind === "start") {
        setDraftStart(step.draftStart);
        return;
      }
      setDraftStart(null);
      setPickingEnd(false);
      if (onPickRange) onPickRange(step.start, step.end, step.end !== null);
      else onPick(step.start);
      return;
    }
    setDraftStart(null);
    setPickingEnd(false);
    if (allowRange && onPickRange) onPickRange(day, null, false);
    else onPick(day);
  };

  const handleDragRange = (start: string, end: string) => {
    setDraftStart(null);
    setPickingEnd(false);
    if (onPickRange) onPickRange(start, end, true);
    else onPick(start);
  };

  const showSingleChips = (!allowRange || mode === "single") && quick.length > 0;
  const showRangeChips = allowRange && mode === "range" && effRangeQuick.length > 0;
  const activeDraftStart = allowRange && (mode === "range" || pickingEnd) ? draftStart : null;
  const canDragMulti = allowRange && mode === "single" && !pickingEnd;
  const multiActive = allowRange && hasRangeVal && isMultiDay;

  const chips = showSingleChips && (
    <div className="ns-mdatepick-chips">
      {quick.map((q) => {
        const on = q.day !== "" && !hasRangeVal && value === q.day;
        return (
          <button
            key={q.label}
            type="button"
            className={"ns-mdatepick-chip" + (on ? " on" : "")}
            aria-pressed={q.day !== "" ? on : undefined}
            onClick={() => {
              setDraftStart(null);
              setPickingEnd(false);
              if (q.day === "") {
                onPick("");
                return;
              }
              if (allowRange && onPickRange) onPickRange(q.day, null, false);
              else onPick(q.day);
            }}
          >
            {q.label}
            {q.day && <span className="sub">{shortDayKey(q.day)}</span>}
          </button>
        );
      })}
    </div>
  );
  const rangeChips = showRangeChips && (
    <div className="ns-mdatepick-chips" role="group" aria-label="期間自由券快選">
      {effRangeQuick.map((rq) => {
        const on = !isMultiDay && value === rq.from && endValue === rq.to;
        return (
          <button
            key={rq.label}
            type="button"
            className={"ns-mdatepick-chip" + (on ? " on" : "")}
            aria-pressed={on}
            onClick={() => {
              setDraftStart(null);
              setPickingEnd(false);
              if (onPickRange) onPickRange(rq.from, rq.to, false);
              else onPick(rq.from);
            }}
          >
            {rq.label}
            <span className="sub">{formatDateRangeBadge(rq.from, rq.to)}</span>
          </button>
        );
      })}
    </div>
  );
  const grid = (
    <DayGrid
      variant="mobile"
      value={value}
      endValue={allowRange ? endValue : null}
      draftStart={activeDraftStart}
      today={effToday}
      min={min}
      max={max}
      marks={marks}
      marksLabel={marksLabel}
      onMonthChange={onMonthChange}
      onPick={handleDayPick}
      allowDragRange={canDragMulti}
      onDragRange={canDragMulti ? handleDragRange : undefined}
    />
  );

  // 即時生效（點一天就收）＝沒有主鈕，foot 只有一顆整寬「取消」（§2.3 即時存沒有主鈕；取消在殼上、位置跟別的 sheet 一樣）。
  // 給了 onClear 才多一顆清除鈕，排在取消右邊、同為框線次鈕（同 MobileAttachPicker 的「取消｜摘掉」；手機殼班第二輪）。
  // 外包 .ns-mdatepick-sheet：讓 datepicker.css 把這張 sheet 的初始高放寬到裝得下整個月格（見那段的註解）
  return (
    <MSheet
      title={title}
      backId={backId}
      backKind={backKind}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="ns-btn btn-ghost" onClick={onClose}>
            取消
          </button>
          {onClear && (
            <button type="button" className="ns-btn btn-ghost" onClick={onClear}>
              {clearLabel}
            </button>
          )}
        </>
      }
    >
      <div className="ns-mdatepick-sheet">
        {allowRange && (
          <div className="ns-mdatepick-mode">
            <Segmented<"single" | "range">
              options={RANGE_MODE_OPTS}
              value={mode}
              onChange={(next) => {
                setMode(next);
                setPickingEnd(false);
                setDraftStart(null);
              }}
              aria-label="乘車日或期間自由券"
            />
          </div>
        )}
        {chips}
        {rangeChips}
        {allowRange && mode === "single" && (
          <div className="ns-mdatepick-multibar">
            <span className="ns-mdatepick-multihint" aria-live="polite">
              {pickingEnd
                ? draftStart
                  ? `起日 ${shortDayKey(draftStart)} — 請點訖日（可換月）`
                  : "先點起日，再點訖日（可換月）"
                : multiActive && value && endValue
                  ? `多日 ${formatDateRangeBadge(value, endValue)}（點單日轉單日）`
                  : "單點設單日・按住滑過多格設多日"}
            </span>
            <button
              type="button"
              className={"ns-mdatepick-endbtn" + (pickingEnd ? " is-on" : "")}
              aria-pressed={pickingEnd}
              onClick={togglePickEnd}
            >
              {pickingEnd ? "取消" : multiActive ? "改訖日" : "＋ 訖日"}
            </button>
          </div>
        )}
        {allowRange && mode === "range" && (
          <div className="ns-mdatepick-rangehint" aria-live="polite">
            {draftStart
              ? `已選起日 ${shortDayKey(draftStart)} — 請點訖日（再點同日＝單日）`
              : hasRangeVal && !isMultiDay && value && endValue
                ? `目前期間：${formatDateRangeBadge(value, endValue)}（點任一日重選起訖）`
                : "先點起日，再點訖日"}
          </div>
        )}
        {grid}
        {footer && <div className="ns-mdatepick-extra">{footer}</div>}
      </div>
    </MSheet>
  );
}
