import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_NOTE_DISPLAY_DEPTH,
  buildNoteTree,
  canSetNoteParent,
  collectNoteSubtreeIds,
  computeNoteMovePatch,
  noteBreadcrumbs,
  type NoteTreeItemLike,
} from "./notesTree.ts";
import { stripMdLine } from "./notes.ts";

function mkNote(
  id: string,
  over: Partial<NoteTreeItemLike> = {},
): NoteTreeItemLike {
  return {
    id,
    kind: "note",
    inbox: 0,
    parent_id: null,
    sort_key: null,
    noted_at: "2026-11-01T10:00:00.000Z",
    created_at: "2026-11-01T10:00:00.000Z",
    updated_at: "2026-11-01T10:00:00.000Z",
    deleted_at: null,
    title: id,
    body: "",
    ...over,
  };
}

describe("domain/notesTree 多層子頁面樹與防環／孤兒保護", () => {
  test("canSetNoteParent：防自指、防子孫環、防既有髒環、排除收件匣／日記／已刪列", () => {
    const a = mkNote("a");
    const b = mkNote("b", { parent_id: "a" });
    const c = mkNote("c", { parent_id: "b" });
    const inboxNote = mkNote("inb", { inbox: 1 });
    const diary = mkNote("dry", { kind: "diary" });
    const dead = mkNote("dead", { deleted_at: "2026-11-02T00:00:00.000Z" });
    // 既有髒環 x <-> y
    const x = mkNote("x", { parent_id: "y" });
    const y = mkNote("y", { parent_id: "x" });

    const byId = new Map([a, b, c, inboxNote, diary, dead, x, y].map((n) => [n.id, n]));

    assert.equal(canSetNoteParent(byId, "a", "a"), false, "不可自指");
    assert.equal(canSetNoteParent(byId, "a", "b"), false, "不可掛到直接子頁底下");
    assert.equal(canSetNoteParent(byId, "a", "c"), false, "不可掛到孫頁底下");
    assert.equal(canSetNoteParent(byId, "c", null), true, "可移回頂層");
    assert.equal(canSetNoteParent(byId, "c", "a"), true, "可升一層掛到祖父頁");
    assert.equal(canSetNoteParent(byId, "b", "inb"), false, "收件匣不可當母筆記");
    assert.equal(canSetNoteParent(byId, "a", "inb"), false, "頂層筆記亦不可掛入 inbox=1 收件匣便簽底下");
    assert.equal(canSetNoteParent(byId, "b", "dry"), false, "日記不可當母筆記");
    assert.equal(canSetNoteParent(byId, "b", "dead"), false, "已刪筆記不可當母筆記");
    assert.equal(canSetNoteParent(byId, "b", "missing"), false, "不存在母筆記不可掛");
    assert.equal(canSetNoteParent(byId, "inb", "a"), false, "收件匣筆記本身不進樹");
    assert.equal(canSetNoteParent(byId, "a", "x"), false, "祖先鏈含既有髒環時安全拒絕不卡死");

    // Record 物件查表形式同樣嚴格阻擋 inbox=1 / kind=diary / deleted_at!=null
    const rec: Record<string, NoteTreeItemLike> = Object.fromEntries(byId.entries());
    assert.equal(canSetNoteParent(rec, "a", "inb"), false, "Record 查表下 inbox=1 不可作為母筆記");
    assert.equal(canSetNoteParent(rec, "a", "dead"), false, "Record 查表下已刪筆記不可作為母筆記");
  });

  test("buildNoteTree：孤兒與雙機併發互掛成環一律無損升回頂層，且掛在環節點的子孫不丟失", () => {
    const items = [
      mkNote("root", { noted_at: "2026-11-05T00:00:00.000Z" }),
      mkNote("orphan_missing", { parent_id: "ghost", noted_at: "2026-11-04T00:00:00.000Z" }),
      mkNote("orphan_inbox", { parent_id: "inb", noted_at: "2026-11-03T00:00:00.000Z" }),
      mkNote("inb", { inbox: 1 }),
      mkNote("cycA", { parent_id: "cycB", noted_at: "2026-11-02T00:00:00.000Z" }),
      mkNote("cycB", { parent_id: "cycA", noted_at: "2026-11-01T00:00:00.000Z" }),
      mkNote("childOfCycA", { parent_id: "cycA" }),
    ];

    const tree = buildNoteTree(items, "created");
    assert.deepEqual(
      tree.roots.map((r) => r.id),
      ["root", "orphan_missing", "orphan_inbox", "cycA", "cycB"],
    );
    // 全部 6 則存活已整理筆記皆出現在 flatRows（收件匣 inb 不在內）
    assert.deepEqual(
      tree.flatRows.map((r) => r.item.id),
      ["root", "orphan_missing", "orphan_inbox", "cycA", "childOfCycA", "cycB"],
    );
    assert.deepEqual(
      noteBreadcrumbs(tree.byId, "childOfCycA").map((n) => n.id),
      ["cycA"],
    );
  });

  test("buildNoteTree：收合狀態、麵包屑、子孫集合與 displayDepth 上限 6", () => {
    const chain: NoteTreeItemLike[] = [];
    for (let i = 0; i <= 8; i++) {
      chain.push(mkNote(`n${i}`, { parent_id: i === 0 ? null : `n${i - 1}` }));
    }
    const openTree = buildNoteTree(chain, "created");
    assert.equal(openTree.flatRows.length, 9);
    assert.equal(openTree.flatRows[8].depth, 8);
    assert.equal(openTree.flatRows[8].displayDepth, MAX_NOTE_DISPLAY_DEPTH);
    assert.deepEqual(openTree.flatRows[3].ancestorIds, ["n0", "n1", "n2"]);
    assert.deepEqual(
      noteBreadcrumbs(openTree.byId, "n3").map((x) => x.id),
      ["n0", "n1", "n2"],
    );
    assert.deepEqual(collectNoteSubtreeIds(openTree.childrenByParent, "n6"), ["n7", "n8"]);

    const collapsedTree = buildNoteTree(chain, "created", new Set(["n1"]));
    assert.deepEqual(
      collapsedTree.flatRows.map((r) => r.item.id),
      ["n0", "n1"],
    );
    assert.equal(collapsedTree.flatRows[1].collapsed, true);
    assert.equal(collapsedTree.flatRows[1].childCount, 1);
    assert.equal(collapsedTree.flatRows[1].descendantCount, 7);
  });

  test("同層排序：sort_key 優先（碼點升冪），null 退回時間降冪；computeNoteMovePatch 正確補齊分數鍵", () => {
    const items = [
      mkNote("t1", { noted_at: "2026-11-01T00:00:00.000Z", updated_at: "2026-11-10T00:00:00.000Z" }),
      mkNote("t2", { noted_at: "2026-11-05T00:00:00.000Z", updated_at: "2026-11-02T00:00:00.000Z" }),
      mkNote("k2", { sort_key: "a1", noted_at: "2026-10-01T00:00:00.000Z" }),
      mkNote("k1", { sort_key: "a0", noted_at: "2026-10-02T00:00:00.000Z" }),
    ];

    const byCreated = buildNoteTree(items, "created");
    assert.deepEqual(byCreated.roots.map((n) => n.id), ["k1", "k2", "t2", "t1"]);

    const byUpdated = buildNoteTree(items, "updated");
    assert.deepEqual(byUpdated.roots.map((n) => n.id), ["k1", "k2", "t1", "t2"]);

    // 把 t1 搬到 k1 與 k2 之間（index 1）
    const patches = computeNoteMovePatch(items, "created", "t1", null, 1);
    assert.equal(patches.length, 1);
    assert.equal(patches[0].id, "t1");
    assert.equal(patches[0].parent_id, null);
    assert.ok(patches[0].sort_key! > "a0" && patches[0].sort_key! < "a1");

    const updatedItems = items.map((it) => {
      const p = patches.find((x) => x.id === it.id);
      return p ? { ...it, parent_id: p.parent_id, sort_key: p.sort_key } : it;
    });
    assert.deepEqual(
      buildNoteTree(updatedItems, "created").roots.map((n) => n.id),
      ["k1", "t1", "k2", "t2"],
    );

    // 非法搬進自身底下回傳空陣列
    assert.deepEqual(computeNoteMovePatch(items, "created", "k1", "k1", 0), []);
  });

  test("stripMdLine：剝除核取方塊前綴，並將 ns-att 相片語法轉為乾淨相機摘要", () => {
    assert.equal(stripMdLine("- [ ] 買牛奶"), "買牛奶");
    assert.equal(stripMdLine("- [x] 讀完第三章"), "讀完第三章");
    assert.equal(stripMdLine("  * [X] 交報告"), "交報告");
    assert.equal(stripMdLine("![手沖咖啡收據](ns-att://att_123-abc)"), "📷 手沖咖啡收據");
    assert.equal(stripMdLine("![](ns-att://att_123-abc)"), "📷 相片");
    assert.equal(stripMdLine("<details open>"), "");
    assert.equal(stripMdLine("<summary>補充推導</summary>"), "補充推導");
  });
});
