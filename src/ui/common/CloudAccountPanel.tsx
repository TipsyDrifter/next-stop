/**
 * CloudAccountPanel — 兩殼共用〈帳號與雲端同步〉普及帳號中心（β-3 & β-4）。
 *
 * 涵蓋：
 *   1. Email ＋ 密碼註冊（6 位數驗證碼）、登入、忘記密碼重設、修改密碼（單一密碼零負擔端對端加密）；
 *   2. Google 一鍵登入 ＆ Sign in with Apple（首次設定可由系統鑰匙圈記憶的資料保護密碼）；
 *   3. 已登入帳號中心：狀態燈、100 MB 免費配額進度條、已連結裝置管理、登出；
 *   4. 雙商店強制合規「永久刪除雲端帳號與所有雲端密文」（可選保留本機轉單機或一併清空）；
 *   5. 雙軌平滑升級精靈（自備 R2 → 官方秒速帳號，強制先拍本機備份再核對搬家）。
 *
 * 視覺契約（docs/視覺規範.md）：全語意 Token 零裸色碼、一區一主鈕、紙卡 4px / 控件 2px、手機觸控 ≥ 44px。
 */

import { useEffect, useState } from "react";
import { describeQuotaStatus, evaluateR2ToOfficialMigration, formatQuotaBytes } from "../../domain/cloudAccount";
import { useCloudAccountStore } from "../../store/cloudAccountStore";
import { useSyncStore } from "../../store/syncStore";
import { useUiStore } from "../../store/uiStore";
import "../../styles/sync.css";

type AuthMode = "login" | "register" | "reset";

