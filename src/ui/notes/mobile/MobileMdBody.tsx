/**
 * MobileMdBody——手機筆記／日記閱讀態的 Markdown 排版（旅客筆記車次④契約 §5.0、§5.5-2；D-筆-54 ＋ v1.42 結構化與內嵌相片升級）。
 *
 * 雙端同等：解析（`domain/markdown`）與 AST→React（`MdBody`）與桌機完全共用同一套引擎，
 * 支援核取方塊直接點擊勾選（`onToggleTask`）、`<details>` 摺疊、GFM 橫捲表格、語法醒目與 `ns-att://` 內嵌相片燈箱（`onUpdateBody`）。
 */
import { useCallback } from "react";
import type { TagOccurrence } from "../../../domain/tags";
import { MdBody } from "../md/MdBody";
import { MdTagSlot } from "../md/mdTagSlot";
import { MTagInline } from "./mobileTagBits";

export interface MobileMdBodyProps {
  body: string;
  /** 空白時那一行字 */
  placeholder: string;
  onOpenTag(key: string): void;
  /** v1.42 3A：點擊核取方塊 `- [ ]` ⇄ `- [x]` 時回傳原始 0-based 行號 */
  onToggleTask?: (lineIndex: number) => void;
  /** v1.42 3B：於燈箱修改圖說或移除相片時，同步回寫 Markdown 內文 */
  onUpdateBody?: (updater: (prev: string) => string) => void;
  /** 選填：燈箱頂部來源說明 */
  sourceLabel?: string;
}

/** MdBody 要的「回到剛才」：手機的小牌不走這條（MdTagSlot 換掉了），只為了滿足型別 */
const NO_BACKREF = () => ({ label: "", restore() {} });

export function MobileMdBody({
  body,
  placeholder,
  onOpenTag,
  onToggleTask,
  onUpdateBody,
  sourceLabel,
}: MobileMdBodyProps) {
  const renderTag = useCallback(
    (occ: TagOccurrence) => (
      <MTagInline
        raw={occ.raw}
        onOpen={(e) => {
          e.stopPropagation();
          onOpenTag(occ.key);
        }}
      />
    ),
    [onOpenTag],
  );
  return (
    <MdTagSlot.Provider value={renderTag}>
      <MdBody
        body={body}
        empty={placeholder}
        backRef={NO_BACKREF}
        onToggleTask={onToggleTask}
        onUpdateBody={onUpdateBody}
        sourceLabel={sourceLabel}
      />
    </MdTagSlot.Provider>
  );
}
