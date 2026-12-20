/**
 * v1.49 第三梯（3A-1～3A-3）：旅客筆記・日記「連續時間流手札」單元測試
 * 跑法：node --experimental-strip-types --test scripts/tests/diaryStream.test.ts
 *
 * 涵蓋：
 *   1. 純函式視圖組裝（空庫首發 EmptyState、今日無日記輕盈引導列、空日完全略過、過去空日補記織入時間流、跨年／昨前天標頭）
 *   2. Repository（MemoryNoteRepository 與 SqliteNoteRepository 雙實作同套驗證）：
 *      完整日分頁絕不切斷同日多篇、`beforeDay` 續載、`throughDay` 跨頁跳轉載入、`listDiary` 單日查詢相容
 *   3. notesStore 時間流狀態機：
 *      分段續載與 `reloadDiary` 深度保持、過去空日選日自動展開補記草稿 vs 箭頭單純翻日、同日再記一篇、
 *      `focusDiaryDayQuiet` 靜默同步不關草稿、搜尋命中跨頁跳轉、改日期與刪除復原（6 秒 Toast Undo）
 *   4. `diary-stream.css` 視覺規範守門（零裸色碼、零 `--seal`、零紙面 `--gold`、含 `prefers-reduced-motion`）
 */
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const FAKE_DB = `
export function getDb() {
  const d = globalThis.__diaryStreamDb;
  if (!d) throw new Error("測試未掛載 __diaryStreamDb");
  return Promise.resolve(d);
}
export function uuid() { return crypto.randomUUID(); }
export function nowUtcIso() {
  globalThis.__diaryFakeClock = (globalThis.__diaryFakeClock ?? Date.parse("2026-12-15T04:00:00.000Z")) + 1000;
  return new Date(globalThis.__diaryFakeClock).toISOString();
}
`;

const FAKE_SYNC = `
export function newWriteBatch() { return { stmts: [], ops: [] }; }
export async function runWriteBatch(db, stmts, ops) { db.runBatch(stmts, ops); }
export async function ensureSyncTables() { return false; }
`;

const FAKE_DATA_INDEX = `
export const nodeRepo = {
  getNode: async () => null,
  listInboxTickets: async () => [],
  listSidebar: async () => ({ lines: [], routes: [], stations: [] }),
  listRouteTree: async () => [],
  listOccurrences: async () => [],
  listWorkLogs: async () => [],
};
`;

const STORE_FAKES: Record<string, string> = {
  "../data": FAKE_DATA_INDEX,
  "../data/noteRepo": `export const noteRepo = new Proxy({}, { get: (_, k) => { const r = globalThis.__diaryNoteRepo; const v = r[k]; return typeof v === "function" ? v.bind(r) : v; } });`,
  "../data/tagRepo": `export const tagRepo = {};`,
  "../ui/common/deleteNodeFlow": `export async function confirmAndDeleteNode() {}`,
  "../ui/notes/footprintBlocks": `export const dayBlocksProvider = null;`,
  "../lines/runtime": `export function lineCaptureTargets() { return []; }`,
  "../lib/shell": `export function isMobileShell() { return false; }`,
  "./nodeStore": `export const useNodeStore = { getState: () => ({ liveRoutes: [], error: null, refresh: async () => {}, refreshSerials: async () => {} }) };`,
  "./tagStore": `export const useTagStore = { getState: () => ({ index: { ents: [], byKey: {} }, back: null, loadIndex: async () => {}, reload: async () => {}, syncNoteTags: async (id, body) => { globalThis.__diarySyncedTags.push({ id, body }); } }), setState() {} };`,
  "./uiStore": `export const useUiStore = { getState: () => ({
    dayStartHour: 6,
    weekStart: 1,
    confirm: null,
    routeDialog: null,
    completeCardFor: null,
    settingsOpen: false,
    quickJumpOpen: false,
    hotkeyGuideOpen: false,
    readLastNav: () => ({}),
    writeLastNav: () => {},
    bumpCalendarMarks: () => { globalThis.__diaryCalBumps = (globalThis.__diaryCalBumps ?? 0) + 1; },
    showToast: (t) => { globalThis.__diaryToasts.push(t); },
  }) };`,
};

const dataUrl = (src: string) => "data:text/javascript," + encodeURIComponent(src);

registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL;
    if (parent !== undefined && parent.includes("/src/")) {
      if (specifier === "../lib/db" || specifier === "../../lib/db") {
        return { url: dataUrl(FAKE_DB), shortCircuit: true };
      }
      if (specifier === "./syncRepository" && parent.includes("/src/data/")) {
        return { url: dataUrl(FAKE_SYNC), shortCircuit: true };
      }
      if (specifier === "./index" && parent.includes("/src/data/")) {
        return { url: dataUrl(FAKE_DATA_INDEX), shortCircuit: true };
      }
      if (parent.includes("/src/store/notesStore") && STORE_FAKES[specifier]) {
        return { url: dataUrl(STORE_FAKES[specifier]), shortCircuit: true };
      }
      if (specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) {
        try {
          return nextResolve(specifier + ".ts", context);
        } catch {
          return nextResolve(specifier + "/index.ts", context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const {
  buildDiaryStreamView,
  compareDiaryStreamEntries,
  computeDiaryWeekGridWindow,
  diaryDayHeading,
  diaryStreamDraftLabel,
  diaryTocExcerpt,
  diaryTocLabel,
  diaryWeekGridDays,
  diaryWeekGridRange,
  excerpt,
  groupDiaryTocByMonth,
  toDiaryHit,
} = await import("../../src/domain/notes.ts");
const { addDays, todayKey } = await import("../../src/lib/date.ts");
const { MemoryNoteRepository } = await import("../../src/data/memoryNoteRepository.ts");
const { SqliteNoteRepository } = await import("../../src/data/sqliteNoteRepository.ts");
const { registerStashedDiaryDraftFlush, useNotesStore } = await import("../../src/store/notesStore.ts");

type ToastEntry = { message: string; actionLabel?: string; onAction?: () => void };
const g = globalThis as Record<string, unknown>;

function makeSqliteDb() {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = OFF");
  const dir = path.join(ROOT, "src-tauri/migrations");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) {
    raw.exec(readFileSync(path.join(dir, f), "utf8"));
  }
  const bind = (args: unknown[] = []) =>
    Object.fromEntries(args.map((v, i) => ["$" + (i + 1), v])) as Record<string, never>;
  return {
    raw,
    async select(sql: string, args?: unknown[]) {
      return raw.prepare(sql).all(bind(args)).map((r) => ({ ...r }));
    },
    async execute(sql: string, args?: unknown[]) {
      raw.prepare(sql).run(bind(args));
      return { rowsAffected: 0 };
    },
    runBatch(stmts: { sql: string; args: unknown[] }[]) {
      raw.exec("BEGIN");
      try {
        for (const st of stmts) raw.prepare(st.sql).run(bind(st.args));
        raw.exec("COMMIT");
      } catch (e) {
        raw.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

function makeDummyNodeRepo() {
  return {
    getNode: async () => null,
    listInboxTickets: async () => [],
    listSidebar: async () => ({ lines: [], routes: [], stations: [] }),
    listRouteTree: async () => [],
    listOccurrences: async () => [],
    listWorkLogs: async () => [],
  };
}

/* ═══ 一、純函式視圖組裝與日付標頭 ═══ */

describe("buildDiaryStreamView & diaryDayHeading", () => {
  const today = "2026-12-15";

  test("全庫零日記且未開草稿、聚焦今天 ⇒ isFirstEmpty=true", () => {
    const view = buildDiaryStreamView({
      entries: [],
      today,
      diaryDay: today,
      draftOpen: false,
      draftDay: today,
      hasMore: false,
    });
    assert.equal(view.isFirstEmpty, true);
    assert.equal(view.showTodayCompactPrompt, false);
    assert.deepEqual(view.sections, []);
  });

  test("今天尚無日記、但有歷史手札 ⇒ 頂端顯示輕盈引導列，過去沒寫日記的日子完全略過", () => {
    const entries = [
      { id: "e1", entry_date: "2026-12-14" },
      { id: "e2", entry_date: "2026-12-10" },
      { id: "e3", entry_date: "2026-12-10" },
      { id: "e4", entry_date: "2025-12-30" },
    ];
    const view = buildDiaryStreamView({
      entries,
      today,
      diaryDay: today,
      draftOpen: false,
      draftDay: today,
      hasMore: false,
    });
    assert.equal(view.isFirstEmpty, false);
    assert.equal(view.showTodayCompactPrompt, true);
    // 12/13、12/12、12/11 等空白日完全略過
    assert.deepEqual(
      view.sections.map((s) => ({ day: s.day, count: s.entries.length })),
      [
        { day: "2026-12-14", count: 1 },
        { day: "2026-12-10", count: 2 },
        { day: "2025-12-30", count: 1 },
      ],
    );
  });

  test("過去空日展開補記草稿或箭頭翻日 ⇒ 依日期順序織入時間流對應位置", () => {
    const entries = [
      { id: "a", entry_date: "2026-12-14" },
      { id: "b", entry_date: "2026-12-08" },
    ];
    const withBackfillDraft = buildDiaryStreamView({
      entries,
      today,
      diaryDay: "2026-12-11",
      draftOpen: true,
      draftDay: "2026-12-11",
      hasMore: false,
    });
    assert.deepEqual(
      withBackfillDraft.sections.map((s) => s.day),
      ["2026-12-14", "2026-12-11", "2026-12-08"],
    );
    assert.equal(withBackfillDraft.sections[1]?.hasDraft, true);
    assert.equal(withBackfillDraft.sections[1]?.isEmptyBackfillPrompt, false);

    const withStepOnly = buildDiaryStreamView({
      entries,
      today,
      diaryDay: "2026-12-11",
      draftOpen: false,
      draftDay: today,
      hasMore: false,
    });
    assert.deepEqual(
      withStepOnly.sections.map((s) => s.day),
      ["2026-12-14", "2026-12-11", "2026-12-08"],
    );
    assert.equal(withStepOnly.sections[1]?.hasDraft, false);
    assert.equal(withStepOnly.sections[1]?.isEmptyBackfillPrompt, true);
  });

  test("diaryDayHeading 與 diaryStreamDraftLabel：今天／昨天／前天／跨年標示正確", () => {
    assert.deepEqual(diaryDayHeading("2026-12-15", "2026-12-15"), {
      dateText: "12月15日",
      weekdayText: "週二",
      relBadge: "今天",
      yearText: null,
    });
    assert.equal(diaryDayHeading("2026-12-14", "2026-12-15").relBadge, "昨天");
    assert.equal(diaryDayHeading("2026-12-13", "2026-12-15").relBadge, "前天");
    assert.equal(diaryDayHeading("2026-12-12", "2026-12-15").relBadge, null);

    // 跨年昨天同時保留「昨天」與「2025年」
    const crossYearYesterday = diaryDayHeading("2025-12-31", "2026-01-01");
    assert.equal(crossYearYesterday.relBadge, "昨天");
    assert.equal(crossYearYesterday.yearText, "2025年");

    assert.equal(diaryStreamDraftLabel("2026-12-15", "2026-12-15", 0), "今天的日記");
    assert.equal(diaryStreamDraftLabel("2026-12-15", "2026-12-15", 1), "今天的日記 · 再記一篇");
    assert.equal(diaryStreamDraftLabel("2026-10-02", "2026-12-15", 0), "補記 10月2日");
    assert.equal(diaryStreamDraftLabel("2026-10-02", "2026-12-15", 2), "補記 10月2日 · 再記一篇");
  });
});

/* ═══ 二、Repository 分段時間流查詢（Memory ＋ SQLite 雙實作） ═══ */

for (const impl of ["memory", "sqlite"] as const) {
  describe(`NoteRepository.listDiaryStream (${impl})`, () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let repo: any;

    beforeEach(() => {
      g.__diaryFakeClock = Date.parse("2026-12-15T04:00:00.000Z");
      if (impl === "memory") {
        repo = new MemoryNoteRepository(makeDummyNodeRepo() as never, { seed: false });
      } else {
        g.__diaryStreamDb = makeSqliteDb();
        repo = new SqliteNoteRepository();
      }
    });

    test("以完整有日記日分頁、絕不切斷同日多篇，且嚴格遵守 entry_date DESC, noted_at ASC, created_at ASC", async () => {
      const baseDay = "2026-12-15";
      // 建立 23 個有寫日記的日子（中間故意跳過空日：每 2 天寫一次）
      const writtenDays = Array.from({ length: 23 }, (_, i) => addDays(baseDay, -i * 2));
      // 最新日（index 0）寫 2 篇（先寫晚上的 notedAt 再寫早上的 notedAt，測同日 ASC 排序）
      await repo.create({
        kind: "diary",
        entryDate: writtenDays[0],
        notedAt: "2026-12-15T13:30:00.000Z",
        body: "最新日・晚篇",
        inbox: false,
      });
      await repo.create({
        kind: "diary",
        entryDate: writtenDays[0],
        notedAt: "2026-12-15T01:15:00.000Z",
        body: "最新日・早篇",
        inbox: false,
      });

      // 中間第 2..19 個有日記日各 1 篇
      for (let i = 1; i < 19; i++) {
        await repo.create({
          kind: "diary",
          entryDate: writtenDays[i],
          notedAt: `${writtenDays[i]}T10:00:00.000Z`,
          body: `第 ${i + 1} 日`,
          inbox: false,
        });
      }

      // 第 20 個有日記日（index 19，即第一頁邊界最舊日）故意連寫 4 篇！絕不可被分頁切斷！
      const boundaryDay = writtenDays[19]!;
      for (let p = 0; p < 4; p++) {
        await repo.create({
          kind: "diary",
          entryDate: boundaryDay,
          notedAt: `${boundaryDay}T0${p + 6}:00:00.000Z`,
          body: `邊界日第 ${p + 1} 篇`,
          inbox: false,
        });
      }

      // 更早的 3 個有日記日（index 20..22）
      for (let i = 20; i < 23; i++) {
        await repo.create({
          kind: "diary",
          entryDate: writtenDays[i],
          notedAt: `${writtenDays[i]}T12:00:00.000Z`,
          body: `更早第 ${i + 1} 日`,
          inbox: false,
        });
      }

      // 另混入一般筆記與已軟刪日記，確認不污染時間流
      await repo.create({ kind: "note", body: "一般筆記", inbox: false });
      const deleted = await repo.create({
        kind: "diary",
        entryDate: writtenDays[2],
        notedAt: `${writtenDays[2]}T09:00:00.000Z`,
        body: "已刪日記",
        inbox: false,
      });
      await repo.softDelete(deleted.id);

      // 第一頁（預設 limitDays = 20）
      const page1 = await repo.listDiaryStream();
      assert.equal(page1.hasMore, true);
      const page1Days = Array.from(new Set(page1.items.map((x: { entry_date: string }) => x.entry_date)));
      assert.equal(page1Days.length, 20);
      assert.deepEqual(page1Days, writtenDays.slice(0, 20));

      // 最新日同日兩篇由早到晚
      const latestItems = page1.items.filter((x: { entry_date: string }) => x.entry_date === writtenDays[0]);
      assert.deepEqual(
        latestItems.map((x: { body: string }) => x.body),
        ["最新日・早篇", "最新日・晚篇"],
      );

      // 邊界日 4 篇全數完整載入不切斷，且由早到晚
      const boundaryItems = page1.items.filter((x: { entry_date: string }) => x.entry_date === boundaryDay);
      assert.deepEqual(
        boundaryItems.map((x: { body: string }) => x.body),
        ["邊界日第 1 篇", "邊界日第 2 篇", "邊界日第 3 篇", "邊界日第 4 篇"],
      );

      // 整批嚴格符合 compareDiaryStreamEntries
      const expectedSorted = [...page1.items].sort(compareDiaryStreamEntries);
      assert.deepEqual(
        page1.items.map((x: { id: string }) => x.id),
        expectedSorted.map((x: { id: string }) => x.id),
      );

      // 第二頁（beforeDay: boundaryDay）無縫接續剩下 3 天
      const page2 = await repo.listDiaryStream({ beforeDay: boundaryDay });
      assert.equal(page2.hasMore, false);
      assert.deepEqual(
        page2.items.map((x: { entry_date: string }) => x.entry_date),
        writtenDays.slice(20, 23),
      );

      // 既有單日查詢 listDiary 100% 保持原樣
      const singleBoundary = await repo.listDiary(boundaryDay);
      assert.equal(singleBoundary.length, 4);
      assert.equal(singleBoundary[0].body, "邊界日第 1 篇");
    });

    test("throughDay 比 limitDays 最舊日更早時，自動延伸涵蓋至 throughDay 且不斷裂", async () => {
      const days = Array.from({ length: 12 }, (_, i) => addDays("2026-12-15", -i * 3));
      for (const d of days) {
        await repo.create({
          kind: "diary",
          entryDate: d,
          notedAt: `${d}T08:00:00.000Z`,
          body: `日記 ${d} A`,
          inbox: false,
        });
        await repo.create({
          kind: "diary",
          entryDate: d,
          notedAt: `${d}T20:00:00.000Z`,
          body: `日記 ${d} B`,
          inbox: false,
        });
      }

      // limitDays=4 原只涵蓋 days[0..3]，指定 throughDay=days[8] 應一路載入 days[0..8]（共 9 天 × 2 篇 = 18 篇）
      const jumped = await repo.listDiaryStream({ limitDays: 4, throughDay: days[8] });
      assert.equal(jumped.hasMore, true); // days[9..11] 仍在更早處
      assert.equal(jumped.items.length, 18);
      assert.equal(jumped.items[0].entry_date, days[0]);
      assert.equal(jumped.items[jumped.items.length - 1].entry_date, days[8]);

      // throughDay 早於全庫最舊日記時，hasMore 應為 false
      const jumpedAll = await repo.listDiaryStream({ limitDays: 4, throughDay: "2020-01-01" });
      assert.equal(jumpedAll.hasMore, false);
      assert.equal(jumpedAll.items.length, 24);
    });
  });
}

/* ═══ 三、notesStore 時間流狀態機整合測試 ═══ */

describe("notesStore diary stream state machine", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let repo: any;
  let today: string;
  const toasts = (): ToastEntry[] => g.__diaryToasts as ToastEntry[];

  beforeEach(async () => {
    // 對齊《經驗筆記》防跨日落差鐵則：notesStore 內部以 todayKey(6) 讀當下時鐘，FAKE_DB 時鐘須同步錨定 Date.now()
    g.__diaryFakeClock = Date.now();
    g.__diaryStreamDb = makeSqliteDb();
    repo = new SqliteNoteRepository();
    g.__diaryNoteRepo = repo;
    g.__diaryToasts = [];
    g.__diarySyncedTags = [];
    today = todayKey(6);
    await useNotesStore.getState().reload({ wiped: true, changed: [] });
  });

  test("過去空日選日自動展開補記草稿 vs 箭頭翻日不開草稿；存檔後織入時間流並支援同日再記一篇", async () => {
    const d1 = addDays(today, -1);
    const d3 = addDays(today, -3);
    const d6 = addDays(today, -6);

    await repo.create({
      kind: "diary",
      entryDate: d1,
      notedAt: `${d1}T09:00:00.000Z`,
      body: "昨天早上的紀錄",
      inbox: false,
    });
    await repo.create({
      kind: "diary",
      entryDate: d6,
      notedAt: `${d6}T21:00:00.000Z`,
      body: "六天前的紀錄",
      inbox: false,
    });

    const st = useNotesStore.getState();
    await st.loadDiary();
    assert.deepEqual(
      useNotesStore.getState().diaryEntries.map((x) => x.entry_date),
      [d1, d6],
    );

    // 1. 頁首 ‹ 箭頭翻到過去空日（d2）：不自動打開草稿，讓鍵盤 ←/→ 可連續翻日
    const d2 = addDays(today, -2);
    await useNotesStore.getState().setDiaryDay(d2);
    assert.equal(useNotesStore.getState().diaryDay, d2);
    assert.equal(useNotesStore.getState().diaryDraftOpen, false);

    // 2. 點選側欄方格或日期挑選器選過去空日（d3, openBackfillIfEmpty: true）：自動打開該日補記草稿
    const tickBefore = useNotesStore.getState().diaryJumpTick;
    await useNotesStore.getState().setDiaryDay(d3, { openBackfillIfEmpty: true });
    assert.equal(useNotesStore.getState().diaryDay, d3);
    assert.equal(useNotesStore.getState().diaryDraftOpen, true);
    assert.equal(useNotesStore.getState().diaryDraftDay, d3);
    assert.ok(useNotesStore.getState().diaryJumpTick > tickBefore);

    // 3. 期間若使用者點看另一篇觸發 focusDiaryDayQuiet(d1)，不關草稿、不改 diaryDraftDay、不遞增 jumpTick
    const quietTick = useNotesStore.getState().diaryJumpTick;
    useNotesStore.getState().focusDiaryDayQuiet(d1);
    assert.equal(useNotesStore.getState().diaryDay, d1);
    assert.equal(useNotesStore.getState().diaryDraftOpen, true);
    assert.equal(useNotesStore.getState().diaryDraftDay, d3);
    assert.equal(useNotesStore.getState().diaryJumpTick, quietTick);

    // 4. 儲存補記草稿：精準寫入 d3 並依日期 DESC 織入 [d1, d3, d6]
    const savedBackfillId = await useNotesStore.getState().saveDiaryDraft({
      title: "補記三天前",
      body: "散步買咖啡 #日常",
    });
    assert.ok(savedBackfillId);
    assert.equal(useNotesStore.getState().diaryDraftOpen, false);
    assert.deepEqual(
      useNotesStore.getState().diaryEntries.map((x) => x.entry_date),
      [d1, d3, d6],
    );

    // 5. 同日「＋ 再記一篇」：在 d1 再開草稿並存檔，d1 兩篇維持早→晚順序
    useNotesStore.getState().openDiaryDraft(d1);
    assert.equal(useNotesStore.getState().diaryDraftOpen, true);
    assert.equal(useNotesStore.getState().diaryDraftDay, d1);
    const secondId = await useNotesStore.getState().saveDiaryDraft({
      body: "昨天補記的第二篇",
    });
    assert.ok(secondId);

    const d1Entries = useNotesStore.getState().diaryEntries.filter((x) => x.entry_date === d1);
    assert.deepEqual(
      d1Entries.map((x) => x.body),
      ["昨天早上的紀錄", "昨天補記的第二篇"],
    );
  });

  test("分段續載、reloadDiary 深度保持、openDiaryHit 跨頁定位、改日期與刪除復原", async () => {
    // 建立 25 個不同日期的日記（超過預設 20 日分頁）
    const days = Array.from({ length: 25 }, (_, i) => addDays(today, -(i + 1)));
    const idsByDay = new Map<string, string>();
    for (const d of days) {
      const row = await repo.create({
        kind: "diary",
        entryDate: d,
        notedAt: `${d}T12:00:00.000Z`,
        body: `手札 ${d}`,
        inbox: false,
      });
      idsByDay.set(d, row.id);
    }

    // 首載 20 日
    await useNotesStore.getState().loadDiary();
    assert.equal(useNotesStore.getState().diaryEntries.length, 20);
    assert.equal(useNotesStore.getState().diaryHasMore, true);

    // 續載剩餘 5 日
    await useNotesStore.getState().loadMoreDiary();
    assert.equal(useNotesStore.getState().diaryEntries.length, 25);
    assert.equal(useNotesStore.getState().diaryHasMore, false);

    // 在今天新增一篇草稿觸發 reloadDiary：原本往下展開的 25 日深度完整保住不縮回 20 日！
    useNotesStore.getState().openDiaryDraft(today);
    const todayId = await useNotesStore.getState().saveDiaryDraft({ body: "今天新寫一篇" });
    assert.ok(todayId);
    assert.equal(useNotesStore.getState().diaryEntries.length, 26);

    // 改日期＋Toast 復原
    const movedTargetDay = addDays(today, -40);
    await useNotesStore.getState().setDiaryEntryDate(todayId!, movedTargetDay);
    assert.equal(
      useNotesStore.getState().diaryEntries.find((x) => x.id === todayId)?.entry_date,
      movedTargetDay,
    );
    const moveToast = toasts()[toasts().length - 1];
    assert.ok(moveToast?.onAction);
    moveToast!.onAction!();
    // 等待 safeUndo 非同步完成
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(
      useNotesStore.getState().diaryEntries.find((x) => x.id === todayId)?.entry_date,
      today,
    );

    // 刪除＋Toast 復原
    await useNotesStore.getState().deleteDiaryEntry(todayId!);
    assert.equal(
      useNotesStore.getState().diaryEntries.some((x) => x.id === todayId),
      false,
    );
    const delToast = toasts()[toasts().length - 1];
    assert.ok(delToast?.onAction);
    delToast!.onAction!();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(
      useNotesStore.getState().diaryEntries.some((x) => x.id === todayId),
      true,
    );

    // 重置回初始未展開深度，測試 openDiaryHit 直接跳至第 24 個舊日（超過 20 日邊界）
    await useNotesStore.getState().reload({ wiped: true, changed: [] });
    await useNotesStore.getState().loadDiary();
    assert.equal(useNotesStore.getState().diaryEntries.length, 20); // today(1篇) + 19個舊日(各1篇) = 20 個不重複日子共 20 篇
    const deepDay = days[23]!;
    const deepId = idsByDay.get(deepDay)!;
    await useNotesStore.getState().openDiaryHit(deepId, deepDay);
    assert.equal(useNotesStore.getState().diaryDay, deepDay);
    assert.equal(useNotesStore.getState().diarySelectedId, deepId);
    assert.equal(
      useNotesStore.getState().diaryEntries.some((x) => x.id === deepId),
      true,
    );

    // openDiaryAt(day, entryId) 指定篇目跳轉：鎖定該篇、即使目標日為空也不誤開補記草稿
    const emptyOldDay = addDays(today, -3);
    await useNotesStore.getState().openDiaryAt(deepDay, deepId);
    assert.equal(useNotesStore.getState().section, "diary");
    assert.equal(useNotesStore.getState().diarySelectedId, deepId);
    assert.equal(useNotesStore.getState().diaryDraftOpen, false);
    await useNotesStore.getState().openDiaryAt(emptyOldDay, "missing-entry-id");
    assert.equal(useNotesStore.getState().diaryDay, emptyOldDay);
    assert.equal(useNotesStore.getState().diaryDraftOpen, false);

    // registerStashedDiaryDraftFlush：手機切分頁卸載後的暫存草稿，在跨頁呼叫 openDiaryAt(別日) 前會先依原草稿日自動落庫防掉字
    let stashed = { day: today, title: "暫存草稿", body: "切分頁未存內文" };
    registerStashedDiaryDraftFlush(async () => {
      const m = stashed;
      registerStashedDiaryDraftFlush(null);
      await useNotesStore.getState().saveDiaryDraft({
        title: m.title,
        body: m.body,
        day: m.day,
      });
    });
    const jumpBackDay = days[2]!;
    await useNotesStore.getState().openDiaryAt(jumpBackDay, idsByDay.get(jumpBackDay)!);
    assert.equal(useNotesStore.getState().diaryDay, jumpBackDay);
    assert.equal(
      useNotesStore.getState().diaryEntries.some((x) => x.entry_date === today && x.title === "暫存草稿"),
      true,
    );

    // 壞資料防禦：SQLite 若存在異常 entry_date = '' 的髒列，listDiaryStream 自動略過不汙染 diaryStreamOldestDay
    const db = g.__diaryStreamDb as ReturnType<typeof makeSqliteDb>;
    const sqlRepo = new SqliteNoteRepository();
    db.raw.exec(
      `INSERT INTO notes (id, kind, title, body, entry_date, noted_at, node_id, inbox, created_at, updated_at)
       VALUES ('bad-empty-day', 'diary', NULL, '髒資料', '', '2026-12-15T01:00:00.000Z', NULL, 0, '2026-12-15T01:00:00.000Z', '2026-12-15T01:00:00.000Z')`,
    );
    const cleanPage = await sqlRepo.listDiaryStream({ limitDays: 50 });
    assert.equal(
      cleanPage.items.some((x) => x.id === "bad-empty-day" || x.entry_date === ""),
      false,
    );
    const cleanToc = await sqlRepo.listDiaryToc();
    assert.equal(
      cleanToc.some((x) => x.id === "bad-empty-day" || x.entry_date === ""),
      false,
    );
  });

  test("3A-6：notesStore diaryToc 與 weekRangeMarks 即時同步（進頁載入、saveDiaryEntry 就地更新不閃爍、增刪改自動重載）", async () => {
    const oldMay = "2025-05-14";
    const recentDay = addDays(today, -2);
    const rowMay = await repo.create({
      kind: "diary",
      entryDate: oldMay,
      notedAt: `${oldMay}T20:00:00.000Z`,
      title: null,
      body: "![夕陽](ns-att://dusk01)\n## 初夏\n- [x] **河堤**試寫 `@\"Side Project\"` 筆記",
      inbox: false,
    });
    await repo.create({
      kind: "diary",
      entryDate: recentDay,
      notedAt: `${recentDay}T09:00:00.000Z`,
      title: "近期晨記",
      body: "散步買豆漿",
      inbox: false,
    });

    await useNotesStore.getState().loadDiary();
    const toc1 = useNotesStore.getState().diaryToc;
    assert.equal(toc1.length, 2);
    assert.equal(toc1[0]?.entry_date, recentDay);
    assert.equal(toc1[0]?.title, "近期晨記");
    assert.equal(toc1[1]?.id, rowMay.id);
    assert.equal(toc1[1]?.title, null);
    assert.equal(toc1[1]?.excerpt, "初夏 河堤試寫 @Side Project 筆記");

    // saveDiaryEntry 就地即時更新 diaryToc 的 title 與 excerpt（不需等整份重載）
    const ok = await useNotesStore.getState().saveDiaryEntry(rowMay.id, {
      title: "初夏河堤開本",
      body: "換上**松葉綠**墨水試寫 @" + '"Side Project"',
    });
    assert.equal(ok, true);
    const updatedTocItem = useNotesStore.getState().diaryToc.find((x) => x.id === rowMay.id);
    assert.equal(updatedTocItem?.title, "初夏河堤開本");
    assert.equal(updatedTocItem?.excerpt, "換上松葉綠墨水試寫 @Side Project");

    // 歷史 84 天視窗記號快取與寫入後自動失效
    const marksMay = await useNotesStore.getState().loadWeekRangeMarks("2025-04-07", "2025-06-29");
    assert.equal(marksMay[oldMay], 1);
    assert.ok(useNotesStore.getState().weekRangeMarks["2025-04-07..2025-06-29"]);

    // 新增一篇 5 月日記後，diaryToc 自動納入新篇且歷史視窗快取自動清空以觸發重查
    useNotesStore.getState().openDiaryDraft(oldMay);
    await useNotesStore.getState().saveDiaryDraft({ title: "同日夜記", body: "補記晚風", day: oldMay });
    assert.equal(useNotesStore.getState().diaryToc.filter((x) => x.entry_date === oldMay).length, 2);
    assert.equal(useNotesStore.getState().weekRangeMarks["2025-04-07..2025-06-29"], undefined);
  });
});

/* ═══ 四、3A-6 領域純函式與雙 Repository listDiaryToc 測試（D-1.47-9） ═══ */

describe("3A-6 computeDiaryWeekGridWindow, diaryTocExcerpt & groupDiaryTocByMonth", () => {
  const today = "2026-12-17"; // 週四；weekStart=1 時本週末日為 2026-12-20，recentRange = [2026-09-28, 2026-12-20]

  test("規則 1（近期穩定）：近期目標日固定回傳近 12 週（84 天）且不逾本週末日", () => {
    const recent = diaryWeekGridRange(today, 1);
    assert.deepEqual(recent, ["2026-09-28", "2026-12-20"]);
    assert.equal(diaryWeekGridDays(recent).length, 84);

    const wToday = computeDiaryWeekGridWindow({ today, weekStart: 1, targetDay: today, currentRange: null });
    assert.equal(wToday.isRecent, true);
    assert.equal(wToday.caption, "近 12 週");
    assert.deepEqual(wToday.range, recent);

    // 未來異常日期亦自動夾頂回本週近期視窗
    const wFuture = computeDiaryWeekGridWindow({ today, weekStart: 1, targetDay: "2027-03-01", currentRange: null });
    assert.equal(wFuture.isRecent, true);
    assert.deepEqual(wFuture.range, recent);
  });

  test("規則 2 ＆ 規則 3：跳至 5 月居中涵蓋 4月–6月（5 月穩居中間 4 欄），已在格內點選絕不重排晃動，回今天自動彈回近期", () => {
    // 1. 從近期跳至 2026-05-14：應居中對齊為 4月–6月（2026-04-06 ~ 2026-06-28）
    const wMay = computeDiaryWeekGridWindow({
      today,
      weekStart: 1,
      targetDay: "2026-05-14",
      currentRange: ["2026-09-28", "2026-12-20"],
    });
    assert.equal(wMay.isRecent, false);
    assert.equal(wMay.caption, "4月–6月");
    assert.deepEqual(wMay.range, ["2026-04-06", "2026-06-28"]);
    assert.equal(diaryWeekGridDays(wMay.range).length, 84);

    // 驗證 5/1 與 5/31 全部穩居此 12 欄視窗正中間（前後各留約 4 週緩衝）
    const days84 = diaryWeekGridDays(wMay.range);
    const idxMay01 = days84.indexOf("2026-05-01");
    const idxMay31 = days84.indexOf("2026-05-31");
    assert.ok(idxMay01 >= 21 && idxMay01 <= 30, `5/1 index=${idxMay01} 應落在第 4～5 欄附近`);
    assert.ok(idxMay31 >= 51 && idxMay31 <= 62, `5/31 index=${idxMay31} 應落在第 8～9 欄附近`);

    // 2. 規則 2（格內不晃動）：視窗已在 4月–6月 時，點 5 月初、5 月底、4 月底或 6 月初任何一格，range 100% 原封不動！
    for (const insideDay of ["2026-05-01", "2026-05-31", "2026-04-20", "2026-06-18", "2026-04-06", "2026-06-28"]) {
      const wInside = computeDiaryWeekGridWindow({
        today,
        weekStart: 1,
        targetDay: insideDay,
        currentRange: wMay.range,
      });
      assert.deepEqual(wInside.range, wMay.range, `格內點選 ${insideDay} 時視窗絕不可滑動`);
    }

    // 3. 跨年舊月份與雙年份跨年小標格式
    const wPastYear = computeDiaryWeekGridWindow({
      today,
      weekStart: 1,
      targetDay: "2025-05-10",
      currentRange: wMay.range,
    });
    assert.equal(wPastYear.caption, "2025年 4月–6月");

    const wCrossDec = computeDiaryWeekGridWindow({
      today,
      weekStart: 1,
      targetDay: "2025-12-15",
      currentRange: wPastYear.range,
    });
    assert.equal(wCrossDec.caption, "'25 11月–'26 1月");

    // 4. 點選近期日子或頁首「今天」：自動彈回 recentRange
    const wBackToday = computeDiaryWeekGridWindow({
      today,
      weekStart: 1,
      targetDay: today,
      currentRange: wMay.range,
    });
    assert.equal(wBackToday.isRecent, true);
    assert.equal(wBackToday.caption, "近 12 週");
    assert.deepEqual(wBackToday.range, ["2026-09-28", "2026-12-20"]);
  });

  test("diaryTocExcerpt, diaryTocLabel & groupDiaryTocByMonth：剝除圖片／語法雜訊並嚴守兩層結構", () => {
    const clean = diaryTocExcerpt(
      "![暮色](ns-att://img_01)\n### 傍晚散步\n- [ ] 買**熱豆漿**與 *吐司*，順便記 @\"Side Project\" 與 [參考](https://example.com) ![截斷圖片](ns-att://trunc",
    );
    assert.equal(clean, "傍晚散步 買熱豆漿與 吐司，順便記 @Side Project 與 參考");
    assert.equal(diaryTocExcerpt("![只有一張圖](ns-att://only_photo)"), "");
    assert.equal(diaryTocLabel({ title: null, excerpt: "" }), "（無題手札）");
    assert.equal(diaryTocLabel({ title: "  ", excerpt: "首句微摘要" }), "首句微摘要");
    assert.equal(diaryTocLabel({ title: "明確標題", excerpt: "首句微摘要" }), "明確標題");

    // toDiaryHit 與 excerpt（經 stripMdLine）同樣剝除 @"含空白路線" 的雙引號
    const hitSample = {
      id: "hit-quoted",
      entry_date: "2026-12-17",
      title: null,
      body: '整理 @"Side Project" 架構\n順便複習 @"日文 / N2" 讀解',
    };
    const hit = toDiaryHit(hitSample, 80);
    assert.equal(hit.title, "整理 @Side Project 架構");
    assert.equal(hit.excerpt, "順便複習 @日文 / N2 讀解");
    assert.equal(excerpt({ title: "有標題", body: '推進 @"Side Project" 進度' }, 80), "推進 @Side Project 進度");

    const groups = groupDiaryTocByMonth([
      {
        id: "m5-1",
        entry_date: "2026-05-14",
        title: "五月手札",
        excerpt: "河堤",
        noted_at: "2026-05-14T20:00:00.000Z",
        created_at: "2026-05-14T20:00:00.000Z",
      },
      {
        id: "m12-pm",
        entry_date: "2026-12-14",
        title: "晚篇",
        excerpt: "",
        noted_at: "2026-12-14T22:00:00.000Z",
        created_at: "2026-12-14T22:00:00.000Z",
      },
      {
        id: "m12-am",
        entry_date: "2026-12-14",
        title: "早篇",
        excerpt: "",
        noted_at: "2026-12-14T08:00:00.000Z",
        created_at: "2026-12-14T08:00:00.000Z",
      },
      {
        id: "m12-old",
        entry_date: "2026-12-02",
        title: null,
        excerpt: "月初紀錄",
        noted_at: "2026-12-02T19:00:00.000Z",
        created_at: "2026-12-02T19:00:00.000Z",
      },
    ]);

    // 僅有寫過日記的 2026-12 與 2026-05 兩組（中間空白月份 6~11 月完全不列）
    assert.deepEqual(
      groups.map((g) => ({ month: g.month, label: g.label, count: g.count, ids: g.items.map((x) => x.id) })),
      [
        { month: "2026-12", label: "2026年 12月", count: 3, ids: ["m12-am", "m12-pm", "m12-old"] },
        { month: "2026-05", label: "2026年 5月", count: 1, ids: ["m5-1"] },
      ],
    );
  });
});

for (const impl of ["memory", "sqlite"] as const) {
  describe(`NoteRepository.listDiaryToc (${impl})`, () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let repo: any;

    beforeEach(() => {
      g.__diaryFakeClock = Date.parse("2026-12-15T04:00:00.000Z");
      if (impl === "memory") {
        repo = new MemoryNoteRepository(makeDummyNodeRepo() as never, { seed: false });
      } else {
        g.__diaryStreamDb = makeSqliteDb();
        repo = new SqliteNoteRepository();
      }
    });

    test("輕量投影前 240 字產出乾淨 excerpt，排序嚴格與時間流一致（entry_date DESC, noted_at ASC, created_at ASC）", async () => {
      const longTail = "尾".repeat(400);
      await repo.create({
        kind: "diary",
        entryDate: "2026-12-14",
        notedAt: "2026-12-14T21:00:00.000Z",
        title: "夜記",
        body: `晚上寫的內容 ${longTail}`,
        inbox: false,
      });
      await repo.create({
        kind: "diary",
        entryDate: "2026-12-14",
        notedAt: "2026-12-14T08:00:00.000Z",
        title: null,
        body: `![相片](ns-att://p1)\n# 晨間散步\n- [ ] 買咖啡 ${longTail}`,
        inbox: false,
      });
      await repo.create({
        kind: "diary",
        entryDate: "2026-05-03",
        notedAt: "2026-05-03T19:00:00.000Z",
        title: "初夏",
        body: "五月舊文",
        inbox: false,
      });
      await repo.create({ kind: "note", body: "一般筆記不進手札目次", inbox: false });
      const del = await repo.create({
        kind: "diary",
        entryDate: "2026-08-01",
        notedAt: "2026-08-01T10:00:00.000Z",
        body: "已軟刪",
        inbox: false,
      });
      await repo.softDelete(del.id);

      const toc = await repo.listDiaryToc();
      assert.equal(toc.length, 3);
      assert.deepEqual(
        toc.map((x: { entry_date: string; title: string | null }) => [x.entry_date, x.title]),
        [
          ["2026-12-14", null],
          ["2026-12-14", "夜記"],
          ["2026-05-03", "初夏"],
        ],
      );
      assert.equal(toc[0].excerpt.startsWith("晨間散步 買咖啡 "), true);
      assert.equal(toc[0].excerpt.includes("ns-att://"), false);
      assert.ok(toc[0].excerpt.length <= 61);
    });
  });
}

test("MemoryNoteRepository(seed: true) 內建跨舊月份手札種子（超過 84 天近 12 週範圍），供 ?mock=1 直接體驗舊月份收合與居中跳轉", async () => {
  const seeded = new MemoryNoteRepository(makeDummyNodeRepo() as never, { seed: true });
  const toc = await seeded.listDiaryToc();
  const groups = groupDiaryTocByMonth(toc);
  assert.ok(toc.length >= 8, "含原本 6 篇近期日記＋至少 2 篇跨舊月份日記");
  assert.ok(groups.length >= 3, "至少橫跨 3 個不同月份以驗收預設僅展開最近月份、舊月收合");
});

/* ═══ 五、diary-stream.css 視覺規範守門 ＆ 第三梯對照原型 1:1 貼合實機守門 ═══ */

describe("diary-stream.css visual token hygiene & wave-3 prototype 1:1 fidelity", () => {
  test("diary-stream.css：無裸色碼（#hex / rgb / rgba）、無朱紅 --seal、紙面禁用 --gold（僅 .cover 書封可用），且支援 prefers-reduced-motion", () => {
    const cssPath = path.join(ROOT, "src/ui/notes/diary-stream.css");
    const raw = readFileSync(cssPath, "utf8");
    const stripped = raw.replace(/\/\*[\s\S]*?\*\//g, "");

    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(stripped), false, "不可含裸 #hex 色碼");
    assert.equal(/\brgba?\s*\(/i.test(stripped), false, "不可含裸 rgb()/rgba()");
    assert.equal(/--(?:color-)?seal\b/.test(stripped), false, "朱紅 --seal 只給済章，日記時間流與書封目次禁用");
    assert.equal(/prefers-reduced-motion:\s*reduce/.test(stripped), true, "須支援 prefers-reduced-motion: reduce");

    // 逐區塊檢查：凡出現 --color-gold* 的規則，其選擇器必須全數限定在書封唯一深面 `.cover` 下，紙面與手機規則嚴禁使用
    for (const block of stripped.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
      const selector = block[1]!.trim();
      const body = block[2]!;
      if (/--(?:color-)?gold\b|--color-gold-soft\b|--color-gold-ink\b/.test(body)) {
        const selectors = selector.split(",").map((s) => s.trim()).filter(Boolean);
        for (const sel of selectors) {
          assert.equal(
            sel.includes(".cover"),
            true,
            `書封燙金 token 僅限 .cover 深面使用，紙面選擇器違規：${sel}`,
          );
        }
      }
    }
  });

  test("prototypes/回饋專卷二-第三梯-對照.html：內嵌腳本零語法錯誤，且已徹底移除假快捷列與假快選鈕", () => {
    const htmlPath = path.join(ROOT, "prototypes/回饋專卷二-第三梯-對照.html");
    const html = readFileSync(htmlPath, "utf8");

    // 1. 徹底移除實機不存在的假元素
    assert.equal(html.includes("cover-quick-days"), false, "不可殘留實機不存在的 .cover-quick-days 假快捷列");
    assert.equal(html.includes("s1QuickDays"), false, "不可殘留 s1QuickDays");
    assert.equal(/s3PickQuick\(\s*['"]start['"]\s*,\s*9\s*\*\s*60\s*\)/.test(html), false, "不可殘留 BlockPanel 不存在的 09:00 假快選鈕");
    assert.equal(/13:30<\/button>/.test(html), false, "不可殘留 BlockPanel 不存在的 13:30 假快選鈕");
    assert.equal(/<select\b/i.test(html), false, "原型禁用原生 <select>");

    // 2. 具備實機真實的「目次・手札」、12 週居中連動與 3A-5 @路線／@日期標註
    assert.equal(html.includes("<b>目次</b>・手札"), true, "須呈現書封兩層「目次・手札」");
    assert.equal(html.includes("回近期"), true, "須具備非近期視窗「回近期」按鈕");
    assert.equal(html.includes("ns-md-mention"), true, "須呈現 3A-5 行內 @路線／@日期小膠囊");

    // 3. 驗證內嵌 <script> 語法 100% 合法可編譯
    const scriptMatch = /<script>([\s\S]*?)<\/script>/i.exec(html);
    assert.ok(scriptMatch, "應包含內嵌 <script>");
    assert.doesNotThrow(() => new Function(scriptMatch![1]!), "原型內嵌 <script> 不可有任何 JS 語法錯誤");
  });
});
