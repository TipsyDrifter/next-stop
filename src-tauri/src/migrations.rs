//! migration 清單的**唯一來源**（並行地基 甲1；契約 `docs/research/2026-09-29-並行地基-契約.md` §4）。
//!
//! 誰讀這份清單：
//!   * `lib.rs` 的 sql plugin（`plugin_migrations()`）
//!   * `sync::SCHEMA_VERSION`（＝清單長度，導出、不手寫）
//!   * engine／snapshot 測試的 `make_pool`（走訪 `MIGRATIONS`）
//!   * `scripts/probes/wp5-sync-writes/run.mjs`、`run2.mjs`（逐行解析 `mig!(…)`，見下方「介面約定」）
//!
//! **介面約定**：`MIGRATIONS` 裡每一筆 `mig!(…)` 獨佔一行、以 `mig!(` 開頭（前面只能有空白）——probe 用正規式讀它。
//!
//! 新增一支 migration：`migrations/NNNN_<名字>.sql` 新檔＋清單**尾端加一行**。
//! 改正式號：改那一行的版號與檔名＋`git mv` 檔案（`stem_prefix_matches_version` 擋漏改）。
//! 已經裝上主人真機的那幾行**永不再改**（`released_migrations_are_frozen` 擋）。

use tauri_plugin_sql::{Migration, MigrationKind};

/// 一支 migration。版號**顯式寫**在每一筆（不由清單位置推導）：中間插一筆不會讓後面靜默改號。
pub struct MigrationDef {
    pub version: i64,
    /// 檔名去掉 `.sql`，例 "0004_sync"
    pub stem: &'static str,
    pub description: &'static str,
    /// `include_str!` 的原始內容（**未**經 `lf()`；進 sqlx 前由 `plugin_migrations()` 換行尾）
    pub sql: &'static str,
}

impl MigrationDef {
    /// 穩定的識別名＝stem 去掉前面的 `NNNN_`（例 "sync"）。改號時它不變——同步表 spec 的 `since` 存的就是它。
    pub fn key(&self) -> &'static str {
        &self.stem[5..]
    }
}

/// 版號、檔名、說明寫在同一行；`include_str!` 的路徑由檔名組出來，兩者不可能各說各話。
macro_rules! mig {
    ($version:literal, $stem:literal, $desc:literal) => {
        MigrationDef {
            version: $version,
            stem: $stem,
            description: $desc,
            sql: include_str!(concat!("../migrations/", $stem, ".sql")),
        }
    };
}

