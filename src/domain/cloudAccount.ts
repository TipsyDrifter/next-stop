/**
 * cloudAccount — 官方秒速同步、單一密碼零知識雙重派生、配額計量與雙軌相容的純領域模組（β-2/β-3/β-4）。
 *
 * 零 React／零 DOM／零 Tauri 依賴，符合《程式庫索引》§1 領域層純淨鐵律。
 * 密碼學設計（D-PUB-3）：
 *   使用者只需記一組「信箱＋密碼」。裝置本地從同一組密碼透過獨立 HKDF 語境派生出兩把數學隔離的金鑰：
 *     1. `authVerifier`（送交伺服器認人，伺服器再加鹽 PBKDF2 雜湊存庫）
 *     2. `wrappingKey` （永遠留在裝置本地，用於加解密 `wrapped_data_key`，伺服器零知識）
 */

export type SyncTransportMode = "off" | "official" | "custom_r2";
export type CloudAuthProvider = "email" | "google" | "apple";

export interface CloudQuota {
  used_bytes: number;
  oplog_bytes: number;
  blob_bytes: number;
  limit_bytes: number;
  usage_ratio: number;
  warning_level: "ok" | "warn" | "critical" | "full";
}

export interface CloudDeviceSummary {
  session_id: string;
  device_id: string;
  device_name: string;
  platform: "windows" | "macos" | "android" | "ios" | "web";
  last_seen_at: number;
  is_current: boolean;
}

export interface CloudUserProfile {
  id: string;
  email: string | null;
  display_name: string | null;
  provider: CloudAuthProvider;
}

export interface DualDerivedKeys {
  /** 送交伺服器的登入驗證鑰（Base64URL），不可逆推本地加密鑰 */
  authVerifier: string;
  /** 永遠留在本機的資料包裝鑰（32 bytes raw），用於開關零知識金鑰保險箱 */
  wrappingKeyBytes: Uint8Array;
}

const enc = new TextEncoder();

export function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function fromBase64Url(str: string): Uint8Array {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (str.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** 同時相容標準 Base64（Rust `crypto::b64_encode`）與 Base64URL */
export function fromAnyBase64(str: string): Uint8Array {
  const clean = str.trim().replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/g, "");
  const padded = clean + "=".repeat((4 - (clean.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** 解析官方雲端快照鍵名 `<YYYYMMDDTHHMMSSZ>_<device_id>_<auto|manual|safety>.bin` */
export function parseOfficialSnapshotKey(
  blobKey: string,
): { at: string; device_id: string; kind: "auto" | "manual" | "safety" } | null {
  const clean = blobKey.split("/").pop() ?? blobKey;
  if (!clean.endsWith(".bin")) return null;
  const stem = clean.slice(0, -4);
  const firstSep = stem.indexOf("_");
  const lastSep = stem.lastIndexOf("_");
  if (firstSep <= 0 || lastSep <= firstSep) return null;
  const stamp = stem.slice(0, firstSep);
  const deviceId = stem.slice(firstSep + 1, lastSep);
  const kind = stem.slice(lastSep + 1);
  if (!deviceId || (kind !== "auto" && kind !== "manual" && kind !== "safety")) return null;
  const m = stamp.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
  if (Number.isNaN(Date.parse(iso))) return null;
  return { at: iso, device_id: deviceId, kind };
}

export function generateClientKdfSalt(): string {
  const buf = new Uint8Array(16);
  crypto.getRandomValues(buf);
  return toBase64Url(buf);
}

/**
 * 從單一帳號密碼派生互不逆推的「登入驗證鑰」與「本機金鑰包裝鑰」。
 * 使用標準 Web Crypto PBKDF2-SHA256（高強度主種子）＋ 兩組獨立 HKDF-SHA256 上下文分離。
 */
export async function deriveDualKeysFromPassword(
  password: string,
  clientKdfSalt: string,
  iterations = 120_000,
): Promise<DualDerivedKeys> {
  if (!password) throw new Error("密碼不可為空");
  if (!clientKdfSalt) throw new Error("缺少客戶端安全鹽");

  const baseKey = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const masterBits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: enc.encode(`nextstop-e2ee-master-v1:${clientKdfSalt}`),
      iterations,
    },
    baseKey,
    256,
  );

  const hkdfKey = await crypto.subtle.importKey("raw", masterBits, "HKDF", false, ["deriveBits"]);
  const saltBytes = enc.encode(clientKdfSalt);

  const [authBits, wrapBits] = await Promise.all([
    crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: saltBytes, info: enc.encode("nextstop-auth-verifier-v1") },
      hkdfKey,
      256,
    ),
    crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: saltBytes, info: enc.encode("nextstop-local-wrap-v1") },
      hkdfKey,
      256,
    ),
  ]);

  return {
    authVerifier: toBase64Url(new Uint8Array(authBits)),
    wrappingKeyBytes: new Uint8Array(wrapBits),
  };
}

