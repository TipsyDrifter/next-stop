/**
 * 手機詳情頁的開關（手機殼班 D-主-69／75；v1.41 2A 支援帶入目標未來定期班次日 `runDate`）：
 * 手機沒有側板，「詳情…」開全螢幕子頁。
 * 任何手機入口（票卡 ⋯、路線圖 ⋯、行程表）都呼叫 `open(nodeId, runDate)`；頁面本身在 MobileShell 掛的 `MobileDetailHost`。
 * 不放進 uiStore：只活在手機殼，兩殼共用會讓桌機側板的開關跟著動。
 */
import { create } from "zustand";

interface MobileDetailState {
  /** 正在看的節點；null＝沒開 */
  nodeId: string | null;
  /** 從行程表點擊特定定期班次時帶入的日期（YYYY-MM-DD） */
  runDate: string | null;
  open(nodeId: string, runDate?: string | null): void;
  close(): void;
}

export const useMobileDetailStore = create<MobileDetailState>((set) => ({
  nodeId: null,
  runDate: null,
  open: (nodeId, runDate = null) => set({ nodeId, runDate: runDate ?? null }),
  close: () => set({ nodeId: null, runDate: null }),
}));
