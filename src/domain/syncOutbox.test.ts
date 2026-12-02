import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { OutboxRow } from "../data/syncRepository.ts";
import {
  OUTBOX_FALLBACK_COLS,
  diffNoteBodyLines,
  formatOutboxLine,
  groupOutboxRows,
  isTagOnlyNoteChange,
  mergeExternalNoteTexts,
} from "./syncOutbox.ts";

function mkRow(
  seq: number,
  tbl: string,
  rowId: string,
  op: "upsert" | "delete",
  cols: Record<string, unknown>,
  createdAt = `2026-11-30T08:${String(seq).padStart(2, "0")}:00.000Z`,
): OutboxRow {
  return {
    seq,
    hlc: `176448960000${seq}0000-dev00001`,
    tbl,
    row_id: rowId,
    op,
    payload: JSON.stringify(cols),
    created_at: createdAt,
  };
}

describe("groupOutboxRows & formatOutboxLine", () => {
  it("merges consecutive edits to the same (tbl, row_id), keeping latest timestamp and combining modified columns", () => {
    const rows: OutboxRow[] = [
      mkRow(3, "nodes", "t-1", "upsert", { scheduled_time: "14:30", updated_at: "2026-11-30T08:03:00.000Z" }),
      mkRow(2, "nodes", "t-1", "upsert", { scheduled_on: "2026-12-01", updated_at: "2026-11-30T08:02:00.000Z" }),
      mkRow(1, "notes", "n-1", "upsert", { body: "新內文段落", updated_at: "2026-11-30T08:01:00.000Z" }),
    ];

    const grouped = groupOutboxRows(rows);
    assert.equal(grouped.length, 2);

    const ticket = grouped[0];
    assert.equal(ticket.tbl, "nodes");
    assert.equal(ticket.row_id, "t-1");
    assert.equal(ticket.latestSeq, 3);
    assert.equal(ticket.latestAt, "2026-11-30T08:03:00.000Z");
    assert.equal(ticket.opCount, 2);
    assert.equal(ticket.action, "updated");
    assert.deepEqual(ticket.changedCols, ["scheduled_on", "scheduled_time"]);

    const ticketLine = formatOutboxLine(ticket, { label: "車票「整理實驗數據」" });
    assert.equal(ticketLine.full, "車票「整理實驗數據」 · 修改了乘車日、預定時刻");

    const noteLine = formatOutboxLine(grouped[1], { label: "筆記「專題構想」" });
    assert.equal(noteLine.full, "筆記「專題構想」 · 修改了內文");
  });

  it("identifies newly created items, soft-deleted items, and extracts fallback name from earlier payload when deleted", () => {
    const rows: OutboxRow[] = [
      mkRow(4, "nodes", "gone-1", "upsert", { deleted_at: "2026-11-30T08:04:00.000Z", updated_at: "2026-11-30T08:04:00.000Z" }),
      mkRow(3, "tk_entries", "e-1", "upsert", { item: "午餐", amount_minor: 12000, updated_at: "2026-11-30T08:03:00.000Z" }),
      mkRow(2, "nodes", "gone-1", "upsert", {
        kind: "ticket",
        name: "買舊版參考書",
        created_at: "2026-11-30T08:02:00.000Z",
        updated_at: "2026-11-30T08:02:00.000Z",
        deleted_at: null,
      }),
      mkRow(1, "notes", "inbox-1", "upsert", {
        kind: "note",
        inbox: 1,
        body: "記得帶水壺 #日常",
        created_at: "2026-11-30T08:01:00.000Z",
        updated_at: "2026-11-30T08:01:00.000Z",
        deleted_at: null,
      }),
    ];

    const grouped = groupOutboxRows(rows);
    assert.equal(grouped.length, 3);

    // 1. 先新增後軟刪 ⇒ 最終為 deleted，但保留早先 payload 的名稱「買舊版參考書」
    const gone = grouped[0];
    assert.equal(gone.row_id, "gone-1");
    assert.equal(gone.action, "deleted");
    assert.equal(gone.fallbackName, "買舊版參考書");
    assert.equal(formatOutboxLine(gone, null).full, "車票「買舊版參考書」 · 已刪除");

    // 2. 帳目全欄或無欄名差異兜底
    const entry = grouped[1];
    assert.equal(entry.action, "updated");
    assert.equal(formatOutboxLine(entry, { label: "帳目「午餐」" }).full, "帳目「午餐」 · 修改了品項／來源、金額");
    // 若僅有未知欄或純時間戳更新，優雅退回「新增或修改」
    const opaqueEntry = groupOutboxRows([
      mkRow(5, "tk_entries", "e-2", "upsert", { updated_at: "2026-11-30T08:05:00.000Z" }),
    ])[0];
    assert.equal(formatOutboxLine(opaqueEntry, { label: "帳目「午餐」" }).full, "帳目「午餐」 · 新增或修改");

    // 3. 新建收件匣便簽
    const slip = grouped[2];
    assert.equal(slip.action, "created");
    assert.equal(formatOutboxLine(slip, null).full, "收件匣便簽「記得帶水壺 #日常」 · 新增");
  });

  it("handles delete followed by undo restore cleanly as restored update", () => {
    const rows: OutboxRow[] = [
      mkRow(2, "notes", "n-restore", "upsert", { deleted_at: null, updated_at: "2026-11-30T08:02:00.000Z" }),
      mkRow(1, "notes", "n-restore", "delete", { deleted_at: "2026-11-30T08:01:00.000Z", updated_at: "2026-11-30T08:01:00.000Z" }),
    ];
    const grouped = groupOutboxRows(rows);
    assert.equal(grouped.length, 1);
    assert.equal(grouped[0].action, "updated");
    assert.equal(grouped[0].restored, true);
    assert.equal(formatOutboxLine(grouped[0], { label: "筆記「週記」" }).full, "筆記「週記」 · 已復原");
  });

  it("translates tk_contracts columns and preserves kind-aware fallback label on delete", () => {
    const rows: OutboxRow[] = [
      mkRow(3, "tk_contracts", "c-dep", "delete", {
        deleted_at: "2026-12-01T08:03:00.000Z",
        updated_at: "2026-12-01T08:03:00.000Z",
      }),
      mkRow(2, "tk_contracts", "c-loan", "upsert", {
        remaining_principal_minor: 9_000_000,
        paid_periods: 3,
        next_on: "2027-01-10",
        updated_at: "2026-12-01T08:02:00.000Z",
      }),
      mkRow(1, "tk_contracts", "c-dep", "upsert", {
        kind: "deposit",
        name: "台銀一年期定存",
        principal_minor: 10_000_000,
        created_at: "2026-12-01T08:01:00.000Z",
        updated_at: "2026-12-01T08:01:00.000Z",
        deleted_at: null,
      }),
    ];
    const grouped = groupOutboxRows(rows);
    assert.equal(grouped.length, 2);
    assert.equal(formatOutboxLine(grouped[0], null).full, "定存「台銀一年期定存」 · 已刪除");
    assert.equal(
      formatOutboxLine(grouped[1], { label: "貸款「青年信貸」" }).full,
      "貸款「青年信貸」 · 修改了剩餘本金、已繳期數、下次到期／扣款日",
    );
  });

  it("normalizes entity_tags alias to taggings", () => {
    const rows: OutboxRow[] = [
      mkRow(1, "entity_tags", "tg-1", "upsert", {
        entity_type: "note",
        entity_id: "n-1",
        tag_id: "t-1",
        created_at: "2026-11-30T08:01:00.000Z",
        updated_at: "2026-11-30T08:01:00.000Z",
        deleted_at: null,
      }),
    ];
    const grouped = groupOutboxRows(rows);
    assert.equal(grouped[0].tbl, "taggings");
    assert.equal(formatOutboxLine(grouped[0], { label: "筆記「專題構想」 · #專題" }).full, "筆記「專題構想」 · #專題 · 掛上了荷札");
  });

  it("translates notes parent_id and sort_key columns and notes:note attachment labels in human-readable form", () => {
    const rows: OutboxRow[] = [
      mkRow(2, "attachments", "att-1", "upsert", {
        entity_type: "notes:note",
        entity_id: "n-1",
        caption: "白板草圖",
        created_at: "2026-11-30T08:02:00.000Z",
        updated_at: "2026-11-30T08:02:00.000Z",
        deleted_at: null,
      }),
      mkRow(1, "notes", "n-1", "upsert", {
        parent_id: "p-root",
        sort_key: "a0",
        updated_at: "2026-11-30T08:01:00.000Z",
      }),
    ];
    const grouped = groupOutboxRows(rows);
    assert.equal(grouped.length, 2);
    assert.equal(
      formatOutboxLine(grouped[0], { label: "筆記「專題構想」的相片" }).full,
      "筆記「專題構想」的相片 · 新增",
    );
    assert.equal(
      formatOutboxLine(grouped[1], { label: "筆記「子章節」" }).full,
      "筆記「子章節」 · 修改了上層筆記、順序",
    );
  });
});