function fmtDeviceTime(ms: number): string {
  try {
    return new Date(ms).toLocaleString("zh-TW", {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    return "";
  }
}

export function CloudAccountPanel({ shell }: { shell: "desktop" | "mobile" }) {
  const user = useCloudAccountStore((s) => s.user);
  const quota = useCloudAccountStore((s) => s.quota);
  const devices = useCloudAccountStore((s) => s.devices);
  const wsState = useCloudAccountStore((s) => s.wsState);
  const needsVaultSetup = useCloudAccountStore((s) => s.needsVaultSetup);
  const vaultReady = useCloudAccountStore((s) => s.vaultReady);
  const busy = useCloudAccountStore((s) => s.busy);
  const error = useCloudAccountStore((s) => s.error);
  const serverOrigin = useCloudAccountStore((s) => s.serverOrigin);
  const devCode = useCloudAccountStore((s) => s.devVerificationCode);
  const migration = useCloudAccountStore((s) => s.migration);

  const sendEmailCode = useCloudAccountStore((s) => s.sendEmailCode);
  const registerEmail = useCloudAccountStore((s) => s.registerEmail);
  const loginEmail = useCloudAccountStore((s) => s.loginEmail);
  const resetPasswordEmail = useCloudAccountStore((s) => s.resetPasswordEmail);
  const changePassword = useCloudAccountStore((s) => s.changePassword);
  const loginWithOAuth = useCloudAccountStore((s) => s.loginWithOAuth);
  const completeOAuthVaultSetup = useCloudAccountStore((s) => s.completeOAuthVaultSetup);
  const refreshAccount = useCloudAccountStore((s) => s.refreshAccount);
  const revokeDevice = useCloudAccountStore((s) => s.revokeDevice);
  const signOut = useCloudAccountStore((s) => s.signOut);
  const deleteAccountPermanently = useCloudAccountStore((s) => s.deleteAccountPermanently);
  const setServerOrigin = useCloudAccountStore((s) => s.setServerOrigin);
  const clearError = useCloudAccountStore((s) => s.clearError);
  const runR2MigrationStepBackup = useCloudAccountStore((s) => s.runR2MigrationStepBackup);
  const runR2MigrationUploadAndVerify = useCloudAccountStore((s) => s.runR2MigrationUploadAndVerify);

  const hasCustomR2 = useSyncStore((s) => Boolean(s.status?.configured));
  const askConfirm = useUiStore((s) => s.askConfirm);

  const [authMode, setAuthMode] = useState<AuthMode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [codeCooldown, setCodeCooldown] = useState(0);

  const [vaultPass, setVaultPass] = useState("");
  const [vaultPass2, setVaultPass2] = useState("");

  const [showChangePass, setShowChangePass] = useState(false);
  const [curPass, setCurPass] = useState("");
  const [nextPass, setNextPass] = useState("");

  const [showDeleteZone, setShowDeleteZone] = useState(false);
  const [keepLocalOnDelete, setKeepLocalOnDelete] = useState(true);

  const [showServerCfg, setShowServerCfg] = useState(false);
  const [originDraft, setOriginDraft] = useState(serverOrigin);
  const [showMigration, setShowMigration] = useState(false);

  useEffect(() => {
    if (user) void refreshAccount();
  }, [user, refreshAccount]);

  useEffect(() => {
    if (codeCooldown <= 0) return;
    const t = window.setTimeout(() => setCodeCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => clearTimeout(t);
  }, [codeCooldown]);

  const handleSendCode = async () => {
    if (!email.trim() || codeCooldown > 0) return;
    const ok = await sendEmailCode(email, authMode === "reset" ? "reset_password" : "register");
    if (ok) setCodeCooldown(60);
  };

  const handleSubmitEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    clearError();
    if (authMode === "login") {
      const ok = await loginEmail(email, password);
      if (ok) setPassword("");
    } else if (authMode === "register") {
      const ok = await registerEmail(email, code, password, displayName);
      if (ok) {
        setPassword("");
        setCode("");
      }
    } else {
      const ok = await resetPasswordEmail(email, code, password);
      if (ok) {
        setPassword("");
        setCode("");
        setAuthMode("login");
      }
    }
  };

  const handleVaultSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (vaultPass !== vaultPass2) {
      useUiStore.getState().showToast({ message: "兩次輸入的資料保護密碼不一致" });
      return;
    }
    const ok = await completeOAuthVaultSetup(vaultPass);
    if (ok) {
      setVaultPass("");
      setVaultPass2("");
    }
  };

  const handleChangePass = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await changePassword(curPass, nextPass);
    if (ok) {
      setCurPass("");
      setNextPass("");
      setShowChangePass(false);
    }
  };

  const handleDeleteAccount = () => {
    askConfirm({
      title: "確定要永久刪除雲端帳號嗎？",
      body: keepLocalOnDelete
        ? "會立即永久刪除伺服器上的帳號、所有加密同步紀錄、雲端快照與相片密文（無法復原）。這台裝置目前的手帳資料會完整保留，轉為純單機使用。"
        : "會立即永久刪除伺服器上的帳號與全部雲端密文，並同步清空這台裝置的本機資料（清空前仍會先留一份本機備份）。",
      confirmLabel: "永久刪除帳號",
      danger: true,
      typeToConfirm: "刪除帳號",
      typeHint: "請輸入「刪除帳號」以確認永久刪除",
      onConfirm: () => {
        void deleteAccountPermanently(keepLocalOnDelete);
      },
    });
  };

  const quotaView = quota ? describeQuotaStatus(quota) : null;
  const migrationPlan = evaluateR2ToOfficialMigration({
    hasCustomR2,
    localBackupTaken: migration.localBackupDone,
    officialSignedIn: Boolean(user && vaultReady),
    uploadedToOfficial: migration.uploadedCount > 0,
    verifiedCountsMatch: migration.verified,
  });

  return (
    <section className="ns-cloud-acct" data-shell={shell} aria-label="官方帳號與秒速雲端同步">
      <div className="ns-cloud-head">
        <div>
          <h3 className="ns-cloud-title">私鐵手帳雲端帳號</h3>
          <p className="ns-cloud-sub">
            單次秒拉 ＋ 雙機即時推播・資料離機前完成端對端加密，預設含 100 MB 免費加密空間。
          </p>
        </div>
        {user && (
          <span className="ns-cloud-ws-badge" data-state={wsState}>
            <span className="ns-cloud-ws-dot" aria-hidden="true" />
            {wsState === "connected" ? "即時推播已連線" : wsState === "connecting" ? "正在連線…" : "待命同步"}
          </span>
        )}
      </div>

      {error && (
        <p className="ns-cloud-error" role="alert">
          {error}
        </p>
      )}

      {/* ── 未登入：三軌普及登入（Email 單一密碼雙派生 ＋ Google ＋ Sign in with Apple） ── */}
      {!user && (
        <div className="ns-cloud-auth-box">
          <div className="ns-cloud-oauth-row">
            <button
              type="button"
              className="ns-btn ns-cloud-oauth-btn"
              disabled={busy}
              onClick={() => void loginWithOAuth("google")}
            >
              使用 Google 帳號繼續
            </button>
            <button
              type="button"
              className="ns-btn ns-cloud-oauth-btn"
              disabled={busy}
              onClick={() => void loginWithOAuth("apple")}
            >
              使用 Apple 帳號繼續
            </button>
          </div>

          <div className="ns-cloud-divider">
            <span>或使用電子信箱</span>
          </div>

          <div className="ns-cloud-mode-tabs" role="tablist" aria-label="信箱帳號動作">
            <button
              type="button"
              role="tab"
              aria-selected={authMode === "login"}
              className={authMode === "login" ? "is-active" : undefined}
              onClick={() => {
                setAuthMode("login");
                clearError();
              }}
            >
              信箱登入
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={authMode === "register"}
              className={authMode === "register" ? "is-active" : undefined}
              onClick={() => {
                setAuthMode("register");
                clearError();
              }}
            >
              註冊新帳號
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={authMode === "reset"}
              className={authMode === "reset" ? "is-active" : undefined}
              onClick={() => {
                setAuthMode("reset");
                clearError();
              }}
            >
              忘記密碼
            </button>
          </div>

          <form className="ns-cloud-form" onSubmit={handleSubmitEmail}>
            <label className="ns-cloud-field">
              <span>電子信箱</span>
              <input
                type="email"
                required
                autoComplete="username"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>

            {(authMode === "register" || authMode === "reset") && (
              <div className="ns-cloud-code-row">
                <label className="ns-cloud-field" style={{ flex: 1 }}>
                  <span>6 位數驗證碼</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    required
                    placeholder="輸入信箱收到的 6 碼"
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  />
                </label>
                <button
                  type="button"
                  className="ns-btn btn-ghost ns-cloud-send-btn"
                  disabled={busy || !email.trim() || codeCooldown > 0}
                  onClick={() => void handleSendCode()}
                >
                  {codeCooldown > 0 ? `${codeCooldown}s 後重寄` : "寄送驗證碼"}
                </button>
              </div>
            )}

            {devCode && (
              <p className="ns-cloud-hint">本機模擬驗證碼：<strong>{devCode}</strong></p>
            )}

            {authMode === "register" && (
              <label className="ns-cloud-field">
                <span>暱稱（選填）</span>
                <input
                  type="text"
                  maxLength={32}
                  placeholder="想在裝置清單顯示的名字"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                />
              </label>
            )}

            <label className="ns-cloud-field">
              <span>{authMode === "reset" ? "新密碼（至少 8 碼）" : "密碼（至少 8 碼）"}</span>
              <input
                type="password"
                required
                minLength={8}
                autoComplete={authMode === "login" ? "current-password" : "new-password"}
                placeholder="只需記住這一組密碼"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>

            <p className="ns-cloud-hint">
              端對端加密保護：這組密碼會在你的裝置自動拆分出登入驗證鑰與解密鑰，換新手機登入同一組帳密就能拉回全部資料，伺服器看不到任何內容。
            </p>

            <button type="submit" className="ns-btn btn-seal ns-cloud-submit" disabled={busy}>
              {busy
                ? "處理中…"
                : authMode === "login"
                  ? "登入並啟用秒速同步"
                  : authMode === "register"
                    ? "完成註冊並啟用同步"
                    : "驗證並重設密碼"}
            </button>
          </form>
        </div>
      )}

      {/* ── 第三方帳號首次啟用：引導設定資料保護密碼（支援系統鑰匙圈自動帶入） ── */}
      {user && needsVaultSetup && (
        <form className="ns-cloud-vault-setup" onSubmit={handleVaultSetup}>
          <h4>最後一步：設定資料保護密碼</h4>
          <p className="ns-cloud-hint">
            為了讓 Google、Apple 與伺服器都無法讀出你的日記與帳目，請設定一組資料保護密碼（可交由 Google 密碼管理員或 Apple iCloud 鑰匙圈自動記住，換機一鍵解鎖）。
          </p>
          <label className="ns-cloud-field">
            <span>資料保護密碼（至少 8 碼）</span>
            <input
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={vaultPass}
              onChange={(e) => setVaultPass(e.target.value)}
            />
          </label>
          <label className="ns-cloud-field">
            <span>再輸入一次確認</span>
            <input
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={vaultPass2}
              onChange={(e) => setVaultPass2(e.target.value)}
            />
          </label>
          <button type="submit" className="ns-btn btn-seal" disabled={busy}>
            {busy ? "加密封裝中…" : "完成設定並開啟同步"}
          </button>
        </form>
      )}

      {/* ── 已登入帳號中心：信箱名片、100 MB 配額條、裝置清單、改密碼與合規刪帳 ── */}
      {user && !needsVaultSetup && (
        <div className="ns-cloud-profile">
          <div className="ns-cloud-id-row">
            <div>
              <div className="ns-cloud-email">{user.email || user.display_name || "已登入旅客"}</div>
              <div className="ns-cloud-provider">
                登入方式：
                {user.provider === "google" ? "Google 帳號" : user.provider === "apple" ? "Apple 帳號" : "電子信箱"}
              </div>
            </div>
            <button type="button" className="ns-btn btn-ghost" onClick={signOut} disabled={busy}>
              登出
            </button>
          </div>

          {quotaView && quota && (
            <div className="ns-cloud-quota" data-tone={quotaView.tone}>
              <div className="ns-cloud-quota-head">
                <span>免費加密雲端空間</span>
                <strong className="ns-cloud-quota-num">{quotaView.summary}</strong>
              </div>
              <div className="ns-cloud-quota-track" aria-hidden="true">
                <div className="ns-cloud-quota-fill" style={{ width: `${quotaView.percent}%` }} />
              </div>
              <div className="ns-cloud-quota-meta">
                <span>同步紀錄 {formatQuotaBytes(quota.oplog_bytes)}</span>
                <span>相片與快照 {formatQuotaBytes(quota.blob_bytes)}</span>
              </div>
              {quotaView.hint && <p className="ns-cloud-hint">{quotaView.hint}</p>}
            </div>
          )}

          {devices.length > 0 && (
            <div className="ns-cloud-devices">
              <div className="ns-cloud-subhead">已連結裝置（{devices.length}）</div>
              <ul className="ns-cloud-device-list">
                {devices.map((d) => (
                  <li key={d.session_id} className="ns-cloud-device-item">
                    <div>
                      <strong>{d.device_name}</strong>
                      {d.is_current && <span className="ns-cloud-this-tag">這台裝置</span>}
                      <div className="ns-cloud-device-meta">
                        {d.platform.toUpperCase()} · 最後活躍 {fmtDeviceTime(d.last_seen_at)}
                      </div>
                    </div>
                    {!d.is_current && (
                      <button
                        type="button"
                        className="ns-btn btn-ghost ns-btn--sm"
                        disabled={busy}
                        onClick={() => void revokeDevice(d.session_id)}
                      >
                        移除
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="ns-cloud-actions-row">
            {user.provider === "email" && (
              <button
                type="button"
                className="ns-btn btn-ghost ns-btn--sm"
                onClick={() => setShowChangePass((v) => !v)}
              >
                {showChangePass ? "收起修改密碼" : "修改帳號密碼"}
              </button>
            )}
            <button
              type="button"
              className="ns-btn btn-ghost ns-btn--sm ns-cloud-danger-link"
              onClick={() => setShowDeleteZone((v) => !v)}
            >
              {showDeleteZone ? "收起刪除帳號" : "永久刪除雲端帳號…"}
            </button>
          </div>

          {showChangePass && (
            <form className="ns-cloud-subbox" onSubmit={handleChangePass}>
              <label className="ns-cloud-field">
                <span>目前的密碼</span>
                <input
                  type="password"
                  required
                  autoComplete="current-password"
                  value={curPass}
                  onChange={(e) => setCurPass(e.target.value)}
                />
              </label>
              <label className="ns-cloud-field">
                <span>新密碼（至少 8 碼）</span>
                <input
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={nextPass}
                  onChange={(e) => setNextPass(e.target.value)}
                />
              </label>
              <button type="submit" className="ns-btn btn-seal ns-btn--sm" disabled={busy}>
                更新密碼
              </button>
            </form>
          )}

          {showDeleteZone && (
            <div className="ns-cloud-subbox is-danger">
              <p className="ns-cloud-hint">
                永久刪除會立即清除雲端帳號、全部加密同步紀錄、雲端快照與相片密文，無法復原。
              </p>
              <label className="ns-cloud-radio">
                <input
                  type="radio"
                  name={`del-keep-${shell}`}
                  checked={keepLocalOnDelete}
                  onChange={() => setKeepLocalOnDelete(true)}
                />
                <span>保留這台裝置的現有手帳資料（轉為純單機使用）</span>
              </label>
              <label className="ns-cloud-radio">
                <input
                  type="radio"
                  name={`del-keep-${shell}`}
                  checked={!keepLocalOnDelete}
                  onChange={() => setKeepLocalOnDelete(false)}
                />
                <span>連同這台裝置的本機資料一併清空（會先拍一份留底備份）</span>
              </label>
              <button
                type="button"
                className="ns-btn ns-cloud-danger-btn"
                disabled={busy}
                onClick={handleDeleteAccount}
              >
                永久刪除雲端帳號與所有雲端密文
              </button>
            </div>
          )}
        </div>
      )}

      {/* ── β-4：既有自備 R2 使用者專屬「一鍵平滑升級至官方秒速帳號同步」精靈 ── */}
      {hasCustomR2 && (
        <div className="ns-cloud-migrate">
          <div className="ns-cloud-migrate-head">
            <span>偵測到你正在使用「自備雲端空間（R2）」</span>
            <button
              type="button"
              className="ns-btn btn-ghost ns-btn--sm"
              onClick={() => setShowMigration((v) => !v)}
            >
              {showMigration ? "收起搬家精靈" : "一鍵切換至官方秒速帳號同步"}
            </button>
          </div>
          {showMigration && (
            <div className="ns-cloud-migrate-body">
              <p className="ns-cloud-hint">
                搬家過程絕不刪除原有 R2 資料與本機正本，先留妥本地備份再無損寫入新秒速引擎。
              </p>
              <ol className="ns-cloud-steps">
                {migrationPlan.steps.map((st) => (
                  <li key={st.id} data-done={st.done ? "1" : "0"}>
                    <span>{st.done ? "✓" : "○"}</span> {st.label}
                  </li>
                ))}
              </ol>
              {migration.error && <p className="ns-cloud-error">{migration.error}</p>}
              <div className="ns-cloud-actions-row">
                <button
                  type="button"
                  className="ns-btn btn-ghost ns-btn--sm"
                  disabled={busy}
                  onClick={() => void runR2MigrationStepBackup()}
                >
                  {migration.localBackupDone ? "✓ 已留妥本機備份" : "1. 先拍本機完整備份"}
                </button>
                <button
                  type="button"
                  className="ns-btn btn-seal ns-btn--sm"
                  disabled={busy || !migration.localBackupDone || !user || !vaultReady}
                  onClick={() => void runR2MigrationUploadAndVerify()}
                >
                  {migration.verified ? "✓ 已完成平滑升級並核對一致" : "2. 開始加密搬家並核對筆數"}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── 進階：本機模擬／自架同步轉運站端點插槽 ── */}
      <div className="ns-cloud-foot-link">
        <button
          type="button"
          className="ns-cloud-text-btn"
          onClick={() => {
            setOriginDraft(serverOrigin);
            setShowServerCfg((v) => !v);
          }}
        >
          {showServerCfg ? "收起同步伺服器位址" : `同步轉運站：${serverOrigin}`}
        </button>
        {showServerCfg && (
          <div className="ns-cloud-origin-row">
            <input
              type="url"
              value={originDraft}
              onChange={(e) => setOriginDraft(e.target.value)}
              placeholder="https://sync.nextstop.app 或 http://127.0.0.1:8787"
            />
            <button
              type="button"
              className="ns-btn btn-ghost ns-btn--sm"
              onClick={() => {
                setServerOrigin(originDraft);
                setShowServerCfg(false);
              }}
            >
              套用
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
