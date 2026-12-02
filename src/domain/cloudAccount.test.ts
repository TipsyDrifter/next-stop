import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  deriveDualKeysFromPassword,
  describeQuotaStatus,
  evaluateR2ToOfficialMigration,
  formatQuotaBytes,
  generateClientKdfSalt,
  toBase64Url,
  unwrapDataKeyFromVault,
  validateAccountPassword,
  wrapDataKeyForVault,
} from "./cloudAccount.ts";

describe("cloudAccount (β-2/β-3/β-4 零知識單一密碼派生、配額與雙軌搬家)", () => {
  it("單一密碼雙重派生：登入驗證鑰與本機包裝鑰數學隔離、同密碼同鹽可確定性重現", async () => {
    const salt = generateClientKdfSalt();
    const k1 = await deriveDualKeysFromPassword("train-ticket-2026!", salt, 2_000);
    const k2 = await deriveDualKeysFromPassword("train-ticket-2026!", salt, 2_000);
    const kDiff = await deriveDualKeysFromPassword("wrong-password-2026!", salt, 2_000);

    assert.equal(k1.authVerifier, k2.authVerifier);
    assert.deepEqual(k1.wrappingKeyBytes, k2.wrappingKeyBytes);
    assert.notEqual(k1.authVerifier, toBase64Url(k1.wrappingKeyBytes), "登入鑰與解密包裝鑰必須完全分離");
    assert.notEqual(k1.authVerifier, kDiff.authVerifier);
  });

  it("零知識金鑰保險箱封裝與解封：換新裝置同密碼可解開，錯密碼或換 epoch 必失敗", async () => {
    const salt = generateClientKdfSalt();
    const derived = await deriveDualKeysFromPassword("my-secret-pass-99", salt, 2_000);
    const wrong = await deriveDualKeysFromPassword("another-pass-88", salt, 2_000);

    const dataKey = new Uint8Array(32);
    crypto.getRandomValues(dataKey);

    const wrapped = await wrapDataKeyForVault(dataKey, derived.wrappingKeyBytes, "1758000000000");
    const unwrapped = await unwrapDataKeyFromVault(wrapped, derived.wrappingKeyBytes, "1758000000000");
    assert.deepEqual(unwrapped, dataKey);

    await assert.rejects(() => unwrapDataKeyFromVault(wrapped, wrong.wrappingKeyBytes, "1758000000000"));
    await assert.rejects(() => unwrapDataKeyFromVault(wrapped, derived.wrappingKeyBytes, "1758000009999"));
  });

  it("免費 100MB 配額格式化與三段警告水位", () => {
    assert.equal(formatQuotaBytes(512), "512 B");
    assert.equal(formatQuotaBytes(4_404_019), "4.2 MB");
    assert.equal(formatQuotaBytes(104_857_600), "100 MB");

    const ok = describeQuotaStatus({
      used_bytes: 4_404_019,
      oplog_bytes: 2_000_000,
      blob_bytes: 2_404_019,
      limit_bytes: 104_857_600,
      usage_ratio: 0.042,
      warning_level: "ok",
    });
    assert.equal(ok.summary, "已用 4.2 MB / 100 MB");
    assert.equal(ok.hint, null);

    const full = describeQuotaStatus({
      used_bytes: 104_857_600,
      oplog_bytes: 4_857_600,
      blob_bytes: 100_000_000,
      limit_bytes: 104_857_600,
      usage_ratio: 1,
      warning_level: "full",
    });
    assert.equal(full.tone, "critical");
    assert.equal(full.percent, 100);
    assert.match(full.hint ?? "", /已滿/);
  });

  it("密碼長度檢核與雙軌搬家強制先留妥本地備份", () => {
    assert.ok(validateAccountPassword("short"));
    assert.equal(validateAccountPassword("valid-pass-123"), null);

    const blocked = evaluateR2ToOfficialMigration({
      hasCustomR2: true,
      localBackupTaken: false,
      officialSignedIn: false,
      uploadedToOfficial: false,
      verifiedCountsMatch: false,
    });
    assert.equal(blocked.canMigrate, true);
    assert.match(blocked.blocker ?? "", /本機備份/);

    const ready = evaluateR2ToOfficialMigration({
      hasCustomR2: true,
      localBackupTaken: true,
      officialSignedIn: true,
      uploadedToOfficial: false,
      verifiedCountsMatch: false,
    });
    assert.equal(ready.blocker, null);
  });
});
