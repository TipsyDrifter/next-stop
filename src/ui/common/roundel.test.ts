import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  roundelDisplayMeta,
  roundelStyle,
  roundelVisualUnits,
  svgRoundelFontProps,
} from "./roundel.ts";

describe("roundelVisualUnits", () => {
  it("counts ASCII / Latin characters as 1 unit each", () => {
    assert.equal(roundelVisualUnits(""), 0);
    assert.equal(roundelVisualUnits("E"), 1);
    assert.equal(roundelVisualUnits("CS"), 2);
    assert.equal(roundelVisualUnits("N2A"), 3);
    assert.equal(roundelVisualUnits("GRAD"), 4);
  });

  it("counts CJK / full-width characters as 2 units each", () => {
    assert.equal(roundelVisualUnits("日"), 2);
    assert.equal(roundelVisualUnits("日文"), 4);
    assert.equal(roundelVisualUnits("N2日"), 4);
  });
});

describe("roundelDisplayMeta — 1 to 4 unit tier scaling at normal sizes", () => {
  it("scales 1 to 4 ASCII chars monotonically down and condenses 3–4 chars without truncation", () => {
    const t1 = roundelDisplayMeta("E", "English", 23);
    const t2 = roundelDisplayMeta("CS", "CS50", 23);
    const t3 = roundelDisplayMeta("N2A", "JLPT N2", 23);
    const t4 = roundelDisplayMeta("GRAD", "Graduation", 23);

    assert.equal(t1.text, "E");
    assert.equal(t1.tier, 1);
    assert.equal(t1.condense, 1);
    assert.equal(t1.truncatedFrom, null);

    assert.equal(t2.text, "CS");
    assert.equal(t2.tier, 2);
    assert.equal(t2.condense, 1);
    assert.equal(t2.truncatedFrom, null);

    assert.equal(t3.text, "N2A");
    assert.equal(t3.tier, 3);
    assert.ok(t3.condense < 1);
    assert.equal(t3.truncatedFrom, null);

    assert.equal(t4.text, "GRAD");
    assert.equal(t4.tier, 4);
    assert.ok(t4.condense < t3.condense);
    assert.equal(t4.truncatedFrom, null);

    assert.ok(t1.fontScale > t2.fontScale);
    assert.ok(t2.fontScale > t3.fontScale);
    assert.ok(t3.fontScale > t4.fontScale);
  });

  it("handles CJK codes in normal-sized roundels without truncation", () => {
    const oneKanji = roundelDisplayMeta("日", "日文檢定", 28);
    const twoKanji = roundelDisplayMeta("私鐵", "私鐵手帳", 28);

    assert.equal(oneKanji.text, "日");
    assert.equal(oneKanji.tier, 2);
    assert.equal(oneKanji.truncatedFrom, null);

    assert.equal(twoKanji.text, "私鐵");
    assert.equal(twoKanji.tier, 4);
    assert.equal(twoKanji.truncatedFrom, null);
  });

  it("applies fallback modes when code is empty or whitespace", () => {
    const initial = roundelDisplayMeta("   ", "畢業專題", 23, "initial");
    assert.equal(initial.text, "畢");
    assert.equal(initial.isDot, false);

    const emptyInitial = roundelDisplayMeta(null, "", 23, "initial");
    assert.equal(emptyInitial.text, "・");

    const dot = roundelDisplayMeta(null, "畢業專題", 23, "dot");
    assert.equal(dot.isDot, true);
    assert.equal(dot.text, "");

    const dash = roundelDisplayMeta("", "畢業專題", 23, "dash");
    assert.equal(dash.isDot, false);
    assert.equal(dash.text, "－");
  });
});

describe("roundelDisplayMeta — micro roundel (<= 15px) graceful fallback", () => {
  it("at 15px: preserves 1–3 ASCII units, falls back on 4+ units while keeping truncatedFrom", () => {
    const keep3 = roundelDisplayMeta("N2A", "JLPT", 15, "initial");
    assert.equal(keep3.text, "N2A");
    assert.equal(keep3.truncatedFrom, null);

    const drop4Initial = roundelDisplayMeta("GRAD", "Graduation", 15, "initial");
    assert.equal(drop4Initial.text, "G");
    assert.equal(drop4Initial.isDot, false);
    assert.equal(drop4Initial.truncatedFrom, "GRAD");

    const drop4Dot = roundelDisplayMeta("COMP", "Compiler", 15, "dot");
    assert.equal(drop4Dot.text, "");
    assert.equal(drop4Dot.isDot, true);
    assert.equal(drop4Dot.truncatedFrom, "COMP");
  });

  it("at 14px: falls back on 3+ units (e.g. N2A, GRAD) while keeping 1–2 units intact", () => {
    const keep2 = roundelDisplayMeta("CS", "CS50", 14, "dot");
    assert.equal(keep2.text, "CS");
    assert.equal(keep2.isDot, false);
    assert.equal(keep2.truncatedFrom, null);

    const drop3Dot = roundelDisplayMeta("N2A", "JLPT", 14, "dot");
    assert.equal(drop3Dot.isDot, true);
    assert.equal(drop3Dot.truncatedFrom, "N2A");

    const drop3Initial = roundelDisplayMeta("N2A", "JLPT", 14, "initial");
    assert.equal(drop3Initial.text, "N");
    assert.equal(drop3Initial.isDot, false);
    assert.equal(drop3Initial.truncatedFrom, "N2A");
  });
});

describe("svgRoundelFontProps & roundelStyle", () => {
  it("computes SVG text props for r=11 (22px circle) without .slice(0, 3) truncation", () => {
    const s2 = svgRoundelFontProps("CS", "CS50", 11);
    const s4 = svgRoundelFontProps("GRAD", "Graduation", 11);

    assert.equal(s2.text, "CS");
    assert.equal(s2.letterSpacing, "0em");
    assert.equal(s4.text, "GRAD");
    assert.equal(s4.letterSpacing, "-0.03em");
    assert.ok(s2.fontSize > s4.fontSize);
  });

  it("maps preset colors to roundel tokens and adjusts ink on dark custom hex", () => {
    assert.deepEqual(roundelStyle("var(--route-preset-2)"), {
      background: "var(--roundel-preset-2)",
    });
    assert.deepEqual(roundelStyle(null), {
      background: "var(--roundel-preset-4)",
    });
    assert.deepEqual(roundelStyle("#1b2240"), {
      background: "#1b2240",
      color: "#f1f0fa",
    });
    assert.deepEqual(roundelStyle("#f4d9df"), {
      background: "#f4d9df",
    });
  });
});
