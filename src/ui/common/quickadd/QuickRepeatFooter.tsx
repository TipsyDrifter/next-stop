/**
 * QuickRepeatFooter——建票列「乘車日」挑選面板底部的預設收合「↻ 設為定期…」附屬列（v1.48 D-1.47-4）。
 *
 * - 未設定期規則時預設收合為單行輕量列，平時零視覺干擾；
 * - 展開或已有規則時提供高頻四選（每天｜每週〔一～日小圓鈕〕｜每月〔幾號〕｜完成後〔N 天〕）與「取消定期」。
 * - 桌機（DatePicker footer）與手機（MobileDatePicker footer）共用同一份元件，樣式由 quickadd.css 控制。
 */
import { useEffect, useState } from "react";
import {
  WEEKDAY_LABEL,
  WEEKDAY_ORDER,
  afterRule,
  describeRule,
  fixedRule,
  type RepeatRule,
} from "../../../domain/repeat";

export interface QuickRepeatFooterProps {
  /** 目前草稿的定期規則（null＝一般單次車票） */
  value: RepeatRule | null;
  /** 目前乘車日（YYYY-MM-DD）；未選時由呼叫端傳 today */
  anchorDay: string;
  /** 設定或取消定期規則 */
  onChange(rule: RepeatRule | null): void;
  /** 完成設定並收起日期面板（選填） */
  onDone?(): void;
  /** 桌機或手機排版 */
  variant: "desk" | "mobile";
}

type RepeatChoice = "daily" | "weekly" | "monthly" | "after";

const CHOICES: readonly { value: RepeatChoice; label: string }[] = [
  { value: "daily", label: "每天" },
  { value: "weekly", label: "每週" },
  { value: "monthly", label: "每月" },
  { value: "after", label: "完成後" },
];

function dowOf(dayKey: string): number {
  const [y, m, d] = dayKey.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1).getDay();
}

function domOf(dayKey: string): number {
  const d = Number(dayKey.slice(8, 10));
  return Number.isInteger(d) && d >= 1 && d <= 31 ? d : 1;
}

function choiceOf(rule: RepeatRule | null): RepeatChoice | null {
  if (!rule) return null;
  if (rule.mode === "after") return "after";
  return rule.freq;
}

