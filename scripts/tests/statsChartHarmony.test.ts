/**
 * 《回饋專卷二》第四梯 4B-2 ＆ 4B-3（D-1.47-7）單元測試：
 *   - 4B-2：時刻表統計「沒掛荷札（UNTAGGED_TAG_KEY）」趨勢過濾、「依路線（ROUTE_NOROUTE／ROUTE_NONE）」原地手風琴展開、
 *           運行報告「路線實績排行（含未掛路線臨時車票）」原地展開完成車票明細 ＋ `↗` 跨頁跳路線圖一致性
 *   - 4B-3：運行報告「區間運行趨勢直條圖」三指標刻度與 `isTicketAmountMasked` 隱私遮罩（零高低差洩漏）、
 *           全站統計圖表座標軸骨架與橫向比例條（6px／4px、`--radius-ctl`、8% 墨色底軌、零裸色碼、`prefers-reduced-motion`）規格守門
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { MIN, type TimeCategoryRow } from "../../src/domain/timetable.ts";
import {
  ROUTE_GONE,
  ROUTE_NONE,
  ROUTE_NOROUTE,
  UNTAGGED_TAG_KEY,
  buildRouteTrees,
  buildStats,
  routeKeyOf,
  sortRouteTreeNodes,
  type NodeRoute,
  type RouteTreeNodeInput,
  type StatsSpan,
} from "../../src/domain/timetableStats.ts";
import {
  buildOperationReport,
  buildReportTrendModel,
  sortRouteRanks,
  type ReportFacts,
  type ReportRouteRef,
} from "../../src/domain/report.ts";
import { reportTimeFacts } from "../../src/domain/reportTime.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");

/** 本地 (月, 日, 時, 分) 時間戳（2026 年） */
const L = (m: number, d: number, h = 0, mi = 0): number => new Date(2026, m - 1, d, h, mi).getTime();

const mkSpan = (
  id: string,
  catId: string,
  start: number,
  end: number | null,
  extra: Partial<StatsSpan> = {},
): StatsSpan => ({
  id,
  categoryId: catId,
  start,
  end,
  ack: false,
  estimateMin: null,
  nodeId: null,
  routeId: null,
  tagKeys: [],
  ...extra,
});

const mkCat = (id: string, parent: string | null, name: string, position = 0, colorIdx = 1): TimeCategoryRow => ({
  id,
  parent_id: parent,
  name,
  glyph: null,
  color_idx: colorIdx,
  position,
  default_min: null,
  archived_at: null,
  account_id: null,
  device_id: null,
  created_at: "2026-10-01T00:00:00.000Z",
  updated_at: "2026-10-01T00:00:00.000Z",
  synced_at: null,
  deleted_at: null,
});

const CATS: TimeCategoryRow[] = [
  mkCat("G1", null, "本務", 0, 1),
  mkCat("G2", null, "生活", 1, 5),
  mkCat("c-code", "G1", "寫程式", 0, 2),
  mkCat("c-jp", "G1", "讀日文", 1, 3),
  mkCat("c-walk", "G2", "散步", 0, 6),
];

function isoLocal(day: string, hhmm: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const [hh, mm] = hhmm.split(":").map(Number);
  return new Date(y, m - 1, d, hh, mm, 0).toISOString();
}

