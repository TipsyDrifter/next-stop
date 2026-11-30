-- 0029: 旅客筆記多層子頁面樹（母筆記指標 parent_id ＋ 同層分數排序鍵 sort_key）
-- 不設 REFERENCES 外鍵，確保雙機亂序同步與離線併發搬移零掉包；孤兒與防環於讀取層統一升回頂層。

ALTER TABLE notes ADD COLUMN parent_id TEXT;
ALTER TABLE notes ADD COLUMN sort_key TEXT;

CREATE INDEX IF NOT EXISTS idx_notes_parent_sort
    ON notes(parent_id, sort_key)
    WHERE deleted_at IS NULL;
