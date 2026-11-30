/**
 * useNotePhotoInsert——筆記／日記編輯器共用相片壓縮與游標內嵌控制器（第九本第三梯 v1.42 · 3B）。
 *
 * 涵蓋三種輸入通道：
 *   1. `openFilePicker()`：開啟系統選圖（同時立起 `pickingPhotoRef`，供手機編輯器擋住開相簿期間的 `onBlur` 失焦退出！）
 *   2. `handlePaste`：攔截 `<textarea>` 剪貼簿貼上圖片（純文字貼上完全放行）
 *   3. `handleDrop`／`handleDragOver`：攔截圖片檔拖放
 *
 * 內部流程：
 *   `compressPhoto`（WebP/JPEG ≤180KB）→ `ensureEntityId()`（未落庫草稿自動建檔取得穩定 id）
 *   → `attachmentRepo.addAttachment({ entityType: "notes:note", ... })`
 *   → `useAttachmentStore.bumpCount` → 於游標位置插入 `![相片](ns-att://<id>)`（多張分行插入）。
 */
import {
  createElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type MutableRefObject,
  type ReactElement,
  type RefObject,
} from "react";
import { attachmentRepo } from "../../../data/attachmentRepo";
import {
  MAX_NOTE_ATTACHMENTS,
  remainingAttachmentSlots,
  type AttachmentRow,
} from "../../../domain/attachments";
import { compressPhoto } from "../../../lib/compressPhoto";
import { useAttachmentStore } from "../../../store/attachmentStore";
import { useUiStore } from "../../../store/uiStore";
import "./noteEditorTools.css";

export interface InsertPhotoRange {
  from: number;
  to: number;
}

export interface UseNotePhotoInsertOptions {
  taRef: RefObject<HTMLTextAreaElement | null>;
  /** 取得最新內文字串（避免非同步壓縮期間讀到舊閉包） */
  getBody: () => string;
  /** 寫回更新後的內文字串（由呼叫端執行 setBody + queue 存檔） */
  onChangeBody: (nextBody: string) => void;
  /**
   * 確保目前編輯的筆記／日記已落庫並回傳其實體 `id`。
   * 若是尚未落庫的 `draftNew` 或日記新草稿，呼叫端在此先行建檔回傳新 `id`；失敗回 `null`。
   */
  ensureEntityId: () => Promise<string | null>;
  /** 選填：已知固定的實體 id（非空時直接使用，免呼叫 ensureEntityId） */
  entityId?: string | null;
}

export interface NotePhotoInsertController {
  /** 隱藏 `<input type="file" accept="image/*" multiple>` 元素，直接掛入元件 JSX */
  fileInput: ReactElement;
  /** 手機端開系統相簿期間為 `true`，供 `<textarea onBlur>` 判斷不退出編輯態 */
  pickingPhotoRef: MutableRefObject<boolean>;
  /** 目前是否正在壓縮與寫入相片 */
  busy: boolean;
  /** 開啟系統檔案／相簿挑選器（可選填指定替換範圍，如斜線選單 `/photo`） */
  openFilePicker: (replaceRange?: InsertPhotoRange) => void;
  /** 掛在 `<textarea onPaste>` */
  handlePaste: (e: ClipboardEvent<HTMLTextAreaElement | HTMLElement>) => void;
  /** 掛在 `<textarea onDrop>` */
  handleDrop: (e: DragEvent<HTMLTextAreaElement | HTMLElement>) => void;
  /** 掛在 `<textarea onDragOver>` */
  handleDragOver: (e: DragEvent<HTMLTextAreaElement | HTMLElement>) => void;
  /** 直接餵入圖片檔批次壓縮插入 */
  ingestFiles: (files: readonly Blob[], replaceRange?: InsertPhotoRange) => Promise<void>;
}

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e ?? "");
}