describe("4B-2a 時刻表統計 › 荷札占比「沒掛荷札（UNTAGGED_TAG_KEY）」可點擊過濾與 TrendBar.untaggedMs", () => {
  test("buildStats（一般週期與自訂區間）：每個 TrendBar 精準計算 untaggedMs／untaggedCount，排除有荷札、碎塊與待確認", () => {
    assert.equal(UNTAGGED_TAG_KEY, "__untagged__");
    const now = L(11, 18, 21, 0);
    const spans: StatsSpan[] = [
      // 11/17：未掛荷札 60m + 有掛荷札 45m
      mkSpan("d1-untagged", "c-code", L(11, 17, 9, 0), L(11, 17, 10, 0), { tagKeys: [] }),
      mkSpan("d1-tagged", "c-jp", L(11, 17, 10, 0), L(11, 17, 10, 45), { tagKeys: ["日文"] }),
      // 11/18（今天）：未掛荷札 2 塊（30m + 50m = 80m）、有掛荷札 40m、碎塊 30s、待確認 240m
      mkSpan("d2-u1", "c-code", L(11, 18, 8, 0), L(11, 18, 8, 30), { tagKeys: [] }),
      mkSpan("d2-u2", "c-walk", L(11, 18, 13, 0), L(11, 18, 13, 50), { tagKeys: [] }),
      mkSpan("d2-tag", "c-jp", L(11, 18, 15, 0), L(11, 18, 15, 40), { tagKeys: ["日文", "專注"] }),
      mkSpan("d2-tiny", "c-walk", L(11, 18, 16, 0), L(11, 18, 16, 0) + 30_000, { tagKeys: [] }),
      mkSpan("d2-pend", "c-code", L(11, 18, 16, 30), L(11, 18, 20, 30), { tagKeys: [] }),
    ];
    const th = (s: StatsSpan): number | null => (s.id === "d2-pend" ? 180 : null);

    // 1. 單日模式（近 14 天趨勢）
    const dayRes = buildStats({
      spans,
      cats: CATS,
      goals: [],
      period: "day",
      key: "2026-11-18",
      now,
      h: 6,
      weekStart: 1,
      thresholdMin: th,
      routeOf: () => ROUTE_NONE,
    });
    const bar17 = dayRes.trend.find((b) => b.key === "2026-11-17")!;
    const bar18 = dayRes.trend.find((b) => b.key === "2026-11-18")!;
    assert.equal(bar17.untaggedMs, 60 * MIN);
    assert.equal(bar17.untaggedCount, 1);
    assert.equal(bar17.recordedMs, 105 * MIN);
    assert.equal(bar18.untaggedMs, 80 * MIN, "今天未掛荷札只算 d2-u1 + d2-u2 = 80m");
    assert.equal(bar18.untaggedCount, 2);
    assert.equal(bar18.recordedMs, 120 * MIN);

    // 2. 自訂區間模式（custom）同樣具備精準 untaggedMs
    const customRes = buildStats({
      spans,
      cats: CATS,
      goals: [],
      period: "week",
      mode: "custom",
      customRange: { from: "2026-11-17", to: "2026-11-18" },
      key: "2026-11-17",
      now,
      h: 6,
      weekStart: 1,
      thresholdMin: th,
      routeOf: () => ROUTE_NONE,
    });
    assert.equal(customRes.trend.length, 2);
    assert.equal(customRes.trend[0].untaggedMs, 60 * MIN);
    assert.equal(customRes.trend[1].untaggedMs, 80 * MIN);
  });

  test("TagShareRows 與 TrendChart 元件接線：沒掛荷札列升級為 button 並以 UNTAGGED_TAG_KEY 連動單色墨趨勢過濾", () => {
    const tagRowsSrc = readFileSync(path.join(ROOT, "src/ui/timetable/stats/TagShareRows.tsx"), "utf8");
    const trendSrc = readFileSync(path.join(ROOT, "src/ui/timetable/stats/TrendChart.tsx"), "utf8");
    assert.ok(tagRowsSrc.includes("UNTAGGED_TAG_KEY"), "TagShareRows 引用 UNTAGGED_TAG_KEY");
    assert.ok(tagRowsSrc.includes("toggle(UNTAGGED_TAG_KEY)"), "點擊沒掛荷札切換過濾");
    assert.ok(!tagRowsSrc.includes('ns-tt-stats-rname is-static'), "沒掛荷札不再是禁點 static span");
    assert.ok(trendSrc.includes("UNTAGGED_TAG_KEY"), "TrendChart 支援 UNTAGGED_TAG_KEY");
    assert.ok(trendSrc.includes("b.untaggedMs"), "TrendChart 讀取 TrendBar.untaggedMs 繪製單色墨直條");
  });
});

