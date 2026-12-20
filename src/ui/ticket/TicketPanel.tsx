/**
 * TicketPanel——售票口桌機頁的右側詳情板（車次①契約 §5.1、0-1、0-3、0-8、0-30；乙席）。
 * UI 丙-5 C1：殼換共用 `SidePanelFrame skin="ticket"`＝詳情側板的票皮變體（視覺規範 §2.4：同殼、340、× 在紙右上＝P1 A 案）；
 * 票券解剖畫在紙裡，不再是浮在 aside 裡的另一張卡。
 *
 *   aside.panel.ns-tk-panel[data-skin=ticket]（SidePanelFrame：寬 --panel-w 340、紙、從右滑入、× 在紙右上；store.panel＝none 時不渲染）
 *   ├─【票版】article.ns-tk-bigticket[data-kind]（攤開的大票；撕線左端打一個孔＝.panel-sheet 的 mask，位置跟著撕線走）
 *   │   ├─ .ns-tk-bt-stub   類型 Segmented（校正票唯讀「精算」）＋ No.MMDD-nn（右邊讓出 ×）
 *   │   ├─ .ns-tk-bt-tear   撕線（橫跨整張紙）
 *   │   ├─ .ns-tk-bt-face   前綴＋金額大字 input＋幣別 chip（小選單）；外幣下一行 .ns-tk-conv「≈ NT$ 3,155 · 匯率 31.55」可點改折算額
 *   │   │                    ＋ .ns-tk-bt-seal 検印位（TicketSeal）＋ .ns-tk-fields 帳戶／轉入／（轉入金額）／分類 combobox／日期 DateChip／
 *   │   │                    時刻 ClockInput compact（P2 A 案：獨立一列，說明行只在跨天時出現）／備註／路線
 *   │   └─ .ns-tk-bt-foot   操作列黏在紙底：新票＝存並再記 Ctrl+Enter・存檔 Enter（主鈕在右）・Esc 放棄；舊票＝刪除 Del＋「已存」
 *   └─【帳戶版】article.ns-tk-acctcard：名稱（行內改）・群組・幣別（有餘額鎖）・目前餘額＋調整餘額…・封存（同一支殼，C3）
 *
 * 新票＝明確存檔（Enter／Ctrl+Enter；store.setDraft／saveDraft）；舊票＝即時存（金額 600ms 去抖、時刻 400ms 去抖、其餘改了就送；
 * store.updateEntry，0-8）。輸入欄的鍵（ticket-entry scope）由本檔自理：Enter 存、Ctrl+Enter 存並再記、Esc 放棄／收起、
 * 分類欄 ↑↓ 選候選；小浮層的 ↑↓／Enter／Esc 不漏給頁面的鍵盤表。
 * 時刻框（.ns-clock）裡的 Enter 讓給 ClockInput：看得懂才叫 onEnter 存檔，打錯只還原、不存（丙-5 F1／風險 1）。
 * Esc（C2）：殼的 onEscape＝requestEscape（新票有內容先問；不直接關）；× 也走同一條。
 * 只讀 store、只叫 store 的動作（§2.5）；domain 的純函式直接用。
 *
 * 售票口④（D-票-66、68～70、74；桌機席；原型 prototypes/售票口④-src/questions.js 題一、二、四、五、六）：
 *   - 新票最上面一排常用票種小卡（.ns-tk-marks，可橫捲、右緣淡出；點了 store.applyTemplate 整張填好；右鍵＝templateMenu）
 *   - 「從願望清單帶入「X」· 存了就移到「已買」」：撕線下一行淡字（draft.wishId）
 *   - 備註換 RecallInput（備註記憶）：新票接草稿；舊票照舊「離開才存」（Esc 還原、Ctrl+Enter 存），選了以前的備註就存。
 *     分類還空著時選了 ⇒ 順便帶上次那筆的分類，分類欄右端「照上次 · 復原」（D-票-70）
 *   - 「路線」下面一列「荷札」：新票＝EntityTagField 受控（存檔才寫）；舊票＝實體模式 ticket:entry（立刻寫）；
 *     建議清單往下推開（suggestInline；浮層會蓋住下面的「定期」列）
 *   - 「定期」一列（D-票-66）：新票＝「不重複｜每日｜每週｜每月」常駐＋選了之後「每月 [5 日] · 結束日 [不設]」與說明行；
 *     舊票連著規則＝「每月 1 日 · 下一班 12/1　管理 ›」，沒連＝「不重複　設成定期…」（原本底部的淡字鈕搬進來；
 *     按了就地攤開同一組快設＋「更多設定…」（完整編輯器）、取消、設定）；精算不出這一列
 *   - 舊票底部「存成常用…」：大票底部浮起小卡（dialogs/SaveTemplate），取名、列出會帶入什麼
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { isTicketAmountMasked, useTicketStore } from "../../store/ticketStore";
import { useTagStore } from "../../store/tagStore";
import { useUiStore } from "../../store/uiStore";
import { useNodeStore } from "../../store/nodeStore";
import { groupRoutesByLine } from "../notes/useAttachOptions";
import { todayKey } from "../../lib/date";
import { CommitInput, FieldRow } from "../common/fields";
import { SidePanelFrame } from "../common/SidePanelFrame";
import { Segmented } from "../common/Segmented";
import { Select } from "../common/Select";
import { DateChip } from "../common/DateChip";
import { ClockInput, clockDraftsOkIn } from "../common/ClockInput";
import { DatePicker } from "../common/DatePicker";
import { RecallInput } from "../common/RecallInput";
import { EntityTagField } from "../common/EntityTagField";
import { PhotoAttachmentField } from "../common/attachments/PhotoAttachmentField";
import type { AttachmentDraft } from "../../domain/attachments";
import { PopMenu, type PopMenuItem } from "../common/PopMenu";
import { rowContextMenu } from "../common/contextMenu";
import {
  ACCOUNT_GROUPS,
  MAIN_CURRENCY,
  UNCAT_EXPENSE_ID,
  UNCAT_INCOME_ID,
  atOf,
  categoryArchivedUp,
  categoryForest,
  categoryLabel,
  convertMinor,
  currencySymbol,
  groupAccounts,
  isLiability,
  localTime,
  mainCurrencyOf,
  maskedMoneyText,
  matchCategories,
  moneyText,
  orderAccounts,
  parseAmount,
  planAdjust,
  serialOf,
  type AccountGroup,
  type AccountRow,
  type CategoryRow,
  type CurrencyRow,
  type EntryDraft,
  type EntryKind,
  type EntryPatch,
  type EntryRow,
  type Prefix,
  type TemplateRow,
} from "../../domain/ticket";
import {
  INSTALLMENT_PRESETS,
  MAX_INSTALLMENTS,
  MIN_INSTALLMENTS,
  installmentProgressOf,
  planInstallmentSlices,
} from "../../domain/ticketInstallment";
import { MAX_CARD_DAY, MIN_CARD_DAY } from "../../domain/ticketCardCycle";
import type { NodeRow } from "../../domain/node";
import { WEEKDAY_LABEL, WEEKDAY_ORDER } from "../../domain/repeat";
import {
  REPEAT_QUICK_FREQS,
  REPEAT_QUICK_TEXT,
  quickFirstRun,
  quickRepeat,
  repeatLabel,
  repeatLineText,
  type RepeatQuick,
  type RepeatQuickFreq,
} from "../../domain/ticketPlan";
import { dayStep, shortDay } from "../../domain/ticketView";
import { formatCalendarDayHeader } from "../../domain/ticketCalendarDay";
import { useCalFocus } from "./view/TicketCalendar";
import { keyOf } from "../../domain/tags";
import { TK_TAG_ENTRY, TK_TAG_TEMPLATE, cleanTagNames, tagNamesOf } from "../../domain/ticketTags";
import { Money } from "./parts/Money";
import { TicketSeal } from "./parts/TicketSeal";
import { TkIcon, TkRoundel, acctLabel, capsOf, groupLabel } from "./TicketLedger";
import { useLinkedRepeat } from "./plan/RepeatField";
import { SaveTemplatePop } from "./dialogs/SaveTemplate";
import { templateMenu } from "./dialogs/TemplateManager";
import { AccountContractsCard } from "./contracts/AccountContractsCard";
import { AccountBalanceStatement } from "./parts/AccountBalanceStatement";
import { templateWhat } from "./dialogs/templateText";
import { CatShortName, CatTreeRow, ancestorIds, useCatOpen, visibleNodes } from "./view/catTree";
import "./ticket-4.css";
import { msToWallHHMM, ticketClockBounds, ticketClockValue } from "./ticketClock";
import { commitCalcInput, hasCalcOperator } from "../../domain/ticketCalc";
import { CalcIcon, CalcPopover, CalcPreviewBadge } from "./CalcPopover";

/* ───────── 小工具 ───────── */

const PREFIX: Record<EntryKind, Prefix> = { income: "＋", expense: "", transfer: "⇄", adjust: "±" };
const KINDS: { k: "expense" | "income" | "transfer"; label: string }[] = [
  { k: "expense", label: "支出" },
  { k: "income", label: "收入" },
  { k: "transfer", label: "轉帳" },
];

const isUncat = (id: string | null): boolean => id === UNCAT_INCOME_ID || id === UNCAT_EXPENSE_ID;
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const toast = (message: string): void => useUiStore.getState().showToast({ message });

/** 輸入欄裡的金額字（不帶前綴；負數用 ASCII 減號，parseAmount 讀得懂；千分位保留） */
function amountInputText(minor: number, decimals: number): string {
  return (minor < 0 ? "-" : "") + moneyText(Math.abs(minor), decimals);
}

/** 解析失敗回 null（打字中途的不完整字串不吵人） */
function tryParse(text: string, cur: { code: string; decimals: number }, allowNegative: boolean, allowZero = false): number | null {
  try {
    return parseAmount(text, cur, { allowNegative, allowZero });
  } catch {
    return null;
  }
}

/** 主幣別列（is_main＝1；沒有就 TWD） */
function mainCurrency(curByCode: Record<string, CurrencyRow>): CurrencyRow | undefined {
  for (const k of Object.keys(curByCode)) if (curByCode[k].is_main === 1) return curByCode[k];
  return curByCode[MAIN_CURRENCY];
}

/** 點外面收起（帶 data-pop-toggle 的開關鈕除外——讓它自己切換） */
export function useOutside(ref: RefObject<HTMLElement | null>, onClose: () => void): void {
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target;
      if (!(t instanceof Node) || ref.current?.contains(t)) return;
      if (t instanceof Element && t.closest("[data-pop-toggle]")) return;
      onClose();
    };
    document.addEventListener("mousedown", onDown, true);
    return () => document.removeEventListener("mousedown", onDown, true);
  }, [ref, onClose]);
}

/**
 * 小浮層 .ns-tk-pop（帳戶／路線／幣別）：開啟時焦點落在選中的那一項（或搜尋欄、或第一項）；
 * ↑↓ 在選項間移動、Enter＝按鈕原生 click、Esc 收起；這幾個鍵都不漏給頁面鍵盤表。
 */
export function Pop({ label, onClose, children, className, search }: { label: string; onClose(): void; children: ReactNode; className?: string; search?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useOutside(ref, onClose);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const first = search ? el.querySelector<HTMLElement>("input") : (el.querySelector<HTMLElement>(".opt.on") ?? el.querySelector<HTMLElement>(".opt"));
    first?.focus({ preventScroll: true });
    el.scrollIntoView({ block: "nearest" });
  }, [search]);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const opts = Array.from(ref.current?.querySelectorAll<HTMLElement>(".opt:not([disabled])") ?? []);
    const i = opts.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!opts.length) return;
      const n = opts.length;
      const j = i < 0 ? (e.key === "ArrowDown" ? 0 : n - 1) : (i + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
      opts[j].focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "Enter" && i < 0 && opts.length && search) {
      e.preventDefault();
      opts[0].click(); // 搜尋欄 Enter＝挑第一個符合的
    } else if (e.key !== "Tab") {
      return;
    }
    e.stopPropagation();
  };
  return (
    <div ref={ref} className={`ns-tk-pop${className ? ` ${className}` : ""}`} role="listbox" aria-label={label} onKeyDown={onKeyDown}>
      {children}
    </div>
  );
}

/* ───────── 詳情板 ───────── */

export interface TicketPanelProps {
  /** 剛存好、要蓋章動畫的那一筆 id（TicketView 給） */
  freshId: string | null;
  /** 焦點還給帳簿（Esc 收起後） */
  onBackToList(): void;
}

export function TicketPanel({ freshId, onBackToList }: TicketPanelProps) {
  const panel = useTicketStore((s) => s.panel);
  const draft = useTicketStore((s) => s.draft);
  const entries = useTicketStore((s) => s.entries);
  const results = useTicketStore((s) => s.results);
  const accById = useTicketStore((s) => s.accById);

  if (panel.kind === "none") return null;
  let body: ReactNode = null;
  if (panel.kind === "new" && draft) body = <BigTicket key="new" row={null} fresh={false} onBackToList={onBackToList} />;
  else if (panel.kind === "entry") {
    // 第②階段：搜尋結果跨月（②契約 0-15），選中的那筆可能不在已載的月份裡 ⇒ 也從 results 找
    const row = entries.find((e) => e.id === panel.id) ?? results?.find((e) => e.id === panel.id);
    if (row) body = <BigTicket key={row.id} row={row} fresh={freshId === row.id} onBackToList={onBackToList} />;
  } else if (panel.kind === "account") {
    const acc = accById[panel.id];
    if (acc) body = <AcctCard key={acc.id} acc={acc} />;
  }
  if (!body) return null;
  return <TicketFrame onBackToList={onBackToList}>{body}</TicketFrame>;
}

/**
 * 側板殼（SidePanelFrame 票皮）。× 與 Esc 都走 requestEscape（新票有內容先問；舊票／帳戶版直接收）——
 * 不用 closePanel：它不問就丟草稿（舊的 × 也是 requestEscape）。收起了才把焦點還給帳簿。
 *
 * 焦點：殼一掛上就把焦點拉進面板（核心側板的規則）。但售票口是「選一行就開」：↑↓ 在帳簿上走、點一行，
 * 焦點本來就該留在帳簿（不然下一個 ↑↓ 落在面板裡、鍵盤表不接）。所以掛上那一刻焦點原本在帳簿（或頁根）上的，還回去；
 * 要進面板的路（N、Enter／雙擊開帳、書封帳戶 ›）各自會把焦點放進來（金額欄或面板本身）。
 * 父層的 effect 晚於子層：這裡跑的時候 SidePanelFrame 已經 focus 過面板。
 */
