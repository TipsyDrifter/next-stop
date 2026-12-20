/**
 * CloudAccountPanel — 兩殼共用〈私鐵手帳雲端帳號〉中心。
 *
 * 涵蓋：
 *   1. Email ＋ 密碼註冊（6 位數驗證碼）、登入（兩邊有資料時支援「兩邊都保留／改用雲端那份」二選一）、
 *      忘記密碼重設（清楚提醒開啟新加密金鑰紀元）、修改密碼（無損重包原有 32-byte 金鑰）；
 *   2. Google ／ Apple 快速登入（依伺服器憑證狀態誠實守門）；
 *   3. 已登入帳號中心：即時推播狀態、100 MB 免費配額進度條、已連結裝置管理、登出；
 *   4. 雙商店合規「永久刪除雲端帳號與所有雲端密文」（使用 `.ns-choice`／`.m2-choice` 分段選擇卡片，零原生 radio）；
 *   5. 舊版同步升級安心提示（自動先留本機備份並無損加密同步至新帳號）。
 *
 * 視覺契約（docs/視覺規範.md）：全語意 Token 零裸色碼、一區一主鈕、紙卡 4px / 控件 2px、手機觸控 ≥ 44px。
 */

import { useEffect, useState } from "react";
import { describeQuotaStatus, formatQuotaBytes } from "../../domain/cloudAccount";
import { useCloudAccountStore } from "../../store/cloudAccountStore";
import { useSyncStore } from "../../store/syncStore";
import { useUiStore } from "../../store/uiStore";
import "../../styles/sync.css";

type AuthMode = "login" | "register" | "reset";

export const RESET_EPOCH_WARNING =
  "因端對端加密伺服器無你的舊密碼，重設密碼將開啟全新加密金鑰紀元（本機現有手帳資料會保留並重新加密同步，舊雲端密文將無法解開）。";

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

function isDevOrMockEnv(): boolean {
  if (import.meta.env.DEV) return true;
  if (typeof window === "undefined") return false;
  try {
    return new URLSearchParams(window.location.search).get("mock") === "1";
  } catch {
    return false;
  }
}