describe("4B-2b 時刻表統計 › 依路線 ROUTE_NOROUTE 與 ROUTE_NONE 原地手風琴展開", () => {
  test("ROUTE_NOROUTE（無路線任務）與 ROUTE_NONE（沒連車票按分類彙總）皆產出嚴格守恆的子樹，支援排序切換與無 nodesByRoute 自動合成", () => {
    const now = L(11, 18, 22, 0);
    const nodeRoutes = new Map<string, NodeRoute>([
      ["T-REAL", { gone: false, routeId: "R-1" }],
      ["T-INBOX-1", { gone: false, routeId: null }],
      ["T-TODAY-2", { gone: false, routeId: null }],
      ["T-GONE", { gone: true, routeId: null }],
    ]);
    const routeOf = (s: StatsSpan): string =>
      routeKeyOf(s, s.nodeId === null ? undefined : nodeRoutes.get(s.nodeId));

    const spans: StatsSpan[] = [
      // 真實路線 R-1：40m · 1 次
      mkSpan("s-r1", "c-code", L(11, 18, 8, 0), L(11, 18, 8, 40), { nodeId: "T-REAL", routeId: "R-1" }),
      // 無路線臨時車票 ROUTE_NOROUTE：T-INBOX-1 (50m · 1 次) + T-TODAY-2 (30m · 2 次) = 80m · 3 次
      mkSpan("s-nr1", "c-code", L(11, 18, 9, 0), L(11, 18, 9, 50), { nodeId: "T-INBOX-1" }),
      mkSpan("s-nr2", "c-jp", L(11, 18, 10, 0), L(11, 18, 10, 15), { nodeId: "T-TODAY-2" }),
      mkSpan("s-nr3", "c-jp", L(11, 18, 10, 20), L(11, 18, 10, 35), { nodeId: "T-TODAY-2" }),
      // 沒連車票 ROUTE_NONE：寫程式 (45m · 1 次) + 散步 (60m · 3 次) = 105m · 4 次
      mkSpan("s-nn1", "c-code", L(11, 18, 13, 0), L(11, 18, 13, 45)),
      mkSpan("s-nn2", "c-walk", L(11, 18, 14, 0), L(11, 18, 14, 20)),
      mkSpan("s-nn3", "c-walk", L(11, 18, 15, 0), L(11, 18, 15, 20)),
      mkSpan("s-nn4", "c-walk", L(11, 18, 16, 0), L(11, 18, 16, 20)),
      // 已刪除無路線車票 ROUTE_GONE：讀日文 25m · 1 次
      mkSpan("s-gone", "c-jp", L(11, 18, 17, 0), L(11, 18, 17, 25), { nodeId: "T-GONE" }),
    ];

    const r1Nodes: RouteTreeNodeInput[] = [
      {
        id: "T-REAL",
        route_id: "R-1",
        parent_id: null,
        kind: "ticket",
        name: "路線車票",
        position: 0,
        status: "todo",
        deleted_at: null,
      },
    ];

    // 情境 A：模擬 timetableStatsStore 僅傳入真實路線 nodesByRoute（未傳 ROUTE_NOROUTE key）
    const storeLikeRes = buildStats({
      spans,
      cats: CATS,
      goals: [],
      period: "day",
      key: "2026-11-18",
      now,
      h: 6,
      weekStart: 1,
      thresholdMin: () => null,
      routeOf,
      nodesByRoute: { "R-1": r1Nodes },
    });

    // ROUTE_NOROUTE 仍自動依 nodeId 建立 2 筆可跳轉的臨時車票明細，時數與次數 100% 守恆
    const noRouteRow = storeLikeRes.routes.find((x) => x.key === ROUTE_NOROUTE)!;
    const noRouteTree = storeLikeRes.routeTrees[ROUTE_NOROUTE];
    assert.ok(noRouteTree && noRouteTree.length === 2);
    assert.equal(noRouteTree.reduce((a, n) => a + n.ms, 0), noRouteRow.ms);
    assert.equal(noRouteTree.reduce((a, n) => a + n.count, 0), noRouteRow.count);
    assert.deepEqual(
      noRouteTree.map((n) => [n.nodeId, n.ms / MIN, n.count, n.isTempTicket]),
      [
        ["T-INBOX-1", 50, 1, true],
        ["T-TODAY-2", 30, 2, true],
      ],
    );
    // 切換依次數排序：T-TODAY-2 (2 次) 排在 T-INBOX-1 (1 次) 前
    assert.deepEqual(
      sortRouteTreeNodes(noRouteTree, "count").map((n) => n.nodeId),
      ["T-TODAY-2", "T-INBOX-1"],
    );

    // ROUTE_NONE 展開為按時刻表分類彙總的子列：散步 (60m · 3 次) + 寫程式 (45m · 1 次)
    const noneRow = storeLikeRes.routes.find((x) => x.key === ROUTE_NONE)!;
    const noneTree = storeLikeRes.routeTrees[ROUTE_NONE];
    assert.ok(noneTree && noneTree.length === 2);
    assert.equal(noneTree.reduce((a, n) => a + n.ms, 0), noneRow.ms);
    assert.equal(noneTree.reduce((a, n) => a + n.count, 0), noneRow.count);
    assert.deepEqual(
      noneTree.map((n) => [n.kind, n.categoryId, n.name, n.ms / MIN, n.count]),
      [
        ["category", "c-walk", "散步", 60, 3],
        ["category", "c-code", "寫程式", 45, 1],
      ],
    );

    // ROUTE_GONE 也具備分類彙總展開，使 RouteList 所有非零列 100% 一致可展開
    const goneTree = storeLikeRes.routeTrees[ROUTE_GONE];
    assert.ok(goneTree && goneTree.length === 1);
    assert.equal(goneTree[0].name, "讀日文");
    assert.equal(goneTree[0].ms, 25 * MIN);

    // 情境 B：傳入 nodesByRoute[ROUTE_NOROUTE] 時直接帶出任務名稱與完成狀態
    const withNamedNoRoute = buildRouteTrees({
      spans,
      cats: CATS,
      period: "day",
      key: "2026-11-18",
      now,
      h: 6,
      weekStart: 1,
      thresholdMin: () => null,
      routeOf,
      nodesByRoute: {
        "R-1": r1Nodes,
        [ROUTE_NOROUTE]: [
          {
            id: "T-INBOX-1",
            route_id: null,
            parent_id: null,
            kind: "ticket",
            name: "整理書桌收件匣票",
            position: 0,
            status: "done",
            deleted_at: null,
          },
          {
            id: "T-TODAY-2",
            route_id: null,
            parent_id: null,
            kind: "ticket",
            name: "買豆漿臨時車票",
            position: 1,
            status: "todo",
            deleted_at: null,
          },
        ],
      },
    });
    assert.deepEqual(
      withNamedNoRoute[ROUTE_NOROUTE].map((n) => [n.name, n.done]),
      [
        ["整理書桌收件匣票", true],
        ["買豆漿臨時車票", false],
      ],
    );

    // RouteList.tsx 不再以 `!special` 擋死展開樹
    const routeListSrc = readFileSync(path.join(ROOT, "src/ui/timetable/stats/RouteList.tsx"), "utf8");
    assert.ok(!routeListSrc.includes("!special ? r.routeTrees"), "RouteList 已解除 !special 展開封鎖");
  });
});

