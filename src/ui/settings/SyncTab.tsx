/**
 * SyncTab——設定頁第四籤「同步」（v1.1.1 WP8 立；v1.1.3 契約席起骨架、**WP-C 落文案與版面**）。
 *
 * 拍板依據：決策記錄〈同步與備份規則重整拍板〉三條規則（①加入 ②還原 ③重新加入）＋密語可改；
 *           《2026-09-21-v1.1.3-同步規則重整契約.md》§8（文案）／§4（store 動作）。
 *
 * 版面（由上而下）：
 *   ① 狀態列 ＝ 未加入／已關閉／運行中／停車中／信号待ち／改正待ち／鍵違い（`SYNC_PHASE_LABEL`）＋「上次同步」；
 *              停車中把原因寫在下一行、鍵違い寫出路（重新加入同步）；右側待上傳筆數 chip。
 *   ①ʹ 改正待ち ＝ 另一台從備份「回到過去」——說明（誰、何時、哪份備份、這台未送出幾筆與時間跨度）＋「改用那份」。
 *   ①″ 兩邊都有資料（`pendingChoice`）＝ 頁內二選一「兩邊都保留」／「改用另一台的」（**不擴充確認窗**，契約 §1）。
 *   ② 未加入 ＝ 加入表單：四欄（＋從精靈匯入、貼上配對碼填欄）＋密語兩次＋（DEV 才露出的）root → 「加入同步」。
 *   ③ 已加入 ＝ 總開關、「立即同步」、「顯示配對碼」、密語（改密語／升級後第一次封存）、「重新加入同步」。
 *
 * v1.1.4（WP-C；契約 §7）加了三處，都掛在既有的形狀上、沒有新版面：
 *   ① 狀態列多兩行——「換鑰匙中」的說明（`PASSPHRASE_ROTATE.inProgress`，金色左緣＝這台自己在忙，
 *      不是等人處理）與「跳過筆數」（`describeSkipped`；`skipped_missing_total > 0` 才出現）；
 *      鍵違い那一行由 `describeLocked` 分流成「另一台換過鑰匙」／「殘留」兩種字。
 *   ③ 密語多一格勾選「同時換掉資料鑰匙」（D-3）：勾了＝真撤銷，現密語從「可留白」變必填、
 *      鈕字改「改密語並換鑰匙」、警告文長出來；換鑰匙進行中（phase=rotating）整段鎖住。
 *   雲端備份區不在本籤——它住〈備份與還原〉籤的「④ʹ 雲端」（D-2 兩殼同一個 `CloudSnapshots`）。
 *
 * 為什麼問二選一時表單只是 `hidden` 而不是不渲染（WP-C）：主人按「取消」要回到剛才那張填好的表——
 *   元件被拆掉的話四欄與密語全部清空，等於逼他重打一次憑證。`hidden` 讓 React 保住 local state。
 *
 * v1.1.5（WP-C；《2026-09-25-v1.1.5-同步告警與復原碼契約.md》§6.2／§6.4／§6.5）加了三處，仍是既有的形狀：
 *   ① 狀態列多一行「這台是用復原碼加入的——請設新密語」（`needs_passphrase`；朱色左緣＝等人處理，同橫幅的色）。
 *   ② 加入表單多一顆文字鈕「忘記密語？用復原碼」⇄「改回用密語」：密語兩欄換成一欄復原碼（即時大寫＋5 字一組），
 *      送出時 `passphrase=""`＋`recovery_code`。錯誤的人話全部來自 Rust（`recovery::normalize` 在打網路前擋）。
 *      「更新憑證」那張表**不露出**這顆鈕（已加入的裝置忘了密語＝〈密語〉留白改，不需要碼）。
 *   ③ 已加入區、密語之後多一段「復原碼」：未設＝「產生復原碼」；已設＝「重新產生（舊碼作廢）」（先確認）＋「作廢復原碼」。
 *      產生出來的碼由 App 層的 `RecoveryCodeDialog` 顯示一次（本籤不碰碼）。鍵違い（rotated）／換鑰匙中整段鎖住。
 *      〈密語〉在 `needs_passphrase` 時頂上多一句、現密語欄鎖住留白、換鑰匙那格也鎖住（得先有密語才能證明你有它）。
 *   `formError` 是整個 store 共用的一格：已加入區記住「最後按的是密語還是復原碼」，錯誤只出現在那一段，不兩處同時紅。
 *
 * v1.1.6（WP-B；《2026-09-28-v1.1.6-重新開始契約.md》§6.3／§6.4）——兩處只換字、不加形狀：
 *   ② 加入表單四欄之前一句 `JOIN_FIELDS_HINT`（四欄＝桶的門牌與鑰匙、密語＝打不打得開資料；更新憑證那張表也講，同一組四欄）。
 *   ①ʹ 改正待ち的 reset 版：另一台按了「所有裝置一起重新開始」（`pending_epoch_info.reason==="reset"`）⇒
 *      標題「另一台重新開始了」、主鈕「一起清空」、確認窗 body 走 `adoptEpochBody(shell,"reset")`；動作仍是既有 `adoptEpoch`。
 *   「重新開始」的入口**不在本籤**（拍板：不放同步頁）——在〈備份與還原〉籤最底的危險區。
 *
 * 主線車次③（《2026-10-18-主線-車次③同步復活提示-契約.md》§4.1）：狀態列底下一區「最近兩台撞到的」（共用元件 `MergeNotices`，
 *   與手機同一個；清單空時整區不出現）。本籤只多一行掛載。
 *
 * 退場的字（契約 §8.7）：「啟用同步（這台是正本）」「要改用桌機的版本嗎？」「桌機已還原並重設同步」「手機要重新配對」。
 * 視覺紀律（c13）：語彙全借 BackupTab 與覆蓋層，本籤自己的排版在 settings.css 檔尾的 WP8 區塊。
 * 資料流：本檔不碰 repository，全走 `syncStore`；密語只活在這支的 local state，送出後即清空（不存、不上傳）。
 */
import { useEffect, useId, useState } from "react";
import type { JoinInput, JoinReport, PairingFields, SyncStatus, WizardEnv } from "../../data/syncRepository";
import {
  useSyncStore,
  SYNC_PHASE_LABEL,
  PASSPHRASE_ROTATE,
  RECOVERY_TEXT,
  REJOIN_ROTATED,
  JOIN_CHOICE_TEXT,
  JOIN_FIELDS_HINT,
  fmtSyncStamp,
  describeEpochChange,
  describeLocked,
  describeSkipped,
} from "../../store/syncStore";
import { useUiStore } from "../../store/uiStore";
import { NEEDS_PASSPHRASE_TEXT } from "../common/SyncBanner";
import { RECOVERY_CODE_LEN, formatRecoveryInput } from "../common/RecoveryCodeDialog";
import { MergeNotices } from "../common/MergeNotices";
import { PendingOutboxList, PendingOutboxToggle } from "../common/PendingOutboxList";
import { CloudAccountPanel } from "../common/CloudAccountPanel";
import "./settings.css";