function TicketFrame({ onBackToList, children }: { onBackToList(): void; children: ReactNode }) {
  const escape = () => {
    useTicketStore.getState().requestEscape(onBackToList);
  };
  // 掛上之前（render 時）焦點在哪：只在第一次 render 記
  const before = useRef<Element | null | undefined>(undefined);
  if (before.current === undefined) before.current = typeof document !== "undefined" ? document.activeElement : null;
  useEffect(() => {
    const prev = before.current;
    if (useTicketStore.getState().panel.kind !== "entry") return; // 新票（金額欄自己拿焦點）、帳戶版（書封 › 開的）照殼的規則
    if (!(prev instanceof HTMLElement) || !prev.isConnected) return;
    const a = document.activeElement;
    if (!(a instanceof HTMLElement) || !a.classList.contains("ns-tk-panel")) return; // 子層已把焦點放進欄位：不搶
    if (prev.closest(".ns-tk-list") || prev.matches(".page.ns-tk")) prev.focus({ preventScroll: true });
  }, []);
  return (
    <SidePanelFrame skin="ticket" className="ns-tk-panel" ariaLabel="詳情板" closeLabel="收起詳情板" onClose={escape} onEscape={escape}>
      {children}
    </SidePanelFrame>
  );
}

/* ───────── 大票 ───────── */

type PopKind = "acct" | "toacct" | "cur" | "route" | null;

interface Vm {
  kind: EntryKind;
  currency: string;
  accountId: string | null;
  toAccountId: string | null;
  categoryId: string | null;
  dayKey: string;
  time: string;
  item: string;
  note: string;
  routeId: string | null;
}

const WEEK_CHARS = ["日", "一", "二", "三", "四", "五", "六"] as const;

function entryMetaDateText(dayKey: string, isoAt: string): string {
  const [y, m, d] = dayKey.split("-").map(Number);
  const wk = Number.isFinite(y) && Number.isFinite(m) && Number.isFinite(d) ? WEEK_CHARS[new Date(y, m - 1, d).getDay()] : "";
  const hhmm = localTime(isoAt);
  return `${dayKey.replace(/-/g, "/")}${wk ? `（${wk}）` : ""}${hhmm ? ` ${hhmm}` : ""}`;
}

function sameTags(a: readonly string[], b: readonly string[]): boolean {
  const ka = a.map((n) => keyOf(n) ?? n).sort();
  const kb = b.map((n) => keyOf(n) ?? n).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i]);
}

function editDraftFromRow(
  row: EntryRow,
  curByCode: Record<string, CurrencyRow>,
  accById: Record<string, AccountRow>,
): EntryDraft {
  const dec = curByCode[row.currency]?.decimals ?? 2;
  const feeCurCode = accById[row.account_id]?.currency ?? row.currency;
  const feeDec = curByCode[feeCurCode]?.decimals ?? 2;
  const fromAcc = accById[row.account_id];
  const toAcc = row.to_account_id ? accById[row.to_account_id] : undefined;
  const cross = row.kind === "transfer" && !!fromAcc && !!toAcc && fromAcc.currency !== toAcc.currency;
  const toDec = toAcc ? (curByCode[toAcc.currency]?.decimals ?? 2) : 2;
  return {
    kind: row.kind === "adjust" ? "expense" : row.kind,
    amountText: amountInputText(row.amount_minor, dec),
    currency: row.currency,
    accountId: row.account_id,
    toAccountId: row.to_account_id,
    categoryId: row.category_id,
    dayKey: row.occurred_on,
    time: localTime(row.occurred_at),
    item: row.item ?? "",
    note: row.note,
    feeText: row.fee_minor && row.fee_minor > 0 ? amountInputText(row.fee_minor, feeDec) : "",
    installmentPeriods: null,
    routeId: row.route_id,
    mainOverrideText: null,
    toAmountText: cross && row.to_amount_minor !== null ? moneyText(row.to_amount_minor, toDec) : null,
  };
}

function applyEditDraftPatch(
  prev: EntryDraft,
  patch: Partial<EntryDraft>,
  accounts: readonly AccountRow[],
  accById: Record<string, AccountRow>,
  catById: Record<string, CategoryRow>,
): EntryDraft {
  const d: EntryDraft = { ...prev, ...patch };
  const acc = d.accountId ? accById[d.accountId] : undefined;
  if (d.kind === "transfer") {
    d.categoryId = null;
    if (acc) d.currency = acc.currency;
    if (!d.toAccountId && patch.toAccountId === undefined) {
      const other = accounts.find((a) => a.deleted_at === null && a.archived_at === null && a.id !== d.accountId);
      if (other) d.toAccountId = other.id;
    }
    if (patch.toAccountId !== undefined && patch.toAccountId !== prev.toAccountId && patch.toAmountText === undefined) {
      d.toAmountText = null;
    }
  } else {
    d.toAccountId = null;
    d.toAmountText = null;
    if (patch.accountId !== undefined && patch.currency === undefined && acc) d.currency = acc.currency;
    const cat = d.categoryId ? catById[d.categoryId] : undefined;
    if (cat && cat.kind !== d.kind) d.categoryId = null;
  }
  if (patch.currency !== undefined && patch.currency !== prev.currency && patch.mainOverrideText === undefined) {
    d.mainOverrideText = null;
  }
  return d;
}

function buildEditPatch(
  row: EntryRow,
  d: EntryDraft,
  adjust: boolean,
  ctx: { accById: Record<string, AccountRow>; curByCode: Record<string, CurrencyRow> },
  dayStartHour: number,
): EntryPatch {
  const p: EntryPatch = {};
  const kind: EntryKind = adjust ? row.kind : d.kind;
  const acc = d.accountId ? ctx.accById[d.accountId] : undefined;
  if (!acc) throw new RangeError("選一個帳戶");
  const currency = kind === "transfer" || adjust ? acc.currency : d.currency;
  const cur = ctx.curByCode[currency];
  if (!cur) throw new RangeError(`沒有這個幣別：${currency}`);
  const allowNeg = adjust || kind === "expense";
  const amtSource = hasCalcOperator(d.amountText)
    ? commitCalcInput(d.amountText, { allowNegative: allowNeg, decimals: cur.decimals })
    : d.amountText;
  const amount = parseAmount(amtSource, cur, { allowNegative: allowNeg });
  if (!adjust && kind !== row.kind) p.kind = kind as EntryPatch["kind"];
  if (amount !== row.amount_minor) p.amountMinor = amount;
  if (currency !== row.currency) p.currency = currency;
  if (d.accountId !== row.account_id) p.accountId = d.accountId!;
  if (kind === "transfer") {
    if (!d.toAccountId) throw new RangeError("選轉入的帳戶");
    if (d.toAccountId !== row.to_account_id) p.toAccountId = d.toAccountId;
  }
  if (!adjust && kind !== "transfer") {
    const uncat = kind === "income" ? UNCAT_INCOME_ID : UNCAT_EXPENSE_ID;
    const nextCat = d.categoryId ?? uncat;
    const prevCat = row.category_id ?? uncat;
    if (nextCat !== prevCat) p.categoryId = nextCat;
  }
  const nextItem = d.item.trim();
  if (nextItem !== (row.item ?? "")) p.item = nextItem;
  const nextNote = d.note.trim();
  if (nextNote !== row.note) p.note = nextNote;
  if (!adjust) {
    let nextFee: number | null = null;
    const feeRaw = d.feeText.trim();
    if (feeRaw !== "") {
      const feeCur = ctx.curByCode[acc.currency];
      if (!feeCur) throw new RangeError(`沒有這個幣別：${acc.currency}`);
      const feeResolved = hasCalcOperator(feeRaw)
        ? commitCalcInput(feeRaw, { allowNegative: false, decimals: feeCur.decimals })
        : feeRaw;
      const parsedFee = parseAmount(feeResolved, feeCur, { allowNegative: true, allowZero: true });
      if (parsedFee < 0) throw new RangeError("手續費不能是負數");
      nextFee = parsedFee === 0 ? null : parsedFee;
    }
    if (nextFee !== (row.fee_minor ?? null)) p.feeMinor = nextFee;
  }
  if (!adjust && d.routeId !== row.route_id) p.routeId = d.routeId;
  if (d.dayKey !== row.occurred_on || d.time !== localTime(row.occurred_at)) {
    p.occurredOn = d.dayKey;
    p.occurredAt = atOf(d.dayKey, d.time, dayStartHour);
  }
  const main = mainCurrency(ctx.curByCode);
  if (d.mainOverrideText !== null && d.mainOverrideText.trim() !== "" && main) {
    const ovResolved = hasCalcOperator(d.mainOverrideText)
      ? commitCalcInput(d.mainOverrideText, { allowNegative: allowNeg, decimals: main.decimals })
      : d.mainOverrideText;
    const ovMinor = parseAmount(ovResolved, main, { allowNegative: allowNeg });
    if (ovMinor !== row.main_minor || p.amountMinor !== undefined || p.currency !== undefined) {
      p.override = { ...p.override, mainMinor: ovMinor };
    }
  }
  if (kind === "transfer" && d.toAccountId) {
    const toAcc = ctx.accById[d.toAccountId];
    const cross = !!toAcc && toAcc.currency !== acc.currency;
    if (cross) {
      const toCur = ctx.curByCode[toAcc.currency];
      if (toCur) {
        const rawTo = (d.toAmountText ?? "").trim();
        if (rawTo !== "") {
          const toResolved = hasCalcOperator(rawTo)
            ? commitCalcInput(rawTo, { allowNegative: false, decimals: toCur.decimals })
            : rawTo;
          const parsedTo = parseAmount(toResolved, toCur, { allowNegative: false });
          if (parsedTo !== row.to_amount_minor || p.amountMinor !== undefined || p.accountId !== undefined || p.toAccountId !== undefined) {
            p.override = { ...p.override, toAmountMinor: parsedTo };
          }
        } else if (row.to_amount_minor !== null) {
          const autoTo = convertMinor(amount, cur, toCur);
          if (autoTo !== row.to_amount_minor) {
            p.override = { ...p.override, toAmountMinor: autoTo };
          }
        }
      }
    }
  }
  return p;
}

function emptyEditDraft(today: string): EntryDraft {
  return {
    kind: "expense",
    amountText: "",
    currency: MAIN_CURRENCY,
    accountId: null,
    toAccountId: null,
    categoryId: null,
    dayKey: today,
    time: "",
    item: "",
    note: "",
    feeText: "",
    installmentPeriods: null,
    routeId: null,
    mainOverrideText: null,
    toAmountText: null,
  };
}