describe("4B-2c ＆ 4B-3a 運行報告 › 路線排行完成車票手風琴明細、區間運行趨勢直條圖與金額隱私遮罩", () => {
  const TODAY = "2026-11-18";
  const ROUTES: Record<string, ReportRouteRef> = {
    r_jp: { id: "r_jp", name: "日文檢定", code: "J", color: "var(--route-preset-1)", lineId: "l1", arrivedOn: null },
    r_dev: { id: "r_dev", name: "私鐵開發", code: "D", color: "var(--route-preset-3)", lineId: "l1", arrivedOn: null },
  };

  function buildSampleReport(period: ReportFacts["period"] = { mode: "7d" }) {
    const now = new Date(isoLocal(TODAY, "20:00")).getTime();
    const time = reportTimeFacts({
      spans: [
        {
          id: "b1",
          categoryId: "c-jp",
          start: new Date(isoLocal(TODAY, "09:00")).getTime(),
          end: new Date(isoLocal(TODAY, "11:30")).getTime(),
          ack: false,
          estimateMin: null,
          nodeId: "n1",
          routeId: "r_jp",
          tagKeys: ["日文"],
        },
        {
          id: "b2",
          categoryId: "c-code",
          start: new Date(isoLocal("2026-11-16", "14:00")).getTime(),
          end: new Date(isoLocal("2026-11-16", "15:00")).getTime(),
          ack: false,
          estimateMin: null,
          nodeId: "n_dev",
          routeId: "r_dev",
          tagKeys: [],
        },
      ],
      threshold: () => null,
      catTop: (id) => ({ id, name: id }),
      from: "2026-10-15",
      today: TODAY,
      dayStartHour: 6,
      now,
    });

    const facts: ReportFacts = {
      today: TODAY,
      dayStartHour: 6,
      weekStart: 1,
      days: 7,
      period,
      routes: ROUTES,
      seals: [
        {
          id: "s1",
          nodeId: "n1",
          name: "讀完 N4 讀解",
          kind: "ticket",
          routeId: "r_jp",
          at: isoLocal(TODAY, "11:35"),
          dueOn: null,
          tagKeys: ["日文"],
        },
        {
          id: "s2",
          nodeId: "n2",
          name: "單字卡複習",
          kind: "ticket",
          routeId: "r_jp",
          at: isoLocal("2026-11-17", "09:20"),
          dueOn: "2026-11-17",
          tagKeys: ["日文"],
        },
        {
          id: "s_temp1",
          nodeId: "n_temp1",
          name: "寄包裹（無路線臨時車票）",
          kind: "ticket",
          routeId: null,
          at: isoLocal(TODAY, "16:10"),
          dueOn: null,
          tagKeys: ["生活"],
        },
        {
          id: "s_temp2",
          nodeId: "n_temp2",
          name: "繳水電費（已刪路線歸入未掛路線）",
          kind: "ticket",
          routeId: "r_deleted",
          at: isoLocal("2026-11-15", "12:00"),
          dueOn: null,
          tagKeys: [],
        },
      ],
      late: [],
      dueSoon: [],
      dueByDay: {},
      time,
      money: {
        decimals: 0,
        budget: null,
        expenses: [
          { id: "e1", day: TODAY, at: isoLocal(TODAY, "12:30"), minor: 12800, category: "教材", routeId: "r_jp" },
          { id: "e2", day: "2026-11-16", at: isoLocal("2026-11-16", "18:00"), minor: 350, category: "餐飲", routeId: null },
        ],
      },
      notes: null,
      yearAgo: null,
      dayNotes: null,
    };

    return buildOperationReport(facts, now);
  }

  test("RouteRankSection 資料與元件：有路線列與 routeId === null 未掛路線列皆附帶倒序完成車票明細，支援原地展開與真實路線 ↗ 跳轉", () => {
    const rep = buildSampleReport({ mode: "7d" });

    const jpRank = rep.routeRanks.find((r) => r.routeId === "r_jp")!;
    const tempRank = rep.routeRanks.find((r) => r.routeId === null)!;
    const devRank = rep.routeRanks.find((r) => r.routeId === "r_dev")!;

    assert.ok(jpRank && tempRank && devRank);
    assert.deepEqual(
      jpRank.completedItems?.map((it) => [it.day, it.nodeId, it.name]),
      [
        ["2026-11-18", "n1", "讀完 N4 讀解"],
        ["2026-11-17", "n2", "單字卡複習"],
      ],
    );
    assert.deepEqual(
      tempRank.completedItems?.map((it) => [it.day, it.nodeId, it.routeId]),
      [
        ["2026-11-18", "n_temp1", null],
        ["2026-11-15", "n_temp2", null],
      ],
      "routeId === null 與已刪路線之臨時車票皆完整收錄於未掛路線排行明細",
    );
    assert.deepEqual(devRank.completedItems, [], "僅有時數無蓋済車票的路線亦具備空陣列明細不報錯");

    // sortRouteRanks 切換排序基準後仍保留 completedItems
    const byTime = sortRouteRanks(rep.routeRanks, "time");
    assert.equal(byTime.find((x) => x.routeId === null)?.completedItems?.length, 2);

    const secSrc = readFileSync(path.join(ROOT, "src/ui/report/ReportHistorySections.tsx"), "utf8");
    assert.ok(secSrc.includes("ns-rp-rank-hit") && secSrc.includes("aria-expanded={isOpen}"), "所有排行項目皆為可展開按鈕");
    assert.ok(secSrc.includes("ns-iconbtn ns-rp-rank-jump") && secSrc.includes("goRoute(row.routeId!, shell)"), "真實路線列右側獨立 ↗ 按鈕");
    assert.ok(secSrc.includes("goNode(it.nodeId, shell)"), "展開明細內點擊車票可 goNode");
  });

  test("OperationReport.days 與 buildReportTrendModel：單日 1 筆不畫趨勢圖、多日由舊到新升冪，三指標刻度整齊且金額遮罩零高低差洩漏", () => {
    const singleDayRep = buildSampleReport({ mode: "today" });
    assert.equal(singleDayRep.days.length, 1);

    const weekRep = buildSampleReport({ mode: "7d" });
    assert.equal(weekRep.days.length, 7);
    assert.equal(weekRep.days[0].day, "2026-11-12", "最左為最舊日");
    assert.equal(weekRep.days[6].day, "2026-11-18", "最右為最新日（今日）");
    assert.equal(weekRep.days[6].isToday, true);

    // 1. 車票済刻度：整數刻度、零小數
    const sealsModel = buildReportTrendModel(weekRep.days, "seals");
    assert.equal(sealsModel.masked, false);
    assert.ok(sealsModel.ticks.every((t) => /^\d+$/.test(t.label)), "車票済 Y 軸皆為整數");
    assert.equal(sealsModel.ticks[0].isBase, true);
    assert.equal(sealsModel.bars[6].rawValue, 2);

    // 2. 投入時數刻度：與時刻表 TrendChart 同規（0、Nh）
    const timeModel = buildReportTrendModel(weekRep.days, "time");
    assert.equal(timeModel.ticks[0].label, "0");
    assert.ok(timeModel.ticks.slice(1).every((t) => /^\d+h$/.test(t.label)), "時數 Y 軸為 Nh 格式");
    assert.equal(timeModel.bars[6].formattedValue, "2h30m");

    // 3. 相關支出（未遮罩）：破萬簡寫「萬」，保留真實高低比例
    const moneyOpen = buildReportTrendModel(weekRep.days, "money", { decimals: 0, masked: false });
    assert.equal(moneyOpen.masked, false);
    assert.ok(moneyOpen.ticks.some((t) => t.label.includes("萬")), "12,800 支出自動採用萬級簡潔刻度");
    assert.ok(moneyOpen.bars[6].ratio > moneyOpen.bars[4].ratio, "未遮罩時 12,800 日高於 350 日");
    assert.equal(moneyOpen.bars[0].ratio, 0, "未遮罩時 0 支出日高度為 0");

    // 4. 相關支出（開啟 isTicketAmountMasked）：Y 軸刻度與讀數全為 ****，且所有直條高度完全一致（不洩漏高低差與零值日）
    const moneyMasked = buildReportTrendModel(weekRep.days, "money", { decimals: 0, masked: true });
    assert.equal(moneyMasked.masked, true);
    assert.ok(moneyMasked.ticks.every((t) => t.label === "****"), "開啟遮罩時 Y 軸所有刻度皆為 ****");
    assert.ok(moneyMasked.bars.every((b) => b.formattedValue === "****" && b.rawValue === 0 && b.masked), "讀數與原值完全遮罩");
    const uniqueRatios = new Set(moneyMasked.bars.map((b) => b.ratio));
    assert.equal(uniqueRatios.size, 1, "開啟遮罩時 $0、$350、$12,800 各日直條高度 100% 相同，絕不洩漏高低差");
  });
});