export function SyncTab() {
  const status = useSyncStore((s) => s.status);
  const working = useSyncStore((s) => s.working);
  const bridgeError = useSyncStore((s) => s.bridgeError);
  const formError = useSyncStore((s) => s.formError);
  const pairingCode = useSyncStore((s) => s.pairingCode);
  const pendingChoice = useSyncStore((s) => s.pendingChoice);
  const join = useSyncStore((s) => s.join);
  const joinWith = useSyncStore((s) => s.joinWith);
  const cancelChoice = useSyncStore((s) => s.cancelChoice);
  const changePassphrase = useSyncStore((s) => s.changePassphrase);
  const syncNow = useSyncStore((s) => s.syncNow);
  const setEnabled = useSyncStore((s) => s.setEnabled);
  const reset = useSyncStore((s) => s.reset);
  const rejoin = useSyncStore((s) => s.rejoin);
  const showPairingCode = useSyncStore((s) => s.showPairingCode);
  const hidePairingCode = useSyncStore((s) => s.hidePairingCode);
  const refreshStatus = useSyncStore((s) => s.refreshStatus);
  const adoptEpoch = useSyncStore((s) => s.adoptEpoch);
  const importWizardEnv = useSyncStore((s) => s.importWizardEnv);
  const decodePairingCode = useSyncStore((s) => s.decodePairingCode);
  const askConfirm = useUiStore((s) => s.askConfirm);

  // 開籤就問一次狀態（純讀、可重入；沿 BackupTab 的 refreshList）
  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const phase = status?.phase ?? "off";
  const configured = !!status?.configured;
  /**
   * 工程評審 B-1：這顆 DB 記得自己加入過、卻讀不到鑰匙圈（Windows 認證管理員一時打不開）。
   * 此時**不准**露出「加入同步」表單——主人按下去就會生一個新身分、把整包資料再推一份上雲。
   */
  const keyringUnreadable = !configured && !!status?.joined && !!status?.last_error;
  /**
   * 產品評審 B1：已加入狀態下重填四欄。換 R2 token（或把外流的 token 撤銷）之後，
   * 舊碼唯一的路是「重新加入同步」——那會連身分一起清掉、重接判定永遠不成立、
   * 於是每一台都被逼進「兩邊都有資料」＋全庫重推。這顆鈕走的是同一支 `join`，
   * 但因為鑰匙圈與 `joined`／`epoch` 都還在，Rust 會判成「重接」：只更新憑證，資料一個字不動。
   */
  const [updatingCreds, setUpdatingCreds] = useState(false);
  const [outboxOpen, setOutboxOpen] = useState(false);
  const credsRejected = phase === "stopped" && !!status?.last_error?.includes("拒絕了這組憑證");

  return (
    <div className="ns-sync">
      {/* β-3 & β-4：官方秒速帳號同步中心（Email / Google / Apple ＋ 100MB 配額 ＋ 合規刪帳） */}
      <CloudAccountPanel shell="desktop" />

      {/* β-4 雙軌無損相容：保留完整既有「自備 Cloudflare R2 空間」入口（舊設定已啟用時預設展開不斷線） */}
      <details className="ns-cloud-advanced" open={configured || !!pendingChoice || keyringUnreadable}>
        <summary>
          <span>進階：使用自備雲端空間（Cloudflare R2）</span>
          <span className="ns-note">{configured ? SYNC_PHASE_LABEL[phase] : "選用"}</span>
        </summary>
        <div className="ns-cloud-advanced-body">
      {bridgeError && (
        <p className="ns-note is-fail" role="alert">
          讀不到同步狀態——此版本尚未支援同步功能（{bridgeError}）。</p>
      )}

      {/* ① 狀態列 */}
      <section className="ns-bk-status">
        <div className="min-w-0">
          <span className="techo-label block mb-1">同步</span>
          <p className={`ns-bk-when${phase === "stopped" ? " is-fail" : ""}`}>
            {status || bridgeError ? SYNC_PHASE_LABEL[phase] : "讀取中…"}
          </p>
          <p className="ns-note ns-sy-when">
            {status?.last_sync_at ? `上次同步 ${fmtSyncStamp(status.last_sync_at)}` : "還沒同步過"}
          </p>
          {phase === "stopped" && status?.last_error && <p className="ns-bk-err">{status.last_error}</p>}
          {phase === "gated" && (
            <p className="ns-bk-err">
              兩台的版本不一致
              {status?.remote_schema != null ? `（對方資料格式 ${status.remote_schema}）` : ""}
              ，請先更新較舊的那一台。
            </p>
          )}
          {phase === "locked" && status && <p className="ns-bk-err">{describeLocked(status)}</p>}
          {/* v1.1.4 契約 §7：換鑰匙中（boot／每 60 秒續跑）與跳過筆數那一行（>0 才出現）。
              換鑰匙不是故障也不是等人處理（狀態點是金的慢閃，不是朱），所以這行是 `.ns-note` 不是 `.ns-bk-err`；
              只多一道金色左緣把「這台正在忙」與旁邊的常駐小字分開。 */}
          {phase === "rotating" && <p className="ns-note ns-sy-rotating">{PASSPHRASE_ROTATE.inProgress}</p>}
          {/* v1.1.5 契約 §6.5：用復原碼加入、還沒設新密語——朱色左緣＝要主人去做一件事（同橫幅的色） */}
          {configured && status?.needs_passphrase && <p className="ns-note ns-recovery-need">{NEEDS_PASSPHRASE_TEXT.status}</p>}
          {!!status?.skipped_missing_total && <p className="ns-note ns-sy-orphans">{describeSkipped(status.skipped_missing_total)}</p>}
          {status?.last_orphans && (
            <p className="ns-note ns-sy-orphans">
              上次切換資料時，已另存 {status.last_orphans.count}筆未上傳的修改{status.last_orphans.at ? `（${fmtSyncStamp(status.last_orphans.at)}）` : ""}：{status.last_orphans.path}
            </p>
          )}
          {status?.last_export && (
            <p className="ns-note ns-sy-orphans">
              {/* 修正席（產品評審 #6）：與手機殼同一句（v1.1.6 起「只清這台」也可能記這一行） */}
              上次清空或切換資料前，這台裝置的資料已另存於 {status.last_export.path}{status.last_export.at ? `（${fmtSyncStamp(status.last_export.at)}）` : ""}
            </p>
          )}
        </div>
        {(configured || !!status?.pending_ops) && (
          <PendingOutboxToggle
            shell="desktop"
            pendingOps={status?.pending_ops ?? 0}
            open={outboxOpen}
            onToggle={() => setOutboxOpen((v) => !v)}
          />
        )}
      </section>

      {outboxOpen && (
        <PendingOutboxList
          shell="desktop"
          pendingOps={status?.pending_ops ?? 0}
          lastSyncAt={status?.last_sync_at ?? null}
          onClose={() => setOutboxOpen(false)}
        />
      )}

      {/* 主線③（契約 §4.1）：「最近兩台撞到的」——清單空時整區不出現；兩殼同一個元件 */}
      <MergeNotices shell="desktop" />

      {/* ①ᵃ v1.1.4 修正席（產品評審 B1）：鍵違い（rotated）唯一走得通的那條路，就放在講那句話的正下方。
          形狀沿改正待ち那一塊（說明＋一顆主鈕），差別只在多一格密語。 */}
      {phase === "locked" && status?.locked_reason === "rotated" && !pendingChoice && (
        <RejoinRotatedSection working={working} error={formError} onSubmit={rejoin} />
      )}

      {/* ①ʹ 改正待ち（契約 §8.4）：另一台「回到過去」，這台停在原地等主人點頭 */}
      {phase === "epoch_changed" && status && (
        <section className="ns-sy-epoch">
          {/* v1.1.6：reset（另一台「所有裝置一起重新開始」）只換標題／鈕字／確認窗字，其餘 reason 一字不改 */}
          <span className="techo-label block mb-1">{JOIN_CHOICE_TEXT.epochHeading(status.pending_epoch_info?.reason)}</span>
          <p className="ns-note mb-2">{describeEpochChange(status)}</p>
          <div className="ns-bk-actions">
            <button
              type="button"
              className="btn-seal ns-btn"
              disabled={working}
              onClick={() =>
                askConfirm({
                  title: JOIN_CHOICE_TEXT.adoptEpochTitle(status.pending_epoch_info?.reason),
                  body: JOIN_CHOICE_TEXT.adoptEpochBody("desktop", status.pending_epoch_info?.reason),
                  confirmLabel: JOIN_CHOICE_TEXT.adoptLabel(status.pending_epoch_info?.reason),
                  danger: true,
                  onConfirm: () => void adoptEpoch(),
                })
              }
            >
              {JOIN_CHOICE_TEXT.adoptLabel(status.pending_epoch_info?.reason)}
            </button>
          </div>
        </section>
      )}

      {/* ①″ 兩邊都有資料（契約 §8.2）：頁內二選一，不是確認窗 */}
      {pendingChoice && (
        <ChoiceBlock
          report={pendingChoice}
          working={working}
          error={formError}
          onMerge={() => void joinWith("merge")}
          onAdopt={() => void joinWith("adopt_remote")}
          onCancel={cancelChoice}
        />
      )}

      {configured ? (
        updatingCreds ? (
          <JoinForm
            purpose="credentials"
            hidden={!!pendingChoice}
            working={working}
            disabled={!!bridgeError}
            error={pendingChoice ? null : formError}
            onSubmit={async (input) => {
              await join(input);
              // 成功（含重接）就把表單收起來；失敗時 formError 有字，留在原地讓主人改
              if (!useSyncStore.getState().formError) setUpdatingCreds(false);
            }}
            onImport={importWizardEnv}
            onDecode={decodePairingCode}
            onCancel={() => setUpdatingCreds(false)}
          />
        ) : (
          <EnabledSection
            status={status}
            working={working}
            pairingCode={pairingCode}
            formError={formError}
            credsRejected={credsRejected}
            onSetEnabled={(v) => void setEnabled(v)}
            onSyncNow={() => void syncNow()}
            onShowCode={() => void showPairingCode()}
            onHideCode={hidePairingCode}
            onChangePassphrase={changePassphrase}
            onUpdateCredentials={() => setUpdatingCreds(true)}
            onReset={reset}
          />
        )
      ) : keyringUnreadable ? (
        /* 工程評審 B-1：讀不到鑰匙圈 ≠ 沒加入。這裡不給表單，只給一句人話與「再看一次」 */
        <section className="ns-sy-epoch">
          <span className="techo-label block mb-1">讀不到同步設定</span>
          <p className="ns-note mb-2">
            暫時讀不到系統保存的密碼，請直接重開私鐵手帳試試。<b>先不要重新加入同步</b>，以免整份資料重複上傳。
                      </p>
          <div className="ns-bk-actions">
            <button type="button" className="btn-seal ns-btn" disabled={working} onClick={() => void refreshStatus()}>
              重試</button>
          </div>
        </section>
      ) : (
        <JoinForm
          hidden={!!pendingChoice}
          working={working}
          disabled={!!bridgeError}
          error={pendingChoice ? null : formError}
          onSubmit={join}
          onImport={importWizardEnv}
          onDecode={decodePairingCode}
        />
      )}
        </div>
      </details>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════
   ② 未加入：加入表單（契約 §8.1）
   ═══════════════════════════════════════════════════════════════════════ */

function JoinForm({
  purpose = "join",
  hidden,
  working,
  disabled,
  error,
  onSubmit,
  onImport,
  onDecode,
  onCancel,
}: {
  /**
   * `join`＝還沒加入，這是「加入同步」；`credentials`＝已加入，只是換一組 R2 token（產品評審 B1）。
   * 兩者走的是同一支 `sync_join`：鑰匙圈與紀元都還在時 Rust 判成「重接」，只更新憑證、不動資料。
   * 差別只在字與「新密語要打兩次／現有密語打一次」。
   */
  purpose?: "join" | "credentials";
  /** 問「兩邊都有資料」時把整張表藏起來但**不拆掉**：按「取消」要回到剛才填好的那一張 */
  hidden: boolean;
  working: boolean;
  disabled: boolean;
  error: string | null;
  onSubmit: (input: JoinInput) => Promise<void>;
  /** 「從精靈匯入」：讀 `%LOCALAPPDATA%/NextStop/r2.env`；null＝讀不到（人話已在 formError） */
  onImport: () => Promise<WizardEnv | null>;
  /** 「貼上配對碼」→ 四欄；null＝解不開（人話已在 formError） */
  onDecode: (code: string) => Promise<PairingFields | null>;
  /** `credentials` 才有：收起表單回到已加入的樣子 */
  onCancel?: () => void;
}) {
  const updating = purpose === "credentials";
  const id = useId();
  const [endpoint, setEndpoint] = useState("");
  const [bucket, setBucket] = useState("");
  const [ak, setAk] = useState("");
  const [sk, setSk] = useState("");
  const [root, setRoot] = useState("");
  const [code, setCode] = useState("");
  const [pass1, setPass1] = useState("");
  const [pass2, setPass2] = useState("");
  /**
   * v1.1.5 契約 §6.4：「忘記密語？用復原碼」——密語兩欄換成一欄復原碼。只有 `join` 會露出（更新憑證不需要）。
   * 碼與密語一樣只活在這支的 local state，送出後即清空；切換時把另一邊清掉（兩種只能填一種，Rust 也擋）。
   */
  const [useCode, setUseCode] = useState(false);
  const [rcode, setRcode] = useState("");
  const rlen = formatRecoveryInput(rcode).length;
  /** 四欄是從哪來的（契約 §8.1 的「已從配對碼填入…」摘要）；主人一動欄位就撤掉那句 */
  const [filledFrom, setFilledFrom] = useState<"code" | "wizard" | null>(null);

  // 更新憑證時那句密語是**現有的**（不是新設的）：只打一次、不套 8 字下限（它早就存在了）
  const passOk = updating ? pass1.length > 0 : pass1.length >= 8;
  const coding = useCode && !updating;
  const fourFilled = !!(endpoint.trim() && bucket.trim() && ak.trim() && sk.trim());
  const filled = fourFilled && (coding ? rlen === RECOVERY_CODE_LEN : passOk);
  const matched = coding || updating || (pass1.length > 0 && pass1 === pass2);
  const ready = !!filled && matched && !working && !disabled;

  const submit = async () => {
    if (!ready) return;
    await onSubmit({
      endpoint: endpoint.trim(),
      bucket: bucket.trim(),
      access_key_id: ak.trim(),
      secret_access_key: sk,
      // 契約 §4.6：兩種只能填一種——用碼時密語一定是空字串
      passphrase: coding ? "" : pass1,
      recovery_code: coding ? rcode : undefined,
      root: root.trim() || undefined,
    });
    // 密語／復原碼不留在記憶體裡（憑證欄留著——加入失敗時主人才不必重打一次）
    setPass1("");
    setPass2("");
    setRcode("");
  };

  const toggleCode = () => {
    setPass1("");
    setPass2("");
    setRcode("");
    setUseCode((v) => !v);
  };

  const fill = (
    f: { endpoint: string; bucket: string; access_key_id: string; secret_access_key: string; root?: string },
    from: "code" | "wizard",
  ) => {
    setEndpoint(f.endpoint);
    setBucket(f.bucket);
    setAk(f.access_key_id);
    setSk(f.secret_access_key);
    if (f.root && f.root !== "v1") setRoot(f.root);
    setFilledFrom(from);
  };

  /** 手打就把「已從…填入」那句撤掉（它講的是來源，改過之後就不再為真） */
  const typed = (set: (v: string) => void) => (v: string) => {
    setFilledFrom(null);
    set(v);
  };

  const importFromWizard = async () => {
    const env = await onImport();
    if (env) fill(env, "wizard");
  };

  const fillFromCode = async () => {
    const f = await onDecode(code);
    if (f) {
      fill(f, "code");
      setCode("");
    }
  };

  return (
    <section hidden={hidden}>
      <div className="ns-sy-head">
        <span className="techo-label">{updating ? "更新憑證" : "加入同步"}</span>
        <button
          type="button"
          className="btn-ghost ns-btn ns-btn--sm"
          disabled={working || disabled}
          title="把精靈存在這台電腦的設定填進下面四欄（密語不在裡面）"
          onClick={() => void importFromWizard()}
        >
          從精靈匯入
        </button>
      </div>
      {updating ? (
        <p className="ns-note ns-sy-wizard">
          在 Cloudflare 換了一把新的 API token（或把舊的撤銷了）就填這裡：四欄換新、密語打<b>現在這一句</b>。
          資料、身分與紀元都不會動，其他裝置不受影響——它們各自也要來這裡更新一次。
        </p>
      ) : (
        <p className="ns-note ns-sy-wizard">
          還沒有這四欄？用專案附的精靈（在專案目錄執行 <code>bash scripts/setup-r2.sh</code>）到 Cloudflare 建好，再按「從精靈匯入」。已經有另一台在同步？把它的配對碼貼在下面。
                  </p>
      )}

      {/* 貼上配對碼＝省手打的便利（契約 §4.6）：只填欄，密語照樣要打 */}
      <div className="ns-sy-form">
        <label className="ns-sy-field ns-sy-field--wide">
          <span className="ns-sy-field-label">貼上配對碼（選填）</span>
          <textarea
            className="techo-input ns-sy-code"
            rows={2}
            value={code}
            spellCheck={false}
            placeholder="另一台〔設定 → 同步 → 顯示配對碼〕複製過來"
            onChange={(e) => setCode(e.target.value)}
          />
          <span className="ns-bk-actions mt-1">
            <button
              type="button"
              className="btn-ghost ns-btn ns-btn--sm"
              disabled={!code.trim() || working || disabled}
              onClick={() => void fillFromCode()}
            >
              填入設定</button>
          </span>
        </label>
      </div>

      {/* 來源摘要（契約 §8.1）：四欄照樣攤在下面可以直接改——桌機有位子，不必再多一顆「展開」 */}
      {filledFrom && (
        <p className="ns-note ns-sy-filled">
          已從{filledFrom === "code" ? "配對碼" : "精靈"}填入（{bucket || "—"}／{endpoint || "—"}）——密語不會包含在內，請手動輸入。</p>
      )}

      {/* v1.1.6（契約 §6.3）：四欄之前一句——四欄與密語各管什麼。每欄自己的 hint 不動 */}
      <p className="ns-note ns-sy-fields-hint">{JOIN_FIELDS_HINT}</p>
      <div className="ns-sy-form">
        <label className="ns-sy-field">
          <span className="ns-sy-field-label">endpoint</span>
          <input
            id={`${id}-endpoint`}
            className="techo-input ns-sy-input"
            value={endpoint}
            autoComplete="off"
            spellCheck={false}
            placeholder="https://….r2.cloudflarestorage.com"
            onChange={(e) => typed(setEndpoint)(e.target.value)}
          />
          <span className="ns-note ns-sy-hint">
            格式為 <code>https://&lt;account_id&gt;.r2.cloudflarestorage.com</code>（Account ID 在 Cloudflare 後台 R2 › Overview 右側）
          </span>
        </label>
        <label className="ns-sy-field">
          <span className="ns-sy-field-label">bucket</span>
          <input
            id={`${id}-bucket`}
            className="techo-input ns-sy-input"
            value={bucket}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => typed(setBucket)(e.target.value)}
          />
          <span className="ns-note ns-sy-hint">精靈建好的儲存空間名稱（Cloudflare R2 的清單裡看得到）</span>
        </label>
        <label className="ns-sy-field">
          <span className="ns-sy-field-label">access key id</span>
          <input
            id={`${id}-ak`}
            className="techo-input ns-sy-input"
            type="text"
            value={ak}
            autoComplete="off"
            onChange={(e) => typed(setAk)(e.target.value)}
          />
          <span className="ns-note ns-sy-hint">在 Cloudflare R2 建 API token 時顯示</span>
        </label>
        <label className="ns-sy-field">
          <span className="ns-sy-field-label">secret access key</span>
          <input
            id={`${id}-sk`}
            className="techo-input ns-sy-input"
            type="password"
            value={sk}
            autoComplete="off"
            onChange={(e) => typed(setSk)(e.target.value)}
          />
          <span className="ns-note ns-sy-hint">只在建 token 那一頁顯示一次；不見了就重建一把</span>
        </label>
        {/* 沙盒用的桶內根前綴（契約 §2）：正式版不露出 */}
        {import.meta.env.DEV && (
          <label className="ns-sy-field">
            <span className="ns-sy-field-label">資料夾名（可略）</span>
            <input
              id={`${id}-root`}
              className="techo-input ns-sy-input"
              value={root}
              autoComplete="off"
              spellCheck={false}
              placeholder="v1"
              onChange={(e) => setRoot(e.target.value)}
            />
          </label>
        )}
      </div>

      <span className="techo-label block mb-1 mt-4">{coding ? RECOVERY_TEXT.joinLabel : "密語"}</span>
      {coding ? (
        <>
          <div className="ns-sy-form">
            <label className="ns-sy-field ns-sy-field--wide">
              <span className="ns-sy-field-label">{RECOVERY_TEXT.joinLabel}</span>
              <input
                id={`${id}-rcode`}
                className="techo-input ns-sy-input ns-recovery-input"
                value={rcode}
                autoComplete="off"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                placeholder={RECOVERY_TEXT.joinPlaceholder}
                onChange={(e) => setRcode(formatRecoveryInput(e.target.value).display)}
              />
            </label>
          </div>
          <p className="ns-note mt-2">{RECOVERY_TEXT.joinNote}</p>
          {rlen > 0 && rlen !== RECOVERY_CODE_LEN && (
            <p className="ns-note">
              {rlen < RECOVERY_CODE_LEN ? `還差 ${RECOVERY_CODE_LEN - rlen} 個字。` : `多了 ${rlen - RECOVERY_CODE_LEN} 個字。`}
            </p>
          )}
        </>
      ) : (
        <>
          <div className="ns-sy-form">
            <label className="ns-sy-field">
              <span className="ns-sy-field-label">{updating ? "現在的密語" : "密語"}</span>
              <input
                id={`${id}-p1`}
                className="techo-input ns-sy-input"
                type="password"
                value={pass1}
                autoComplete={updating ? "current-password" : "new-password"}
                onChange={(e) => setPass1(e.target.value)}
              />
            </label>
            {!updating && (
              <label className="ns-sy-field">
                <span className="ns-sy-field-label">再打一次</span>
                <input
                  id={`${id}-p2`}
                  className="techo-input ns-sy-input"
                  type="password"
                  value={pass2}
                  autoComplete="new-password"
                  onChange={(e) => setPass2(e.target.value)}
                />
              </label>
            )}
          </div>
          <p className="ns-note mt-2">
            {updating
              ? "密語不會上傳到雲端，這裡輸入只是用來解鎖同步資料。"
              : "其他裝置加入時要打同一句密語。密語不會上傳，隨時可改。"}
          </p>
          {!updating && pass1.length > 0 && pass1.length < 8 && <p className="ns-note is-fail">密語至少 8 個字。</p>}
          {!updating && pass2.length > 0 && !matched && <p className="ns-note is-fail">兩次打的密語不一樣。</p>}
        </>
      )}
      {/* v1.1.5 契約 §6.4：密語欄位下方一顆文字鈕切換；更新憑證不露出 */}
      {!updating && (
        <button type="button" className="ns-recovery-toggle" disabled={working} onClick={toggleCode}>
          {coding ? RECOVERY_TEXT.joinToggleBack : RECOVERY_TEXT.joinToggle}
        </button>
      )}
      {error && (
        <p className="ns-bk-err" role="alert">
          {error}
        </p>
      )}

      <div className="ns-bk-actions mt-3">
        <button type="button" className="btn-seal ns-btn" disabled={!ready} onClick={() => void submit()}>
          {working ? (updating ? "更新中…" : "加入中…") : updating ? "更新憑證" : coding ? RECOVERY_TEXT.joinSubmit : "加入同步"}
        </button>
        {updating && onCancel && (
          <button type="button" className="btn-ghost ns-btn ns-btn--sm" disabled={working} onClick={onCancel}>
            取消
          </button>
        )}
        {!ready && !working && (
          <span className="ns-note">
            {updating
              ? "雲端設定與現在的密語都填好才能更新。"
              : coding
                ? `雲端設定與復原碼（${RECOVERY_CODE_LEN} 個字）都填好才能加入。`
                : "雲端設定與密語（兩次相同、至少 8 字）都填好才能加入。"}
          </span>
        )}
      </div>
      {/* 用碼加入時雲端一定有資料（空的雲端沒有復原碼可用），這句三分法只對密語那條路成立 */}
      {!updating && !coding && (
        <p className="ns-note mt-2">
          若兩邊都有資料，下一步會問你要怎麼處理。</p>
      )}
    </section>
  );
}

/* ═══════════════════════════════════════════════════════════════════════
   ①″ 兩邊都有資料：頁內二選一（契約 §8.2）
   ═══════════════════════════════════════════════════════════════════════ */

function ChoiceBlock({
  report,
  working,
  error,
  onMerge,
  onAdopt,
  onCancel,
}: {
  report: JoinReport;
  working: boolean;
  error: string | null;
  onMerge: () => void;
  onAdopt: () => void;
  onCancel: () => void;
}) {
  return (
    <section className="ns-sy-epoch">
      <span className="techo-label block mb-1">兩邊都有資料</span>
      {/* v1.1.4 修正席（產品評審 S4）：這三句與手機同源（`JOIN_CHOICE_TEXT`），不再各寫一份 */}
      <p className="ns-note mb-2">{JOIN_CHOICE_TEXT.lead(report.remote_devices, report.local_alive)}</p>
      {error && (
        <p className="ns-bk-err" role="alert">
          {error}
        </p>
      )}
      <div className="ns-bk-actions">
        <button type="button" className="btn-seal ns-btn" disabled={working} onClick={onMerge}>
          {working ? "處理中…" : JOIN_CHOICE_TEXT.merge}
        </button>
        <span className="ns-note">同一張票以較晚改的為準，被蓋掉的值記進該車票的工作日誌。</span>
      </div>
      <div className="ns-bk-actions mt-2">
        <button type="button" className="btn-ghost ns-btn ns-btn-danger" disabled={working} onClick={onAdopt}>
          {JOIN_CHOICE_TEXT.adopt}
        </button>
        <span className="ns-note">{JOIN_CHOICE_TEXT.adoptNote("desktop")}</span>
      </div>
      <div className="ns-bk-actions mt-2">
        <button type="button" className="btn-ghost ns-btn ns-btn--sm" disabled={working} onClick={onCancel}>
          取消
        </button>
      </div>
    </section>
  );
}

/* ═══════════════════════════════════════════════════════════════════════
   ①ᵃ 鍵違い（rotated）：用新密語重新加入（v1.1.4 修正席／產品評審 B1；字在 `REJOIN_ROTATED`，兩殼同一份）
   ═══════════════════════════════════════════════════════════════════════ */

function RejoinRotatedSection({
  working,
  error,
  onSubmit,
}: {
  working: boolean;
  error: string | null;
  onSubmit: (passphrase: string) => Promise<void>;
}) {
  const [pass, setPass] = useState("");
  const ready = pass.trim().length > 0 && !working;
  return (
    <section className="ns-sy-epoch">
      <span className="techo-label block mb-1">{REJOIN_ROTATED.title}</span>
      <p className="ns-note mb-2">{REJOIN_ROTATED.note}</p>
      <input
        type="password"
        className="techo-input ns-sy-input mb-2"
        autoComplete="off"
        placeholder={REJOIN_ROTATED.placeholder}
        value={pass}
        onChange={(e) => setPass(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && ready) {
            const p = pass;
            setPass("");
            void onSubmit(p);
          }
        }}
      />
      {error && (
        <p className="ns-bk-err" role="alert">
          {error}
        </p>
      )}
      <div className="ns-bk-actions">
        <button
          type="button"
          className="btn-seal ns-btn"
          disabled={!ready}
          onClick={() => {
            const p = pass;
            setPass("");
            void onSubmit(p);
          }}
        >
          {working ? "處理中…" : REJOIN_ROTATED.submit}
        </button>
        <span className="ns-note">{REJOIN_ROTATED.credsHint}</span>
      </div>
    </section>
  );
}

