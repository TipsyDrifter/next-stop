/**
 * DurationPicker / DurationField——全站唯一指定「預估時長」與「目標時數」挑選器（v1.32 2A-2；v1.40 D-1.40-2；v1.47 1A-5 全站雙純數字格大一統）。
 *
 * 全站（含 `mode="matrix"` 與 `mode="goal"`、可收合 `DurationField` 與彈窗直攤 `DurationPicker`）一律統一採用
 * 框外印單位的「`[ 時 ] 小時 [ 分 ] 分`」雙純數字格（`inputMode="numeric"`），徹底退役舊版混國字單一文字框 `.ns-dur-bar`：
 *   - 支援連敲四碼自動跳格（如 `0010` → `0` 小時 `10` 分、`0130` → `1` 小時 `30` 分；目標月／區間大尺度模式前導零仍自動跳格，非前導零可續敲如 `100` 小時）。
 *   - 搭配時分快選矩陣：`matrix` 為 `0h–4h+`（展開 `4h–8h`）× `00–50m`；`goal` 保留依日／週／月切換的高頻小時快選＋`00/15/30/45m` 微調。
 *   - `collapsible={true}`（`<DurationField />`）：桌機點格／聚焦即展開快選抽屜、點選分鐘或外部自動收起；手機點擊開啟底部 `MSheet`。
 *   - `collapsible={false}`（`<DurationPicker />`）：於已打開的時間浮層／Sheet／展開區內直接顯示雙數字格＋快選矩陣，零雙層巢狀、零二次點擊。
 *
 * 鍵盤與 IME 紀律：
 *   - 嚴格三道組字守門（`e.nativeEvent.isComposing || e.keyCode === 229 || composing.current`）
 *   - `Escape` 還原進入輸入框前的值並收起快選抽屜，且 `stopPropagation()` 絕不誤關外層浮層／側板／對話框。
 */
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import {
  DURATION_DEFAULT_MAX,
  DURATION_GOAL_MAX,
  MATRIX_BASE_HOURS,
  MATRIX_EXT_HOURS,
  MATRIX_MINUTES,
  applyHourSlotTyping,
  applyMinuteSlotTyping,
  composeMatrixHour,
  composeMatrixMinute,
  formatDurationShort,
  normalizeDigitsOnly,
  parseHourMinuteSlots,
  splitDurationMatrix,
  splitHourMinuteSlots,
} from "../../domain/duration";
import type { GoalPeriod } from "../../domain/timetableStats";
import { useShell } from "../mobile/useShell";
import { IconClose } from "./icons";
import { MSheet } from "./MSheet";
import "./durationpicker.css";

const GOAL_DAY_PRESETS = [30, 60, 120, 180, 240] as const;
const GOAL_WEEK_PRESETS = [180, 300, 600, 900, 1200] as const;
const GOAL_LONG_PRESETS = [600, 1200, 1800, 2400, 3600] as const;
const GOAL_MINUTES = [0, 15, 30, 45] as const;

function goalPresetsOf(period: GoalPeriod | undefined): readonly number[] {
  if (period === "day") return GOAL_DAY_PRESETS;
  if (period === "week") return GOAL_WEEK_PRESETS;
  return GOAL_LONG_PRESETS;
}

export interface DurationPickerProps {
  /** 目前分鐘數；`null` 代表不設／未預估 */
  value: number | null;
  /** 值變更回呼 */
  onChange(next: number | null): void;
  /** `matrix`＝時×分雙排矩陣（預設）；`goal`＝目標大尺度時數 */
  mode?: "matrix" | "goal";
  /** `mode="goal"` 時依期間切換高頻快選（日／週／月或區間） */
  goalPeriod?: GoalPeriod;
  /** 是否允許清除為 `null`（`matrix` 預設 `true`、`goal` 預設 `false`） */
  allowNull?: boolean;
  /** 最大分鐘數（`matrix` 預設 `1440`＝24h、`goal` 預設 `60000`＝1000h） */
  maxMin?: number;
  /** 緊湊版（桌機側板 220px 控制欄、建票列浮層） */
  compact?: boolean;
  /**
   * v1.40 D-1.40-2：「時、分」雙數字格＋點擊即開快選選單模式（預設 `false` 供彈出浮層／Sheet 直接攤開快選矩陣）。
   */
  collapsible?: boolean;
  /** 保留向後相容 prop（雙純數字格模式不使用單框佔位字） */
  placeholder?: string;
  /** 雙格打字時，只要當前草稿可合法解析就即時觸發 `onChange` */
  liveCommit?: boolean;
  /** 按 Enter 確認合法值後的額外動作（如收起建票浮層） */
  onEnter?(): void;
  /** 右側附加動作（如發車面板的「收起／不預估」、行為鏈的常用分鐘快捷） */
  extra?: ReactNode;
  /** 是否顯示內建的清除鈕（預設 `!extra`） */
  showClear?: boolean;
  /** 無障礙標籤前綴（預設「預估時長」或「目標時數」） */
  ariaLabel?: string;
  className?: string;
}