function BigTicket({ row, fresh, onBackToList }: { row: EntryRow | null; fresh: boolean; onBackToList(): void }) {
  const isNew = row === null;
  const isAdjust = row?.kind === "adjust";
  const draft = useTicketStore((s) => s.draft);
  const accounts = useTicketStore((s) => s.accounts);
  const accById = useTicketStore((s) => s.accById);
  const currencies = useTicketStore((s) => s.currencies);
  const curByCode = useTicketStore((s) => s.curByCode);
  const balances = useTicketStore((s) => s.balances);
  const masked = useTicketStore(isTicketAmountMasked);
  const entries = useTicketStore((s) => s.entries);
  const entriesVersion = useTicketStore((s) => s.entriesVersion);
  const templatesCount = useTicketStore((s) => s.templates.length);
  const tagIndex = useTagStore((s) => s.index);
  const dayStartHour = useUiStore((s) => s.dayStartHour);
  const view = useTicketStore((s) => s.view);
  const calOpenDay = useCalFocus((s) => s.openDay);
  const calBackHeader = view === "calendar" && calOpenDay !== null ? formatCalendarDayHeader(calOpenDay) : null;
  const routes = useNodeStore((s) => s.routes);
  // 路線選單只列還在跑的（車庫與回顧 D-主-206 #13：舊帳掛已到站路線照樣顯示名字，只是不能新掛）
  const liveRoutes = useNodeStore((s) => s.liveRoutes);
  const linkedRepeat = useLinkedRepeat(row);
  const [pop, setPop] = useState<PopKind>(null);
  const amtRef = useRef<HTMLInputElement>(null);
  const feeRef = useRef<HTMLInputElement>(null);
  const store = useTicketStore.getState;
  const today = todayKey(dayStartHour);
  /* 售票口④：品項記憶帶上次分類（「照上次 · 復原」）、「存成常用…」小浮層；v1.38 分期刪除三段選單；v1.39 新票暫存票根相片 */
  const [autoCat, setAutoCat] = useState<{ id: string; prev: string | null } | null>(null);
  const [photoDrafts, setPhotoDrafts] = useState<AttachmentDraft[]>([]);
  const [savePop, setSavePop] = useState(false);
  const [delMenuAt, setDelMenuAt] = useState<HTMLElement | null>(null);
  const [repeatQuick, setRepeatQuick] = useState<RepeatQuick | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [resetNonce, setResetNonce] = useState(0);
  const saveBtnRef = useRef<HTMLButtonElement>(null);

  /* D-1.47-2：既有帳目一律載入本地 editDraft 與 editTags，按「儲存修改」才寫入資料庫，未確認直接關閉原帳完好無損 */
  const [editDraft, setEditDraft] = useState<EntryDraft>(() =>
    row ? editDraftFromRow(row, curByCode, accById) : emptyEditDraft(today),
  );
  const fieldsTouchedRef = useRef(false);
  const tagsTouchedRef = useRef(false);
  const [origTags, setOrigTags] = useState<string[] | null>(() =>
    row && tagIndex ? tagNamesOf(tagIndex, TK_TAG_ENTRY, row.id) : null,
  );
  const [editTags, setEditTags] = useState<string[] | null>(origTags);

  // 荷札欄的建議清單要 index（沒載就載一次；寫入後 tagStore 自己重載）
  useEffect(() => {
    const st = useTagStore.getState();
    if (!st.index && !st.loading) void st.loadIndex();
  }, []);

  // 外部更新（例如按下 6 秒 Toast「復原」、全域 Ctrl+Z 或雲端同步）且本地未處於編輯草稿時，同步刷新欄位與荷札
  useEffect(() => {
    if (!row || fieldsTouchedRef.current) return;
    setEditDraft(editDraftFromRow(row, curByCode, accById));
  }, [row, entriesVersion, curByCode, accById]);

  useEffect(() => {
    if (!row || !tagIndex) return;
    const live = tagNamesOf(tagIndex, TK_TAG_ENTRY, row.id);
    if (origTags === null) {
      setOrigTags(live);
      if (!tagsTouchedRef.current) setEditTags(live);
      return;
    }
    if (!tagsTouchedRef.current && !sameTags(live, origTags)) {
      setOrigTags(live);
      setEditTags(live);
    }
  }, [row, tagIndex, entriesVersion, origTags]);

  const patchEdit = (p: Partial<EntryDraft>) => {
    if (!row) return;
    fieldsTouchedRef.current = true;
    setEditDraft((prev) =>
      applyEditDraftPatch(prev, p, useTicketStore.getState().accounts, useTicketStore.getState().accById, useTicketStore.getState().catById),
    );
  };

  const main = mainCurrency(curByCode);
  const mainCode = main?.code ?? mainCurrencyOf(currencies);
  const mainSym = currencySymbol(mainCode);
  const vm: Vm = row
    ? {
        kind: isAdjust ? "adjust" : editDraft.kind,
        currency: isAdjust || editDraft.kind === "transfer" ? (editDraft.accountId ? (accById[editDraft.accountId]?.currency ?? row.currency) : row.currency) : editDraft.currency,
        accountId: editDraft.accountId,
        toAccountId: editDraft.toAccountId,
        categoryId: editDraft.categoryId,
        dayKey: editDraft.dayKey,
        time: editDraft.time,
        item: editDraft.item,
        note: editDraft.note,
        routeId: editDraft.routeId,
      }
    : {
        kind: draft?.kind ?? "expense",
        currency: draft?.currency ?? mainCode,
        accountId: draft?.accountId ?? null,
        toAccountId: draft?.toAccountId ?? null,
        categoryId: draft?.categoryId ?? null,
        dayKey: draft?.dayKey ?? today,
        time: draft?.time ?? "",
        item: draft?.item ?? "",
        note: draft?.note ?? "",
        routeId: draft?.routeId ?? null,
      };
  const cur = curByCode[vm.currency];
  const decimals = cur?.decimals ?? 2;
  const mainDec = main?.decimals ?? 2;
  const foreign = vm.currency !== mainCode;
  const acc = vm.accountId ? accById[vm.accountId] : undefined;
  const toAcc = vm.toAccountId ? accById[vm.toAccountId] : undefined;
  const route = vm.routeId ? routes.find((r) => r.id === vm.routeId) : undefined;
  const allowNeg = vm.kind === "expense" || vm.kind === "adjust";
  const feeCurCode = acc?.currency ?? vm.currency;
  const feeCur = curByCode[feeCurCode];
  const feeDec = feeCur?.decimals ?? 2;
  const feeSym = currencySymbol(feeCurCode);

  /* ── 金額（新舊皆改本地草稿，不自動寫庫） ── */
  const [calcOpen, setCalcOpen] = useState(false);
  const amountText = isNew ? (draft?.amountText ?? "") : editDraft.amountText;
  const amountMinor = cur ? tryParse(amountText, cur, allowNeg) : null;

  const onAmount = (text: string) => {
    if (isNew) store().setDraft({ amountText: text });
    else patchEdit({ amountText: text });
  };
  const onAmountBlur = () => {
    if (hasCalcOperator(amountText)) {
      const next = commitCalcInput(amountText, { allowNegative: allowNeg, decimals });
      if (next !== amountText) onAmount(next);
    }
  };

  // 新票：開啟時焦點在金額。殼（SidePanelFrame）第一次掛上會在這之後把焦點拉到面板本身 ⇒ 下一拍再放一次
  useEffect(() => {
    if (!isNew) return;
    amtRef.current?.focus();
    const t = setTimeout(() => {
      const a = document.activeElement;
      if (a === null || a === document.body || (a instanceof HTMLElement && a.classList.contains("ns-tk-panel"))) amtRef.current?.focus();
    });
    return () => clearTimeout(t);
  }, [isNew]);

  /* ── 手續費（v1.38 3B；獨立選填，幣別隨帳戶）── */
  const feeText = isNew ? (draft?.feeText ?? "") : editDraft.feeText;
  const feeTrim = feeText.trim();
  let feeMinor: number | null = null;
  let feeErr: string | null = null;
  if (feeTrim !== "" && feeCur) {
    try {
      const parsed = parseAmount(feeTrim, feeCur, { allowNegative: true, allowZero: true });
      if (parsed < 0) feeErr = "手續費不能是負數";
      else if (parsed > 0) feeMinor = parsed;
    } catch (e) {
      if (!hasCalcOperator(feeTrim)) feeErr = errMsg(e);
    }
  }
  const onFee = (text: string) => {
    if (isNew) store().setDraft({ feeText: text });
    else patchEdit({ feeText: text });
  };
  const clearFee = () => {
    onFee("");
  };
  const onFeeBlur = () => {
    if (hasCalcOperator(feeText)) {
      const next = commitCalcInput(feeText, { allowNegative: false, decimals: feeDec });
      if (next !== feeText) onFee(next);
    }
  };
  const sameFeeCur = vm.currency === feeCurCode;
  const feeHintText = (() => {
    if (feeMinor === null) return null;
    if (vm.kind === "income") {
      if (sameFeeCur && amountMinor !== null) {
        return `實收 ${masked ? maskedMoneyText(feeCurCode) : `${feeSym} ${moneyText(amountMinor - feeMinor, feeDec)}`}`;
      }
      return `另扣手續費 ${masked ? maskedMoneyText(feeCurCode) : `${feeSym} ${moneyText(feeMinor, feeDec)}`}`;
    }
    if (sameFeeCur && amountMinor !== null) {
      return `實扣 ${masked ? maskedMoneyText(feeCurCode) : `${feeSym} ${moneyText(amountMinor + feeMinor, feeDec)}`}`;
    }
    return `另計手續費 ${masked ? maskedMoneyText(feeCurCode) : `${feeSym} ${moneyText(feeMinor, feeDec)}`}`;
  })();

  /* ── 折算（外幣）── */
  const [convEdit, setConvEdit] = useState(false);
  const activeMainOverride = isNew ? (draft?.mainOverrideText ?? null) : editDraft.mainOverrideText;
  let convMinor: number | null = null;
  if (foreign && cur && main) {
    if (activeMainOverride) convMinor = tryParse(activeMainOverride, main, allowNeg);
    else if (row && amountMinor === row.amount_minor && vm.currency === row.currency) convMinor = row.main_minor;
    else if (amountMinor !== null) convMinor = convertMinor(amountMinor, cur, main);
  }
  const commitConv = (text: string) => {
    setConvEdit(false);
    if (!main) return;
    const resolved = hasCalcOperator(text) ? commitCalcInput(text, { allowNegative: allowNeg, decimals: main.decimals }) : text;
    const nextVal = resolved.trim() === "" ? null : resolved;
    if (isNew) {
      store().setDraft({ mainOverrideText: nextVal });
      return;
    }
    if (nextVal !== null && tryParse(nextVal, main, allowNeg) === null) {
      toast("折算金額格式不正確");
      return;
    }
    patchEdit({ mainOverrideText: nextVal });
  };

  /* ── 轉入金額（不同幣別轉帳）── */
  const toCur = toAcc ? curByCode[toAcc.currency] : undefined;
  const crossCur = vm.kind === "transfer" && !!acc && !!toAcc && acc.currency !== toAcc.currency;
  let toAutoMinor: number | null = null;
  if (crossCur && cur && toCur && amountMinor !== null) toAutoMinor = convertMinor(amountMinor, cur, toCur);

  /* ── 類型 ── */
  const setKind = (k: "expense" | "income" | "transfer") => {
    if (k === vm.kind) return;
    if (isNew) {
      const seed: Partial<EntryDraft> = { kind: k };
      if (k === "transfer" && !vm.toAccountId) {
        const other = accounts.find((a) => a.deleted_at === null && a.archived_at === null && a.id !== vm.accountId);
        if (other) seed.toAccountId = other.id;
      }
      store().setDraft(seed);
      return;
    }
    patchEdit({ kind: k });
  };

  /* ── 時刻（丙-5 F1：共用 ClockInput compact；新舊皆寫入本地草稿，不自動寫庫） ── */
  const { lo: clockLo, hi: clockHi } = ticketClockBounds(vm.dayKey, dayStartHour);
  const clockMs = ticketClockValue(vm.dayKey, vm.time, dayStartHour) ?? (row ? Date.parse(row.occurred_at) : clockLo);
  const onClock = (ms: number) => {
    const nextHHMM = msToWallHHMM(ms);
    if (isNew) {
      store().setDraft({ time: nextHHMM });
      return;
    }
    patchEdit({ time: nextHHMM });
  };

  /* ── 既有帳目是否已修改（isDirty） ── */
  const isDirty = useMemo(() => {
    if (!row) return false;
    if (editTags !== null && origTags !== null && !sameTags(editTags, origTags)) return true;
    if (!isAdjust && editDraft.kind !== row.kind) return true;
    if (vm.currency !== row.currency) return true;
    if (editDraft.accountId !== row.account_id) return true;
    if (vm.kind === "transfer" && editDraft.toAccountId !== row.to_account_id) return true;
    if (!isAdjust && vm.kind !== "transfer") {
      const uncat = vm.kind === "income" ? UNCAT_INCOME_ID : UNCAT_EXPENSE_ID;
      if ((editDraft.categoryId ?? uncat) !== (row.category_id ?? uncat)) return true;
    }
    if (amountMinor === null || amountMinor !== row.amount_minor || hasCalcOperator(editDraft.amountText)) return true;
    if (!isAdjust) {
      const origFee = row.fee_minor && row.fee_minor > 0 ? row.fee_minor : null;
      if (feeTrim === "") {
        if (origFee !== null) return true;
      } else if (feeErr !== null || hasCalcOperator(feeTrim) || feeMinor !== origFee) {
        return true;
      }
    }
    if (editDraft.mainOverrideText !== null && editDraft.mainOverrideText.trim() !== "") {
      const ov = main ? tryParse(editDraft.mainOverrideText, main, allowNeg) : null;
      if (ov === null || ov !== row.main_minor) return true;
    }
    if (crossCur && toCur) {
      const rawTo = (editDraft.toAmountText ?? "").trim();
      if (rawTo === "") {
        if (row.to_amount_minor !== null && toAutoMinor !== null && toAutoMinor !== row.to_amount_minor) return true;
      } else {
        const parsedTo = tryParse(rawTo, toCur, false);
        if (parsedTo === null || hasCalcOperator(rawTo) || parsedTo !== row.to_amount_minor) return true;
      }
    }
    if (editDraft.item !== (row.item ?? "")) return true;
    if (editDraft.note !== row.note) return true;
    if (editDraft.dayKey !== row.occurred_on || editDraft.time !== localTime(row.occurred_at)) return true;
    if (!isAdjust && editDraft.routeId !== row.route_id) return true;
    return false;
  }, [
    row,
    isAdjust,
    editDraft,
    editTags,
    origTags,
    vm.currency,
    vm.kind,
    amountMinor,
    feeTrim,
    feeErr,
    feeMinor,
    main,
    allowNeg,
    crossCur,
    toCur,
    toAutoMinor,
  ]);

  // 進入修改草稿態時，自動收合次要浮層與定期快設（確保全板同時最多只有一顆實心墨主鈕 .btn-seal）
  useEffect(() => {
    if (!isDirty) return;
    setSavePop(false);
    setDelMenuAt(null);
    setRepeatQuick(null);
  }, [isDirty]);

  const resetEdit = () => {
    if (!row) return;
    fieldsTouchedRef.current = false;
    tagsTouchedRef.current = false;
    setEditDraft(editDraftFromRow(row, curByCode, accById));
    const liveTags = tagIndex ? tagNamesOf(tagIndex, TK_TAG_ENTRY, row.id) : origTags;
    setOrigTags(liveTags);
    setEditTags(liveTags);
    setAutoCat(null);
    setConvEdit(false);
    setCalcOpen(false);
    setPop(null);
    setResetNonce((n) => n + 1);
  };

  const saveEdit = async () => {
    if (!row || savingEdit) return;
    if (!clockDraftsOkIn(ticketRef.current)) return;
    let patch: EntryPatch;
    let nextTags: string[] | undefined;
    try {
      patch = buildEditPatch(row, editDraft, !!isAdjust, { accById, curByCode }, dayStartHour);
      if (editTags !== null && origTags !== null && !sameTags(editTags, origTags)) {
        const cleaned = cleanTagNames(editTags);
        if (!cleaned.ok) throw new RangeError(`#${cleaned.name.replace(/^#/, "")}：${cleaned.reason}`);
        nextTags = cleaned.names;
      }
    } catch (e) {
      toast(errMsg(e));
      return;
    }
    if (Object.keys(patch).length === 0 && nextTags === undefined) {
      resetEdit();
      return;
    }
    setSavingEdit(true);
    try {
      const receipt = await store().updateEntry(row.id, patch, {
        tags: nextTags,
        showUndoToast: true,
      });
      if (!receipt) return;
      fieldsTouchedRef.current = false;
      tagsTouchedRef.current = false;
      const updated = receipt.after ?? row;
      setEditDraft(editDraftFromRow(updated, useTicketStore.getState().curByCode, useTicketStore.getState().accById));
      if (nextTags !== undefined) {
        setOrigTags(nextTags);
        setEditTags(nextTags);
      }
      setAutoCat(null);
      setConvEdit(false);
      setResetNonce((n) => n + 1);
    } finally {
      setSavingEdit(false);
    }
  };

  /* ── 存檔（新票）──
     入帳鈕、存並再記、別的欄的 Enter／Ctrl+Enter 都走這裡：時刻框剛打錯、還沒回去看過 ⇒ 不存、焦點回框。 */
  const save = async (again: boolean) => {
    if (!clockDraftsOkIn(ticketRef.current)) return;
    const ok = await store().saveDraft({ again, attachments: photoDrafts });
    if (ok) {
      setAutoCat(null);
      setPhotoDrafts([]);
    }
    if (ok && again) amtRef.current?.focus();
  };
  const onTicketKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const t = e.target as HTMLElement;
    const editable = t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
    if (isNew && e.key === "Enter" && !e.shiftKey && !e.altKey) {
      if (t.tagName === "TEXTAREA" && !(e.ctrlKey || e.metaKey)) return;
      if (!editable && !(e.ctrlKey || e.metaKey)) return;
      if (t.closest(".ns-tk-pop, .ns-datepick, .ns-clock")) return;
      if (t.closest(".ns-notes-tagfield") && e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      void save(e.ctrlKey || e.metaKey);
      return;
    }
    if (!isNew && e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
      if (t.closest(".ns-tk-pop, .ns-datepick, .ns-clock")) return;
      if (isDirty) {
        e.preventDefault();
        e.stopPropagation();
        void saveEdit();
      }
      return;
    }
    if (e.key === "Escape" && editable && !e.defaultPrevented) {
      e.preventDefault();
      e.stopPropagation();
      // D-1.47-2：舊票按 Esc 直接收起詳情板、絕不 blur 自動覆寫資料庫（未儲存的草稿安全丟棄，原帳完好無損）
      store().requestEscape(onBackToList);
    }
  };

  /* ── 品項記憶（D-票-70 / v1.38 3A）：選了以前的品項，分類還空著 ⇒ 帶上次那筆的分類（金額不帶）；「復原」退回原本的（未分類） ── */
  const carryCat = (text: string): string | null => {
    if (vm.kind !== "expense" && vm.kind !== "income") return null;
    if (vm.categoryId && !isUncat(vm.categoryId)) return null;
    return store().lastCategoryForNote(vm.kind, text);
  };
  const pickItem = (text: string) => {
    const c = carryCat(text);
    const p = c ? { item: text, categoryId: c } : { item: text };
    if (isNew) store().setDraft(p);
    else patchEdit(p);
    if (c) setAutoCat({ id: c, prev: vm.categoryId });
  };
  const undoAutoCat = () => {
    if (!autoCat) return;
    if (isNew) store().setDraft({ categoryId: autoCat.prev });
    else patchEdit({ categoryId: autoCat.prev });
    setAutoCat(null);
  };
  const autoTag =
    autoCat && autoCat.id === vm.categoryId ? (
      <span className="ns-tk-autotag">
        <i>照上次</i>
        <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={undoAutoCat}>
          復原
        </button>
      </span>
    ) : null;

  /* 撕線左端的孔：打在 .panel-sheet 上（mask，見 ticket.css T2 區），位置＝撕線在紙上的 y；內容捲動或票頭高度變化時跟著撕線走 */
  const ticketRef = useRef<HTMLElement>(null);
  const enterAgain = useRef(false);
  useLayoutEffect(() => {
    const tear = ticketRef.current?.querySelector<HTMLElement>(".ns-tk-bt-tear");
    const sheet = ticketRef.current?.closest<HTMLElement>(".panel-sheet");
    const scroller = ticketRef.current?.closest<HTMLElement>(".panel-scroll");
    if (!tear || !sheet) return;
    const place = () => sheet.style.setProperty("--tk-tear-y", `${Math.round(tear.getBoundingClientRect().top - sheet.getBoundingClientRect().top)}px`);
    place();
    scroller?.addEventListener("scroll", place, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" && ticketRef.current ? new ResizeObserver(place) : null;
    if (ro && ticketRef.current) ro.observe(ticketRef.current);
    return () => {
      scroller?.removeEventListener("scroll", place);
      ro?.disconnect();
      sheet.style.removeProperty("--tk-tear-y");
    };
  }, [isNew, templatesCount]);

  const serial = row ? serialOf(row, entries.filter((x) => x.occurred_on === row.occurred_on)) : "NEW";
  const stampSummary =
    row === null
      ? "NEW"
      : vm.kind === "income"
        ? "領収"
        : vm.kind === "transfer"
          ? "振替"
          : vm.kind === "adjust"
            ? "精算"
            : "入帳済";
  const balText = (a: AccountRow) =>
    masked ? maskedMoneyText(a.currency) : moneyText(balances[a.id] ?? 0, curByCode[a.currency]?.decimals ?? 2);

  return (
    <article
      ref={ticketRef}
      className={`ns-tk-bigticket${isNew ? " is-new" : " is-entry"}${!isNew && isDirty ? " is-dirty" : ""}`}
      data-kind={vm.kind}
      aria-label={isNew ? "新記一筆" : "帳目詳情"}
      onKeyDownCapture={(e) => {
        enterAgain.current = e.key === "Enter" && (e.ctrlKey || e.metaKey); // 時刻框的 Enter 由 ClockInput 叫 onEnter，那裡讀不到修飾鍵
      }}
      onKeyDown={onTicketKeyDown}
    >
      {calBackHeader !== null && (
        <div className="ns-tk-cdp-backbar">
          <button
            type="button"
            className="ns-tk-cdp-backbtn"
            onClick={() => {
              store().requestEscape(onBackToList);
            }}
          >
            <span className="ns-tk-cdp-backarr" aria-hidden>
              ‹
            </span>
            <span>{calBackHeader.backLabel}</span>
          </button>
        </div>
      )}
      {isNew ? (
        <header className="ns-tk-bt-head is-new">
          <p className="techo-overline">
            <span className="zh">新票</span>
            <span className="sep" aria-hidden>
              —
            </span>
            <span className="latin">New Entry</span>
          </p>
          <div className="ns-tk-bt-titleline">
            <h2 className="ns-tk-bt-title">新記一筆</h2>
          </div>
        </header>
      ) : (
        row && (
          <header className="ns-tk-bt-head is-entry">
            <p className="techo-overline">
              <span className="zh">既有帳目</span>
              <span className="sep" aria-hidden>
                —
              </span>
              <span className="latin">Recorded Ticket</span>
            </p>
            <div className="ns-tk-bt-titleline">
              <h2 className="ns-tk-bt-title">帳目詳情</h2>
              {isDirty && (
                <span className="ns-tk-bt-dirty" role="status">
                  未儲存修改
                </span>
              )}
            </div>
            <p className="ns-tk-bt-meta">
              <span>原記 {entryMetaDateText(row.occurred_on, row.occurred_at)}</span>
              <span className="dot" aria-hidden>
                ·
              </span>
              <span className="ns-tk-serial">{serial}</span>
            </p>
          </header>
        )
      )}
      {isNew && <TemplateMarks activeId={draft?.fromTemplateId ?? null} />}
      <div className="ns-tk-bt-stub">
        {vm.kind === "adjust" ? (
          <span className="ns-tk-kind is-locked" title="精算不能改類型">
            精算
          </span>
        ) : (
          <Segmented<"expense" | "income" | "transfer">
            className="ns-tk-kindseg"
            aria-label="類型"
            options={KINDS.map((o) => ({ value: o.k, label: o.label }))}
            value={vm.kind}
            onChange={setKind}
          />
        )}
        <span className={`ns-tk-serial${!isNew ? " is-stamp-note" : ""}`}>{isNew ? serial : `${serial} · ${stampSummary}`}</span>
      </div>
      <div className="ns-tk-bt-tear" aria-hidden />
      {isNew && draft?.wishId && <FromWish id={draft.wishId} />}

      <div className="ns-tk-bt-face">
        <div className="ns-tk-bt-amt">
          <span className="sg" aria-hidden>
            {PREFIX[vm.kind]}
          </span>
          <input
            ref={amtRef}
            className="ns-tk-amtin"
            inputMode="text"
            autoComplete="off"
            aria-label="金額"
            placeholder="0"
            value={amountText}
            onChange={(e) => onAmount(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "=") {
                e.preventDefault();
                e.stopPropagation();
                onAmount(commitCalcInput(amountText, { allowNegative: allowNeg, decimals }));
              }
            }}
            onBlur={onAmountBlur}
          />
          <button
            type="button"
            className={`ns-tk-calcbtn${calcOpen ? " is-on" : ""}`}
            aria-label="小算盤"
            aria-expanded={calcOpen}
            title="小算盤（支援 + - × ÷ 算式）"
            data-calc-toggle
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setCalcOpen((o) => !o)}
          >
            <CalcIcon size={14} />
          </button>
          <div className="ns-tk-curwrap">
            <button
              type="button"
              className="ns-tk-curchip"
              aria-label={`幣別 ${vm.currency}`}
              aria-haspopup="listbox"
              aria-expanded={pop === "cur"}
              disabled={vm.kind === "transfer" || vm.kind === "adjust"}
              title={vm.kind === "transfer" ? "轉帳幣別會跟著轉出帳戶" : "換幣別"}
              data-pop-toggle
              onClick={() => setPop(pop === "cur" ? null : "cur")}
            >
              {vm.currency}
            </button>
            {pop === "cur" && (
              <Pop label="幣別" onClose={() => setPop(null)} className="is-cur">
                {currencies.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    role="option"
                    aria-selected={c.code === vm.currency}
                    className={`opt${c.code === vm.currency ? " on" : ""}`}
                    onClick={() => {
                      setPop(null);
                      if (isNew) store().setDraft({ currency: c.code });
                      else patchEdit({ currency: c.code });
                    }}
                  >
                    <span className="code">{c.code}</span>
                    {c.name}
                    <span className="r">{c.is_main === 1 ? "主要幣別" : `1 ＝ ${c.rate_to_main}`}</span>
                  </button>
                ))}
              </Pop>
            )}
          </div>
          {calcOpen && (
            <CalcPopover
              value={amountText}
              decimals={decimals}
              allowNegative={allowNeg}
              onChange={onAmount}
              onClose={() => setCalcOpen(false)}
            />
          )}
        </div>
        {hasCalcOperator(amountText) && (
          <div className="ns-tk-bt-calcrow">
            <CalcPreviewBadge
              value={amountText}
              decimals={decimals}
              allowNegative={allowNeg}
              currencyPrefix={vm.currency === mainCode ? mainSym : vm.currency}
              onCommit={(v) => onAmount(v)}
            />
          </div>
        )}
        {foreign && cur && (
          <div className="ns-tk-conv">
            ≈ {mainSym}{" "}
            {convEdit ? (
              <ConvInput
                initial={convMinor !== null ? moneyText(Math.abs(convMinor), mainDec) : ""}
                onDone={commitConv}
                onCancel={() => setConvEdit(false)}
              />
            ) : (
              <button type="button" title="改折算額" onClick={() => setConvEdit(true)}>
                <b>{convMinor !== null ? moneyText(convMinor, mainDec) : "—"}</b>
              </button>
            )}{" "}
            · 匯率 {cur.rate_to_main}
            {activeMainOverride && (
              <button
                type="button"
                className="ns-tk-convreset"
                onClick={() => (isNew ? store().setDraft({ mainOverrideText: null }) : patchEdit({ mainOverrideText: null }))}
              >
                照匯率
              </button>
            )}
          </div>
        )}
        {vm.kind !== "adjust" && (
          <div className={`ns-tk-bt-fee${feeTrim ? " has-val" : ""}`}>
            <div className="ns-tk-bt-feerow">
              <span className="lbl">手續費</span>
              <input
                ref={feeRef}
                className="ns-tk-feein"
                inputMode="decimal"
                autoComplete="off"
                aria-label="手續費"
                placeholder="選填，例 15"
                value={feeText}
                onChange={(e) => onFee(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "=") {
                    e.preventDefault();
                    e.stopPropagation();
                    onFee(commitCalcInput(feeText, { allowNegative: false, decimals: feeDec }));
                  }
                }}
                onBlur={onFeeBlur}
              />
              <span className="cur">{feeCurCode}</span>
              {feeTrim !== "" && (
                <button
                  type="button"
                  className="ns-tk-feeclr"
                  aria-label="清除手續費"
                  title="清除手續費"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={clearFee}
                >
                  <TkIcon name="x" size={10} />
                </button>
              )}
            </div>
            {feeErr ? (
              <p className="ns-tk-feehint is-err" role="alert">
                {feeErr}
              </p>
            ) : (
              feeHintText && <p className="ns-tk-feehint">{feeHintText}</p>
            )}
          </div>
        )}

        <div className={`ns-tk-bt-seal${isNew ? " is-preview" : ""}`}>
          <TicketSeal kind={vm.kind} fresh={fresh} />
        </div>

        <div className="ns-tk-fields">
          <FieldRow label={vm.kind === "transfer" ? "轉出" : "帳戶"}>
            <AcctPick
              open={pop === "acct"}
              onToggle={() => setPop(pop === "acct" ? null : "acct")}
              onClose={() => setPop(null)}
              acc={acc}
              exclude={null}
              balText={balText}
              onPick={(id) => {
                setPop(null);
                if (isNew) store().setDraft({ accountId: id });
                else patchEdit({ accountId: id });
              }}
              onCreated={(id) => (isNew ? store().setDraft({ accountId: id }) : patchEdit({ accountId: id }))}
            />
          </FieldRow>
          {vm.kind === "transfer" && (
            <FieldRow label="轉入">
              <AcctPick
                open={pop === "toacct"}
                onToggle={() => setPop(pop === "toacct" ? null : "toacct")}
                onClose={() => setPop(null)}
                acc={toAcc}
                exclude={vm.accountId}
                balText={balText}
                onPick={(id) => {
                  setPop(null);
                  if (isNew) store().setDraft({ toAccountId: id, toAmountText: null });
                  else patchEdit({ toAccountId: id, toAmountText: null });
                }}
                onCreated={(id) =>
                  isNew ? store().setDraft({ toAccountId: id, toAmountText: null }) : patchEdit({ toAccountId: id, toAmountText: null })
                }
              />
            </FieldRow>
          )}
          {crossCur && toAcc && toCur && (
            <FieldRow label="轉入金額">
              <ToAmountField
                currency={toAcc.currency}
                decimals={toCur.decimals}
                placeholder={toAutoMinor !== null ? moneyText(toAutoMinor, toCur.decimals) : "自動換算"}
                value={isNew ? (draft?.toAmountText ?? "") : (editDraft.toAmountText ?? "")}
                onChange={(text) => {
                  const next = text === "" ? null : text;
                  if (isNew) store().setDraft({ toAmountText: next });
                  else patchEdit({ toAmountText: next });
                }}
              />
            </FieldRow>
          )}
          {(vm.kind === "expense" || vm.kind === "income") && (
            <FieldRow label="分類">
              <CategoryCombo
                kind={vm.kind}
                categoryId={vm.categoryId}
                extra={autoTag}
                onPick={(id) => {
                  setAutoCat(null);
                  if (isNew) store().setDraft({ categoryId: id });
                  else patchEdit({ categoryId: id });
                }}
              />
            </FieldRow>
          )}
          {/* v1.38 3A：品項／來源主欄（接 RecallInput 歷史補完＋自動帶分類；新舊皆寫草稿） */}
          <FieldRow label="品項">
            <ItemRecall
              value={vm.item}
              onChange={(item) => (isNew ? store().setDraft({ item }) : patchEdit({ item }))}
              onPick={pickItem}
            />
          </FieldRow>
          {/* v1.38 3A：隨筆備註純感想欄（絕不接 RecallInput，不污染候選詞庫；新舊皆寫草稿） */}
          <FieldRow label="隨筆" top>
            <textarea
              rows={1}
              className="ns-tk-textin"
              aria-label="隨筆備註"
              placeholder="用餐隨筆或感想（不進補完）…"
              value={vm.note}
              onChange={(e) => (isNew ? store().setDraft({ note: e.target.value }) : patchEdit({ note: e.target.value }))}
            />
          </FieldRow>
          <FieldRow label="日期">
            {/* J3：共用日期 chip（桌機 DatePicker 錨定浮層）；帳不能記到未來 ⇒ max＝今天，往前不設限 */}
            <DateChip
              date={vm.dayKey}
              label="日期"
              allowPast
              max={today}
              today={today}
              onPick={(day) => {
                if (!day) return;
                if (isNew) store().setDraft({ dayKey: day });
                else patchEdit({ dayKey: day });
              }}
            />
          </FieldRow>
          <FieldRow label="時刻" top>
            {/* F1（P2 A 案）：時刻獨立一列、compact（±15）；說明行只在跨天時寫日期（"other"：日期已在上一列） */}
            <span className="ns-tk-clock">
              <ClockInput
                key={row ? `${row.id}-${resetNonce}` : "new"}
                variant="compact"
                label="時刻"
                value={clockMs}
                lo={clockLo}
                hi={clockHi}
                refDay={vm.dayKey}
                dateLabel="other"
                onChange={onClock}
                onEnter={() => {
                  if (isNew) void save(enterAgain.current);
                  else if (enterAgain.current && isDirty) void saveEdit();
                }}
              />
            </span>
          </FieldRow>
          {vm.kind !== "adjust" && (
            <FieldRow label="路線">
              <button
                type="button"
                className={`ns-tk-pick${route ? "" : " is-empty"}`}
                aria-haspopup="listbox"
                aria-expanded={pop === "route"}
                data-pop-toggle
                onClick={() => setPop(pop === "route" ? null : "route")}
              >
                {route ? (
                  <>
                    <TkRoundel route={route} />
                    {route.name}
                  </>
                ) : (
                  "不選"
                )}
              </button>
              {pop === "route" && (
                <RoutePop
                  routes={liveRoutes}
                  current={vm.routeId}
                  onClose={() => setPop(null)}
                  onPick={(id) => {
                    setPop(null);
                    if (isNew) store().setDraft({ routeId: id });
                    else patchEdit({ routeId: id });
                  }}
                />
              )}
            </FieldRow>
          )}
          {/* 售票口④（D-票-74）＋ D-1.47-2：荷札新舊皆走受控草稿，按「入帳」或「儲存修改」才寫入資料庫 */}
          <FieldLine label="荷札" className="is-tags">
            {isNew ? (
              <EntityTagField value={draft?.tags ?? []} onChange={(tags) => store().setDraft({ tags })} resetKey="new" suggestInline />
            ) : (
              row && (
                <EntityTagField
                  value={editTags ?? []}
                  onChange={(tags) => {
                    tagsTouchedRef.current = true;
                    setEditTags(tags);
                  }}
                  resetKey={`${row.id}-${resetNonce}`}
                  suggestInline
                />
              )
            )}
          </FieldLine>
          {/* v1.39 4A：票根・相片附件櫃（新票暫存草稿，存檔時批次寫入；舊票按需載入與即時寫入） */}
          <FieldLine label="票根・相片" top className="is-att">
            {isNew ? (
              <PhotoAttachmentField
                mode="draft"
                drafts={photoDrafts}
                onChangeDrafts={setPhotoDrafts}
                addLabel="貼上票根／相片"
                sourceLabel="新記帳・票根"
              />
            ) : (
              row && (
                <PhotoAttachmentField
                  entityType="ticket:entry"
                  entityId={row.id}
                  addLabel="貼上票根／相片"
                  sourceLabel={vm.item.trim() || (vm.categoryId ? (useTicketStore.getState().catById[vm.categoryId]?.name ?? "票根") : "售票口票根")}
                />
              )
            )}
          </FieldLine>
          {/* v1.38 3B：新支出刷卡分期設定 */}
          {isNew && draft && vm.kind === "expense" && (
            <FieldLine label="分期" top className="is-inst">
              <DraftInstallment
                periods={draft.installmentPeriods}
                amountMinor={amountMinor}
                feeMinor={feeMinor}
                currency={vm.currency}
                decimals={decimals}
                dayKey={vm.dayKey}
                onChange={(installmentPeriods) => store().setDraft({ installmentPeriods })}
              />
            </FieldLine>
          )}
          {/* 售票口④（D-票-66）：定期。新票＝快設；舊票＝連著規則的那行字／「設成定期…」（精算不出）。
              第③階段的 RepeatField（「管理定期 ›」開清單）退場：「管理 ›」直接開那條規則 */}
          {isNew && draft ? (
            <FieldLine label="定期" top className="is-rep">
              <DraftRepeat q={draft.repeat} dayKey={vm.dayKey} today={today} />
            </FieldLine>
          ) : (
            row &&
            row.kind !== "adjust" && (
              <FieldLine label="定期" top className="is-rep">
                <EntryRepeat row={row} today={today} quick={repeatQuick} onQuickChange={setRepeatQuick} disabled={isDirty} />
              </FieldLine>
            )
          )}
        </div>

        {/* v1.38 3B：檢視既有分期帳時顯示分期進度卡 */}
        {!isNew && row?.installment_group_id && (
          <InstallmentProgressCard row={row} today={today} mainCode={mainCode} mainDec={mainDec} masked={masked} />
        )}
      </div>

      {/* 操作列黏在紙底（規範 §2.4「操作列黏底」；內容短時靠 margin-top:auto 推到底） */}
      <div className={`ns-tk-bt-foot${!isNew && isDirty ? " is-confirm" : ""}`}>
        {isNew ? (
          <>
            {/* 次鈕在左、主鈕在右（視覺規範 §2.3；實心墨主鈕「入帳」.btn-seal） */}
            <button type="button" className="ns-btn btn-ghost ns-tk-btn" onClick={() => void save(true)}>
              存並再記<kbd className="ns-tk-kbd">{capsOf("ticket-entry.again")}</kbd>
            </button>
            <button type="button" className="ns-btn btn-seal ns-tk-btn" onClick={() => void save(false)}>
              入帳<kbd className="ns-tk-kbd">{capsOf("ticket-entry.save")}</kbd>
            </button>
            <span className="ns-tk-esc">{capsOf("ticket-entry.escape")} 放棄</span>
          </>
        ) : isDirty ? (
          <>
            {/* D-1.47-2：修改草稿確認列——左「取消還原」（.btn-ghost）＋右「儲存修改」（.btn-seal，支援 Ctrl+Enter／⌘Enter） */}
            <button type="button" className="ns-btn btn-ghost ns-tk-btn" disabled={savingEdit} onClick={resetEdit}>
              取消還原
            </button>
            <button
              type="button"
              className="ns-btn btn-seal ns-tk-btn ns-tk-bt-saveedit"
              disabled={savingEdit}
              onClick={() => void saveEdit()}
            >
              儲存修改<kbd className="ns-tk-kbd">{capsOf("ticket-entry.again")}</kbd>
            </button>
          </>
        ) : (
          <>
            {/* 未修改（!isDirty）時顯示常規次要操作：存成常用、設成定期、刪除 */}
            {row && row.kind !== "adjust" && (
              <button
                ref={saveBtnRef}
                type="button"
                className="ns-btn btn-text ns-tk-btn"
                aria-haspopup="dialog"
                aria-expanded={savePop}
                data-pop-toggle
                onClick={() => setSavePop(!savePop)}
              >
                存成常用…
              </button>
            )}
            {row && row.kind !== "adjust" && !linkedRepeat && repeatQuick === null && (
              <button
                type="button"
                className="ns-btn btn-text ns-tk-btn"
                onClick={() => {
                  setRepeatQuick(quickRepeat("monthly", row.occurred_on));
                  setTimeout(() => {
                    ticketRef.current?.querySelector<HTMLElement>(".field.is-rep")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
                  });
                }}
              >
                設成定期…
              </button>
            )}
            {savePop && row && (
              <SaveTemplatePop
                entry={row}
                onClose={() => {
                  setSavePop(false);
                  setTimeout(() => {
                    const a = document.activeElement;
                    if (a === null || a === document.body) saveBtnRef.current?.focus({ preventScroll: true });
                  });
                }}
              />
            )}
            {row?.installment_group_id ? (
              <>
                <button
                  type="button"
                  className="ns-btn btn-ghost ns-btn-danger ns-tk-btn ns-tk-bt-del"
                  aria-haspopup="menu"
                  aria-expanded={delMenuAt !== null}
                  onClick={(e) => {
                    const btn = e.currentTarget;
                    setDelMenuAt((cur) => (cur ? null : btn));
                  }}
                >
                  刪除
                  <TkIcon name="caret" size={11} />
                </button>
                {delMenuAt && (
                  <PopMenu
                    anchor={delMenuAt}
                    overline={{ zh: "刪除分期帳", latin: "Installments" }}
                    label="選擇分期刪除範圍"
                    items={
                      [
                        {
                          key: "one",
                          label: `只刪這一期（第 ${row.installment_index ?? 1} 期）`,
                          danger: true,
                          onSelect: () => void store().deleteEntry(row.id),
                        },
                        {
                          key: "from",
                          label: `刪本期與後續期數（第 ${row.installment_index ?? 1}～${row.installment_total ?? "?"} 期）`,
                          danger: true,
                          onSelect: () =>
                            void store().deleteInstallmentGroup(row.installment_group_id!, row.installment_index ?? 1),
                        },
                        {
                          key: "all",
                          label: `刪除全部分期（共 ${row.installment_total ?? "?"} 期）`,
                          danger: true,
                          cut: true,
                          onSelect: () => void store().deleteInstallmentGroup(row.installment_group_id!),
                        },
                      ] satisfies PopMenuItem[]
                    }
                    onClose={() => setDelMenuAt(null)}
                  />
                )}
              </>
            ) : (
              <button
                type="button"
                className="ns-btn btn-ghost ns-btn-danger ns-tk-btn ns-tk-bt-del"
                onClick={() => row && void store().deleteEntry(row.id)}
              >
                刪除<kbd className="ns-tk-kbd">{capsOf("ticket.delete")}</kbd>
              </button>
            )}
          </>
        )}
      </div>
    </article>
  );
}