/* ═══════════════════════════════════════════════════════════════════════
   ③ 已加入：總開關／立即同步／配對碼／密語／重設
   ═══════════════════════════════════════════════════════════════════════ */

function EnabledSection({
  status,
  working,
  pairingCode,
  formError,
  credsRejected,
  onSetEnabled,
  onSyncNow,
  onShowCode,
  onHideCode,
  onChangePassphrase,
  onUpdateCredentials,
  onReset,
}: {
  status: SyncStatus | null;
  working: boolean;
  pairingCode: string | null;
  formError: string | null;
  /** 停車中且原因是「雲端拒絕了這組金鑰」＝多半換過 token ⇒「更新憑證…」升為主鈕 */
  credsRejected: boolean;
  onSetEnabled: (v: boolean) => void;
  onSyncNow: () => void;
  onShowCode: () => void;
  onHideCode: () => void;
  onChangePassphrase: (current: string, next: string, rotate?: boolean) => Promise<boolean>;
  onUpdateCredentials: () => void;
  onReset: () => void;
}) {
  const enabled = !!status?.enabled;
  const phase = status?.phase ?? "off";
  const blocked = phase === "epoch_changed" || phase === "locked" || phase === "rotating";
  const rotatedLocked = phase === "locked" && status?.locked_reason === "rotated";
  /** v1.1.5：`formError` 是 store 共用的一格——記住最後按的是哪一段，錯誤只紅在那一段 */
  const [errOwner, setErrOwner] = useState<"passphrase" | "recovery">("passphrase");
  return (
    <>
      <section>
        <span className="techo-label block mb-2.5">同步總開關</span>
        <div role="radiogroup" aria-label="同步總開關" className="flex flex-wrap items-center gap-2">
          {[true, false].map((v) => (
            <button
              key={String(v)}
              type="button"
              role="radio"
              aria-checked={enabled === v}
              disabled={working}
              onClick={() => onSetEnabled(v)}
              className={`ns-choice${enabled === v ? " is-on" : ""}`}
            >
              {v ? "開" : "關"}
            </button>
          ))}
        </div>
        <p className="ns-note mt-2">
          關閉時暫停上傳與下載，本機可照常使用；期間的修改會在重開後一併同步。</p>
      </section>

      <section className="ns-bk-actions">
        <button
          type="button"
          className="btn-seal ns-btn"
          disabled={working || !enabled || blocked}
          title={phase === "epoch_changed" ? "先處理上面的改正待ち" : phase === "locked" ? "先重新加入同步" : undefined}
          onClick={onSyncNow}
        >
          {working ? "同步中…" : "立即同步"}
        </button>
        <button type="button" className="btn-ghost ns-btn" onClick={() => (pairingCode ? onHideCode() : onShowCode())}>
          {pairingCode ? "收起配對碼" : "顯示配對碼"}
        </button>
        {/* 產品評審 B1：換 token／撤銷 token 之後唯一到得了的路。原因是金鑰被拒時升為主鈕。
            v1.1.4 修正席：**鍵違い（rotated）時收起來**——它的表單寫「密語打現在這一句、資料身分紀元
            都不會動」，在那一態打舊密語會「密語不對」、打新密語卻跳出「兩邊都有資料」問合併，自相矛盾。
            那一態該走的是狀態列下面那一塊「用新密語重新加入」。 */}
        {!rotatedLocked && (
          <button
            type="button"
            className={`${credsRejected ? "btn-seal" : "btn-ghost"} ns-btn`}
            disabled={working}
            title="換過 Cloudflare API token 時由此更新；不影響現有資料，不必重新加入"
            onClick={onUpdateCredentials}
          >
            更新憑證…
          </button>
        )}
      </section>

      {pairingCode && <PairingCodeBlock code={pairingCode} />}

      <PassphraseSection
        keySealed={status?.key_sealed ?? null}
        working={working}
        /** 換鑰匙中＝七步還沒走完（boot／每 60 秒續跑）：這時再送一次改密語只會被 Rust 擋，先在這裡就鎖住 */
        rotating={phase === "rotating"}
        needsPassphrase={!!status?.needs_passphrase}
        error={errOwner === "passphrase" ? formError : null}
        onSubmit={(cur, next, rotate) => {
          setErrOwner("passphrase");
          return onChangePassphrase(cur, next, rotate);
        }}
      />

      {/* v1.1.5 契約 §6.2：復原碼（密語之後；碼本身由 App 層的 RecoveryCodeDialog 顯示一次） */}
      <RecoverySection
        recoverySet={!!status?.recovery_set}
        working={working}
        lockedReason={phase === "rotating" ? "rotating" : rotatedLocked ? "rotated" : null}
        error={errOwner === "recovery" ? formError : null}
        onTouch={() => setErrOwner("recovery")}
      />

      {/* ③ 重新加入（提案規則③）＝把這台拿掉再放回去。按下去只做「拿掉」那一半，
          表單當場長回來、主人填完就是「放回去」——所以鈕上的字寫整件事，不寫半件。 */}
      <section className="ns-bk-danger">
        <span className="techo-label block mb-1">重新加入</span>
        <p className="ns-note mb-2">
          只清除這台裝置的同步設定，本機與雲端資料都會保留。清除後可重新「加入同步」。</p>
        <div className="ns-bk-actions">
          <button type="button" className="btn-ghost ns-btn ns-btn-danger" disabled={working} onClick={onReset}>
            重新加入同步
          </button>
        </div>
      </section>
    </>
  );
}

