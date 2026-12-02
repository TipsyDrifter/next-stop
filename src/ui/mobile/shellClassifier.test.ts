import test from "node:test";
import assert from "node:assert/strict";
import {
  MOBILE_MEDIA_QUERY,
  classifyLayout,
  classifyShell,
  desktopPageFromMobileTab,
  mobileTabFromDesktopPage,
} from "./shellClassifier.ts";

test("手機直向與橫向（含大螢幕直板機）一律維持手機殼", () => {
  // iPhone SE / 16 Pro / 16 Pro Max 直向
  assert.equal(classifyLayout({ width: 375, height: 667, coarsePointer: true }), "mobile");
  assert.equal(classifyLayout({ width: 393, height: 852, coarsePointer: true }), "mobile");
  assert.equal(classifyLayout({ width: 440, height: 956, coarsePointer: true }), "mobile");
  // iPhone 16 Pro Max 橫向（956×440）與小米 15T 橫向（853×394）短邊 ≤ 559pt → 維持手機殼不破版
  assert.equal(classifyLayout({ width: 956, height: 440, coarsePointer: true }), "mobile");
  assert.equal(classifyLayout({ width: 853, height: 394, coarsePointer: true }), "mobile");
});

test("iPhone Duo 折疊機三種手持姿態：合起單欄、展開直拿過渡單欄、展開橫放自動進手帳跨頁", () => {
  // 合起來外螢幕 5.4" (466×678pt) → 手機單欄
  assert.equal(classifyLayout({ width: 466, height: 678, coarsePointer: true }), "mobile");
  // 展開直拿 7.6" (669×951pt) → 600–767pt 過渡單欄（閱讀寬度置中）
  assert.equal(classifyLayout({ width: 669, height: 951, coarsePointer: true }), "mobile");
  // 展開橫放 7.6" (951×669pt) → 進 narrow 手帳跨頁殼層！
  assert.equal(classifyLayout({ width: 951, height: 669, coarsePointer: true }), "narrow");
  assert.equal(classifyShell({ width: 951, height: 669, coarsePointer: true }), "desktop");
});

test("iPad 全系列（mini / Air / Pro）全螢幕、直向、Split View 與 Slide Over 皆流體自適應", () => {
  // iPad mini 橫放（1133×744pt）→ narrow 手帳跨頁（不再被誤鎖在手機殼）
  assert.equal(classifyLayout({ width: 1133, height: 744, coarsePointer: true }), "narrow");
  // iPad Air 11" 直向（820×1180pt）→ narrow 跨頁
  assert.equal(classifyLayout({ width: 820, height: 1180, coarsePointer: true }), "narrow");
  // iPad Pro 13" 橫放（1366×1024pt）→ wide 完整雙欄書封
  assert.equal(classifyLayout({ width: 1366, height: 1024, coarsePointer: true }), "wide");
  // iPad Split View 50/50（585×820pt）與 Slide Over（320×820pt）→ 平滑收斂手機殼
  assert.equal(classifyLayout({ width: 585, height: 820, coarsePointer: true }), "mobile");
  assert.equal(classifyLayout({ width: 320, height: 820, coarsePointer: true }), "mobile");
  // iPad Split View 66%（790×820pt）→ narrow 跨頁
  assert.equal(classifyLayout({ width: 790, height: 820, coarsePointer: true }), "narrow");
});

test("桌機細指標（滑鼠／觸控板）只看寬度，不因矮視窗誤入行動橫屏規則", () => {
  assert.equal(classifyLayout({ width: 1440, height: 500, coarsePointer: false }), "wide");
  assert.equal(classifyLayout({ width: 960, height: 500, coarsePointer: false }), "narrow");
  assert.equal(classifyLayout({ width: 720, height: 900, coarsePointer: false }), "mobile");
  assert.equal(MOBILE_MEDIA_QUERY, "(max-width: 767px), ((pointer: coarse) and (max-height: 559px))");
});

test("折疊開闔與 Split View 切殼時維持同一頁不斷線", () => {
  assert.equal(desktopPageFromMobileTab("notes"), "notes");
  assert.equal(desktopPageFromMobileTab("timetable"), "timetable");
  assert.equal(desktopPageFromMobileTab("ticket"), "ticket");
  assert.equal(desktopPageFromMobileTab("more"), null);
  assert.equal(mobileTabFromDesktopPage("notes"), "notes");
  assert.equal(mobileTabFromDesktopPage("calendar"), "today");
});