export function QuickRepeatFooter({ value, anchorDay, onChange, onDone, variant }: QuickRepeatFooterProps) {
  const [open, setOpen] = useState(() => value !== null);
  const active = choiceOf(value);
  const expanded = open || value !== null;

  const currentMonthDay =
    value?.mode === "fixed" && value.freq === "monthly" && value.bymonthday?.[0]
      ? value.bymonthday[0]
      : domOf(anchorDay);
  const currentAfterDays = value?.mode === "after" ? value.days : 3;

  const [monthDayText, setMonthDayText] = useState(() => String(currentMonthDay));
  const [afterDaysText, setAfterDaysText] = useState(() => String(currentAfterDays));

  useEffect(() => {
    setMonthDayText(String(currentMonthDay));
  }, [currentMonthDay]);

  useEffect(() => {
    setAfterDaysText(String(currentAfterDays));
  }, [currentAfterDays]);

  const pickChoice = (next: RepeatChoice) => {
    if (next === "daily") {
      onChange(fixedRule("daily", anchorDay, { interval: 1 }));
      return;
    }
    if (next === "weekly") {
      const existing = value?.mode === "fixed" && value.freq === "weekly" ? value.byweekday : null;
      const byweekday = existing?.length ? existing : [dowOf(anchorDay)];
      onChange(fixedRule("weekly", anchorDay, { byweekday, interval: 1 }));
      return;
    }
    if (next === "monthly") {
      const existing = value?.mode === "fixed" && value.freq === "monthly" ? value.bymonthday : null;
      const bymonthday = existing?.length ? existing : [domOf(anchorDay)];
      onChange(fixedRule("monthly", anchorDay, { bymonthday, interval: 1 }));
      return;
    }
    const days = value?.mode === "after" ? value.days : 3;
    onChange(afterRule(days, anchorDay));
  };

  const toggleWeekday = (dow: number) => {
    const cur =
      value?.mode === "fixed" && value.freq === "weekly" && value.byweekday?.length
        ? value.byweekday
        : [dowOf(anchorDay)];
    const has = cur.includes(dow);
    if (has && cur.length === 1) return; // 至少保留一天
    const next = has ? cur.filter((d) => d !== dow) : [...cur, dow].sort((a, b) => a - b);
    const interval = value?.mode === "fixed" && value.freq === "weekly" ? value.interval : 1;
    onChange(fixedRule("weekly", value?.start ?? anchorDay, { byweekday: next, interval }));
  };

  const commitMonthDay = (raw: string) => {
    const digits = raw.replace(/\D/g, "").slice(0, 2);
    setMonthDayText(digits);
    const n = Number(digits);
    if (Number.isInteger(n) && n >= 1 && n <= 31) {
      const interval = value?.mode === "fixed" && value.freq === "monthly" ? value.interval : 1;
      onChange(fixedRule("monthly", value?.start ?? anchorDay, { bymonthday: [n], interval }));
    }
  };

  const commitAfterDays = (raw: string) => {
    const digits = raw.replace(/\D/g, "").slice(0, 3);
    setAfterDaysText(digits);
    const n = Number(digits);
    if (Number.isInteger(n) && n >= 1 && n <= 365) {
      onChange(afterRule(n, value?.start ?? anchorDay));
    }
  };

  const cls = `ns-qa-repfoot${variant === "mobile" ? " is-mobile" : ""}${expanded ? " is-open" : ""}`;

  if (!expanded) {
    return (
      <div className={cls}>
        <button
          type="button"
          className="ns-qa-repfoot-toggle"
          aria-expanded={false}
          onClick={() => setOpen(true)}
        >
          <span className="ns-qa-repfoot-ico" aria-hidden>↻</span>
          <span>設為定期…</span>
          <span className="ns-qa-repfoot-chev" aria-hidden>▸</span>
        </button>
      </div>
    );
  }

  const selectedWeekdays =
    value?.mode === "fixed" && value.freq === "weekly" && value.byweekday?.length
      ? value.byweekday
      : [dowOf(anchorDay)];

  return (
    <div className={cls}>
      <div className="ns-qa-repfoot-head">
        <span className="ns-qa-repfoot-title">
          <span className="ns-qa-repfoot-ico" aria-hidden>↻</span>
          <span>{value ? describeRule(value) : "設為定期"}</span>
        </span>
        <div className="ns-qa-repfoot-acts">
          {value ? (
            <>
              <button
                type="button"
                className="ns-qa-repfoot-clear"
                onClick={() => {
                  onChange(null);
                  setOpen(false);
                }}
              >
                取消定期
              </button>
              {onDone && (
                <button type="button" className="ns-qa-repfoot-done" onClick={onDone}>
                  好
                </button>
              )}
            </>
          ) : (
            <button
              type="button"
              className="ns-qa-repfoot-clear"
              onClick={() => setOpen(false)}
            >
              收起
            </button>
          )}
        </div>
      </div>

      <div className="ns-qa-repfoot-modes" role="group" aria-label="定期頻率">
        {CHOICES.map((c) => {
          const on = active === c.value;
          return (
            <button
              key={c.value}
              type="button"
              className={`ns-qa-repfoot-mode${on ? " is-on" : ""}`}
              aria-pressed={on}
              onClick={() => pickChoice(c.value)}
            >
              {c.label}
            </button>
          );
        })}
      </div>

      {active === "weekly" && (
        <div className="ns-qa-repfoot-week" role="group" aria-label="每週星期">
          {WEEKDAY_ORDER.map((dow) => {
            const on = selectedWeekdays.includes(dow);
            const isLast = on && selectedWeekdays.length === 1;
            return (
              <button
                key={dow}
                type="button"
                className={`ns-qa-repfoot-dow${on ? " is-on" : ""}`}
                aria-pressed={on}
                title={isLast ? "至少保留一天" : `星期${WEEKDAY_LABEL[dow]}`}
                onClick={() => toggleWeekday(dow)}
              >
                {WEEKDAY_LABEL[dow]}
              </button>
            );
          })}
        </div>
      )}

      {active === "monthly" && (
        <div className="ns-qa-repfoot-numrow">
          <span className="ns-qa-repfoot-lbl">每月</span>
          <input
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            className="ns-qa-repfoot-num"
            aria-label="每月幾號"
            value={monthDayText}
            onChange={(e) => commitMonthDay(e.target.value)}
            onBlur={() => setMonthDayText(String(currentMonthDay))}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onDone?.();
              }
            }}
          />
          <span className="ns-qa-repfoot-lbl">號</span>
        </div>
      )}

      {active === "after" && (
        <div className="ns-qa-repfoot-numrow">
          <span className="ns-qa-repfoot-lbl">完成後</span>
          <input
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            className="ns-qa-repfoot-num"
            aria-label="完成後幾天"
            value={afterDaysText}
            onChange={(e) => commitAfterDays(e.target.value)}
            onBlur={() => setAfterDaysText(String(currentAfterDays))}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onDone?.();
              }
            }}
          />
          <span className="ns-qa-repfoot-lbl">天</span>
        </div>
      )}
    </div>
  );
}
