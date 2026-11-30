/**
 * useNoteAttachments——筆記／日記閱讀態按需載入內嵌相片快取 Hook（第九本第三梯 v1.42 · 3B）。
 *
 * 效能鐵則：
 *   - 當篇沒有 `ns-att://<id>` 時（`attIds.length === 0`），100% 零資料庫查詢、零記憶體開銷。
 *   - 僅針對當篇出現的附件 id 呼叫 `attachmentRepo.listByIds`，列表頁維持零 base64 負載。
 *   - 訂閱 `useAttachmentStore(s => s.revision)`，遠端同步拉取新附件時自動補齊圖片。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { attachmentRepo } from "../../../data/attachmentRepo";
import type { AttachmentRow } from "../../../domain/attachments";
import { useAttachmentStore } from "../../../store/attachmentStore";

const EMPTY_MAP: ReadonlyMap<string, AttachmentRow> = new Map();

export interface NoteAttachmentsState {
  byId: ReadonlyMap<string, AttachmentRow>;
  loading: boolean;
  updateLocalRow: (row: AttachmentRow) => void;
  removeLocalId: (id: string) => void;
}

export function useNoteAttachments(attIds: readonly string[]): NoteAttachmentsState {
  const revision = useAttachmentStore((s) => s.revision);
  const idsKey = attIds.join("\n");
  const stableIds = useMemo(() => (idsKey ? idsKey.split("\n") : []), [idsKey]);

  const [rowsById, setRowsById] = useState<ReadonlyMap<string, AttachmentRow>>(EMPTY_MAP);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (stableIds.length === 0) {
      setRowsById((prev) => (prev.size === 0 ? prev : EMPTY_MAP));
      setLoading(false);
      return;
    }

    let alive = true;
    setLoading(true);
    void attachmentRepo
      .listByIds(stableIds)
      .then((rows) => {
        if (!alive) return;
        const map = new Map<string, AttachmentRow>();
        for (const r of rows) {
          map.set(r.id, r);
        }
        setRowsById(map);
      })
      .catch((e: unknown) => {
        console.warn("[notes/attachments] 載入筆記內嵌相片失敗", e);
        if (alive) setRowsById(EMPTY_MAP);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });

    return () => {
      alive = false;
    };
  }, [stableIds, revision]);

  const updateLocalRow = useCallback((row: AttachmentRow) => {
    setRowsById((prev) => {
      const next = new Map(prev);
      next.set(row.id, row);
      return next;
    });
  }, []);

  const removeLocalId = useCallback((id: string) => {
    setRowsById((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
  }, []);

  return {
    byId: stableIds.length === 0 ? EMPTY_MAP : rowsById,
    loading,
    updateLocalRow,
    removeLocalId,
  };
}