/**
 * 密語（契約 §8.6；v1.1.4 契約 §7.3 加「同時換掉資料鑰匙」）。
 * 不勾＝現行「只重包雲端上那顆鑰匙」（毫秒級、其他裝置不受影響）；
 * 勾了＝換一把資料鑰匙、開新紀元、重加密雲端快照、刪掉舊紀元＝**舊密語真的失效**（D-3）。
 */
function PassphraseSection({
  keySealed,
  working,
  rotating,
  needsPassphrase,
  error,
  onSubmit,
}: {
  keySealed: boolean | null;
  working: boolean;
  /** phase='rotating'：上一次換鑰匙還沒走完，整段鎖住（Rust 也會擋，這裡先擋是為了不讓主人白打一次密語） */
  rotating: boolean;
  /**
   * v1.1.5 契約 §6.5：用復原碼加入、還沒設新密語——這台根本沒有「現在的密語」，
   * 那一格鎖住留白；換鑰匙那格也鎖（換鑰匙要證明你有現密語，得先設一個）。設好（Rust 清旗標）就回到平常的樣子。
   */
  needsPassphrase: boolean;
  error: string | null;
  onSubmit: (current: string, next: string, rotate?: boolean) => Promise<boolean>;
}) {
  const id = useId();
  const [current, setCurrent] = useState("");
  const [next1, setNext1] = useState("");
  const [next2, setNext2] = useState("");
  // v1.1.4 D-3（Bitwarden 式）：預設不勾＝現行只重包 KEY；勾了＝換資料鑰匙開新紀元（真撤銷），現密語變必填
  const [rotate, setRotate] = useState(false);
  /** 「現在的密語」那一格碰過了沒（產品評審 Nice：紅字等 blur 再出現） */
  const [curTouched, setCurTouched] = useState(false);
  const matched = next1.length >= 8 && next1 === next2;
  // 產品評審 B4：**現密語可留白**。資料鑰匙本來就在這台的鑰匙圈裡，重包雲端那顆 KEY 用不到舊密語；
  // 舊碼那道檢查擋不住任何能解鎖這台桌機的人（他早就能匯出整顆 DB），卻讓「忘了密語」在 App 內零出口。
  // 勾了換鑰匙就不一樣了：那是把舊密語作廢，得先證明你手上有它（自決 4；忘了就走「重新加入同步」）。
  const ready = matched && !working && !rotating && (!rotate || current.trim().length > 0) && !(needsPassphrase && rotate);

  // 旗標亮起時把可能殘留的輸入與勾選收掉（例：主人剛好勾著換鑰匙時用碼重新加入）
  useEffect(() => {
    if (!needsPassphrase) return;
    setCurrent("");
    setRotate(false);
  }, [needsPassphrase]);

  const submit = async () => {
    setCurTouched(true);
    if (!ready) return;
    const ok = await onSubmit(needsPassphrase ? "" : current, next1, rotate);
    if (ok) {
      setCurrent("");
      setNext1("");
      setNext2("");
      setRotate(false);
      setCurTouched(false);
    }
  };

  return (
    <section className="ns-sy-pair">
      <span className="techo-label block mb-1">密語</span>
      <p className="ns-note mb-2">
        只改密語時，已加入的裝置不受影響，之後新加入的裝置請用新密語。
      </p>
      {needsPassphrase && <p className="ns-note ns-recovery-need mb-2">{NEEDS_PASSPHRASE_TEXT.passphrase}</p>}
      {keySealed === false && (
        <p className="ns-note mb-2">升級後首次設定：請輸入密語以同步加密設定（可與現在的密語相同）。</p>
      )}
      {/* 產品評審 N1：這一段已經是字牆了，這句只補「留白也行」那一件事，不重複上面講過的後果。
          v1.1.4：勾了換鑰匙就不能留白（那是作廢舊密語，得先證明你有它），所以這句只在沒勾時說。 */}
      {!rotate && !needsPassphrase && (
        <p className="ns-note mb-2">
          如果忘了目前的密語，<b>這一欄可以留白</b>，直接設定新密語。
        </p>
      )}
      {rotating && <p className="ns-note is-fail mb-2">{PASSPHRASE_ROTATE.inProgress}</p>}
      <div className="ns-sy-form">
        <label className="ns-sy-field">
          <span className="ns-sy-field-label">
            {needsPassphrase ? "現在的密語（留白）" : rotate ? "現在的密語（必填）" : "現在的密語（可留白）"}
          </span>
          <input
            id={`${id}-cur`}
            className="techo-input ns-sy-input"
            type="password"
            value={needsPassphrase ? "" : current}
            disabled={needsPassphrase}
            placeholder={needsPassphrase ? NEEDS_PASSPHRASE_TEXT.currentLocked : undefined}
            autoComplete="current-password"
            onChange={(e) => setCurrent(e.target.value)}
            onBlur={() => setCurTouched(true)}
          />
        </label>
        <label className="ns-sy-field">
          <span className="ns-sy-field-label">新密語</span>
          <input id={`${id}-n1`} className="techo-input ns-sy-input" type="password" value={next1} autoComplete="new-password" onChange={(e) => setNext1(e.target.value)} />
        </label>
        <label className="ns-sy-field">
          <span className="ns-sy-field-label">再打一次</span>
          <input id={`${id}-n2`} className="techo-input ns-sy-input" type="password" value={next2} autoComplete="new-password" onChange={(e) => setNext2(e.target.value)} />
        </label>
      </div>
      {next1.length > 0 && next1.length < 8 && <p className="ns-note is-fail">新密語至少 8 個字。</p>}
      {next2.length > 0 && next1 !== next2 && <p className="ns-note is-fail">兩次打的新密語不一樣。</p>}
      {/* v1.1.4 契約 §7.3：勾選＋警告文（字在 PASSPHRASE_ROTATE，兩殼同一份）。
          警告只在勾了才長出來（D-3 預設不勾）——沒要換鑰匙的人不該先讀一段「其他裝置會停在鍵違い」。 */}
      <label className="ns-note ns-sy-rotate" htmlFor={`${id}-rot`}>
        <input
          id={`${id}-rot`}
          type="checkbox"
          checked={rotate}
          disabled={working || rotating || needsPassphrase}
          onChange={(e) => setRotate(e.target.checked)}
        />
        <span>{PASSPHRASE_ROTATE.label}</span>
      </label>
      {rotate && (
        <p className="ns-note is-fail ns-sy-rotate-warn" role="status">
          {PASSPHRASE_ROTATE.warning}
        </p>
      )}
      {/* 產品評審（Nice）：勾完還沒動手就先亮紅字，會與上面那段警告疊成兩段紅。
          欄位標籤已經寫「必填」了，這句等主人真的碰過那一格（blur）再說。 */}
      {rotate && curTouched && current.trim().length === 0 && (
        <p className="ns-note is-fail">{PASSPHRASE_ROTATE.needCurrent}</p>
      )}
      {error && (
        <p className="ns-bk-err" role="alert">
          {error}
        </p>
      )}
      <div className="ns-bk-actions mt-2">
        <button type="button" className="btn-ghost ns-btn ns-btn--sm" disabled={!ready} onClick={() => void submit()}>
          {working ? "處理中…" : rotate ? "改密語並重新加密" : keySealed === false ? "封存密語" : "改密語"}
        </button>
      </div>
    </section>
  );
}