/* ── 帳戶挑選鈕＋浮層（依群組分區；封存的不列）。磨光⑥ 契約 §2-3（D-票-63）：最上面多一組「常用」（30 天次數前 3；
   帳戶 ≤ 3 個時 store 給空的就不畫），下面照舊是手動順序的完整清單（重複出現沒關係） ── */
export function AcctPick(props: {
  open: boolean;
  onToggle(): void;
  onClose(): void;
  acc: AccountRow | undefined;
  exclude: string | null;
  balText(a: AccountRow): string;
  onPick(id: string): void;
  /** 選單底「新增帳戶」建好之後（給了才接：大票新票填回草稿、舊票直接改這一筆＝丙-5 D2） */
  onCreated?(id: string): void;
}) {
  const accounts = useTicketStore((s) => s.accounts);
  const accById = useTicketStore((s) => s.accById);
  const currencies = useTicketStore((s) => s.currencies);
  const masked = useTicketStore(isTicketAmountMasked);
  const mainCode = mainCurrencyOf(currencies);
  const frequentIds = useTicketStore((s) => s.frequent.accounts);
  const groups = groupAccounts(accounts);
  const frequent = frequentIds
    .map((id) => accById[id])
    .filter((a): a is AccountRow => !!a && a.deleted_at === null && a.archived_at === null && a.id !== props.exclude);
  const opt = (a: AccountRow) => (
    <button
      key={a.id}
      type="button"
      role="option"
      aria-selected={props.acc?.id === a.id}
      className={`opt${props.acc?.id === a.id ? " on" : ""}`}
      onClick={() => props.onPick(a.id)}
    >
      {acctLabel(a, accounts)}
      <span className="r">
        {props.balText(a)}
        {!masked && a.currency !== mainCode && <small> {a.currency}</small>}
      </span>
    </button>
  );
  return (
    <>
      <button
        type="button"
        className={`ns-tk-pick${props.acc ? "" : " is-empty"}`}
        aria-haspopup="listbox"
        aria-expanded={props.open}
        data-pop-toggle
        onClick={props.onToggle}
      >
        {props.acc ? (
          <>
            {props.acc.name}
            <span className="sub">
              {groupLabel(props.acc.group_key)} · {props.balText(props.acc)}
              {props.acc.archived_at !== null && " · 已封存"}
            </span>
          </>
        ) : (
          "選一個帳戶"
        )}
      </button>
      {props.open && (
        <Pop label="帳戶" onClose={props.onClose}>
          {frequent.length > 0 && (
            <div role="group" aria-label="常用" className="is-frequent">
              <div className="hd">常用</div>
              {frequent.map(opt)}
              <div className="sep" />
            </div>
          )}
          {groups.map(({ group, accounts: list }) => {
            const opts = list.filter((a) => a.id !== props.exclude);
            if (!opts.length) return null;
            return (
              <div key={group.key} role="group" aria-label={group.label}>
                <div className="hd">{group.label}</div>
                {opts.map(opt)}
              </div>
            );
          })}
          {groups.length === 0 && <div className="hd">還沒有帳戶</div>}
          <div className="sep" />
          <button
            type="button"
            className="opt is-add"
            onClick={() => {
              props.onClose();
              // 給了 onCreated ⇒ 建完直接選上它（磨光③ 2-16；丙-5 D2 舊票也給）
              const pick = props.onCreated;
              useTicketStore.getState().openDialog({ kind: "newAccount", ...(pick ? { then: { pick } } : {}) });
            }}
          >
            <TkIcon name="plus" size={11} />
            新增帳戶
          </button>
        </Pop>
      )}
    </>
  );
}