/// **唯一來源**。新增＝在尾端加一行。已經裝上主人真機的那幾行永不再改。
///
/// sqlx Migrator 只跑 `_sqlx_migrations` 裡沒有的版本，已跑過的只驗 checksum
/// → 既有版本的 SQL 一個字都不能改（改了舊 DB 會啟動失敗），新東西一律新開一支。
pub const MIGRATIONS: &[MigrationDef] = &[
    mig!(1, "0001_baseline", "v2 baseline: flexible rail tree (nodes) + work_logs + settings"),
    mig!(2, "0002_today", "today view: nodes.today_position/carried_from + work_logs.event (backfill issued)"),
    mig!(3, "0003_repeat", "repeat engine: occurrences table + legacy free-text repeat_rule migration"),
    // v1.1.1：純 DDL 三張表（sync_meta／sync_outbox／sync_cells），不生資料列（U8）。
    // 同步總開關沒開之前三張表全空、既有路徑零改變；backup plugin 排在 sql 之前，升級前照樣先有快照。
    mig!(4, "0004_sync", "sync foundation: sync_meta + sync_outbox + sync_cells (no data rows)"),
    mig!(5, "0005_notes_notes", "notes: notes table (capture / inbox / notes; diary columns reserved)"),
    mig!(6, "0006_timetable_blocks", "timetable: time_categories + time_blocks (starter categories are seeded by the app, not here)"),
    mig!(7, "0007_ticket_ledger", "ticket: tk_currencies + tk_accounts + tk_categories + tk_entries (TWD and the two uncategorized rows are seeded by the app, not here)"),
    mig!(8, "0008_notes_tags", "notes: tags + taggings (deterministic ids; nested by name)"),
    mig!(9, "0009_ticket_time", "ticket time: nodes.scheduled_time (business-day HH:MM) + nodes.time_overrides (per-run JSON)"),
    mig!(10, "0010_ticket_plan", "ticket plan: tk_budgets + tk_repeats + tk_entries.repeat_id (no data rows)"),
    // 施工期暫定號（時刻表③）。進驗收時由主對話發正式號：改這一行的版號＋檔名＋git mv，程式其餘地方不寫號碼
    mig!(11, "0011_timetable_goals", "timetable goals: time_goals (category-group hour targets: repeating day/week/month, since, until, range)"),
    // 同步引擎班（D-主-120／121）；v1.21.0 起為正式號、已進 RELEASED 凍結表。
    mig!(12, "0012_time_overrides", "sync engine: node_time_overrides (per-run time override rows; nodes.time_overrides column retired in place)"),
    mig!(13, "0013_tag_rename", "sync engine: tags.renamed_to (rename destination for post-pull reconcile of revived shells)"),
    // 回饋乙（D-主-151）；施工期暫定號，進驗收時由主對話發正式號。
    mig!(14, "0014_node_sort_key", "nodes sort key: nodes.sort_key (fractional index; nodes.position retired in place, backfilled by the app)"),
    // 時刻表⑦（D-時-156～166）；正式號 0015（主對話 11-01 發）
    mig!(15, "0015_timetable_plans", "timetable plans: time_blocks.note + time_routines (weekday-auto routine templates) + time_plans (per-day plan rows: materialized routine segments, extra ticket slots)"),
    // 售票口④（D-票-76）；正式號 0016（主對話 11-03 發，v1.24.0 合併）
    mig!(16, "0016_ticket_wish", "ticket wish: tk_wishes (wish list; bought = entry_id points at an alive entry) + tk_templates (manual entry bookmarks) (no data rows)"),
    // 第五本第一梯 ③ 車庫與回顧（D-主-208～214）；正式號 0017（主對話 11-03 發，v1.24.0 合併）
    mig!(17, "0017_stamps", "depot: stamps (station stamps for things that happened: opening, station/route/line arrivals, anniversaries, sparse milestones; deterministic ids)"),
    // 週方針（戊，D-主-251）；正式號 0018（主對話 11-03 發，v1.24.0 合併）
    mig!(18, "0018_week_aims", "week aims: week_aims (3-5 weekly direction lines per week; optional route attach; done stamp; carried_from = source aim id)"),
    // 壬 候車室（D-主-519～521）；正式號 0019（主對話 11-06 發）
    mig!(19, "0019_waitroom_kind", "waiting room: wr_kinds (user-managed kinds with realize action; seeds via repository) + tk_wishes.kind_id/target_kind/target_id (realized-into record; alive = realized, mirrors entry_id)"),
    // ⑫ 看板與篩選（D-主-471）；正式號 0020（主對話 11-06 發）
    mig!(20, "0020_node_station", "node station: nodes.station_id (leaf tasks attach to a station of their route; orphans resolved at read time)"),
    // 第六本第三梯（D-時-190）；正式號 0021（主對話 11-10 發）
    mig!(21, "0021_time_plan_adhoc", "timetable adhoc plans: time_plans.kind ('adhoc') + time_plans.route_id (optional route binding for adhoc/theme reservations)"),
    // 第六本第四梯（v1.30；D-主-560～564）：車窓・理想手札與車窓の問い
    mig!(22, "0022_ideal_techo", "ideal techo: ideal_cards (frontispiece cards with window illustrations & compressed photos, pinned motto) + ideal_reflections (daily window Q&A, diary note link, cross-time review)"),
    // 第七本第三梯（v1.33；G1 / 功能 2 / G2）：統計專題表與作息範本生效區間
    mig!(23, "0023_v133_stats_and_prefs", "v1.33 stats & prefs: time_stat_topics (pinned custom stats topics with optional day_start_hour) + time_routines.start_day/end_day"),
    // 第四梯（討論 6 · D-FB-7）：期間自由券、預留席車票與逐班填空／待辦入座
    mig!(24, "0024_flexible_tickets", "flexible tickets: nodes.scheduled_end (inclusive range end) + nodes.is_placeholder (reserved seat flag)"),
    mig!(25, "0025_override_seating", "override seating: node_time_overrides.custom_title + node_time_overrides.seated_node_id"),
    // 第八本第二梯（v1.37 · D-1.36-7）：多日乘車日旗標（區分多日乘車日 vs 期間自由券）
    mig!(26, "0026_multi_day_schedule", "multi-day schedule: nodes.is_multi_day (1 = continuous multi-day scheduled ticket; NULL/0 = flexible range ticket)"),
    // 第八本第三梯（v1.38 · D-1.36-5）：售票口品項／來源雙欄分離、手續費、刷卡分期與信用卡帳單週期
    mig!(27, "0027_ticket_v138", "ticket v1.38: item column, fee_minor/fee_main_minor, installment group fields, and credit card billing cycle fields"),
    // 第八本第四梯（v1.39 · D-1.36-5）：跨模組輕量相片附件櫃、時間塊地點標記與時刻表行為鏈
    mig!(28, "0028_attachments_and_chains", "attachments & chains: attachments table (on-demand compressed photos), time_blocks.location, and time_chains templates"),
    // 第九本第三梯（v1.42 · D-1.42-1）：旅客筆記多層子頁面樹（parent_id + sort_key）
    mig!(29, "0029_notes_subpages", "notes subpages: notes.parent_id + notes.sort_key"),
    // 第九本第四梯（v1.43 · 4A）：售票口長線金融合約匣（定存／保單／分期貸款）
    mig!(30, "0030_ticket_contracts", "ticket contracts: tk_contracts (fixed deposits, insurance cycles, and loan amortization)"),
];

