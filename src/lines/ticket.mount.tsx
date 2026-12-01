/**
 * 售票口線的登記檔・元件與掛點（並行地基・契約 §5.1；增補二）。**只有售票口線改這個檔。**
 *
 * - `desktopView`：桌機頁面元件（`ticket.manifest.ts` 的 `page.status` 是 "open" 才會被畫出來）
 * - `mobileView` ：手機頁面元件（`mobile.status` 是 "open" 才會被畫出來）（車次①整合起是底部第五格，D-票-20；不再收到 `onBack`）
 * - `reload`     ：同步拉到東西／本機被整批換掉之後，重載這條線的畫面狀態（`syncStore` 呼叫）
 * - 選填 `desktopOverlay`／`mobileOverlay`／`globalHotkeyHandlers`：全域浮層與全域快捷鍵（增補二；未通車不生效）
 *
 * 地基階段三個欄位都是 null、選填欄位都不填 ⇒ 集中檔走不到任何一條這條線的分支。
 * 車次①（契約 §3.11）：填 desktopView／mobileView／reload／desktopOverlay／mobileOverlay／sidebarAux／captureTargets；
 * 不填 globalHotkeyHandlers、sidebarTool、calendarDayMarks。
 * 第②階段（②契約 §3.5）起再填 nodeFields／quickJump／routeListAside（整合席）。`desktopView`／`mobileView` 的欄位與值寫同一行（probe 牙齒 9）。
 * 第③階段（③契約 §3.10）：再填 afterPull（整合席）；calendarDayMarks 照舊不填（D-票-32）。
 * 售票口④：再填 tagEntities（帳目、定期帳規則、願望、常用票種的荷札；`ticketTagEntities.ts`）；同步清單列多講願望與常用票種。
 * 此後凍結，只有整合席能改。
 */
import type { LineMount, NodeFieldSpec, SyncRowLabel } from "./types";
import { TicketView, TicketSide, RouteSpendField, TICKET_QUICK_JUMP } from "../ui/ticket/desktop";
import { MobileTicketOffice, RouteSpendAside } from "../ui/ticket/mobile";
import { TicketAgent } from "../ui/ticket/TicketAgent";
import { TICKET_CAPTURE } from "../ui/ticket/capture";
import { useTicketStore } from "../store/ticketStore";
import { useNodeStore } from "../store/nodeStore";
import { useUiStore } from "../store/uiStore";
import { runAtomicNav } from "../store/navHistoryStore";
import { ticketRepo } from "../data/ticketRepository";
import { SYNC_LABEL_FALLBACK } from "../store/syncMergeLabels";
import {
  contractSyncLabel,
  entrySyncLabel,
  repeatSyncLabel,
  templateSyncLabel,
  wishKindSyncLabel,
  wishSyncLabel,
} from "./ticketSyncLabel";
import { TICKET_TAG_ENTITIES } from "./ticketTagEntities";
import { TodayRepeat } from "../ui/ticket/today/TodayRepeat";
import { ticketReportJump } from "./ticketReport";

/**
 * 同步清單列（同步引擎班順手；組字在 `ticketSyncLabel.ts`）：定期帳、帳戶、帳目分類講人話，其餘售票口的表回
 * `SYNC_LABEL_FALLBACK`＝照舊印泛稱（插槽一填就接走整條線的表，回 null 會變成「現在找不到了」）。
 * 帳戶／分類是 #101 整組寫之後補的（沙盒 F-8）：排序競合一次列 N 筆，泛稱「帳戶（74f8）的 position」認不出是哪個。
 * 已刪的查不到＝null（真的不在了）。
 */