/* ── 路線浮層（只到路線，D-票 K3；頂部搜尋＋討論 5 依幹線分組） ── */
export function RoutePop({
  routes,
  lines: linesProp,
  current,
  onClose,
  onPick,
}: {
  routes: NodeRow[];
  lines?: readonly NodeRow[];
  current: string | null;
  onClose(): void;
  onPick(id: string | null): void;
}) {
  const storeLines = useNodeStore((s) => s.lines);
  const lines = linesProp ?? storeLines;
  const [q, setQ] = useState("");
  const list = useMemo(() => {
    const k = q.trim().toLowerCase();
    if (!k) return routes;
    return routes.filter((r) => r.name.toLowerCase().indexOf(k) >= 0 || (r.code ?? "").toLowerCase().indexOf(k) >= 0);
  }, [routes, q]);
  const groups = useMemo(() => groupRoutesByLine(list, lines), [list, lines]);
  return (
    <Pop label="路線" onClose={onClose} search>
      <div className="search">
        <TkIcon name="search" size={12} />
        <input className="ns-tk-textin" placeholder="找路線" aria-label="找路線" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {!q && (
        <button type="button" role="option" aria-selected={current === null} className={`opt${current === null ? " on" : ""}`} onClick={() => onPick(null)}>
          <TkRoundel route={null} />
          不選
        </button>
      )}
      {groups.map((g) => (
        <div key={g.lineId ?? "other"} role="group" aria-label={g.header}>
          <div className="hd">{g.header}</div>
          {g.routes.map((r) => (
            <button key={r.id} type="button" role="option" aria-selected={current === r.id} className={`opt${current === r.id ? " on" : ""}`} onClick={() => onPick(r.id)}>
              <TkRoundel route={r} />
              {r.name}
              {r.code && <span className="path">{r.code}</span>}
            </button>
          ))}
        </div>
      ))}
      {list.length === 0 && <div className="hd">找不到「{q}」</div>}
    </Pop>
  );
}