export function useNotePhotoInsert(opts: UseNotePhotoInsertOptions): NotePhotoInsertController {
  const { taRef, getBody, onChangeBody, ensureEntityId, entityId } = opts;
  const inputId = useId();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const pickingPhotoRef = useRef(false);
  const pendingRangeRef = useRef<InsertPhotoRange | null>(null);
  const restoreCaretRef = useRef<number | null>(null);
  const focusCleanupRef = useRef<(() => void) | null>(null);
  const [busy, setBusy] = useState(false);

  const latestRef = useRef({ getBody, onChangeBody, ensureEntityId, entityId });
  latestRef.current = { getBody, onChangeBody, ensureEntityId, entityId };

  useEffect(() => {
    return () => {
      focusCleanupRef.current?.();
      focusCleanupRef.current = null;
      pickingPhotoRef.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    const pos = restoreCaretRef.current;
    const ta = taRef.current;
    if (pos === null || !ta) return;
    restoreCaretRef.current = null;
    ta.focus({ preventScroll: true });
    const clamped = Math.max(0, Math.min(ta.value.length, pos));
    ta.setSelectionRange(clamped, clamped);
  });

  const clearPickingGuardSoon = useCallback(() => {
    focusCleanupRef.current?.();
    focusCleanupRef.current = null;
    setTimeout(() => {
      pickingPhotoRef.current = false;
    }, 320);
  }, []);

  const ingestFiles = useCallback(
    async (files: readonly Blob[], replaceRange?: InsertPhotoRange): Promise<void> => {
      const imageBlobs = files.filter((f) => !f.type || f.type.startsWith("image/"));
      if (imageBlobs.length === 0 || busy) return;

      // 在非同步壓縮前先記下當下 `<textarea>` 游標位置
      const ta = taRef.current;
      const initialBody = latestRef.current.getBody();
      const range: InsertPhotoRange = replaceRange ?? {
        from: ta ? ta.selectionStart : initialBody.length,
        to: ta ? ta.selectionEnd : initialBody.length,
      };

      setBusy(true);
      try {
        const knownId = latestRef.current.entityId?.trim();
        const targetId = knownId || (await latestRef.current.ensureEntityId());
        if (!targetId) {
          useUiStore.getState().showToast({ message: "無法取得筆記編號，請先輸入一點內容再試" });
          return;
        }

        const existing = await attachmentRepo.listByEntity("notes:note", targetId);
        const slots = remainingAttachmentSlots(existing.length, "notes:note");
        if (slots <= 0) {
          useUiStore.getState().showToast({
            message: `每篇筆記最多可內嵌 ${MAX_NOTE_ATTACHMENTS} 張相片`,
          });
          return;
        }

        const picked = imageBlobs.slice(0, slots);
        if (imageBlobs.length > slots) {
          useUiStore.getState().showToast({
            message: `每篇最多 ${MAX_NOTE_ATTACHMENTS} 張相片，已自動取前 ${slots} 張`,
          });
        }

        const added: AttachmentRow[] = [];
        for (const blob of picked) {
          const compressed = await compressPhoto(blob);
          const row = await attachmentRepo.addAttachment({
            entityType: "notes:note",
            entityId: targetId,
            photoData: compressed.dataUrl,
            mime: compressed.mimeType,
            width: compressed.width,
            height: compressed.height,
            byteSize: compressed.byteSize,
            caption: "",
          });
          added.push(row);
        }
        if (added.length === 0) return;

        useAttachmentStore.getState().bumpCount("notes:note", targetId, added.length);

        const curBody = latestRef.current.getBody();
        const from = Math.max(0, Math.min(curBody.length, range.from));
        const to = Math.max(from, Math.min(curBody.length, range.to));
        const before = curBody.slice(0, from);
        const after = curBody.slice(to);
        const mdLines = added.map((r) => `![相片](ns-att://${r.id})`).join("\n");
        const leadNl = before.length > 0 && !before.endsWith("\n") ? "\n" : "";
        const trailNl = after.length > 0 && !after.startsWith("\n") ? "\n" : after.length === 0 ? "\n" : "";
        const nextBody = before + leadNl + mdLines + trailNl + after;

        restoreCaretRef.current = before.length + leadNl.length + mdLines.length + (after.length === 0 ? 1 : 0);
        latestRef.current.onChangeBody(nextBody);
      } catch (e) {
        useUiStore.getState().showToast({
          message: errMessage(e).trim() || "相片插入失敗——請換一張相片再試",
        });
      } finally {
        setBusy(false);
        clearPickingGuardSoon();
      }
    },
    [busy, clearPickingGuardSoon, taRef],
  );

  const openFilePicker = useCallback(
    (replaceRange?: InsertPhotoRange) => {
      if (busy) return;
      const ta = taRef.current;
      const curBody = latestRef.current.getBody();
      pendingRangeRef.current = replaceRange ?? {
        from: ta ? ta.selectionStart : curBody.length,
        to: ta ? ta.selectionEnd : curBody.length,
      };
      pickingPhotoRef.current = true;

      focusCleanupRef.current?.();
      const onWindowFocus = () => {
        // 使用者在系統選檔對話框按取消返回視窗時，稍候 file input onChange 結算後解除旗標
        setTimeout(() => {
          pickingPhotoRef.current = false;
          taRef.current?.focus({ preventScroll: true });
        }, 380);
      };
      if (typeof window !== "undefined") {
        window.addEventListener("focus", onWindowFocus, { once: true });
        focusCleanupRef.current = () => window.removeEventListener("focus", onWindowFocus);
      }

      fileRef.current?.click();
    },
    [busy, taRef],
  );

  const handlePaste = useCallback(
    (e: ClipboardEvent<HTMLTextAreaElement | HTMLElement>) => {
      const items = e.clipboardData?.items;
      if (!items || !items.length) return;
      const imgs: Blob[] = [];
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (it.kind === "file" && it.type.startsWith("image/")) {
          const blob = it.getAsFile();
          if (blob) imgs.push(blob);
        }
      }
      if (imgs.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      void ingestFiles(imgs);
    },
    [ingestFiles],
  );

  const handleDragOver = useCallback((e: DragEvent<HTMLTextAreaElement | HTMLElement>) => {
    const types = e.dataTransfer?.types;
    if (types && Array.from(types).includes("Files")) {
      e.preventDefault();
    }
  }, []);

  const handleDrop = useCallback(
    (e: DragEvent<HTMLTextAreaElement | HTMLElement>) => {
      const fileList = e.dataTransfer?.files;
      if (!fileList || fileList.length === 0) return;
      const imgs = Array.from(fileList).filter((f) => f.type.startsWith("image/"));
      if (imgs.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      void ingestFiles(imgs);
    },
    [ingestFiles],
  );

  const onFileChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const list = e.target.files ? Array.from(e.target.files) : [];
      e.target.value = "";
      const savedRange = pendingRangeRef.current ?? undefined;
      pendingRangeRef.current = null;
      if (list.length > 0) {
        void ingestFiles(list, savedRange);
      } else {
        clearPickingGuardSoon();
      }
    },
    [clearPickingGuardSoon, ingestFiles],
  );

  const fileInput = createElement("input", {
    ref: fileRef,
    id: inputId,
    type: "file",
    accept: "image/*",
    multiple: true,
    className: "ns-note-photo-filein",
    tabIndex: -1,
    "aria-hidden": true,
    onChange: onFileChange,
  });

  return {
    fileInput,
    pickingPhotoRef,
    busy,
    openFilePicker,
    handlePaste,
    handleDrop,
    handleDragOver,
    ingestFiles,
  };
}