/** 「時、分」雙純數字格（支援 0010 連敲自動跳格）＋點擊展開快選選單的時長欄位 */
export function DurationField(props: Omit<DurationPickerProps, "collapsible">) {
  return <DurationPicker {...props} collapsible />;
}

export function DurationPicker({
  value,
  onChange,
  mode = "matrix",
  goalPeriod,
  allowNull = mode === "matrix",
  maxMin = mode === "goal" ? DURATION_GOAL_MAX : DURATION_DEFAULT_MAX,
  compact = false,
  collapsible = false,
  liveCommit = false,
  onEnter,
  extra,
  showClear = !extra,
  ariaLabel = mode === "goal" ? "目標時數" : "預估時長",
  className,
}: DurationPickerProps) {
  const shell = useShell();
  const isMobileCollapsible = collapsible && shell === "mobile";
  const normValue = value !== null && Number.isFinite(value) && value > 0 ? Math.min(maxMin, Math.round(value)) : null;
  const maxHourDigits = mode === "goal" && goalPeriod !== "day" ? 4 : 2;

  const [matrixOpen, setMatrixOpen] = useState(false);
  const [extOpen, setExtOpen] = useState(false);
  const [armedZero, setArmedZero] = useState(false);
  const [hDraft, setHDraftState] = useState("");
  const [mDraft, setMDraftState] = useState("");
  const hDraftRef = useRef("");
  const mDraftRef = useRef("");
  const setHDraft = (v: string) => {
    hDraftRef.current = v;
    setHDraftState(v);
  };
  const setMDraft = (v: string) => {
    mDraftRef.current = v;
    setMDraftState(v);
  };
  const [slotFocused, setSlotFocused] = useState<"h" | "m" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [shake, setShake] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const droppedRef = useRef(false);
  const justFocusedSlot = useRef<"h" | "m" | null>(null);
  const focusOrigin = useRef<number | null>(normValue);
  const hourInputRef = useRef<HTMLInputElement>(null);
  const minInputRef = useRef<HTMLInputElement>(null);

  // 同步外部 normValue 到雙數字格草稿
  useEffect(() => {
    if (normValue !== null) setArmedZero(false);
    if (slotFocused === null && !(isMobileCollapsible && matrixOpen)) {
      const slots = splitHourMinuteSlots(normValue);
      setHDraft(slots.hText);
      setMDraft(slots.mText);
      setErr(null);
    }
  }, [normValue, slotFocused, isMobileCollapsible, matrixOpen]);

  // 桌機可收合模式展開時：點擊元件外部自動收合快選抽屜
  useEffect(() => {
    if (!collapsible || isMobileCollapsible || !matrixOpen) return;
    const onDocDown = (ev: PointerEvent) => {
      const t = ev.target as Node | null;
      if (t && rootRef.current?.contains(t)) return;
      setMatrixOpen(false);
      setExtOpen(false);
    };
    document.addEventListener("pointerdown", onDocDown, true);
    return () => document.removeEventListener("pointerdown", onDocDown, true);
  }, [collapsible, isMobileCollapsible, matrixOpen]);

  const parsedSlots =
    slotFocused !== null || (isMobileCollapsible && matrixOpen)
      ? parseHourMinuteSlots(hDraft, mDraft, { maxMin, allowNull })
      : undefined;

  const activeMin =
    parsedSlots !== undefined && (parsedSlots !== null || allowNull)
      ? parsedSlots
      : normValue;

  const parts = splitDurationMatrix(activeMin);
  const isCustomSlotMin =
    mode === "goal"
      ? parts.mins !== null && !(GOAL_MINUTES as readonly number[]).includes(parts.mins)
      : parts.isCustomMin;

  const triggerShake = (msg: string) => {
    setErr(msg);
    setShake(false);
    window.requestAnimationFrame(() => setShake(true));
  };

  const syncSlotsFromMin = (v: number | null) => {
    const s = splitHourMinuteSlots(v);
    setHDraft(s.hText);
    setMDraft(s.mText);
  };

  const commitSlots = (hRaw: string, mRaw: string): boolean => {
    const res = parseHourMinuteSlots(hRaw, mRaw, { maxMin, allowNull });
    if (res === undefined) {
      const mDigits = normalizeDigitsOnly(mRaw);
      const mNum = mDigits === "" ? 0 : Number(mDigits);
      const msg = mNum >= 60 ? "分鐘請填 00–59" : !allowNull ? "請填入大於 0 的時長" : "分鐘請填 00–59";
      triggerShake(msg);
      syncSlotsFromMin(normValue);
      return false;
    }
    setErr(null);
    setArmedZero(false);
    syncSlotsFromMin(res);
    if (res !== normValue) onChange(res);
    return true;
  };

  const focusMinuteAndSelect = () => {
    const el = minInputRef.current;
    if (!el) return;
    justFocusedSlot.current = "m";
    el.focus();
    el.select();
  };

  const focusHourAndSelect = () => {
    const el = hourInputRef.current;
    if (!el) return;
    justFocusedSlot.current = "h";
    el.focus();
    el.select();
  };

  const onSlotKeyDown = (slot: "h" | "m", e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229 || composing.current) return;
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      const ok = commitSlots(hDraftRef.current, mDraftRef.current);
      if (ok) {
        setMatrixOpen(false);
        setExtOpen(false);
        if (onEnter) onEnter();
        else e.currentTarget.blur();
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      droppedRef.current = true;
      const prev = focusOrigin.current;
      setErr(null);
      syncSlotsFromMin(prev);
      if (prev !== normValue) onChange(prev);
      setMatrixOpen(false);
      setExtOpen(false);
      e.currentTarget.blur();
      return;
    }
    if (slot === "h" && e.key === "ArrowRight") {
      const selEnd = e.currentTarget.selectionEnd ?? 0;
      if (selEnd >= e.currentTarget.value.length) {
        e.preventDefault();
        focusMinuteAndSelect();
      }
      return;
    }
    if (slot === "m" && (e.key === "Backspace" || e.key === "ArrowLeft")) {
      const selStart = e.currentTarget.selectionStart ?? 0;
      const selEnd = e.currentTarget.selectionEnd ?? 0;
      if (e.key === "Backspace" && e.currentTarget.value === "") {
        e.preventDefault();
        focusHourAndSelect();
      } else if (e.key === "ArrowLeft" && selStart === 0 && selEnd === 0) {
        e.preventDefault();
        focusHourAndSelect();
      }
      return;
    }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const cur = parseHourMinuteSlots(hDraftRef.current, mDraftRef.current, { maxMin, allowNull: true }) ?? 0;
      const step = slot === "h" ? 60 : 5;
      const delta = e.key === "ArrowUp" ? step : -step;
      const next = Math.max(allowNull ? 0 : 5, Math.min(maxMin, cur + delta));
      const finalMin = next === 0 ? (allowNull ? null : 5) : next;
      syncSlotsFromMin(finalMin);
      if (finalMin !== normValue) onChange(finalMin);
    }
  };

  const pickHour = (h: number) => {
    setErr(null);
    if (h < 4) setExtOpen(false);
    const baseMin = activeMin;
    if (h === 0 && baseMin === null) {
      setArmedZero((z) => !z);
      setHDraft("0");
      if (mDraftRef.current === "") setMDraft("00");
      return;
    }
    setArmedZero(false);
    const next = composeMatrixHour(baseMin, h, { allowNull, maxMin });
    syncSlotsFromMin(next);
    if (next !== normValue) onChange(next);
  };

  const pickMinute = (m: number) => {
    setErr(null);
    setArmedZero(false);
    const baseMin = activeMin;
    const next = composeMatrixMinute(baseMin, m, { allowNull, maxMin });
    syncSlotsFromMin(next);
    if (next !== normValue) onChange(next);
    if (collapsible) {
      setMatrixOpen(false);
      setExtOpen(false);
      hourInputRef.current?.blur();
      minInputRef.current?.blur();
    }
  };

  const pickGoalPreset = (p: number) => {
    setErr(null);
    setArmedZero(false);
    const clamped = Math.min(maxMin, p);
    syncSlotsFromMin(clamped);
    if (clamped !== normValue) onChange(clamped);
  };

  const pickGoalMinute = (m: number) => {
    setErr(null);
    setArmedZero(false);
    const baseMin = activeMin;
    const baseH = Math.floor((baseMin ?? 60) / 60);
    const next = Math.min(maxMin, Math.max(1, baseH * 60 + m));
    syncSlotsFromMin(next);
    if (next !== normValue) onChange(next);
    if (collapsible) {
      setMatrixOpen(false);
      setExtOpen(false);
      hourInputRef.current?.blur();
      minInputRef.current?.blur();
    }
  };

  const clearAll = () => {
    if (!allowNull) return;
    setErr(null);
    setArmedZero(false);
    setExtOpen(false);
    setHDraft("");
    setMDraft("");
    if (normValue !== null) onChange(null);
    if (collapsible) setMatrixOpen(false);
  };

  const rootCls =
    "ns-dur" +
    (mode === "goal" ? " is-goal" : " is-matrix") +
    (compact ? " is-compact" : "") +
    (collapsible ? " is-collapsible" + (matrixOpen ? " is-open" : "") : "") +
    (className ? " " + className : "");

  // ── 目標大尺度快選矩陣（依日／週／月與區間切換高頻小時＋00/15/30/45m） ──
  const goalPresets = goalPresetsOf(goalPeriod);
  const goalCurMin = activeMin ?? 60;
  const goalCurH = Math.floor(goalCurMin / 60);
  const goalCurM = goalCurMin % 60;
  const goalMatrixNodes = (
    <>
      <div className="ns-dur-hours" role="group" aria-label={`${ariaLabel}快選`}>
        {goalPresets.map((p) => {
          const isExact = goalCurMin === p;
          const isHourMatch = p >= 60 && p % 60 === 0 && goalCurH * 60 === p;
          const on = isExact || isHourMatch;
          return (
            <button
              key={p}
              type="button"
              className={"ns-dur-cell" + (on ? " is-on" : "")}
              aria-pressed={on}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pickGoalPreset(p)}
            >
              {formatDurationShort(p)}
            </button>
          );
        })}
      </div>
      <div className="ns-dur-mins" role="group" aria-label={`${ariaLabel}分鐘微調`}>
        {GOAL_MINUTES.map((m) => {
          const on = goalCurM === m;
          const disabled = goalCurH === 0 && m === 0;
          const label = m === 45 ? "45m" : String(m).padStart(2, "0");
          return (
            <button
              key={m}
              type="button"
              className={"ns-dur-cell" + (on ? " is-on" : "")}
              aria-pressed={on}
              disabled={disabled}
              aria-label={`${m} 分`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pickGoalMinute(m)}
            >
              {label}
            </button>
          );
        })}
      </div>
    </>
  );

  // ── 一般時 × 分雙排快選矩陣 ──
  const highHourOn = parts.hours !== null && parts.hours >= 4;
  const highHourLabel = highHourOn ? `${parts.hours}h` : "4h+";
  const matrixNodes = (
    <>
      <div className="ns-dur-hours" role="group" aria-label={`${ariaLabel}・小時`}>
        {MATRIX_BASE_HOURS.map((h) => {
          const on = parts.hours === h;
          const armed = h === 0 && parts.hours === null && armedZero;
          return (
            <button
              key={h}
              type="button"
              className={"ns-dur-cell" + (on ? " is-on" : "") + (armed ? " is-armed" : "")}
              aria-pressed={on || armed}
              aria-label={`${h} 小時`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pickHour(h)}
            >
              {h}h
            </button>
          );
        })}
        <button
          type="button"
          className={"ns-dur-cell" + (highHourOn ? " is-on" : "") + (extOpen ? " is-open" : "")}
          aria-pressed={highHourOn}
          aria-expanded={extOpen}
          aria-label={highHourOn ? `${parts.hours} 小時（點一下切換 4 至 8 小時選項）` : "4 小時以上"}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setErr(null);
            setArmedZero(false);
            if (!highHourOn && !extOpen) {
              setExtOpen(true);
              const next = composeMatrixHour(activeMin, 4, { allowNull, maxMin });
              syncSlotsFromMin(next);
              if (next !== normValue) onChange(next);
            } else {
              setExtOpen((o) => !o);
            }
          }}
        >
          <span>{highHourLabel}</span>
          <span className="ns-dur-caret" aria-hidden="true">
            {extOpen ? "▴" : "▾"}
          </span>
        </button>
      </div>

      {extOpen && (
        <div className="ns-dur-ext" role="group" aria-label="4 至 8 小時">
          {MATRIX_EXT_HOURS.map((h) => {
            const on = parts.hours === h;
            return (
              <button
                key={h}
                type="button"
                className={"ns-dur-cell" + (on ? " is-on" : "")}
                aria-pressed={on}
                aria-label={`${h} 小時`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pickHour(h)}
              >
                {h}h
              </button>
            );
          })}
        </div>
      )}

      <div className="ns-dur-mins" role="group" aria-label={`${ariaLabel}・分鐘`}>
        {MATRIX_MINUTES.map((m) => {
          const on = parts.mins === m;
          const disabled = !allowNull && (parts.hours ?? 0) === 0 && m === 0;
          const label = m === 50 ? "50m" : String(m).padStart(2, "0");
          return (
            <button
              key={m}
              type="button"
              className={"ns-dur-cell" + (on ? " is-on" : "")}
              aria-pressed={on}
              disabled={disabled}
              aria-label={`${m} 分`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pickMinute(m)}
            >
              {label}
            </button>
          );
        })}
      </div>
    </>
  );

  const activeQuickNodes = mode === "goal" ? goalMatrixNodes : matrixNodes;

  // ── 全站唯一：「[ 時 ] 小時 [ 分 ] 分」雙純數字格編輯組 ──
  const renderDualNumericSlots = (openDrawerOnFocus: boolean) => {
    const anySlotFocused = slotFocused !== null;
    const onSlotMouseUp = (slot: "h" | "m", e: ReactMouseEvent<HTMLInputElement>) => {
      if (justFocusedSlot.current === slot) {
        e.preventDefault();
        justFocusedSlot.current = null;
      }
    };
    const handleSlotBlur = (nextFocusedTarget: EventTarget | null) => {
      const nextNode = nextFocusedTarget as Node | null;
      const stillInSlots =
        nextNode !== null && (nextNode === hourInputRef.current || nextNode === minInputRef.current);
      if (stillInSlots) return;
      setSlotFocused(null);
      if (droppedRef.current) {
        droppedRef.current = false;
        return;
      }
      commitSlots(hDraftRef.current, mDraftRef.current);
      if (openDrawerOnFocus && (!nextNode || !rootRef.current?.contains(nextNode))) {
        setMatrixOpen(false);
        setExtOpen(false);
      }
    };

    const showZeroPlaceholder = anySlotFocused || !collapsible || matrixOpen;

    return (
      <div
        className={
          "ns-dur-hm" +
          (normValue !== null || hDraft !== "" || mDraft !== "" ? " has-val" : " is-empty") +
          (anySlotFocused || (openDrawerOnFocus && matrixOpen) ? " is-focus" : "") +
          (shake ? " is-shake" : "")
        }
        onAnimationEnd={() => setShake(false)}
        onClick={(e) => {
          if (e.target === hourInputRef.current || e.target === minInputRef.current) return;
          focusHourAndSelect();
        }}
      >
        <input
          ref={hourInputRef}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          className={"techo-input ns-dur-slot is-h" + (isCustomSlotMin ? " is-custom" : "")}
          value={hDraft}
          placeholder={showZeroPlaceholder ? "0" : "—"}
          aria-label={`${ariaLabel}・小時（連敲如 0010 可自動填入時與分）`}
          aria-invalid={err !== null || undefined}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={(e) => {
            composing.current = false;
            const step = applyHourSlotTyping(e.currentTarget.value, { maxHourDigits });
            setHDraft(step.hText);
            const nextM = step.spillMin !== null ? step.spillMin : mDraftRef.current;
            if (step.spillMin !== null) setMDraft(step.spillMin);
            if (liveCommit) {
              const v = parseHourMinuteSlots(step.hText, nextM, { maxMin, allowNull });
              if (v !== undefined && (v !== null || allowNull) && v !== normValue) onChange(v);
            }
            if (step.jumpToMin) focusMinuteAndSelect();
          }}
          onFocus={(e) => {
            droppedRef.current = false;
            if (slotFocused === null) focusOrigin.current = normValue;
            setSlotFocused("h");
            if (openDrawerOnFocus) setMatrixOpen(true);
            justFocusedSlot.current = "h";
            e.currentTarget.select();
          }}
          onMouseUp={(e) => onSlotMouseUp("h", e)}
          onChange={(e) => {
            if (err) setErr(null);
            const isIme = composing.current || ("isComposing" in e.nativeEvent && Boolean(e.nativeEvent.isComposing));
            if (isIme) {
              setHDraft(e.target.value);
              return;
            }
            const step = applyHourSlotTyping(e.target.value, { maxHourDigits });
            setHDraft(step.hText);
            const nextM = step.spillMin !== null ? step.spillMin : mDraftRef.current;
            if (step.spillMin !== null) setMDraft(step.spillMin);
            if (liveCommit) {
              const v = parseHourMinuteSlots(step.hText, nextM, { maxMin, allowNull });
              if (v !== undefined && (v !== null || allowNull) && v !== normValue) onChange(v);
            }
            if (step.jumpToMin) {
              focusMinuteAndSelect();
            }
          }}
          onBlur={(e) => handleSlotBlur(e.relatedTarget)}
          onKeyDown={(e) => onSlotKeyDown("h", e)}
        />
        <span
          className="ns-dur-unit"
          onMouseDown={(e) => {
            e.preventDefault();
            focusHourAndSelect();
          }}
        >
          小時
        </span>
        <input
          ref={minInputRef}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          className={"techo-input ns-dur-slot is-m" + (isCustomSlotMin ? " is-custom" : "")}
          value={mDraft}
          placeholder={showZeroPlaceholder ? "00" : "—"}
          aria-label={`${ariaLabel}・分鐘`}
          aria-invalid={err !== null || undefined}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={(e) => {
            composing.current = false;
            const step = applyMinuteSlotTyping(e.currentTarget.value);
            const nextH = step.hSpill !== null ? step.hSpill : hDraftRef.current;
            if (step.hSpill !== null) setHDraft(step.hSpill);
            setMDraft(step.mText);
            if (liveCommit) {
              const v = parseHourMinuteSlots(nextH, step.mText, { maxMin, allowNull });
              if (v !== undefined && (v !== null || allowNull) && v !== normValue) onChange(v);
            }
          }}
          onFocus={(e) => {
            droppedRef.current = false;
            if (slotFocused === null) focusOrigin.current = normValue;
            setSlotFocused("m");
            if (openDrawerOnFocus) setMatrixOpen(true);
            justFocusedSlot.current = "m";
            e.currentTarget.select();
          }}
          onMouseUp={(e) => onSlotMouseUp("m", e)}
          onChange={(e) => {
            if (err) setErr(null);
            const isIme = composing.current || ("isComposing" in e.nativeEvent && Boolean(e.nativeEvent.isComposing));
            if (isIme) {
              setMDraft(e.target.value);
              return;
            }
            const step = applyMinuteSlotTyping(e.target.value);
            const nextH = step.hSpill !== null ? step.hSpill : hDraftRef.current;
            if (step.hSpill !== null) setHDraft(step.hSpill);
            setMDraft(step.mText);
            if (liveCommit) {
              const v = parseHourMinuteSlots(nextH, step.mText, { maxMin, allowNull });
              if (v !== undefined && (v !== null || allowNull) && v !== normValue) onChange(v);
            }
          }}
          onBlur={(e) => handleSlotBlur(e.relatedTarget)}
          onKeyDown={(e) => onSlotKeyDown("m", e)}
        />
        <span
          className="ns-dur-unit"
          onMouseDown={(e) => {
            e.preventDefault();
            focusMinuteAndSelect();
          }}
        >
          分
        </span>
      </div>
    );
  };

  // ── 可收合模式（DurationField；桌機點格展開抽屜、手機開底部 MSheet，支援 matrix 與 goal） ──
  if (collapsible) {
    if (isMobileCollapsible) {
      const shownSlots = splitHourMinuteSlots(normValue);
      const closeMobileSheet = () => {
        commitSlots(hDraftRef.current, mDraftRef.current);
        setMatrixOpen(false);
        setExtOpen(false);
      };
      return (
        <div ref={rootRef} className={rootCls} role="group" aria-label={ariaLabel}>
          <div className="ns-dur-fbar">
            <button
              type="button"
              className={"ns-dur-hm is-mobile-btn" + (normValue !== null ? " has-val" : " is-empty")}
              aria-haspopup="dialog"
              aria-expanded={matrixOpen}
              aria-label={
                normValue !== null
                  ? `${ariaLabel}：${shownSlots.hText} 小時 ${shownSlots.mText} 分（點擊修改）`
                  : `${ariaLabel}：未設定（點擊選擇或輸入）`
              }
              onClick={() => {
                focusOrigin.current = normValue;
                syncSlotsFromMin(normValue);
                setErr(null);
                setMatrixOpen(true);
              }}
            >
              <span className={"ns-dur-mval" + (normValue === null ? " is-empty" : "")}>
                {normValue !== null ? shownSlots.hText : "—"}
              </span>
              <span className="ns-dur-unit">小時</span>
              <span className={"ns-dur-mval" + (normValue === null ? " is-empty" : "")}>
                {normValue !== null ? shownSlots.mText : "—"}
              </span>
              <span className="ns-dur-unit">分</span>
            </button>
            {allowNull && showClear && normValue !== null && (
              <button
                type="button"
                className="ns-iconbtn ns-dur-x"
                title="清除時長（不設）"
                aria-label={`清除${ariaLabel}`}
                onClick={clearAll}
              >
                <IconClose />
              </button>
            )}
            {extra}
          </div>

          {matrixOpen && (
            <MSheet
              title={ariaLabel}
              backKind="dialog"
              onClose={closeMobileSheet}
              foot={
                <>
                  {allowNull ? (
                    <button type="button" className="ns-btn btn-ghost" onClick={clearAll}>
                      不設
                    </button>
                  ) : (
                    <span />
                  )}
                  <button type="button" className="ns-btn btn-seal" onClick={closeMobileSheet}>
                    完成
                  </button>
                </>
              }
            >
              <div className="ns-dur-msheet-body">
                {renderDualNumericSlots(false)}
                <p className="ns-dur-mhint">點選下方按鈕即套用，或點數字格連敲如 0010</p>
                <div className="ns-dur-drawer is-sheet">{activeQuickNodes}</div>
                {err && (
                  <p className="ns-dur-err" role="status" aria-live="polite">
                    {err}
                  </p>
                )}
              </div>
            </MSheet>
          )}
        </div>
      );
    }

    return (
      <div ref={rootRef} className={rootCls} role="group" aria-label={ariaLabel}>
        <div className="ns-dur-fbar">
          {renderDualNumericSlots(true)}
          {allowNull && showClear && normValue !== null && (
            <button
              type="button"
              className="ns-iconbtn ns-dur-x"
              title="清除時長（不設）"
              aria-label={`清除${ariaLabel}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={clearAll}
            >
              <IconClose />
            </button>
          )}
          {extra}
        </div>

        {matrixOpen && <div className="ns-dur-drawer">{activeQuickNodes}</div>}

        {err && (
          <p className="ns-dur-err" role="status" aria-live="polite">
            {err}
          </p>
        )}
      </div>
    );
  }

  // ── 直攤模式（collapsible={false}，供已展開之彈窗／Sheet／設定區使用；同樣採雙純數字格，零單一文字框） ──
  return (
    <div ref={rootRef} className={rootCls} role="group" aria-label={ariaLabel}>
      <div className="ns-dur-fbar">
        {renderDualNumericSlots(false)}
        {allowNull && showClear && normValue !== null && (
          <button
            type="button"
            className="ns-iconbtn ns-dur-x"
            title="清除時長（不設）"
            aria-label={`清除${ariaLabel}`}
            onMouseDown={(e) => e.preventDefault()}
            onClick={clearAll}
          >
            <IconClose />
          </button>
        )}
        {extra}
      </div>

      {activeQuickNodes}

      {err && (
        <p className="ns-dur-err" role="status" aria-live="polite">
          {err}
        </p>
      )}
    </div>
  );
}