/**
 * 復原碼（v1.1.5 契約 §6.2；字在 `RECOVERY_TEXT`，兩殼同一份）。
 * 形狀＝`.ns-sy-pair` 那種「一道撕線隔開的一塊」：小標＋狀態 chip、說明、一排鈕。
 * 未設＝「產生復原碼」；已設＝「重新產生（舊碼作廢）」（先確認，因為舊碼會立刻作廢）＋「作廢復原碼」（store 自己問確認）。
 * 鎖住的兩種（Rust 也擋，這裡先擋免得主人按了才看到錯）：
 *   rotated＝另一台換過鑰匙，這台手上的資料鑰匙已作廢，包進去的碼打不開新的那份；
 *   rotating＝換鑰匙七步還沒走完，這時產碼會包到舊鑰匙。
 * 碼本身不經過本元件：store 拿到就交給 App 層的 `RecoveryCodeDialog`。
 */
function RecoverySection({
  recoverySet,
  working,
  lockedReason,
  error,
  onTouch,
}: {
  recoverySet: boolean;
  working: boolean;
  lockedReason: "rotated" | "rotating" | null;
  error: string | null;
  /** 按了這一段的任何鈕：把共用的 formError 認領到這一段 */
  onTouch: () => void;
}) {
  const generate = useSyncStore((s) => s.generateRecoveryCode);
  const clear = useSyncStore((s) => s.clearRecoveryCode);
  const askConfirm = useUiStore((s) => s.askConfirm);
  const locked = lockedReason !== null;

  return (
    <section className="ns-sy-pair ns-recovery">
      <div className="ns-sy-head">
        <span className="techo-label">{RECOVERY_TEXT.title}</span>
        <span className={`status ns-recovery-state${recoverySet ? " is-set" : ""}`}>
          {recoverySet ? RECOVERY_TEXT.set : RECOVERY_TEXT.unset}
        </span>
      </div>
      <p className="ns-note mb-2">{RECOVERY_TEXT.intro}</p>
      {lockedReason === "rotated" && (
        <p className="ns-note mb-2">另一台已經換過密語——請先用新密語重新加入，才能產生復原碼。</p>
      )}
      {lockedReason === "rotating" && <p className="ns-note mb-2">正在更換密語與加密設定，請稍後再試。</p>}
      {error && (
        <p className="ns-bk-err" role="alert">
          {error}
        </p>
      )}
      <div className="ns-bk-actions">
        {recoverySet ? (
          <>
            <button
              type="button"
              className="btn-ghost ns-btn"
              disabled={working || locked}
              onClick={() => {
                onTouch();
                askConfirm({
                  title: RECOVERY_TEXT.regenerateConfirmTitle,
                  body: RECOVERY_TEXT.regenerateConfirmBody,
                  confirmLabel: RECOVERY_TEXT.regenerateConfirmLabel,
                  danger: true,
                  onConfirm: () => void generate(),
                });
              }}
            >
              {RECOVERY_TEXT.regenerate}
            </button>
            <button
              type="button"
              className="btn-ghost ns-btn ns-btn--sm ns-btn-danger"
              disabled={working || locked}
              onClick={() => {
                onTouch();
                clear();
              }}
            >
              {RECOVERY_TEXT.clear}
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn-ghost ns-btn"
            disabled={working || locked}
            onClick={() => {
              onTouch();
              void generate();
            }}
          >
            {working ? "處理中…" : RECOVERY_TEXT.generate}
          </button>
        )}
      </div>
    </section>
  );
}