/* ── 分類 combobox（打字即搜：子分類優先、顯示「主 › 子」；空白列「常用」（磨光⑥ §2-3：30 天次數，不滿 8 個用最近用過補）；↑↓ Enter）
   丙-5 D1（規範 §2.5「新增 X 在 X 旁邊」）：浮層最後固定兩列——「＋ 新增分類」（打了字、又沒有同名的 ⇒「＋ 新增分類「字」」，
   建在目前類型下、主分類，建完直接選上；沒打字 ⇒ 點了把焦點放回欄上、提示打名字）與「管理…」（分類管理對話框）。
   兩列也在 ↑↓ 的輪替裡。打的字找不到任何分類時反白不自動落在「新增」：要 ↓ 或點擊才建（分類只能封存、不能刪，
   打錯字按 Enter 就多一個清不掉的分類——評審 R1）；這時 Enter 照舊交給新票存檔。
   `manage={false}`：已經在對話框裡（定期帳規則編輯器）——開分類管理會把那個對話框換掉，不給這一列。
   售票口④ 第二輪（D-票-78；原型 design-structure-分類多層 場景 a-pick／a-search）：
   - 打字比對與「常用」：每一筆寫路徑的短寫（直屬上層淡字＋自己，同帳簿列），滑過＝完整路徑。
   - 沒打字：「常用」照舊在最上面，下面接「全部分類」可展開的樹（catTree：› 展開、點名字＝選它，中間層也能選）；
     打開時展開到看得見目前選的那個。↑↓ 照畫面上看得到的列走（常用 → 樹 → 新增／管理），反白在樹上時 → 展開、← 收起。
   - 選好之後欄位寫完整路徑（categoryLabel），太長被截時滑過看全寫。 ── */
