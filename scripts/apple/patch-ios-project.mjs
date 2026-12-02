#!/usr/bin/env node
/**
 * patch-ios-project.mjs
 *
 * 在 macOS 上執行 `pnpm tauri ios init` 產生 `src-tauri/gen/apple/` 後，
 * 冪等補齊《私鐵手帳》iOS／iPadOS 所需的權限宣告、URL Scheme 與通用裝置支援設定。
 *
 * 為什麼用腳本而非將整包 `gen/apple` 寫死進版控：
 * - `tauri ios init` 需在 macOS 以 XcodeGen 產生 `.xcodeproj`，隨 Cargo 插件清單變動自動更新；
 * - 透過本腳本集中宣告 iOS Info.plist 與 project.yml 客製項，Windows 開發機也能維護與版控，
 *   雲端 macOS runner 每次初始化皆 100% 可重現。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const appleDir = path.join(repoRoot, "src-tauri", "gen", "apple");

if (!fs.existsSync(appleDir)) {
  console.error(`✗ 找不到 ${appleDir}，請先執行 \`pnpm tauri ios init\``);
  process.exit(1);
}

/** 尋找 Info.plist（Tauri 2 預設位於 gen/apple/<app>_iOS/Info.plist） */
function findInfoPlist(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory() && ent.name.endsWith("_iOS")) {
      const candidate = path.join(full, "Info.plist");
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  const fallback = path.join(dir, "Info.plist");
  return fs.existsSync(fallback) ? fallback : null;
}

const plistPath = findInfoPlist(appleDir);
if (!plistPath) {
  console.error(`✗ 在 ${appleDir} 底下找不到 iOS Info.plist`);
  process.exit(1);
}

let plist = fs.readFileSync(plistPath, "utf8");

/** 冪等寫入或更新 <key>K</key><string>V</string> */
function upsertStringKey(xml, key, value) {
  const escaped = value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  const re = new RegExp(`(<key>${key}</key>\\s*<string>)([\\s\\S]*?)(</string>)`);
  if (re.test(xml)) {
    return xml.replace(re, `$1${escaped}$3`);
  }
  return xml.replace(
    /<\/dict>\s*<\/plist>\s*$/,
    `\t<key>${key}</key>\n\t<string>${escaped}</string>\n</dict>\n</plist>\n`,
  );
}

/** 冪等寫入自訂區塊（若尚未包含指定 key） */
function insertBlockIfMissing(xml, key, block) {
  if (xml.includes(`<key>${key}</key>`)) return xml;
  return xml.replace(/<\/dict>\s*<\/plist>\s*$/, `${block}\n</dict>\n</plist>\n`);
}

// 1. 權限用途說明（相機掃碼配對、相簿挑選收據／生活掠影照片、存檔）
plist = upsertStringKey(
  plist,
  "NSCameraUsageDescription",
  "私鐵手帳需要使用相機掃描桌機顯示的同步配對 QR Code。",
);
plist = upsertStringKey(
  plist,
  "NSPhotoLibraryUsageDescription",
  "私鐵手帳需要存取相簿，讓您挑選收據票根或當日活動照片作為附件。",
);
plist = upsertStringKey(
  plist,
  "NSPhotoLibraryAddUsageDescription",
  "私鐵手帳需要將匯出的圖片或備份檔案儲存到相簿。",
);

// 2. 讓 Files App（檔案）能直接看到並管理備份與匯出（搭配 LSSupportsOpeningDocumentsInPlace）
plist = insertBlockIfMissing(
  plist,
  "LSSupportsOpeningDocumentsInPlace",
  `\t<key>LSSupportsOpeningDocumentsInPlace</key>\n\t<true/>`,
);
plist = insertBlockIfMissing(
  plist,
  "UIFileSharingEnabled",
  `\t<key>UIFileSharingEnabled</key>\n\t<true/>`,
);