/// migration SQL 進 sqlx 之前一律換成 LF。
/// 為什麼（v1.1.5 真機，2026-09-28）：sqlx 的 checksum 算的是 SQL 的**原始位元組**；這台 git `autocrlf=true`，
/// 在 worktree 新 checkout 時四支 .sql 全變 CRLF，`include_str!` 就把 CRLF 嵌進 exe——主人桌機與手機的
/// `_sqlx_migrations` 記的是 LF 版 checksum，比對不上 ⇒ `Database.load` 直接拒開、整個 App 讀不到資料庫。
/// 沙盒抓不到，因為沙盒 DB 是同一顆 exe 新建的。`.gitattributes` 已鎖 `*.sql eol=lf`，這裡再擋一道。
pub(crate) fn lf(sql: &'static str) -> &'static str {
    if sql.contains('\r') {
        Box::leak(sql.replace("\r\n", "\n").replace('\r', "\n").into_boxed_str())
    } else {
        sql
    }
}

/// 交給 `tauri_plugin_sql::Builder::add_migrations` 的清單（每筆 `lf()` 過、一律 `Up`）。
pub fn plugin_migrations() -> Vec<Migration> {
    MIGRATIONS
        .iter()
        .map(|m| Migration {
            version: m.version,
            description: m.description,
            sql: lf(m.sql),
            kind: MigrationKind::Up,
        })
        .collect()
}

/// 用穩定名查版號（例 `version_of("sync") == Some(4)`）；查不到回 None。
pub fn version_of(key: &str) -> Option<i64> {
    MIGRATIONS.iter().find(|m| m.key() == key).map(|m| m.version)
}

/// 守門測試（契約 §4.3；**永久保留**）。
#[cfg(test)]
mod tests {
    use super::*;

    /// 已發行 migration 的 sqlx checksum：(version, stem, SHA-384(lf(sql)) 的 hex)。
    /// 前四筆的值與 G0 金樣（`sync/foundation_golden.rs` 的 `RELEASED_MIGRATIONS_SHA384`）相同。
    /// **每發行一支新 migration，調度在發版的那個 commit 把它加進這張表**（契約 §4.3、§15-7）。
    const RELEASED: &[(i64, &str, &str)] = &[
        (
            1,
            "0001_baseline",
            "d89a4692e07a597972fa938986e0bfc6a41b4c0babda5b17f009cb7dd39e8908cb4848f2443401c4add041d481d4a302",
        ),
        (
            2,
            "0002_today",
            "6a49cb4a5eac56909873b4d1a812000674f9bfee34988e9ef8c4afd0640ff5a958b35f5c3b577eece018f4831dfd030b",
        ),
        (
            3,
            "0003_repeat",
            "92707feb34dfb17fca8c00380495886f0a0bf73f3b179054521318f83b84e40855cbc9a1d27a4490fc334665a0f9f62f",
        ),
        (
            4,
            "0004_sync",
            "3d6aa560bedadda489c2c3e18fdb8b12e3553083b3818ec678503fcb2a29f82597b86f8901fe6409cf2d395581c45b27",
        ),
        // v1.2.0 發行（旅客筆記①）
        (
            5,
            "0005_notes_notes",
            "020fbe62464d1c72d15f97322ad9737c5fc2d7f9a837bf5c04379cbc470104dee6e640f07c2b3f41e2e0ff8fb2aac698",
        ),
        (
            6,
            "0006_timetable_blocks",
            "6a37993883d8807ff91e3c3f0759a45276e12d9d664dee50ce7008f5f3a63a29f1fd292c9271c4ba28da63267f02d0da",
        ),
        (
            7,
            "0007_ticket_ledger",
            "8145de556b1d8984b89704756094825627506d28f4882fe7569580ec987fe808aa388598d8d585c37776572d5ada88db",
        ),
        (
            8,
            "0008_notes_tags",
            "91ae726c2b334537a19a6452372e215da9fb0fd28e41a45f749a53d2e96ceb29e27a7cb00cda4e1739a836e86fd1a540",
        ),
        (
            9,
            "0009_ticket_time",
            "2989841db66e9f4a832004ec998603c55bcc8c43bb0aad5f7efe7b2b722aeadf6aaebf1d410c8950f79b5d931624a324",
        ),
        (
            10,
            "0010_ticket_plan",
            "0db42374c4b7e71a45c0b213494ddb7c0bc0b5059b44909c1043386ce0572cd50b72dcb0f6291fe193449870b2d3b0d6",
        ),
        (
            11,
            "0011_timetable_goals",
            "a17d0b710f8ab6cf58aae67191e98a9fd7a850ef02759f15de733cf5c183f1728587d5800329b1c06bf8103f93abd10c",
        ),
        (
            12,
            "0012_time_overrides",
            "5850934e94986b2cef5e7a90cd312eddf5060dada78db5a7bb7f5c550709e8e84028c6466ea51ba4b3247bda07eb9d7e",
        ),
        (
            13,
            "0013_tag_rename",
            "3704c6dd05f039a5f684bf62169d63131d9515539de41cf441ac6ff454fa28547d0ce8c293ff166c0f7dc802c0fe520a",
        ),
        (
            14,
            "0014_node_sort_key",
            "edc7f7fca25f1ab4afbcaa0d0ef23a697248c7b4e9e5777bdad7cabd6f79f0d86cf4fe5ea8cb2738890b5a1db061b700",
        ),
        (
            15,
            "0015_timetable_plans",
            "5b18822b1883dd3bec602098403b96f70f4a2f5cc3df6a925eec9af934a765271e6c734d2ba7b28d876bb9d87e34f714",
        ),
        (
            16,
            "0016_ticket_wish",
            "888d75b240e4f4c2b413a8796138d092da21daa9f2b12805c454c5e9070b5d338b2a295a5b48455f5f2a0faf1ea20486",
        ),
        (
            17,
            "0017_stamps",
            "7030db7acd25350bd5656262a07095107ff858f4071fa1934f1020ad97fc5793713e6e9d262c53e38e918dc7bf14b027",
        ),
        (
            18,
            "0018_week_aims",
            "a3d14ad7c1a90b46ad5c902ea401e2b7efda85257b91d671ca51158221c06c5fc69698ce509046c450f6a5576f3d7c91",
        ),
        (
            19,
            "0019_waitroom_kind",
            "6a51fe477c742ef7fceed204caa32a26e96aa1b31390c885f56fb27af388e94d13cd3c22456b2597eb1224674d1f6163",
        ),
        (
            20,
            "0020_node_station",
            "cd7521635d02511afb4a120c5a54a8b7885ed4765c3b47a0e8934d6274a6308fc78f3868ebbdd3cdeb1e049991237507",
        ),
        (
            21,
            "0021_time_plan_adhoc",
            "5fd0a431ee70dea312cf3d6aa49e753c0fcd30e5354dd03e43d7c0eade66a6228bfb1f5df53877f4f27374b8ae84eac0",
        ),
        (
            22,
            "0022_ideal_techo",
            "e182f2ac672110fe80dd081fb3fc189ec13244ee6d2f40c7170c154562625fa8b49ec4cea251405b257201748f4fe48f",
        ),
        (
            23,
            "0023_v133_stats_and_prefs",
            "3dc406382da33dc6b24f01ac024e51be3df57349c736f7893bf1b221c18d86d82a20c0fa839a100135102d94dc8fbb0b",
        ),
        // v1.35.0 發行（期間自由券、預留席車票與定期班次填空／入座）
        (
            24,
            "0024_flexible_tickets",
            "2b3b62857509716118a6fa6202f18d75b7a24f2793d1b3127bc0158202d774a5b96fb542be77dd171c205e334e2e6a6a",
        ),
        (
            25,
            "0025_override_seating",
            "5ae90b035b3f1b5dfb2b7298a53c183ab04a3750f89b8e5392fc46b3bcccdeef276d36552e7fa21dbc4cb5fd469899bb",
        ),
        // v1.37.0 發行（多日乘車日旗標，區分多日乘車日 vs 期間自由券）
        (
            26,
            "0026_multi_day_schedule",
            "2d5874e8c9314a89eaf4d554c34fcce7f319adc8bdfb6f81ce1e6b16599b3614cb8f1cf8b91679f97d5e889d45cda74f",
        ),
        // v1.38.0 發行（售票口黃金雙欄、手續費、刷卡分期與信用卡帳單週期）
        (
            27,
            "0027_ticket_v138",
            "ab1f578b1aaba45bcb1bee95d44a6cd8fc7b6780460a57e0718b88fb652d57f4b2c4cc6c52f4354a7540161c9b4f10b9",
        ),
        // v1.39.0 發行（跨模組輕量相片附件櫃、時間塊地點標記與時刻表行為鏈）
        (
            28,
            "0028_attachments_and_chains",
            "21816052f3e54bce1d66475f14caed284100c84412c011135d031d65340289967428bb248a7af68522a5441756bea0b3",
        ),
        // v1.42.0 發行（旅客筆記多層子頁面樹 parent_id + sort_key）
        (
            29,
            "0029_notes_subpages",
            "04ccc3a9ea302f020ca2a61e1f81d44545eb1b71b7c51b97a24fa8d711e307972366ad9d5e02704cb7c892a54878f32e",
        ),
        // v1.43.0 發行（售票口長線金融合約匣 tk_contracts）
        (
            30,
            "0030_ticket_contracts",
            "4ed5a162214449be27d3c8f237cd128179885c24ab53ff0964cec349ea62d0b4807b9d95c6efe8f478c74c0c920d3019",
        ),
    ];

    #[test]
    fn versions_unique_increasing_contiguous() {
        assert!(!MIGRATIONS.is_empty(), "migration 清單是空的");
        for (i, m) in MIGRATIONS.iter().enumerate() {
            assert_eq!(
                m.version,
                i as i64 + 1,
                "第 {} 筆（{}）的版號是 {}，應為 {}：版號必須從 1 起連號、嚴格遞增、不重複",
                i + 1,
                m.stem,
                m.version,
                i + 1
            );
        }
    }

    #[test]
    fn schema_version_equals_count() {
        assert_eq!(crate::sync::SCHEMA_VERSION as usize, MIGRATIONS.len());
    }

    #[test]
    fn stem_prefix_matches_version() {
        for m in MIGRATIONS {
            let want = format!("{:04}", m.version);
            assert!(
                m.stem.len() > 5 && m.stem.is_char_boundary(5),
                "{}：檔名太短，應為 NNNN_<名字>",
                m.stem
            );
            assert_eq!(&m.stem[..4], want, "{}：檔名前四碼與版號 {} 不符", m.stem, m.version);
            assert_eq!(&m.stem[4..5], "_", "{}：第五碼應為 `_`", m.stem);
        }
    }

    #[test]
    fn keys_unique() {
        let mut seen = std::collections::BTreeSet::new();
        for m in MIGRATIONS {
            assert!(!m.key().is_empty(), "{}：key 是空的", m.stem);
            assert!(seen.insert(m.key()), "migration 的 key `{}` 重複（{}）", m.key(), m.stem);
        }
    }

    #[test]
    fn no_orphan_sql_files() {
        let dir = std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/migrations"));
        let mut files: Vec<String> = std::fs::read_dir(dir)
            .unwrap_or_else(|e| panic!("讀不到 {}：{e}", dir.display()))
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with(".sql"))
            .collect();
        files.sort();
        for f in &files {
            let stem = &f[..f.len() - 4];
            assert!(
                MIGRATIONS.iter().any(|m| m.stem == stem),
                "migrations/{f} 沒有登記在 MIGRATIONS（加了檔卻忘了在清單尾端加一行）"
            );
        }
        assert_eq!(files.len(), MIGRATIONS.len(), "migrations/ 的 .sql 檔數與清單筆數不符：{files:?}");
    }

    /// 任何一支 migration 在 checkout 裡不得帶 CR（否則 checksum 與所有既有 DB 不符）。
    /// 失敗＝這份 checkout 的行尾被 autocrlf 改寫，先修 .gitattributes／重新 checkout 再 build。
    #[test]
    fn migrations_are_lf_in_checkout() {
        for m in MIGRATIONS {
            assert!(!m.sql.contains('\r'), "{}.sql 帶 CR：這份 checkout 被 autocrlf 改寫了", m.stem);
        }
    }

    #[test]
    fn lf_normalizes_crlf_and_leaves_lf_alone() {
        assert_eq!(super::lf("a\r\nb\r\n"), "a\nb\n");
        let s: &'static str = "a\nb\n";
        assert!(std::ptr::eq(super::lf(s), s));
    }

    /// **永久的牙齒**：sqlx 認帳就是用這個 checksum，測試紅＝主人的資料庫會拒開。
    #[test]
    fn released_migrations_are_frozen() {
        use sha2::{Digest, Sha384};
        let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
        assert!(RELEASED.len() <= MIGRATIONS.len(), "已發行表比清單還長：有已發行的 migration 被移除了");
        for (m, (v, stem, sum)) in MIGRATIONS.iter().zip(RELEASED) {
            assert_eq!((m.version, m.stem), (*v, *stem), "已發行的 migration 被改號或改名");
            let ours = hex(Sha384::digest(lf(m.sql).as_bytes()).as_slice());
            assert_eq!(ours, *sum, "{stem}：已發行 migration 的位元組被動過（sqlx 會拒開主人的資料庫）");
        }
        // 與 G0 金樣交叉核對（金樣檔凍結；這張表日後只會在尾端長）
        let golden = crate::sync::engine::foundation_golden::RELEASED_MIGRATIONS_SHA384;
        assert_eq!(&RELEASED[..golden.len()], golden, "已發行表的前段與 G0 金樣不符");
    }

    #[test]
    fn plugin_migrations_mirror_list() {
        let ms = plugin_migrations();
        assert_eq!(ms.len(), MIGRATIONS.len());
        for (p, m) in ms.iter().zip(MIGRATIONS) {
            assert_eq!(p.version, m.version);
            assert_eq!(p.description, m.description);
            assert_eq!(p.sql, lf(m.sql));
            assert!(matches!(p.kind, MigrationKind::Up));
        }
    }

    #[test]
    fn version_of_by_key() {
        assert_eq!(version_of("baseline"), Some(1));
        assert_eq!(version_of("sync"), Some(4));
        assert_eq!(version_of("0004_sync"), None);
        assert_eq!(version_of("nope"), None);
    }
}
