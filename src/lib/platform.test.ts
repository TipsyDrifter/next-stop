import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { detectPlatform } from "./platform.ts";

describe("platform 四平台判定", () => {
  test("Windows WebView2 UA 判為 windows", () => {
    assert.equal(
      detectPlatform({
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/130.0.0.0",
        maxTouchPoints: 0,
      }),
      "windows",
    );
  });

  test("macOS WKWebView UA（無多點觸控）判為 macos", () => {
    assert.equal(
      detectPlatform({
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15",
        maxTouchPoints: 0,
      }),
      "macos",
    );
  });

  test("iPadOS 13+ 桌面模式 UA（含 Macintosh 且多點觸控 > 1）正確判為 ios 而非 macos", () => {
    assert.equal(
      detectPlatform({
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)",
        maxTouchPoints: 5,
      }),
      "ios",
    );
  });

  test("iPhone 與舊版 iPad UA 判為 ios", () => {
    assert.equal(
      detectPlatform({
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15",
        maxTouchPoints: 5,
      }),
      "ios",
    );
    assert.equal(
      detectPlatform({
        userAgent: "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15",
        maxTouchPoints: 5,
      }),
      "ios",
    );
  });

  test("Android WebView UA 判為 android", () => {
    assert.equal(
      detectPlatform({
        userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Mobile Safari/537.36",
        maxTouchPoints: 5,
      }),
      "android",
    );
  });

  test("未知或 Node 環境退回 other", () => {
    assert.equal(detectPlatform({ userAgent: "" }), "other");
  });
});