export function CloudAccountPanel({ shell }: { shell: "desktop" | "mobile" }) {
  const user = useCloudAccountStore((s) => s.user);
  const quota = useCloudAccountStore((s) => s.quota);
  const devices = useCloudAccountStore((s) => s.devices);
  const wsState = useCloudAccountStore((s) => s.wsState);
  const needsVaultSetup = useCloudAccountStore((s) => s.needsVaultSetup);
  const busy = useCloudAccountStore((s) => s.busy);
  const error = useCloudAccountStore((s) => s.error);
  const serverOrigin = useCloudAccountStore((s) => s.serverOrigin);
  const devCode = useCloudAccountStore((s) => s.devVerificationCode);
  const pendingLoginChoice = useCloudAccountStore((s) => s.pendingLoginChoice);

  const sendEmailCode = useCloudAccountStore((s) => s.sendEmailCode);
  const registerEmail = useCloudAccountStore((s) => s.registerEmail);
  const loginEmail = useCloudAccountStore((s) => s.loginEmail);
  const resolveLoginChoice = useCloudAccountStore((s) => s.resolveLoginChoice);
  const cancelLoginChoice = useCloudAccountStore((s) => s.cancelLoginChoice);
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
  const probeProviders = useCloudAccountStore((s) => s.probeProviders);

  const hasLegacySync = useSyncStore((s) => Boolean(s.status?.configured && !s.status?.official_cloud));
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

  const showDevServerSlot = isDevOrMockEnv();
  const mobile = shell === "mobile";

  useEffect(() => {
    if (user) void refreshAccount();
    else void probeProviders();
  }, [user, refreshAccount, probeProviders]);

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
      if (ok && !useCloudAccountStore.getState().pendingLoginChoice) setPassword("");
    } else if (authMode === "register") {
      const ok = await registerEmail(email, code, password, displayName);
      if (ok) {
        setPassword("");
        setCode("");
      }
    } else {
      askConfirm({
        title: "確定要重設密碼並開啟新金鑰紀元嗎？",
        body: RESET_EPOCH_WARNING,
        confirmLabel: "確認重設密碼",
        danger: true,
        onConfirm: () => {
          void (async () => {
            const ok = await resetPasswordEmail(email, code, password);
            if (ok) {
              setPassword("");
              setCode("");
              setAuthMode("login");
            }
          })();
        },
      });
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

  return (
    <section
      className="ns-cloud-acct"
      data-shell={shell}
      data-signed-in={user && !needsVaultSetup ? "1" : undefined}
      aria-label="私鐵手帳雲端帳號"
    >
      <div className="ns-cloud-head">
        <div>
          <h3 className="ns-cloud-title">私鐵手帳雲端帳號</h3>
          <p className="ns-cloud-sub">
            登入同一組帳號即可在電腦與手機間自動同步・資料離機前完成端對端加密，內含 100 MB 免費空間。
          </p>
        </div>
        {user && (
          <span className="ns-cloud-ws-badge" data-state={wsState}>
            <span className="ns-cloud-ws-dot" aria-hidden="true" />
            {wsState === "connected" ? "即時推播已連線" : wsState === "connecting" ? "正在連線…" : "待命同步"}
          </span>
        )}
      </div>

      {!user && hasLegacySync && (
        <p className="ns-cloud-reassure" role="status">
          這台裝置現有的全部手帳紀錄已受保護——註冊或登入上方帳號後，將自動先留本機備份並無損加密同步至新帳號。
        </p>
      )}

      {error && (
        <p className="ns-cloud-error" role="alert">
          {error}
        </p>
      )}

      {/* ── 登入時偵測到雲端與本機兩邊都有資料：提供清楚二選一 ── */}
      {!user && pendingLoginChoice && (
        <div className="ns-cloud-choice-card" role="region" aria-label="同步資料合併選擇">
          <div className="ns-cloud-subhead">雲端與這台裝置都有手帳資料</div>
          <p className="ns-cloud-hint">
            帳號（{pendingLoginChoice.email}）在雲端已有同步紀錄，而這台裝置目前也有 {pendingLoginChoice.localAlive} 張進行中的車票與紀錄。請選擇要怎麼處理：
          </p>
          <div className="ns-cloud-actions-row">
            <button
              type="button"
              className="ns-btn btn-seal"
              disabled={busy}
              onClick={() => {
                void resolveLoginChoice("seed_or_merge").then((ok) => {
                  if (ok) setPassword("");
                });
              }}
            >
              {busy ? "處理中…" : "兩邊都保留（自動合併）"}
            </button>
            <button
              type="button"
              className="ns-btn btn-ghost"
              disabled={busy}
              onClick={() => {
                void resolveLoginChoice("adopt_remote").then((ok) => {
                  if (ok) setPassword("");
                });
              }}
            >
              改用雲端那份（先留本機備份）
            </button>
            <button
              type="button"
              className="ns-btn btn-ghost ns-btn--sm"
              disabled={busy}
              onClick={cancelLoginChoice}
            >
              取消
            </button>
          </div>
          <p className="ns-cloud-hint">
            「兩邊都保留」會合併所有紀錄（重複處以較晚修改為準）；「改用雲端那份」會先在這台自動留一份備份，再換成雲端上的資料。
          </p>
        </div>
      )}

      {/* ── 未登入：Email 單一密碼雙派生 ＋ Google ／ Apple 快速登入 ── */}
      {!user && (
        <div className="ns-cloud-auth-box" hidden={Boolean(pendingLoginChoice)}>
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
            {authMode === "reset" && (
              <p className="ns-cloud-warn" role="note">
                {RESET_EPOCH_WARNING}
              </p>
            )}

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
              <p className="ns-cloud-hint">
                本機測試驗證碼：<strong>{devCode}</strong>
              </p>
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
                  ? "登入並啟用同步"
                  : authMode === "register"
                    ? "完成註冊並啟用同步"
                    : "驗證並重設密碼"}
            </button>
          </form>
        </div>
      )}

      {/* ── 第三方帳號啟用：引導設定或驗證資料保護密碼 ── */}
      {user && needsVaultSetup && (
        <form className="ns-cloud-vault-setup" onSubmit={handleVaultSetup}>
          <h4>最後一步：設定資料保護密碼</h4>
          <p className="ns-cloud-hint">
            為了讓 Google、Apple 與伺服器都無法讀出你的日記與帳目，請設定一組資料保護密碼（可交由系統密碼管理員或鑰匙圈自動記住，換機一鍵解鎖）。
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
            <button type="button" className="ns-btn btn-ghost" onClick={() => void signOut()} disabled={busy}>
              登出
            </button>
          </div>

          {quotaView && quota ? (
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
          ) : (
            <div className="ns-cloud-quota" aria-busy="true">
              <div className="ns-cloud-quota-head">
                <span>免費加密雲端空間</span>
                <strong className="ns-cloud-quota-num">讀取中…</strong>
              </div>
              <div className="ns-cloud-quota-track" aria-hidden="true">
                <div className="ns-cloud-quota-fill" style={{ width: "0%" }} />
              </div>
              <div className="ns-cloud-quota-meta">
                <span>同步紀錄 —</span>
                <span>相片與快照 —</span>
              </div>
            </div>
          )}

          {devices.length > 0 ? (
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
          ) : (
            busy && (
              <div className="ns-cloud-devices" aria-busy="true">
                <div className="ns-cloud-subhead">已連結裝置</div>
                <div className="ns-cloud-device-loading">讀取已連結裝置…</div>
              </div>
            )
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
              <p className="ns-cloud-hint">
                更新密碼只會用新密碼重新保護同一把資料加密金鑰，雲端歷史紀錄與其他裝置資料都不會遺失。
              </p>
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
              <div
                role="radiogroup"
                aria-label="刪除雲端帳號後的本機資料處理方式"
                className={mobile ? "m2-choices" : "ns-cloud-del-choices"}
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={keepLocalOnDelete}
                  disabled={busy}
                  onClick={() => setKeepLocalOnDelete(true)}
                  className={
                    mobile
                      ? `m2-choice${keepLocalOnDelete ? " is-on" : ""}`
                      : `ns-choice ns-cloud-del-choice${keepLocalOnDelete ? " is-on" : ""}`
                  }
                >
                  <span className={mobile ? "m2-choice-label" : "ns-cloud-del-choice-title"}>
                    保留本機手帳資料
                  </span>
                  <span className={mobile ? "m2-choice-note" : "ns-cloud-del-choice-note"}>
                    這台裝置現有的紀錄完整留下，轉為純單機使用
                  </span>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={!keepLocalOnDelete}
                  disabled={busy}
                  onClick={() => setKeepLocalOnDelete(false)}
                  className={
                    mobile
                      ? `m2-choice${!keepLocalOnDelete ? " is-on" : ""}`
                      : `ns-choice ns-cloud-del-choice${!keepLocalOnDelete ? " is-on" : ""}`
                  }
                >
                  <span className={mobile ? "m2-choice-label" : "ns-cloud-del-choice-title"}>
                    連同這台本機資料一併清空
                  </span>
                  <span className={mobile ? "m2-choice-note" : "ns-cloud-del-choice-note"}>
                    清空前仍會先在這台自動留一份本機備份
                  </span>
                </button>
              </div>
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

      {/* ── 開發／模擬環境專用：自訂同步伺服器網址（正式版完全隱藏） ── */}
      {showDevServerSlot && (
        <div className="ns-cloud-foot-link">
          <button
            type="button"
            className="ns-cloud-text-btn"
            onClick={() => {
              setOriginDraft(serverOrigin);
              setShowServerCfg((v) => !v);
            }}
          >
            {showServerCfg ? "收起同步伺服器位址" : `同步轉運站（DEV）：${serverOrigin}`}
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
      )}
    </section>
  );
}