describe("external note update helpers (mergeExternalNoteTexts / isTagOnlyNoteChange / diffNoteBodyLines)", () => {
  it("merges local and remote texts with --- separator and preserves differing titles with zero data loss", () => {
    const res = mergeExternalNoteTexts(
      { title: "專題構想（筆電）", body: "第一段：實驗設計\n" },
      { title: "專題構想（手機）", body: "補充：記得測極端資料 #靈感" },
    );
    assert.equal(res.title, "專題構想（筆電）");
    assert.equal(res.body, "第一段：實驗設計\n\n---\n\n### 專題構想（手機）\n\n補充：記得測極端資料 #靈感");
  });

  it("adopts remote title when local title is blank and avoids duplicating identical body", () => {
    const res = mergeExternalNoteTexts(
      { title: "   ", body: "相同內容" },
      { title: "補上的標題", body: "相同內容\n" },
    );
    assert.equal(res.title, "補上的標題");
    assert.equal(res.body, "相同內容");
  });

  it("detects tag-only changes accurately", () => {
    assert.equal(
      isTagOnlyNoteChange(
        { title: "讀書筆記", body: "今天讀完第三章 #讀書" },
        { title: "讀書筆記", body: "今天讀完第三章 #讀書/日文 #重點" },
      ),
      true,
    );
    assert.equal(
      isTagOnlyNoteChange(
        { title: "讀書筆記", body: "今天讀完第三章 #讀書" },
        { title: "讀書筆記", body: "今天讀完第四章 #讀書" },
      ),
      false,
    );
  });

  it("computes compact line diff chunks", () => {
    const chunks = diffNoteBodyLines("行一\n行二（這台）\n行三", "行一\n行二（另一台）\n行三");
    assert.deepEqual(chunks, [
      { kind: "same", lines: ["行一"] },
      { kind: "local", line: "行二（這台）" },
      { kind: "remote", line: "行二（另一台）" },
      { kind: "same", lines: ["行三"] },
    ]);
  });
});

