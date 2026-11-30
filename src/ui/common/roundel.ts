/**
 * 路線圓牌（.roundel）的填色換算——M3 ② 主題換裝收口。
 *
 * 為什麼要換算：路線色在畫面上有兩種身分。
 *   ① 當「字色／線色」用（大綱票根 .stub、側板 .panel-kind）＝飽和本色，壓在淺票紙上剛好。
 *   ② 當「填色圓牌」用（書封路線清單、快速跳轉結果列）＝原型的語彙是**亮盤深字**
 *      （m3-ext-routemap.html：`.roundel{color:#1d1f3a}`，底色吃 --roundel-e1/j/l2 這一組淺色階）。
 * DB 存的是 "var(--route-preset-N)"（＝①的飽和本色），直接拿去當②的圓底，就會變成深字壓深底：
 * 粉彩星空實測只有 2.4–2.6:1 對比，代碼近乎看不見（銀河版的預設盤本來就是淺色，所以只有亮色主題出事）。
 * 故：預設盤 → 換成同一支路線的淺色階 token；使用者自訂的 #hex 沒有淺色階，改用亮度判斷字色保底。
 */

const PRESET_RE = /^var\(--route-preset-([1-4])\)$/;
const HEX_RE = /^#([0-9a-f]{6})$/i;

/** 深色自訂盤上的字色（近白）——只有在自訂色偏暗時才蓋掉 CSS 的深字預設 */
const INK_ON_DARK = "#f1f0fa";

/** sRGB 相對亮度（WCAG 2.x） */
function luminance(hex: string): number {
  const n = parseInt(hex, 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

/**
 * 給 `.roundel` 用的 inline style：填色（＋必要時的字色）。
 * @param color 節點存的路線色："var(--route-preset-N)"／"#rrggbb"／null（＝預設第 4 色）
 */
export function roundelStyle(color: string | null | undefined): { background: string; color?: string } {
  const raw = color ?? "var(--route-preset-4)";
  const preset = raw.match(PRESET_RE);
  if (preset) return { background: `var(--roundel-preset-${preset[1]})` };

  const hex = raw.match(HEX_RE);
  if (hex && luminance(hex[1]) < 0.35) return { background: raw, color: INK_ON_DARK };
  return { background: raw };
}

/* ───────────── v1.41 2D（D-1.41-3）全站正圓襯線路線番號章字寬與階梯縮字計算 ───────────── */

/** 計算路線代碼視覺寬度單位（ASCII／半形計 1，漢字／全形字計 2） */
export function roundelVisualUnits(text: string): number {
  let u = 0;
  for (const ch of Array.from(text)) {
    const code = ch.codePointAt(0) ?? 0;
    u += code > 0x024f ? 2 : 1;
  }
  return u;
}

export interface RoundelDisplayMeta {
  /** 實際印在圓內的文字（若為圓點模式則為空字串） */
  text: string;
  /** 視覺寬度階梯（1..4） */
  tier: 1 | 2 | 3 | 4;
  /** 是否改繪製實心小圓點（無代碼且 fallback="dot"，或極迷你處退回圓點） */
  isDot: boolean;
  /** 字級相對圓直徑比例（fontSize = sizePx * fontScale） */
  fontScale: number;
  /** 水平微幅鉛字緊縮比（1 = 不緊縮；3~4 碼微縮保持襯線穩重感不破框） */
  condense: number;
  /** 若因極迷你（<=15px）截為首字或圓點時保留完整代碼供 title 提示 */
  truncatedFrom: string | null;
}

/**
 * 依圓牌直徑 `sizePx` 與 1～4 碼字數計算正圓內最佳字級與緊縮係數：
 *   - 死守 `50%` 正圓與經典襯線體（`Fraunces` / `Noto Serif TC`）
 *   - `sizePx <= 15` 極迷你處（如 14px 建票列、15px 看板路徑）：超長時優雅退回首字或圓點
 */
export function roundelDisplayMeta(
  code: string | null | undefined,
  name: string | null | undefined,
  sizePx: number,
  fallback: "initial" | "dot" | "dash" = "initial",
): RoundelDisplayMeta {
  const rawCode = (code ?? "").trim();
  if (!rawCode) {
    if (fallback === "dot") {
      return { text: "", tier: 1, isDot: true, fontScale: 0.46, condense: 1, truncatedFrom: null };
    }
    if (fallback === "dash") {
      return { text: "－", tier: 2, isDot: false, fontScale: 0.44, condense: 1, truncatedFrom: null };
    }
    const first = Array.from((name ?? "").trim())[0] ?? "・";
    const u = roundelVisualUnits(first);
    return {
      text: first,
      tier: u >= 2 ? 2 : 1,
      isDot: false,
      fontScale: u >= 2 ? 0.44 : 0.5,
      condense: 1,
      truncatedFrom: null,
    };
  }

  const rawUnits = roundelVisualUnits(rawCode);
  // 極迷你圓章（<=15px）：超過可辨識字寬時退回首字或圓點，避免擠成一團墨點
  if (sizePx <= 15 && (rawUnits >= 4 || (sizePx <= 14 && rawUnits >= 3))) {
    if (fallback === "dot") {
      return { text: "", tier: 1, isDot: true, fontScale: 0.46, condense: 1, truncatedFrom: rawCode };
    }
    const first = Array.from(rawCode)[0] ?? rawCode;
    const fu = roundelVisualUnits(first);
    return {
      text: first,
      tier: fu >= 2 ? 2 : 1,
      isDot: false,
      fontScale: fu >= 2 ? 0.46 : 0.54,
      condense: 1,
      truncatedFrom: rawCode,
    };
  }

  const tier: 1 | 2 | 3 | 4 = rawUnits <= 1 ? 1 : rawUnits === 2 ? 2 : rawUnits === 3 ? 3 : 4;
  const fontScale = tier === 1 ? 0.49 : tier === 2 ? 0.42 : tier === 3 ? 0.335 : 0.27;
  const condense = tier === 1 ? 1 : tier === 2 ? 1 : tier === 3 ? 0.96 : 0.92;
  return {
    text: rawCode,
    tier,
    isDot: false,
    fontScale,
    condense,
    truncatedFrom: null,
  };
}

/** 供 SVG `<circle r={radiusPx}>` 路線網圖使用的正圓襯線字級計算 */
export function svgRoundelFontProps(
  code: string | null | undefined,
  name: string | null | undefined,
  radiusPx: number,
): { text: string; fontSize: number; letterSpacing: string } {
  const meta = roundelDisplayMeta(code, name, radiusPx * 2, "initial");
  return {
    text: meta.text,
    fontSize: Math.max(5.8, Math.round(radiusPx * 2 * meta.fontScale * 10) / 10),
    letterSpacing: meta.tier >= 4 ? "-0.03em" : meta.tier === 3 ? "-0.015em" : "0em",
  };
}