export function CategoryCombo({
  kind,
  categoryId,
  onPick,
  manage = true,
  extra,
}: {
  kind: "income" | "expense";
  categoryId: string | null;
  onPick(id: string | null): void;
  manage?: boolean;
  /** 售票口④：欄位右端的小字（浮層收著時才畫；大票的「照上次 · 復原」） */
  extra?: ReactNode;
}) {
  const categories = useTicketStore((s) => s.categories);
  const catById = useTicketStore((s) => s.catById);
  const recent = useTicketStore((s) => s.frequent[kind]);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [kb, setKb] = useState(-1); // -1＝還沒挑（空白時 Enter 留給新票存檔）
  const [askName, setAskName] = useState(false); // 沒打字就按「＋ 新增分類」：placeholder 改成請打名字
  const [busy, setBusy] = useState(false);
  const navved = useRef(false); // 反白是 ↑↓ 挑的（不是打字自動落的）
  const wrapRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useOutside(wrapRef, () => setOpen(false));

  const cat = categoryId && !isUncat(categoryId) ? catById[categoryId] : undefined;
  const label = cat ? categoryLabel(cat, catById) : "";
  const [treeOpen, toggleTree, resetTree] = useCatOpen();
  // 打開浮層：樹展開到看得見目前選的那個
  const openPop = () => {
    setOpen(true);
    setQ("");
    setKb(-1);
    resetTree(ancestorIds(cat, catById));
  };
  const options: CategoryRow[] = useMemo(() => {
    if (q.trim()) return matchCategories(q, categories, kind).slice(0, 12);
    return recent.map((id) => catById[id]).filter((c): c is CategoryRow => !!c && c.deleted_at === null && c.kind === kind && !categoryArchivedUp(c, catById));
  }, [q, categories, kind, recent, catById]);
  const name = q.trim();
  // 沒打字：常用下面接「全部分類」樹（未分類不列：要改回未分類走「改回未分類」）
  const tree = useMemo(
    () => (name ? [] : visibleNodes(categoryForest(categories, kind, { includeArchived: false }).filter((n) => !isUncat(n.cat.id)), treeOpen)),
    [name, categories, kind, treeOpen],
  );
  // 同類型、沒刪的已有同名（含封存：repository 會擋重名，別讓人按了才吃 toast）⇒ 不給「新增「字」」
  const taken = name !== "" && categories.some((c) => c.kind === kind && c.deleted_at === null && c.name.trim() === name);
  type Act = "add" | "manage";
  const acts: Act[] = [...(taken ? [] : (["add"] as Act[])), ...(manage ? (["manage"] as Act[]) : [])];
  const nOpt = options.length;
  const nTree = tree.length;
  const total = nOpt + nTree + acts.length;
  const actAt = (i: number): Act | null => (i >= nOpt + nTree && i < total ? acts[i - nOpt - nTree] : null);
  const treeAt = (i: number) => (i >= nOpt && i < nOpt + nTree ? tree[i - nOpt] : null);

  // 反白的那一列捲進浮層的可見範圍（樹長了會超過浮層高度）
  useEffect(() => {
    if (kb < 0) return;
    popRef.current?.querySelector<HTMLElement>(".opt.kb")?.scrollIntoView({ block: "nearest" });
  }, [kb]);

  // 挑完只收浮層、焦點留在欄上（不 blur：焦點掉到 body 會讓 Enter 存檔／Esc 放棄／Tab 移欄全接不到）
  const pick = (id: string | null) => {
    setOpen(false);
    setQ("");
    setKb(-1);
    setAskName(false);
    if (id !== categoryId) onPick(id);
  };
  const add = async () => {
    if (!name) {
      setAskName(true);
      setKb(-1);
      inputRef.current?.focus();
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      const row = await useTicketStore.getState().createCategory({ kind, name, parentId: null });
      if (row) pick(row.id); // 回來時已 refresh 過，catById 裡有它（失敗 store 會 toast，浮層留著）
    } finally {
      setBusy(false);
    }
  };
  const openManager = () => {
    setOpen(false);
    setQ("");
    setKb(-1);
    useTicketStore.getState().openDialog({ kind: "categories" });
  };
  const run = (a: Act) => (a === "add" ? void add() : openManager());

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const node = open ? treeAt(kb) : null;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      if (!open) openPop();
      navved.current = true;
      const n = total;
      if (n) setKb((i) => (i < 0 ? (e.key === "ArrowDown" ? 0 : n - 1) : (i + (e.key === "ArrowDown" ? 1 : n - 1)) % n));
    } else if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && node) {
      // 反白在樹上（沒打字，輸入框的游標不用動）：→ 展開、← 收起（已收起＝反白跳到上一層那一列）
      e.preventDefault();
      e.stopPropagation();
      const isOpen = treeOpen.has(node.cat.id);
      if (e.key === "ArrowRight") {
        if (node.children.length && !isOpen) toggleTree(node.cat.id, true);
      } else if (node.children.length && isOpen) toggleTree(node.cat.id, false);
      else {
        for (let j = kb - nOpt - 1; j >= 0; j--) {
          if (tree[j].depth < node.depth) {
            setKb(nOpt + j);
            break;
          }
        }
      }
    } else if (e.key === "Enter" && open && kb >= 0 && kb < total) {
      // 打了字或用 ↑↓ 挑過：Enter＝做反白那一列（新票的「Enter 存檔」要等分類挑完）
      const a = actAt(kb);
      // 打字落在「管理…」（打的是封存分類的名字、找不到又不能新增）不算挑了它：讓 Enter 照舊（新票存檔）
      if (a === "manage" && !navved.current) return;
      e.preventDefault();
      e.stopPropagation();
      if (a) run(a);
      else pick(node ? node.cat.id : options[kb].id);
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      setQ("");
      setAskName(false);
    }
  };

  return (
    <div ref={wrapRef} className="ns-tk-catwrap">
      <input
        ref={inputRef}
        className="ns-tk-catin"
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        aria-label="分類"
        autoComplete="off"
        placeholder={askName ? "打新分類的名字" : cat ? "" : "打字搜尋，或選常用的"}
        title={!open && cat ? label : undefined}
        value={open ? q : label}
        onFocus={openPop}
        onClick={() => {
          // 挑完焦點還在欄上：再點一下重開浮層（onFocus 不會再觸發）
          if (!open) openPop();
        }}
        onChange={(e) => {
          setQ(e.target.value);
          // 有符合的才反白第一個；找不到時 0 會是「＋ 新增分類「字」」那一列——不自動落在那裡（要 ↓ 或點擊才建）
          setKb(e.target.value.trim() && matchCategories(e.target.value, categories, kind).length > 0 ? 0 : -1);
          navved.current = false;
          setOpen(true);
        }}
        onBlur={(e) => {
          // 點浮層的選項時 mousedown 已 preventDefault，不會走到這裡；真的離開欄位才收
          if (wrapRef.current?.contains(e.relatedTarget as Node)) return;
          setOpen(false);
          setQ("");
          setAskName(false);
        }}
        onKeyDown={onKeyDown}
      />
      {!open && extra}
      {open && (
        <div ref={popRef} className="ns-tk-pop is-cat is-tree" role="listbox" aria-label="分類選項" onMouseDown={(e) => e.preventDefault()}>
          {nOpt > 0 ? (
            <>
              <div className="hd">{name ? "符合" : "常用"}</div>
              {options.map((c, i) => (
                <button
                  key={c.id}
                  type="button"
                  role="option"
                  aria-selected={i === kb}
                  tabIndex={-1}
                  title={categoryLabel(c, catById)}
                  className={`opt${i === kb ? " kb" : ""}${c.id === categoryId ? " on" : ""}`}
                  onClick={() => pick(c.id)}
                >
                  <CatShortName cat={c} catById={catById} />
                </button>
              ))}
            </>
          ) : name ? (
            <div className="hd">找不到「{name}」</div>
          ) : null}
          {nTree > 0 && (
            <>
              {nOpt > 0 && <div className="sep" />}
              <div className="hd">全部分類</div>
              {tree.map((n, j) => {
                const i = nOpt + j;
                return (
                  <CatTreeRow key={n.cat.id} node={n} open={treeOpen.has(n.cat.id)} onToggle={toggleTree}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={i === kb}
                      aria-level={n.depth + 1}
                      tabIndex={-1}
                      className={`opt${i === kb ? " kb" : ""}${n.cat.id === categoryId ? " on" : ""}`}
                      onClick={() => pick(n.cat.id)}
                    >
                      <span className="t">{n.cat.name}</span>
                      {n.children.length > 0 && <span className="r">{n.children.length} 個</span>}
                    </button>
                  </CatTreeRow>
                );
              })}
            </>
          )}
          {!name && nOpt === 0 && nTree === 0 && <div className="hd">打字搜尋分類</div>}
          {(cat || acts.length > 0) && <div className="sep" />}
          {cat && (
            <button type="button" tabIndex={-1} className="opt is-quiet" onClick={() => pick(null)}>
              改回未分類
            </button>
          )}
          {acts.map((a, j) => {
            const i = nOpt + nTree + j;
            return (
              <button
                key={a}
                type="button"
                role="option"
                aria-selected={i === kb}
                tabIndex={-1}
                className={`opt is-add${i === kb ? " kb" : ""}`}
                disabled={a === "add" && busy}
                onClick={() => run(a)}
              >
                {a === "add" ? (
                  <>
                    <TkIcon name="plus" size={11} />
                    {name ? `新增分類「${name}」` : "新增分類"}
                  </>
                ) : (
                  "管理…"
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ── 折算額的行內輸入 ── */
function ConvInput({ initial, onDone, onCancel }: { initial: string; onDone(text: string): void; onCancel(): void }) {
  const [text, setText] = useState(initial);
  const done = useRef(false);
  return (
    <>
      <input
        className="ns-tk-convin"
        autoFocus
        inputMode="text"
        aria-label="折算額"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          if (!done.current) onDone(commitCalcInput(text, { allowNegative: true, decimals: 2 }));
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "=") {
            e.preventDefault();
            e.stopPropagation();
            setText(commitCalcInput(text, { allowNegative: true, decimals: 2 }));
          } else if (e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            done.current = true;
            onDone(commitCalcInput(text, { allowNegative: true, decimals: 2 }));
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            done.current = true;
            onCancel();
          }
        }}
      />
      <CalcPreviewBadge value={text} decimals={2} allowNegative onCommit={(v) => setText(v)} />
    </>
  );
}

/* ── 轉入金額（不同幣別轉帳；空＝照匯率自動；新舊皆寫入受控草稿） ── */
function ToAmountField(props: {
  currency: string;
  decimals: number;
  placeholder: string;
  value: string;
  onChange(text: string): void;
}) {
  return (
    <span className="ns-tk-toamt">
      <input
        className="ns-tk-textin"
        inputMode="text"
        aria-label="轉入金額"
        placeholder={props.placeholder}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "=") {
            e.preventDefault();
            e.stopPropagation();
            props.onChange(commitCalcInput(props.value, { allowNegative: false, decimals: props.decimals }));
          }
        }}
        onBlur={() => {
          if (hasCalcOperator(props.value)) {
            const next = commitCalcInput(props.value, { allowNegative: false, decimals: props.decimals });
            if (next !== props.value) props.onChange(next);
          }
        }}
      />
      <small>{props.currency}</small>
      <CalcPreviewBadge value={props.value} decimals={props.decimals} allowNegative={false} onCommit={props.onChange} />
    </span>
  );
}

/* ───────── 售票口④ ───────── */

/** 欄位列（同 FieldRow，多一個 class 給 is-rep／is-tags） */
function FieldLine({ label, top, className, children }: { label: string; top?: boolean; className?: string; children: ReactNode }) {
  return (
    <div className={`field${top ? " top" : ""}${className ? ` ${className}` : ""}`}>
      <span className="lbl">{label}</span>
      <div style={{ minWidth: 0 }}>{children}</div>
    </div>
  );
}

/** 記一筆最上面一排常用票種（D-票-68；原型 5-desktop）：點了整張填好、只差存檔；右鍵＝templateMenu（同管帳對話框的 ⋯） */
function TemplateMarks({ activeId }: { activeId: string | null }) {
  const templates = useTicketStore((s) => s.templates);
  const accounts = useTicketStore((s) => s.accounts);
  const accById = useTicketStore((s) => s.accById);
  const catById = useTicketStore((s) => s.catById);
  const currencies = useTicketStore((s) => s.currencies);
  const curByCode = useTicketStore((s) => s.curByCode);
  const mainCode = mainCurrencyOf(currencies);
  const routes = useNodeStore((s) => s.routes);
  const index = useTagStore((s) => s.index);
  if (!templates.length) return null; // 還沒存過：入口在帳目詳情的「存成常用…」
  const ctx = { accounts, accById, catById, curByCode, routes };
  const sign = (t: TemplateRow) => (t.kind === "income" ? "＋" : t.kind === "transfer" ? "⇄" : "−");
  return (
    <div className="ns-tk-marks" role="group" aria-label="常用票種">
      {templates.map((t) => {
        const acc = t.account_id ? accById[t.account_id] : undefined;
        const dec = curByCode[t.currency ?? acc?.currency ?? mainCode]?.decimals ?? 2;
        return (
          <button
            key={t.id}
            type="button"
            className={`ns-tk-mark${t.id === activeId ? " on" : ""}`}
            data-kind={t.kind}
            aria-pressed={t.id === activeId}
            title={`點一下就帶入：${templateWhat(t, ctx, tagNamesOf(index, TK_TAG_TEMPLATE, t.id))}`}
            onClick={() => void useTicketStore.getState().applyTemplate(t.id)}
            onContextMenu={rowContextMenu(() => ({ overline: { zh: "常用票種", latin: "Presets" }, label: t.name, items: templateMenu(t) }))}
          >
            <span className="n">{t.name}</span>
            {t.amount_minor !== null && (
              <span className="v">
                {sign(t)}
                {moneyText(Math.abs(t.amount_minor), dec)}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** 從願望「買了」開的記一筆：撕線下一行淡字（D-票-69；原型 6-買了-desktop） */
function FromWish({ id }: { id: string }) {
  const w = useTicketStore((s) => s.wishes.find((x) => x.id === id));
  if (!w) return null;
  return (
    <p className="ns-tk-fromwish">
      從願望清單帶入<b>「{w.name}」</b>· 存了就移到「已買」
    </p>
  );
}

/* ── 品項記憶（D-票-70、v1.38 3A、D-1.47-2）：新舊票統一走受控草稿，按「入帳」或「儲存修改」才落盤 ── */

function ItemRecall({ value, onChange, onPick }: { value: string; onChange(text: string): void; onPick(text: string): void }) {
  const items = useTicketStore((s) => s.noteRecall);
  return (
    <RecallInput
      className="ns-tk-textin"
      ariaLabel="品項／來源"
      placeholder="店家、品項或來源…"
      value={value}
      items={items}
      onNeedItems={() => void useTicketStore.getState().loadNoteRecall()}
      onChange={onChange}
      onPick={(it) => onPick(it.text)}
    />
  );
}

/* ── 刷卡分期（v1.38 3B）：新支出期數設定＋即時試算；舊分期帳進度卡 ── */

function DraftInstallment({
  periods,
  amountMinor,
  feeMinor,
  currency,
  decimals,
  dayKey,
  onChange,
}: {
  periods: number | null;
  amountMinor: number | null;
  feeMinor: number | null;
  currency: string;
  decimals: number;
  dayKey: string;
  onChange(periods: number | null): void;
}) {
  const isPreset = periods !== null && (INSTALLMENT_PRESETS as readonly number[]).includes(periods);
  const [customOpen, setCustomOpen] = useState(periods !== null && periods >= MIN_INSTALLMENTS && !isPreset);
  const [customText, setCustomText] = useState(periods && !isPreset ? String(periods) : "");
  useEffect(() => {
    if (periods === null) {
      setCustomOpen(false);
      setCustomText("");
    } else if (!isPreset) {
      setCustomOpen(true);
      setCustomText(String(periods));
    } else {
      setCustomOpen(false);
    }
  }, [periods, isPreset]);

  const activePeriods = periods !== null && periods >= MIN_INSTALLMENTS && periods <= MAX_INSTALLMENTS ? periods : null;
  const sym = currencySymbol(currency);

  let preview: string | null = null;
  if (activePeriods !== null) {
    if (amountMinor !== null && amountMinor > 0) {
      const slices = planInstallmentSlices({
        totalAmountMinor: amountMinor,
        periods: activePeriods,
        firstOccurredOn: dayKey,
        feeMinor,
      });
      const first = slices[0].amountMinor;
      const rest = slices[1]?.amountMinor ?? first;
      preview =
        first === rest
          ? `共 ${activePeriods} 期 · 每期 ${sym} ${moneyText(first, decimals)}`
          : `共 ${activePeriods} 期 · 首期 ${sym} ${moneyText(first, decimals)}，其餘每期 ${sym} ${moneyText(rest, decimals)}`;
      if (feeMinor && feeMinor > 0) preview += "（手續費計入第 1 期）";
    } else {
      preview = `共 ${activePeriods} 期 · 填寫支出金額後顯示每期試算`;
    }
  }

  return (
    <div className="ns-tk-instset">
      <div className="ns-tk-instchips" role="group" aria-label="刷卡分期期數">
        <button
          type="button"
          className={`ns-tk-instchip${activePeriods === null && !customOpen ? " is-on" : ""}`}
          aria-pressed={activePeriods === null && !customOpen}
          onClick={() => {
            setCustomOpen(false);
            setCustomText("");
            onChange(null);
          }}
        >
          不分期
        </button>
        {INSTALLMENT_PRESETS.map((n) => (
          <button
            key={n}
            type="button"
            className={`ns-tk-instchip${activePeriods === n && !customOpen ? " is-on" : ""}`}
            aria-pressed={activePeriods === n && !customOpen}
            onClick={() => {
              setCustomOpen(false);
              onChange(n);
            }}
          >
            {n}期
          </button>
        ))}
        <button
          type="button"
          className={`ns-tk-instchip${customOpen ? " is-on" : ""}`}
          aria-pressed={customOpen}
          onClick={() => {
            setCustomOpen(true);
            if (!customText) {
              const fallback = activePeriods ?? 9;
              setCustomText(String(fallback));
              onChange(fallback);
            }
          }}
        >
          自訂
        </button>
      </div>
      {customOpen && (
        <div className="ns-tk-instcustom">
          <span>自訂期數</span>
          <input
            type="number"
            inputMode="numeric"
            min={MIN_INSTALLMENTS}
            max={MAX_INSTALLMENTS}
            aria-label="自訂分期期數"
            placeholder={`${MIN_INSTALLMENTS}–${MAX_INSTALLMENTS}`}
            value={customText}
            onChange={(e) => {
              const raw = e.target.value;
              setCustomText(raw);
              const n = parseInt(raw, 10);
              if (Number.isInteger(n) && n >= MIN_INSTALLMENTS && n <= MAX_INSTALLMENTS) onChange(n);
            }}
            onBlur={() => {
              const n = parseInt(customText, 10);
              if (!Number.isInteger(n) || n < MIN_INSTALLMENTS || n > MAX_INSTALLMENTS) {
                const clamped = Number.isInteger(n) ? Math.min(MAX_INSTALLMENTS, Math.max(MIN_INSTALLMENTS, n)) : 6;
                setCustomText(String(clamped));
                onChange(clamped);
              }
            }}
          />
          <span>期（{MIN_INSTALLMENTS}–{MAX_INSTALLMENTS}）</span>
        </div>
      )}
      {preview && <p className="ns-tk-insthint">{preview}</p>}
    </div>
  );
}

function InstallmentProgressCard({
  row,
  today,
  mainCode,
  mainDec,
  masked,
}: {
  row: EntryRow;
  today: string;
  mainCode: string;
  mainDec: number;
  masked: boolean;
}) {
  const entriesVersion = useTicketStore((s) => s.entriesVersion);
  const [groupRows, setGroupRows] = useState<EntryRow[] | null>(null);
  const groupId = row.installment_group_id!;

  useEffect(() => {
    let alive = true;
    void useTicketStore
      .getState()
      .loadInstallmentGroup(groupId)
      .then((rows) => {
        if (alive) setGroupRows(rows);
      })
      .catch(() => {
        if (alive) setGroupRows(null);
      });
    return () => {
      alive = false;
    };
  }, [groupId, entriesVersion]);

  const progress = useMemo(
    () => (groupRows ? installmentProgressOf(groupRows, groupId, today) : null),
    [groupRows, groupId, today],
  );

  const curIdx = row.installment_index ?? 1;
  const total = progress?.totalPeriods ?? row.installment_total ?? curIdx;
  const pct = progress && progress.totalPeriods > 0 ? Math.min(100, Math.round((progress.postedCount / progress.totalPeriods) * 100)) : 0;
  const mainSym = currencySymbol(mainCode);

  return (
    <section className="ns-tk-instcard" aria-label="分期進度">
      <div className="ns-tk-instcard-hd">
        <span className="t">刷卡分期進度</span>
        <b className="idx">
          第 {curIdx} / {total} 期
        </b>
      </div>
      <div className="ns-tk-instbar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <i style={{ width: `${pct}%` }} />
      </div>
      {progress ? (
        <div className="ns-tk-instmeta">
          <span>
            已入帳 <b>{progress.postedCount}/{progress.totalPeriods}</b> 期
          </span>
          <span>
            剩餘未攤{" "}
            <b>
              {masked ? maskedMoneyText(mainCode) : `${mainSym} ${moneyText(progress.remainingMainMinor, mainDec)}`}
            </b>
          </span>
          <span className="due">
            {progress.nextDueOn ? `下一期入帳 ${shortDay(progress.nextDueOn)}` : "已全數入帳"}
          </span>
        </div>
      ) : (
        <p className="ns-tk-instloading">讀取同組分期中…</p>
      )}
    </section>
  );
}

/* ── 定期（D-票-66；原型 1A） ── */

/** 說明行：「存檔＝這筆照記，12/5 起自動記」（舊票：「從 12/5 起自動記」）；第一班在過去 ⇒ 會補記到今天 */
function quickHint(q: RepeatQuick, dayKey: string, today: string, isNew: boolean): string {
  const first = quickFirstRun(q, dayKey);
  if (!first) return "結束日之前沒有下一班";
  const head = isNew ? "存檔＝這筆照記，" : "從 ";
  if (first < today) return `${head}${shortDay(first)} 起的會補記到今天`;
  if (first === today) return `${head}今天起自動記`;
  return `${head}${shortDay(first)} 起自動記`;
}

/** 星期幾／幾號的小浮層（每週＝一…日；每月＝1～31） */
function DayPop({ q, onPick, onClose }: { q: RepeatQuick; onPick(p: Partial<RepeatQuick>): void; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  useOutside(ref, onClose);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("[aria-pressed='true']")?.focus({ preventScroll: true });
  }, []);
  const weekly = q.freq === "weekly";
  return (
    <div
      ref={ref}
      className="ns-tk-pop ns-tk-daypop"
      role="dialog"
      aria-label={weekly ? "星期幾" : "每月幾日"}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
    >
      {weekly ? (
        <div className="ns-tk-re-wk" role="group">
          {WEEKDAY_ORDER.map((d) => (
            <button key={d} type="button" aria-pressed={q.weekday === d} onClick={() => onPick({ weekday: d })}>
              {WEEKDAY_LABEL[d]}
            </button>
          ))}
        </div>
      ) : (
        <>
          <div className="ns-tk-re-days" role="group">
            {Array.from({ length: 31 }, (_, i) => i + 1).map((n) => (
              <button key={n} type="button" aria-pressed={q.monthday === n} onClick={() => onPick({ monthday: n })}>
                {n}
              </button>
            ))}
          </div>
          <p className="ns-tk-pop-note">遇到月底沒有這天，就記在當月最後一天</p>
        </>
      )}
    </div>
  );
}

/** 「每月 [5 日] · 結束日 [不設]」（每日只有「每日」）；日子 chip 開 DayPop、結束日開日期挑選器（可清除） */
function QuickWhen({ q, dayKey, onChange }: { q: RepeatQuick; dayKey: string; onChange(q: RepeatQuick): void }) {
  const [pop, setPop] = useState<"day" | "until" | null>(null);
  const untilRef = useRef<HTMLButtonElement>(null);
  return (
    <div className="ns-tk-repset-when">
      {q.freq === "daily" ? (
        <span>每日</span>
      ) : (
        <>
          {q.freq === "weekly" ? "每週" : "每月"}
          <span className="ns-tk-repset-chipwrap">
            <button
              type="button"
              className="ns-tk-repset-chip"
              aria-haspopup="dialog"
              aria-expanded={pop === "day"}
              data-pop-toggle
              onClick={() => setPop(pop === "day" ? null : "day")}
            >
              {q.freq === "weekly" ? WEEKDAY_LABEL[q.weekday] : `${q.monthday} 日`}
              <TkIcon name="caret" size={10} />
            </button>
            {pop === "day" && (
              <DayPop
                q={q}
                onClose={() => setPop(null)}
                onPick={(p) => {
                  setPop(null);
                  onChange({ ...q, ...p });
                }}
              />
            )}
          </span>
        </>
      )}
      <span className="sep">·</span>
      結束日
      <span className="ns-tk-repset-chipwrap">
        <button
          ref={untilRef}
          type="button"
          className={`ns-tk-repset-chip${q.until ? "" : " is-empty"}`}
          aria-haspopup="dialog"
          aria-expanded={pop === "until"}
          data-pop-toggle
          onClick={() => setPop(pop === "until" ? null : "until")}
        >
          {q.until ? q.until.replace(/-/g, "/") : "不設"}
          <TkIcon name="caret" size={10} />
        </button>
        {pop === "until" && (
          <DatePicker
            label="結束日"
            value={q.until}
            markValue
            min={dayStep(dayKey, 1)}
            anchor={untilRef.current}
            onPick={(d) => {
              setPop(null);
              onChange({ ...q, until: d });
            }}
            onClear={
              q.until
                ? () => {
                    setPop(null);
                    onChange({ ...q, until: null });
                  }
                : undefined
            }
            onClose={() => setPop(null)}
          />
        )}
      </span>
    </div>
  );
}

const FREQ_OPTIONS = REPEAT_QUICK_FREQS.map((f) => ({ value: f, label: REPEAT_QUICK_TEXT[f] }));

/** 新票的「定期」：四顆常駐；選了每日／每週／每月才出日子與說明（存檔＝這筆照記＋從下一班建規則，store.saveDraft） */
function DraftRepeat({ q, dayKey, today }: { q: RepeatQuick; dayKey: string; today: string }) {
  const store = useTicketStore.getState;
  return (
    <div className="ns-tk-repset">
      <Segmented<RepeatQuickFreq> compact className="ns-tk-repseg" aria-label="定期" options={FREQ_OPTIONS} value={q.freq} onChange={(f) => store().setDraftRepeat(f)} />
      {q.freq !== "none" && (
        <>
          <QuickWhen q={q} dayKey={dayKey} onChange={(repeat) => store().setDraft({ repeat })} />
          <p className="ns-tk-repset-hint">
            <TkIcon name="repeat" size={12} />
            {quickHint(q, dayKey, today, true)}
          </p>
        </>
      )}
    </div>
  );
}

/**
 * 舊票的「定期」：連著規則＝那行字＋「管理 ›」（完整編輯器）；沒連＝「不重複　設成定期…」，按了就地攤開同一組快設
 * （預設每月、日子從這筆帶）＋「更多設定…」（完整編輯器，每 N 週、好幾天）・取消・設定（store.setEntryRepeatQuick：從下一班起建規則、連上這筆）。
 */
function EntryRepeat({
  row,
  today,
  quick: q,
  onQuickChange: setQ,
  disabled = false,
}: {
  row: EntryRow;
  today: string;
  quick: RepeatQuick | null;
  onQuickChange(next: RepeatQuick | null): void;
  disabled?: boolean;
}) {
  const rule = useLinkedRepeat(row);
  const accById = useTicketStore((s) => s.accById);
  const catById = useTicketStore((s) => s.catById);
  const curByCode = useTicketStore((s) => s.curByCode);
  const [busy, setBusy] = useState(false);
  const store = useTicketStore.getState;
  if (rule) {
    return (
      <span className="ns-tk-repfield">
        <span className="t" title={repeatLabel(rule, { accById, catById, curByCode })}>
          {repeatLineText(rule)}
        </span>
        <button type="button" className="ns-btn ns-btn--sm btn-text ns-tk-btn" onClick={() => store().openRepeatEditor(rule.id)}>
          管理 ›
        </button>
      </span>
    );
  }
  if (!q || disabled) {
    return (
      <span className="ns-tk-repfield">
        <span className="t is-none">{disabled ? "先儲存修改後再設定定期" : "不重複"}</span>
        {!disabled && (
          <button type="button" className="ns-btn ns-btn--sm btn-text ns-tk-btn" onClick={() => setQ(quickRepeat("monthly", row.occurred_on))}>
            設成定期…
          </button>
        )}
      </span>
    );
  }
  const apply = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (await store().setEntryRepeatQuick(row.id, q)) setQ(null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="ns-tk-repset">
      <Segmented<RepeatQuickFreq>
        compact
        className="ns-tk-repseg"
        aria-label="定期"
        options={FREQ_OPTIONS.filter((o) => o.value !== "none")}
        value={q.freq}
        onChange={(f) => setQ(quickRepeat(f, row.occurred_on, q.until))}
      />
      <QuickWhen q={q} dayKey={row.occurred_on} onChange={setQ} />
      <p className="ns-tk-repset-hint">
        <TkIcon name="repeat" size={12} />
        {quickHint(q, row.occurred_on, today, false)}
      </p>
      <div className="ns-tk-repset-btns">
        <button type="button" className="ns-btn ns-btn--sm btn-text ns-tk-btn" title="每幾週一次、一週好幾天…" onClick={() => store().makeRepeatFromEntry(row.id)}>
          更多設定…
        </button>
        <button type="button" className="ns-btn ns-btn--sm btn-ghost ns-tk-btn" onClick={() => setQ(null)}>
          取消
        </button>
        <button type="button" className="ns-btn ns-btn--sm btn-seal ns-tk-btn" disabled={busy} onClick={() => void apply()}>
          設定
        </button>
      </div>
    </div>
  );
}

/* ───────── 帳戶版 ───────── */

const CARD_DAY_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "", label: "未設" },
  ...Array.from({ length: MAX_CARD_DAY - MIN_CARD_DAY + 1 }, (_, i) => {
    const d = MIN_CARD_DAY + i;
    return { value: String(d), label: `每月 ${d} 號` };
  }),
];

function AcctCard({ acc }: { acc: AccountRow }) {
  const accounts = useTicketStore((s) => s.accounts);
  const currencies = useTicketStore((s) => s.currencies);
  const curByCode = useTicketStore((s) => s.curByCode);
  const balances = useTicketStore((s) => s.balances);
  const cardCycles = useTicketStore((s) => s.cardCycles);
  const masked = useTicketStore(isTicketAmountMasked);
  const filterAccountId = useTicketStore((s) => s.filterAccountId);
  const store = useTicketStore.getState;
  const [adj, setAdj] = useState<string | null>(null);
  const adjRef = useRef<HTMLInputElement>(null);
  const cardRef = useRef<HTMLElement>(null);

  const bal = balances[acc.id] ?? 0;
  const cur = curByCode[acc.currency];
  const dec = cur?.decimals ?? 2;
  const sym = currencySymbol(acc.currency);
  const isCard = acc.group_key === "card";
  const cycle = isCard ? (cardCycles[acc.id] ?? null) : null;
  const liability = ACCOUNT_GROUPS.some((g) => g.key === acc.group_key && g.liability);
  // 幣別鎖：store 沒有「這個帳戶有沒有帳」——有餘額一定有帳，先鎖；餘額 0 但有帳的由 repository 擋（toast）
  const locked = bal !== 0;
  const archived = acc.archived_at !== null;

  const paySourceOptions = useMemo(() => {
    const liveAssets = orderAccounts(
      accounts.filter((a) => a.deleted_at === null && a.archived_at === null && !isLiability(a.group_key) && a.id !== acc.id),
    );
    const opts = [
      { value: "", label: "未設（手動選擇）" },
      ...liveAssets.map((a) => ({ value: a.id, label: acctLabel(a, accounts) })),
    ];
    if (acc.auto_pay_account_id && !opts.some((o) => o.value === acc.auto_pay_account_id)) {
      const curAuto = accounts.find((a) => a.id === acc.auto_pay_account_id && a.deleted_at === null);
      if (curAuto) opts.push({ value: curAuto.id, label: `${acctLabel(curAuto, accounts)}（已封存）` });
    }
    return opts;
  }, [accounts, acc.id, acc.auto_pay_account_id]);

  const fmtCardMoney = (minor: number): string =>
    masked ? maskedMoneyText(acc.currency) : `${sym} ${moneyText(minor, dec)}`;

  let diff: number | null = null;
  if (adj !== null && adj.trim() !== "" && cur) {
    const t = tryParse(adj, cur, true, true);
    if (t !== null) diff = planAdjust(bal, t) ?? 0;
  }
  const hint =
    adj === null || adj.trim() === ""
      ? "填目標餘額，會記一筆「精算」補差額"
      : diff === null
        ? "請輸入有效的數字"
        : diff === 0
          ? "和目前餘額相同，不用精算"
          : null;

  const confirmAdj = async () => {
    if (adj === null) return;
    const ok = await store().adjustBalance(acc.id, adj);
    if (ok) {
      setAdj(null);
      setTimeout(() => cardRef.current?.querySelector<HTMLButtonElement>(".ns-tk-adj button")?.focus(), 0);
    }
  };

  return (
    <article ref={cardRef} className="ns-tk-acctcard" aria-label="帳戶詳情">
      <div className="ns-tk-ac-over">
        帳戶{liability ? " · 負債" : ""}
        {archived ? " · 已封存" : ""}
      </div>
      <CommitInput
        className="ns-tk-ac-name"
        value={acc.name}
        ariaLabel="帳戶名稱"
        required
        onCommit={(name) => void store().updateAccount(acc.id, { name })}
      />
      <div className="ns-tk-fields is-acct">
        <FieldRow label="群組">
          <Select
            className="ns-tk-select"
            aria-label="群組"
            value={ACCOUNT_GROUPS.some((g) => g.key === acc.group_key) ? acc.group_key : "other"}
            onChange={(v) => void store().updateAccount(acc.id, { group: v as AccountGroup })}
          >
            {ACCOUNT_GROUPS.map((g) => (
              <option key={g.key} value={g.key}>
                {g.label}
                {g.liability ? "（負債）" : ""}
              </option>
            ))}
          </Select>
        </FieldRow>
        <FieldRow label="幣別" top={locked}>
          <Select
            className="ns-tk-select"
            aria-label="幣別"
            value={acc.currency}
            disabled={locked}
            onChange={(v) => void store().updateAccount(acc.id, { currency: v })}
          >
            {currencies.map((c) => (
              <option key={c.id} value={c.code}>
                {c.code} {c.name}
              </option>
            ))}
          </Select>
          {locked && <span className="ns-tk-lock">已有帳，不能改幣別</span>}
        </FieldRow>
      </div>

      <div className="ns-tk-balance">
        <span className="lbl">目前餘額</span>
        <div className="v">
          <Money minor={bal} currency={acc.currency} />
          {!masked && <small>{acc.currency}</small>}
        </div>
        <div className="ns-tk-adj">
          {adj === null ? (
            <button
              type="button"
              className="ns-btn btn-ghost ns-tk-btn"
              onClick={() => {
                setAdj("");
                setTimeout(() => adjRef.current?.focus(), 0);
              }}
            >
              調整餘額…
            </button>
          ) : (
            <>
              <div className="ns-tk-adjrow">
                <label>
                  目標餘額
                  <input
                    ref={adjRef}
                    className="ns-tk-textin"
                    inputMode="text"
                    value={adj}
                    placeholder={masked ? "" : amountInputText(bal, dec)}
                    onChange={(e) => setAdj(e.target.value)}
                    onBlur={() => {
                      if (hasCalcOperator(adj)) setAdj(commitCalcInput(adj, { allowNegative: true, decimals: dec }));
                    }}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === "=") {
                        e.preventDefault();
                        e.stopPropagation();
                        setAdj(commitCalcInput(adj, { allowNegative: true, decimals: dec }));
                      } else if (e.key === "Enter") {
                        e.preventDefault();
                        e.stopPropagation();
                        void confirmAdj();
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setAdj(null);
                      }
                    }}
                  />
                </label>
                <CalcPreviewBadge value={adj} decimals={dec} allowNegative onCommit={(v) => setAdj(v)} />
                <button type="button" className="ns-btn btn-ghost ns-tk-btn" onClick={() => setAdj(null)}>
                  取消
                </button>
                <button type="button" className="ns-btn btn-seal ns-tk-btn" disabled={!diff} onClick={() => void confirmAdj()}>
                  確定
                </button>
              </div>
              <p className="ns-tk-adjhint" aria-live="polite">
                {hint ?? (
                  <>
                    會生成一筆精算 <b>{diff !== null && diff > 0 ? "＋" : ""}{diff !== null ? moneyText(diff, dec) : ""}</b>（備註「餘額調整」）
                  </>
                )}
              </p>
            </>
          )}
        </div>
      </div>

      <AccountBalanceStatement accountId={acc.id} shell="desktop" />

      {isCard && (
        <section className="ns-tk-cc-sec" aria-label="信用卡帳單週期">
          <div className="ns-tk-cc-over">帳單週期</div>
          <div className="ns-tk-fields is-acct is-cc">
            <FieldRow label="結帳日">
              <Select
                className="ns-tk-select"
                aria-label="每月結帳日"
                value={acc.statement_day !== null ? String(acc.statement_day) : ""}
                options={CARD_DAY_OPTIONS}
                onChange={(v) => void store().updateAccount(acc.id, { statementDay: v ? Number(v) : null })}
              />
            </FieldRow>
            <FieldRow label="繳款日">
              <Select
                className="ns-tk-select"
                aria-label="每月繳款截止日"
                value={acc.payment_due_day !== null ? String(acc.payment_due_day) : ""}
                options={CARD_DAY_OPTIONS}
                onChange={(v) => void store().updateAccount(acc.id, { paymentDueDay: v ? Number(v) : null })}
              />
            </FieldRow>
            <FieldRow label="扣款帳戶">
              <Select
                className="ns-tk-select"
                aria-label="預設扣款帳戶"
                value={acc.auto_pay_account_id ?? ""}
                options={paySourceOptions}
                onChange={(v) => void store().updateAccount(acc.id, { autoPayAccountId: v || null })}
              />
            </FieldRow>
          </div>

          {cycle && (
            <div className={`ns-tk-cc-bill is-${cycle.status}`}>
              <div className="ns-tk-cc-billhd">
                <span className="t">本期帳單</span>
                {cycle.status === "paid" ? (
                  <span className="ns-tk-cc-badge is-paid">本期已繳清</span>
                ) : cycle.status === "overdue" ? (
                  <span className="ns-tk-cc-badge is-late">已逾期 {Math.abs(cycle.daysUntilDue ?? 0)} 天</span>
                ) : cycle.status === "due" ? (
                  <span className="ns-tk-cc-badge is-late">
                    {cycle.daysUntilDue === 0 ? "今天截止" : `距截止 ${cycle.daysUntilDue} 天`}
                  </span>
                ) : cycle.daysUntilDue !== null ? (
                  <span className="ns-tk-cc-badge">距截止 {cycle.daysUntilDue} 天</span>
                ) : null}
              </div>

              <div className="ns-tk-cc-due">
                <span className="k">本期應繳總額</span>
                <b className="v">{cycle.dueMinor > 0 ? fmtCardMoney(cycle.dueMinor) : "本期已繳清"}</b>
              </div>

              <dl className="ns-tk-cc-grid">
                <div>
                  <dt>本期結帳日</dt>
                  <dd>{shortDay(cycle.lastStatementOn)}</dd>
                </div>
                <div>
                  <dt>繳款截止日</dt>
                  <dd>{cycle.paymentDueOn ? shortDay(cycle.paymentDueOn) : "未設"}</dd>
                </div>
                <div>
                  <dt>本期帳單金額</dt>
                  <dd>{fmtCardMoney(cycle.billMinor)}</dd>
                </div>
                <div>
                  <dt>已繳金額</dt>
                  <dd>{fmtCardMoney(cycle.paidMinor)}</dd>
                </div>
                <div>
                  <dt>下期未出帳</dt>
                  <dd>{fmtCardMoney(cycle.unbilledMinor)}</dd>
                </div>
              </dl>

              {!archived && (
                <div className="ns-tk-cc-acts">
                  <button
                    type="button"
                    className={`ns-btn ${cycle.dueMinor > 0 ? "btn-seal" : "btn-ghost"} ns-tk-btn ns-tk-cc-paybtn`}
                    onClick={() => void store().openPayCardBill(acc.id)}
                  >
                    一鍵繳卡費
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      <AccountContractsCard accountId={acc.id} shell="desktop" />

      <div className="ns-tk-acctfoot">
        {archived ? (
          <>
            <button type="button" className="ns-btn btn-ghost ns-tk-btn" onClick={() => void store().unarchiveAccount(acc.id)}>
              取消封存
            </button>
            <button type="button" className="ns-btn btn-ghost ns-btn-danger ns-tk-btn" onClick={() => void store().deleteAccount(acc.id)}>
              刪除
            </button>
          </>
        ) : (
          <button type="button" className="ns-btn btn-ghost ns-btn-danger ns-tk-btn" onClick={() => store().archiveAccount(acc.id)}>
            封存
          </button>
        )}
        <button
          type="button"
          className="ns-btn btn-ghost ns-tk-btn"
          aria-pressed={filterAccountId === acc.id}
          onClick={() => void store().setFilter(filterAccountId === acc.id ? null : acc.id)}
        >
          {filterAccountId === acc.id ? "看全部帳" : "只看這個帳戶"}
        </button>
        <span className="note">{archived ? "仍算進總額" : acctLabel(acc, accounts) !== acc.name ? groupLabel(acc.group_key) : ""}</span>
      </div>
    </article>
  );
}