describe("牌 3：後期新資料表與欄位字典（time_stat_topics / time_routines / stamps / settings）對齊", () => {
  it("maps real columns for time_stat_topics, time_routines, stamps, and synced settings keys", () => {
    assert.equal("pinned" in OUTBOX_FALLBACK_COLS.time_stat_topics, false);
    assert.equal(OUTBOX_FALLBACK_COLS.time_stat_topics.archived_at, "封存狀態");
    assert.equal(OUTBOX_FALLBACK_COLS.time_routines.start_day, "生效起日");
    assert.equal(OUTBOX_FALLBACK_COLS.time_routines.end_day, "生效訖日");
    assert.deepEqual(OUTBOX_FALLBACK_COLS.stamps, {
      kind: "印章類型",
      subject_id: "蓋章對象",
      value: "里程數值",
      label: "印面字樣",
      stamped_on: "蓋章日期",
    });

    const rows = [
      mkRow(1, "stamps", "st-1", "upsert", {
        kind: "station",
        subject_id: "node-st",
        label: "鎌倉駅",
        stamped_on: "2026-12-02",
        updated_at: "2026-12-02T08:00:00.000Z",
      }),
      mkRow(2, "settings", "timetable_long_run_max_min", "upsert", {
        value: "720",
        updated_at: "2026-12-02T08:01:00.000Z",
      }),
      mkRow(3, "settings", "timetable_notice_pins", "upsert", {
        value: '["c1"]',
        updated_at: "2026-12-02T08:02:00.000Z",
      }),
      mkRow(4, "settings", "ticket_month_start_day", "upsert", {
        value: "5",
        updated_at: "2026-12-02T08:03:00.000Z",
      }),
    ];
    const grouped = groupOutboxRows(rows);
    const texts = grouped.map((g) => formatOutboxLine(g).full);
    assert.deepEqual(texts, [
      "帳務月起算日 · 修改了設定",
      "通知欄釘選分類 · 修改了設定",
      "計時超時確認門檻 · 修改了設定",
      "駅スタンプ「鎌倉駅」 · 修改了印章類型、蓋章對象、印面字樣等 4 處",
    ]);
  });
});