async function ticketSyncRowLabel(
  tbl: string,
  rowId: string,
  shell: "desktop" | "mobile",
): Promise<SyncRowLabel | null> {
  if (tbl === "tk_accounts") {
    const list = await ticketRepo.listAccounts();
    const row = list.find((a) => a.id === rowId);
    if (!row) return null;
    const acc = new Map(list.map((a) => [a.id, a.name]));
    return {
      label: `帳戶「${row.name}」`,
      cols: ACCOUNT_COLS,
      fmt: (col, v) => {
        if (col === "auto_pay_account_id") {
          if (v === null || v === undefined) return "（沒有）";
          return typeof v === "string" ? (acc.get(v) ?? "已刪除的帳戶") : null;
        }
        return null;
      },
    };
  }
  if (tbl === "tk_categories") {
    const row = (await ticketRepo.listCategories()).find((c) => c.id === rowId);
    return row ? { label: `分類「${row.name}」`, cols: CATEGORY_COLS } : null;
  }
  // 壬 候車室：種類「買」
  if (tbl === "wr_kinds") {
    const k = (await ticketRepo.listWishKinds()).find((x) => x.id === rowId);
    return k ? wishKindSyncLabel(k) : null;
  }
  if (
    tbl !== "tk_entries" &&
    tbl !== "tk_repeats" &&
    tbl !== "tk_wishes" &&
    tbl !== "tk_templates" &&
    tbl !== "tk_contracts"
  ) {
    return SYNC_LABEL_FALLBACK;
  }
  const [accounts, categories] = await Promise.all([ticketRepo.listAccounts(), ticketRepo.listCategories()]);
  const acc = new Map(accounts.map((a) => [a.id, a.name]));
  const cat = new Map(categories.map((c) => [c.id, c.name]));
  const routeMap = new Map(useNodeStore.getState().routes.map((r) => [r.id, r.name]));
  const look = {
    accountName: (id: string) => acc.get(id) ?? null,
    categoryName: (id: string) => cat.get(id) ?? null,
    routeName: (id: string) => routeMap.get(id) ?? null,
  };
  if (tbl === "tk_entries") {
    const e = await ticketRepo.getEntry(rowId);
    return e ? entrySyncLabel(e, look) : null;
  }
  if (tbl === "tk_contracts") {
    const c = await ticketRepo.getContract(rowId);
    if (!c) return null;
    const base = contractSyncLabel(c, look);
    return {
      ...base,
      open: () =>
        (async () => {
          await useTicketStore.getState().init(shell);
          runAtomicNav(() => {
            const ui = useUiStore.getState();
            if (ui.settingsOpen) ui.setSettingsOpen(false);
            if (shell === "mobile") ui.setMobileTab("ticket");
            else ui.setPage("ticket");
            void useTicketStore.getState().setView("accounts");
            useTicketStore.getState().focusContract(rowId);
          });
        })(),
    };
  }
  // 售票口④：願望「降噪耳機」、常用票種「午餐」
  if (tbl === "tk_wishes") {
    const kinds = await ticketRepo.listWishKinds();
    const knd = new Map(kinds.map((k) => [k.id, k.name]));
    const w = (await ticketRepo.listWishes()).find((x) => x.id === rowId);
    return w ? wishSyncLabel(w, { ...look, wishKindName: (id: string) => knd.get(id) ?? null }) : null;
  }
  if (tbl === "tk_templates") {
    const t = (await ticketRepo.listTemplates()).find((x) => x.id === rowId);
    return t ? templateSyncLabel(t, look) : null;
  }
  const row = (await ticketRepo.listRepeats()).find((r) => r.id === rowId);
  return row ? repeatSyncLabel(row, look) : null;
}

const ACCOUNT_COLS: Readonly<Record<string, string>> = {
  position: "順序",
  name: "名稱",
  group_key: "群組",
  currency: "幣別",
  archived_at: "封存",
  statement_day: "結帳日",
  payment_due_day: "繳款截止日",
  auto_pay_account_id: "預設扣款帳戶",
};
const CATEGORY_COLS: Readonly<Record<string, string>> = { position: "順序", name: "名稱", kind: "收支", parent_id: "上層分類", archived_at: "封存" };

/** 路線側板的「花費」列（②契約 D-票-12、0-11、0-12）；時刻表線另登記 timetable.time，RoutePanel 不改 */
const TICKET_NODE_FIELDS: readonly NodeFieldSpec[] = [
  { id: "ticket.spend", label: "花費", kinds: ["route"], Desktop: RouteSpendField },
];

export const TICKET_MOUNT: LineMount = {
  desktopView: TicketView,
  mobileView: MobileTicketOffice,
  reload: (ctx) => useTicketStore.getState().reload(ctx),
  // 全域代理（回 null、零 DOM）：App 一啟動就 warm（起手三列、帳戶名給捕捉框的落點）＋沙盒除錯入口（0-34）
  desktopOverlay: TicketAgent,
  mobileOverlay: TicketAgent,
  // 書封頁務件（接縫 #50，已在 main；0-12、0-32）
  sidebarAux: TicketSide,
  // 捕捉框「記一筆」（0-7）
  captureTargets: [TICKET_CAPTURE],
  // 第②階段（②契約 §3.5）：路線側板「花費」列（0-11、0-12）、Ctrl+P「帳目」組（0-4、0-19）、手機路線圖列尾小字（0-13）
  nodeFields: TICKET_NODE_FIELDS,
  quickJump: TICKET_QUICK_JUMP,
  routeListAside: RouteSpendAside,
  // 第③階段（③契約 0-6）：同步拉完 ⇒ 重置 3A 舊帳 item 搬移守門，並實體化到期的定期帳（含 0-7 的 reconcile）。reload 只在 tk_* 有變才跑，不適合當觸發
  afterPull: () => {
    ticketRepo.resetItemBackfill?.();
    void useTicketStore.getState().materialize("afterPull");
  },
  // 同步引擎班順手：同步頁清單／toast 的定期帳講人話（其餘表照舊泛稱）
  syncRowLabel: ticketSyncRowLabel,
  // 售票口④（契約 §1）：帳目、定期帳規則掛荷札，荷札頁「別處」列「售票口」一段
  tagEntities: TICKET_TAG_ENTITIES,
  // 售票口④（D-票-72）：今日頁統計列「定期 N 筆 −X」（今天由定期規則記出來、還在的帳；沒有就整段不出）
  todayStats: TodayRepeat,
  // calendarDayMarks 不填（D-票-29；③的 0-2 答 (a)，D-票-32：主線日曆不標超支）
  // ② 運行報告：卡片小元件與表格某一天點下去的去處（D-主-188；跳法在 ticketReport.ts）
  reportJump: ticketReportJump,
};