// 2b. 專卷 α 第三梯（含 iPhone Duo 折疊流體守則 ＆ iPad Split View）：
//     絕不鎖死直向、允許非全螢幕多工（UIRequiresFullScreen=false），避免折疊展開或 iPad 分割視窗出現黑邊
plist = insertBlockIfMissing(
  plist,
  "UIRequiresFullScreen",
  `\t<key>UIRequiresFullScreen</key>\n\t<false/>`,
);
plist = insertBlockIfMissing(
  plist,
  "UISupportedInterfaceOrientations",
  [
    "\t<key>UISupportedInterfaceOrientations</key>",
    "\t<array>",
    "\t\t<string>UIInterfaceOrientationPortrait</string>",
    "\t\t<string>UIInterfaceOrientationLandscapeLeft</string>",
    "\t\t<string>UIInterfaceOrientationLandscapeRight</string>",
    "\t</array>",
  ].join("\n"),
);
plist = insertBlockIfMissing(
  plist,
  "UISupportedInterfaceOrientations~ipad",
  [
    "\t<key>UISupportedInterfaceOrientations~ipad</key>",
    "\t<array>",
    "\t\t<string>UIInterfaceOrientationPortrait</string>",
    "\t\t<string>UIInterfaceOrientationPortraitUpsideDown</string>",
    "\t\t<string>UIInterfaceOrientationLandscapeLeft</string>",
    "\t\t<string>UIInterfaceOrientationLandscapeRight</string>",
    "\t</array>",
  ].join("\n"),
);

// 3. 註冊 nextstop:// URL Scheme
plist = insertBlockIfMissing(
  plist,
  "CFBundleURLTypes",
  [
    "\t<key>CFBundleURLTypes</key>",
    "\t<array>",
    "\t\t<dict>",
    "\t\t\t<key>CFBundleURLName</key>",
    "\t\t\t<string>app.shitetsu.nextstop</string>",
    "\t\t\t<key>CFBundleURLSchemes</key>",
    "\t\t\t<array>",
    "\t\t\t\t<string>nextstop</string>",
    "\t\t\t</array>",
    "\t\t</dict>",
    "\t</array>",
  ].join("\n"),
);

fs.writeFileSync(plistPath, plist, "utf8");
console.log(`✓ 已更新 iOS Info.plist 權限與 URL Scheme：${path.relative(repoRoot, plistPath)}`);

// 5. 同步 iOS Share Extension ＆ WidgetKit Extension 原始碼模板至 gen/apple（並於正式簽章啟用時寫入 entitlements）
const extSrcDir = path.join(repoRoot, "src-tauri", "ios-extensions");
if (fs.existsSync(extSrcDir)) {
  const extDestDir = path.join(appleDir, "Extensions");
  fs.cpSync(extSrcDir, extDestDir, { recursive: true, force: true });
  console.log(`✓ 已同步 iOS Share / WidgetKit Extension 模板至 ${path.relative(repoRoot, extDestDir)}`);
}

// 4. 若提供了 APPLE_DEVELOPMENT_TEAM，同步補入 project.yml（方便後續簽章與真機建置）
const teamId = (process.env.APPLE_DEVELOPMENT_TEAM || "").trim();
const projectYmlPath = path.join(appleDir, "project.yml");
if (teamId && fs.existsSync(projectYmlPath)) {
  let yml = fs.readFileSync(projectYmlPath, "utf8");
  if (/DEVELOPMENT_TEAM:/.test(yml)) {
    yml = yml.replace(/DEVELOPMENT_TEAM:\s*.*/g, `DEVELOPMENT_TEAM: ${teamId}`);
  } else {
    yml = yml.replace(/settings:\s*\n\s*base:\s*\n/, (m) => `${m}      DEVELOPMENT_TEAM: ${teamId}\n`);
  }
  fs.writeFileSync(projectYmlPath, yml, "utf8");
  console.log(`✓ 已寫入 DEVELOPMENT_TEAM 至 ${path.relative(repoRoot, projectYmlPath)}`);
}
