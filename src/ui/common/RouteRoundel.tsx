/**
 * RouteRoundel——全站唯一指定「正圓經典襯線路線番號章」（v1.41 2D · D-1.41-3）。
 *
 * 設計契約：
 *   1. 嚴守 `D-1.31-7` 圓角分工：**100% 維持 `50%` 正圓外框**（絕不隨字數膨脹為 `9999px` 橢圓膠囊）。
 *   2. 嚴守鐵道硬券鉛字質感：**全面採用經典襯線體**（`Fraunces` 可變字型光學尺寸 `opsz` ＋ `Noto Serif TC` 明朝體），絕不退化為無襯線黑體。
 *   3. 依 1～4 碼視覺字寬（`roundelDisplayMeta`）自動階梯微縮字級並做極輕微鉛字緊縮，確保 `GRAD`、`COMP`、`OAPI` 等 4 碼英文端正居中不刺穿圓框；
 *      `size <= 15px` 極迷你圓章於超長時優雅退回首字或圓點，並以 `title` 保留完整代碼提示。
 */
import type { CSSProperties } from "react";
import { roundelDisplayMeta, roundelStyle } from "./roundel";
import "./roundel.css";

export interface RouteRoundelLike {
  code?: string | null;
  name?: string | null;
  color?: string | null;
}

export interface RouteRoundelProps {
  /** 傳入路線物件；`null` 代表臨時車票／未掛路線 */
  route?: RouteRoundelLike | null;
  /** 亦可直接散傳 code / name / color（未傳 route 時使用） */
  code?: string | null;
  name?: string | null;
  color?: string | null;
  /** 正圓直徑 px（預設 23） */
  size?: number;
  /** `filled`＝亮盤深字填色圓牌（預設）；`outline`＝線框印記圓章（票根／車庫／報表） */
  variant?: "filled" | "outline";
  /** 路線未設 code 時的退回顯示：`initial`＝路線名首字（預設）、`dot`＝實心小圓點、`dash`＝「－」 */
  fallback?: "initial" | "dot" | "dash";
  /** 當無路線（`!route && !code && !name`）時：`temp`＝虛線圓「臨」（預設）、`dash`＝虛線圓「－」、`blank`＝空白虛線圓、`none`＝不渲染 */
  emptyMode?: "temp" | "dash" | "blank" | "none";
  /** 已刪除路線標記（顯示虛線圓「－」） */
  gone?: boolean;
  /** 強制虛線框（如預留／臨時狀態） */
  dashed?: boolean;
  className?: string;
  title?: string;
  ariaHidden?: boolean;
  style?: CSSProperties;
}

export function RouteRoundel({
  route,
  code,
  name,
  color,
  size = 23,
  variant = "filled",
  fallback = "initial",
  emptyMode = "temp",
  gone = false,
  dashed = false,
  className,
  title,
  ariaHidden = true,
  style,
}: RouteRoundelProps) {
  const effCode = route !== undefined ? route?.code : code;
  const effName = route !== undefined ? route?.name : name;
  const effColor = route !== undefined ? route?.color : color;
  const isMissingRoute = route === null || (route === undefined && !effCode && !effName && !effColor);

  if (gone) {
    return (
      <span
        className={`ns-roundel is-empty is-dashed${className ? ` ${className}` : ""}`}
        style={{ "--rd-size": `${size}px`, ...style } as CSSProperties}
        title={title}
        aria-hidden={ariaHidden || undefined}
      >
        <span className="ns-roundel-txt">－</span>
      </span>
    );
  }

  if (isMissingRoute) {
    if (emptyMode === "none") return null;
    const glyph = emptyMode === "blank" ? "" : emptyMode === "dash" ? "－" : "臨";
    return (
      <span
        className={`ns-roundel is-empty is-dashed${className ? ` ${className}` : ""}`}
        style={
          {
            "--rd-size": `${size}px`,
            "--rd-fs": `${Math.round(size * 0.44 * 10) / 10}px`,
            "--rd-fscale": "0.44",
            ...style,
          } as CSSProperties
        }
        title={title}
        aria-hidden={ariaHidden || undefined}
      >
        {glyph ? <span className="ns-roundel-txt">{glyph}</span> : null}
      </span>
    );
  }

  const meta = roundelDisplayMeta(effCode, effName, size, fallback);
  const disc = roundelStyle(effColor);
  const strokeColor = effColor ?? "var(--route-preset-4)";
  const fontSizePx = Math.max(5.8, Math.round(size * meta.fontScale * 10) / 10);

  const mergedStyle: CSSProperties =
    variant === "outline"
      ? ({
          "--rd-size": `${size}px`,
          "--rd-fs": `${fontSizePx}px`,
          "--rd-fscale": String(meta.fontScale),
          "--rd-scale-x": String(meta.condense),
          "--rd-stroke": strokeColor,
          ...style,
        } as CSSProperties)
      : meta.isDot
        ? ({
            "--rd-size": `${size}px`,
            "--rd-dot-bg": disc.background,
            ...style,
          } as CSSProperties)
        : ({
            "--rd-size": `${size}px`,
            "--rd-fs": `${fontSizePx}px`,
            "--rd-fscale": String(meta.fontScale),
            "--rd-scale-x": String(meta.condense),
            background: disc.background,
            ...(disc.color ? { color: disc.color } : {}),
            ...style,
          } as CSSProperties);

  const effectiveTitle = title ?? meta.truncatedFrom ?? undefined;

  return (
    <span
      className={
        "ns-roundel" +
        (variant === "outline" ? " is-outline" : " is-filled") +
        (meta.isDot ? " is-dot" : ` is-t${meta.tier}`) +
        (dashed ? " is-dashed" : "") +
        (className ? ` ${className}` : "")
      }
      style={mergedStyle}
      title={effectiveTitle}
      aria-hidden={ariaHidden || undefined}
    >
      {meta.isDot ? (
        <i className="ns-roundel-dot" aria-hidden="true" />
      ) : (
        <span className="ns-roundel-txt">{meta.text}</span>
      )}
    </span>
  );
}