/**
 * 配對碼：QR ＋可複製文字（契約 §8.7）。任何已加入裝置都能出示；只含憑證與根前綴，不含密語、鹽與身分。
 * `qrcode` 用動態 import：沒按「顯示配對碼」的人不必下載那段 chunk。畫不出來就只留文字（掃不到本來就有退路）。
 */
function PairingCodeBlock({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const [qr, setQr] = useState<string | null>(null);
  const showToast = useUiStore((s) => s.showToast);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const svg = await (await import("qrcode")).toString(code, { type: "svg", margin: 1 });
        if (alive) setQr(svg);
      } catch {
        if (alive) setQr(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [code]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      showToast({ message: "複製不了——請手動選取下面那段文字" });
    }
  };

  return (
    <section className="ns-sy-pair">
      <span className="techo-label block mb-1">配對碼</span>
      <p className="ns-note mb-2">
        在另一台裝置按「貼上配對碼」或掃描 QR Code 即可填入設定（密語需另外輸入）。配對碼含雲端權限，傳送後請刪除；若不慎外流，請至 Cloudflare 撤銷並重建 API token，再到各裝置的「同步」按「更新憑證…」。</p>
      <div className="ns-sy-pair-body">
        {qr && <div className="ns-sy-qr" aria-label="配對碼 QR" dangerouslySetInnerHTML={{ __html: qr }} />}
        <div className="ns-sy-pair-text">
          <textarea className="techo-input ns-sy-code" readOnly rows={4} value={code} aria-label="配對碼" />
          <div className="ns-bk-actions mt-2">
            <button type="button" className="btn-ghost ns-btn ns-btn--sm" onClick={() => void copy()}>
              {copied ? "已複製" : "複製"}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