describe("4B-3b 全站統計圖表座標軸骨架、橫向比例條規格（6px／4px）與零裸色碼守門", () => {
  test("report.css、statsPeriod.css 與 timetable.css 統計節：零裸色碼、tabular-nums、比例條高度 6px／4px 與 prefers-reduced-motion", () => {
    const reportCss = readFileSync(path.join(ROOT, "src/ui/report/report.css"), "utf8");
    const statsPeriodCss = readFileSync(path.join(ROOT, "src/ui/timetable/stats/statsPeriod.css"), "utf8");
    const timetableCss = readFileSync(path.join(ROOT, "src/ui/timetable/timetable.css"), "utf8");
    const statsStart = timetableCss.indexOf("\n.ns-tt-stats {");
    const statsEnd = timetableCss.indexOf("/* ═══ §K 週視圖");
    const statsSection = statsStart >= 0 && statsEnd > statsStart ? timetableCss.slice(statsStart, statsEnd) : "";

    const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
    const bareColorRe = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(/;

    assert.equal(bareColorRe.test(stripComments(reportCss)), false, "report.css 嚴禁裸色碼");
    assert.equal(bareColorRe.test(stripComments(statsPeriodCss)), false, "statsPeriod.css 嚴禁裸色碼");
    assert.equal(bareColorRe.test(stripComments(statsSection)), false, "timetable.css 統計區嚴禁裸色碼");

    // 檢查標準控件比例尺：軌道高 6px（緊湊微條 4px）、--radius-ctl、8% 墨色底軌
    assert.ok(reportCss.includes("color-mix(in srgb, var(--color-ink) 8%, transparent)"), "report.css 比例條採用標準 8% 墨色底軌");
    assert.ok(statsSection.includes("color-mix(in srgb, var(--color-ink) 8%, transparent)"), "timetable.css 統計比例條採用標準 8% 墨色底軌");
    assert.ok(reportCss.includes(".ns-rp-rank-row .rk-bar") && reportCss.includes("height: 6px;"), "RouteRankSection .rk-bar 軌道高 6px");
    assert.ok(reportCss.includes(".ns-rp-row .tb { height: 4px; }"), "每日實績表格緊湊微條高 4px");
    assert.ok(statsSection.includes(".ns-tt-stats-rkbar") && statsSection.includes("height: 6px;"), "RouteList .rk-bar 軌道高 6px");
    assert.ok(statsSection.includes("tabular-nums") && reportCss.includes("tabular-nums"), "雙圖表座標軸皆啟用 tabular-nums");
    assert.ok(reportCss.includes("@media (prefers-reduced-motion: reduce)"), "report.css 支援 prefers-reduced-motion");
  });
});

describe("[P1-4] timetableStatsStore · useTagStore.subscribe 荷札索引重載不過濾誤清守門", () => {
  test("荷札索引重載時保留 UNTAGGED_TAG_KEY、既有荷札與虛資料夾前綴，僅在荷札真正刪除且無子項時清空 filter", async () => {
    const MINI_STORE = `
      function mk(init) {
        let s = init; const ls = new Set();
        return {
          getState: () => s,
          setState: (p) => { const prev = s; s = { ...s, ...(typeof p === "function" ? p(s) : p) }; for (const l of ls) l(s, prev); },
          subscribe: (l) => { ls.add(l); return () => ls.delete(l); },
        };
      }
    `;
    const dataUrl = (src: string) => "data:text/javascript," + encodeURIComponent(src);
    const FAKE_TAG_STORE = `${MINI_STORE}
      export const useTagStore = mk({ index: null, async loadIndex() {} });
    `;
    const FAKE_NODE_STORE = `${MINI_STORE}
      export const useNodeStore = mk({ tree: { byId: {} }, routes: [] });
    `;
    const FAKE_TT_STORE = `${MINI_STORE}
      export function timetableShell() { return "desktop"; }
      export const useTimetableStore = mk({ ready: true, rev: 0, longRunMaxMin: 180, linkInfo: {}, categories: [] });
    `;
    const FAKE_UI_STORE = `${MINI_STORE}
      export const useUiStore = mk({ dayStartHour: 6, weekStart: 1 });
    `;
    const FAKE_TT_REPO = `export const timetableRepo = { async listBlocksSlim() { return []; }, async listGoals() { return []; }, async listStatTopics() { return []; } };`;
    const FAKE_DATA = `export const nodeRepo = { async getNode() { return null; }, async listNodesByRoute() { return []; } }; export const settingsRepo = { async get() { return null; }, async set() {} };`;

    registerHooks({
      resolve(specifier, context, nextResolve) {
        const parent = context.parentURL ?? "";
        if (parent.includes("/src/store/timetableStatsStore")) {
          if (specifier === "./tagStore") return { url: dataUrl(FAKE_TAG_STORE), shortCircuit: true };
          if (specifier === "./nodeStore") return { url: dataUrl(FAKE_NODE_STORE), shortCircuit: true };
          if (specifier === "./timetableStore") return { url: dataUrl(FAKE_TT_STORE), shortCircuit: true };
          if (specifier === "./uiStore") return { url: dataUrl(FAKE_UI_STORE), shortCircuit: true };
          if (specifier === "../data/timetableRepository") return { url: dataUrl(FAKE_TT_REPO), shortCircuit: true };
          if (specifier === "../data") return { url: dataUrl(FAKE_DATA), shortCircuit: true };
        }
        if (parent.includes("/src/") && specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) {
          return nextResolve(specifier + ".ts", context);
        }
        return nextResolve(specifier, context);
      },
    });

    const { useTimetableStatsStore } = await import("../../src/store/timetableStatsStore.ts");
    const { useTagStore } = await import(dataUrl(FAKE_TAG_STORE));

    // 1) 點選「沒掛荷札」（UNTAGGED_TAG_KEY）後，useTagStore 換新 index 不得誤清 filter
    useTimetableStatsStore.getState().setFilter({ kind: "tag", id: UNTAGGED_TAG_KEY });
    useTagStore.setState({ index: { byKey: { "學習/日文": { id: "t1", name: "學習/日文" } } } });
    assert.deepEqual(
      useTimetableStatsStore.getState().filter,
      { kind: "tag", id: UNTAGGED_TAG_KEY },
      "荷札索引重載後『沒掛荷札』過濾必須保留",
    );

    // 2) 點選僅作為階層前綴存在的虛資料夾荷札（如 "學習"，byKey 僅含 "學習/日文"），重載後亦須保留
    useTimetableStatsStore.getState().setFilter({ kind: "tag", id: "學習" });
    useTagStore.setState({ index: { byKey: { "學習/日文": { id: "t1", name: "學習/日文" } } } });
    assert.deepEqual(
      useTimetableStatsStore.getState().filter,
      { kind: "tag", id: "學習" },
      "虛資料夾前綴仍存在子荷札時過濾必須保留",
    );

    // 3) 真正已刪除且無任何子項的荷札，重載後自動清空為 null
    useTimetableStatsStore.getState().setFilter({ kind: "tag", id: "已刪荷札" });
    useTagStore.setState({ index: { byKey: { "學習/日文": { id: "t1", name: "學習/日文" } } } });
    assert.equal(useTimetableStatsStore.getState().filter, null, "已刪除荷札正常清掉過濾");
  });
});