/** 用本機包裝鑰以 AES-256-GCM 封裝隨機 32-byte 資料金鑰（AAD 綁定 epoch，伺服器無法解密） */
export async function wrapDataKeyForVault(
  dataKeyBytes: Uint8Array,
  wrappingKeyBytes: Uint8Array,
  epoch: string,
): Promise<string> {
  const nonce = new Uint8Array(12);
  crypto.getRandomValues(nonce);
  const aesKey = await crypto.subtle.importKey("raw", wrappingKeyBytes as BufferSource, "AES-GCM", false, ["encrypt"]);
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: enc.encode(`nextstop-vault-v1:${epoch}`) },
      aesKey,
      dataKeyBytes as BufferSource,
    ),
  );
  const combined = new Uint8Array(nonce.byteLength + cipher.byteLength);
  combined.set(nonce, 0);
  combined.set(cipher, nonce.byteLength);
  return toBase64Url(combined);
}

/** 解開伺服器存儲的加密金鑰保險箱（換新手機登入同一組帳密即自動還原資料金鑰） */
export async function unwrapDataKeyFromVault(
  wrappedB64: string,
  wrappingKeyBytes: Uint8Array,
  epoch: string,
): Promise<Uint8Array> {
  const combined = fromBase64Url(wrappedB64);
  if (combined.byteLength <= 12) throw new Error("加密金鑰資料損壞");
  const nonce = combined.slice(0, 12);
  const cipher = combined.slice(12);
  const aesKey = await crypto.subtle.importKey("raw", wrappingKeyBytes as BufferSource, "AES-GCM", false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: nonce, additionalData: enc.encode(`nextstop-vault-v1:${epoch}`) },
    aesKey,
    cipher,
  );
  return new Uint8Array(plain);
}

/** 格式化加密雲端空間容量（例如 `4.2 MB`、`100 MB`、`680 KB`） */
export function formatQuotaBytes(bytes: number): string {
  const safe = Math.max(0, bytes);
  if (safe < 1024) return `${safe} B`;
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(safe < 10 * 1024 ? 1 : 0)} KB`;
  const mb = safe / (1024 * 1024);
  return `${mb >= 100 ? Math.round(mb) : Number(mb.toFixed(1))} MB`;
}

/** 依免費配額水位產出溫和、非說教的容量提示 */
export function describeQuotaStatus(quota: CloudQuota): {
  summary: string;
  percent: number;
  hint: string | null;
  tone: "ok" | "warn" | "critical";
} {
  const percent = Math.min(100, Math.round((quota.used_bytes / Math.max(1, quota.limit_bytes)) * 100));
  const summary = `已用 ${formatQuotaBytes(quota.used_bytes)} / ${formatQuotaBytes(quota.limit_bytes)}`;
  if (quota.warning_level === "full") {
    return {
      summary,
      percent: 100,
      hint: "免費加密空間已滿——可先清理舊的雲端備份快照或較大的票根相片，釋放後會自動恢復同步。",
      tone: "critical",
    };
  }
  if (quota.warning_level === "critical") {
    return {
      summary,
      percent,
      hint: "免費空間即將用完（逾 95%），建議整理較早的雲端快照或大相片以保持同步順暢。",
      tone: "critical",
    };
  }
  if (quota.warning_level === "warn") {
    return {
      summary,
      percent,
      hint: "免費空間已使用超過八成，純文字紀錄仍可安心寫很久，有空再清清舊快照就好。",
      tone: "warn",
    };
  }
  return { summary, percent, hint: null, tone: "ok" };
}

/** 驗證密碼強度（給註冊／設資料保護密碼表單即時回饋） */
export function validateAccountPassword(password: string): string | null {
  if (password.length < 8) return "密碼請至少輸入 8 個字元。";
  if (password.length > 128) return "密碼長度不可超過 128 個字元。";
  return null;
}

/** β-4：雙軌平滑搬家前置檢核（從自備 R2 升級至官方秒速帳號前，強制先留妥本地備份） */
export interface MigrationReadiness {
  canMigrate: boolean;
  steps: Array<{ id: "backup" | "account" | "upload" | "verify"; label: string; done: boolean }>;
  blocker: string | null;
}

export function evaluateR2ToOfficialMigration(opts: {
  hasCustomR2: boolean;
  localBackupTaken: boolean;
  officialSignedIn: boolean;
  uploadedToOfficial: boolean;
  verifiedCountsMatch: boolean;
}): MigrationReadiness {
  const steps: MigrationReadiness["steps"] = [
    { id: "backup", label: "先留妥本機完整備份（保護歷史正本）", done: opts.localBackupTaken },
    { id: "account", label: "登入或註冊官方秒速同步帳號", done: opts.officialSignedIn },
    { id: "upload", label: "以端對端加密批次上傳現有手帳與相片附件", done: opts.uploadedToOfficial },
    { id: "verify", label: "核對路線、車票、日記、帳目與相片筆數完全一致", done: opts.verifiedCountsMatch },
  ];
  if (!opts.hasCustomR2) {
    return { canMigrate: false, steps, blocker: "目前尚未設定自備雲端空間，可直接啟用官方同步。" };
  }
  if (!opts.localBackupTaken) {
    return { canMigrate: true, steps, blocker: "切換前必須先完成一次本機備份以確保零風險。" };
  }
  return { canMigrate: true, steps, blocker: null };
}
