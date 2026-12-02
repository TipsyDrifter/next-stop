/**
 * cloudSyncClient — 官方「單一游標秒拉 ＋ WebSocket 毫秒即時推播」零知識轉運站客戶端（β-2/β-3）。
 *
 * 職責：
 *   1. `CloudSyncClient`：透過標準 `fetch` 呼叫 Cloudflare Workers / 本機模擬轉運站 REST API，
 *      自動附帶 Bearer Token 並在 401 時以 Refresh Token 靜默續期。
 *   2. `CloudRealtimeChannel`：前景極省電 WebSocket 通道——切背景自動休眠、回前景秒連、
 *      指數退避重連、25 秒心跳保活；收到 `delta` 推播事件立刻通知上層秒拉增量。
 */

import type { CloudAuthProvider, CloudDeviceSummary, CloudQuota, CloudUserProfile } from "../domain/cloudAccount";

export interface CloudHealthInfo {
  ok: boolean;
  service: string;
  version: string;
  free_quota_bytes: number;
  providers: { email: boolean; google: boolean; apple: boolean };
}

export interface CloudVaultPayload {
  epoch: string;
  kdf_salt_b64: string;
  wrapped_data_key_b64: string;
  recovery_wrapped_key_b64?: string | null;
}

export interface CloudAuthResult {
  user: CloudUserProfile;
  access_token: string;
  refresh_token: string;
  expires_in: number;
  session_id: string;
  is_new_user?: boolean;
  needs_vault_setup?: boolean;
  vault: (CloudVaultPayload & { key_version: number; updated_at: number }) | null;
  quota: CloudQuota;
}

export interface CloudDeltaEvent {
  type: "delta";
  epoch: string;
  latest_seq: number;
  from_device_id: string;
  pushed_count: number;
  ts: number;
}

export interface CloudPullItem {
  server_seq: number;
  epoch: string;
  device_id: string;
  client_key: string;
  hlc_from: string;
  hlc_to: string;
  schema_version: number;
  size_bytes: number;
  ciphertext_b64: string;
  created_at: number;
}

export interface CloudPullResponse {
  items: CloudPullItem[];
  latest_seq: number;
  has_more: boolean;
  quota: CloudQuota;
}

export interface CloudPushResponse {
  inserted: Array<{ client_key: string; server_seq: number; duplicate: boolean }>;
  latest_seq: number;
  pushed_count: number;
  quota: CloudQuota;
}

export interface CloudAccountOverview {
  user: { id: string; email: string | null; display_name: string | null };
  quota: CloudQuota;
  vault_ready: boolean;
  current_session_id: string;
  devices: CloudDeviceSummary[];
}

export interface CloudBlobSummary {
  blob_key: string;
  kind: "attachment" | "snapshot";
  size_bytes: number;
  sha256: string | null;
  created_at: number;
}

export type RealtimeChannelState = "disconnected" | "connecting" | "connected";

export class CloudApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly quota?: CloudQuota;

  constructor(code: string, message: string, status: number, quota?: CloudQuota) {
    super(message);
    this.code = code;
    this.status = status;
    this.quota = quota;
  }
}

export class CloudSyncClient {
  private readonly baseUrl: string;
  private accessToken: string | null;
  private refreshToken: string | null;
  private onTokensUpdated?: (accessToken: string) => void;

  constructor(opts: {
    baseUrl: string;
    accessToken?: string | null;
    refreshToken?: string | null;
    onTokensUpdated?: (accessToken: string) => void;
  }) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.accessToken = opts.accessToken ?? null;
    this.refreshToken = opts.refreshToken ?? null;
    this.onTokensUpdated = opts.onTokensUpdated;
  }

  setTokens(accessToken: string | null, refreshToken?: string | null): void {
    this.accessToken = accessToken;
    if (refreshToken !== undefined) this.refreshToken = refreshToken;
  }

  getAccessToken(): string | null {
    return this.accessToken;
  }

  getWsEndpoint(): string {
    const wsBase = this.baseUrl.replace(/^http:/i, "ws:").replace(/^https:/i, "wss:");
    return `${wsBase}/v1/sync/ws`;
  }

  private async requestJson<T>(
    path: string,
    init: RequestInit = {},
    requireAuth = false,
    retried = false,
  ): Promise<T> {
    const headers = new Headers(init.headers);
    if (!headers.has("Content-Type") && init.body && typeof init.body === "string") {
      headers.set("Content-Type", "application/json");
    }
    if (requireAuth && this.accessToken) {
      headers.set("Authorization", `Bearer ${this.accessToken}`);
    }
    const res = await fetch(`${this.baseUrl}${path}`, { ...init, headers });
    if (res.status === 401 && requireAuth && !retried && this.refreshToken) {
      const refreshed = await this.refreshAccessToken();
      if (refreshed) return this.requestJson<T>(path, init, requireAuth, true);
    }
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      throw new CloudApiError(
        String(data.error || "request_failed"),
        String(data.message || "雲端同步服務暫時無法回應，請稍後再試。"),
        res.status,
        data.quota as CloudQuota | undefined,
      );
    }
    return data as T;
  }

  private async requestBinary(
    path: string,
    init: RequestInit = {},
    requireAuth = true,
    retried = false,
  ): Promise<Uint8Array> {
    const headers = new Headers(init.headers);
    if (requireAuth && this.accessToken) {
      headers.set("Authorization", `Bearer ${this.accessToken}`);
    }
    const res = await fetch(`${this.baseUrl}${path}`, { ...init, headers });
    if (res.status === 401 && requireAuth && !retried && this.refreshToken) {
      const refreshed = await this.refreshAccessToken();
      if (refreshed) return this.requestBinary(path, init, requireAuth, true);
    }
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      throw new CloudApiError(
        String(data.error || "request_failed"),
        String(data.message || "雲端同步服務暫時無法回應，請稍後再試。"),
        res.status,
        data.quota as CloudQuota | undefined,
      );
    }
    return new Uint8Array(await res.arrayBuffer());
  }

  async refreshAccessToken(): Promise<boolean> {
    if (!this.refreshToken) return false;
    try {
      const res = await fetch(`${this.baseUrl}/v1/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: this.refreshToken }),
      });
      if (!res.ok) return false;
      const data = (await res.json()) as { access_token?: string };
      if (!data.access_token) return false;
      this.accessToken = data.access_token;
      this.onTokensUpdated?.(data.access_token);
      return true;
    } catch {
      return false;
    }
  }

  health(): Promise<CloudHealthInfo> {
    return this.requestJson("/v1/health");
  }

  fetchEmailSalt(email: string): Promise<{ client_kdf_salt: string }> {
    return this.requestJson("/v1/auth/email/salt", {
      method: "POST",
      body: JSON.stringify({ email }),
    });
  }

  sendEmailCode(
    email: string,
    purpose: "register" | "reset_password",
  ): Promise<{ ok: boolean; expires_in_seconds: number; dev_code?: string }> {
    return this.requestJson("/v1/auth/email/code", {
      method: "POST",
      body: JSON.stringify({ email, purpose }),
    });
  }

  registerWithEmail(payload: {
    email: string;
    code: string;
    auth_verifier: string;
    client_kdf_salt: string;
    display_name?: string;
    device_id: string;
    device_name: string;
    platform: CloudDeviceSummary["platform"];
    vault: CloudVaultPayload;
  }): Promise<CloudAuthResult> {
    return this.requestJson("/v1/auth/email/register", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  loginWithEmail(payload: {
    email: string;
    auth_verifier: string;
    device_id: string;
    device_name: string;
    platform: CloudDeviceSummary["platform"];
  }): Promise<CloudAuthResult> {
    return this.requestJson("/v1/auth/email/login", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  resetPasswordWithEmail(payload: {
    email: string;
    code: string;
    new_auth_verifier: string;
    new_client_kdf_salt: string;
    vault?: CloudVaultPayload;
  }): Promise<{ ok: boolean }> {
    return this.requestJson("/v1/auth/email/reset", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  loginWithOAuth(payload: {
    provider: Exclude<CloudAuthProvider, "email">;
    provider_sub?: string;
    id_token?: string;
    email?: string | null;
    display_name?: string | null;
    device_id: string;
    device_name: string;
    platform: CloudDeviceSummary["platform"];
  }): Promise<CloudAuthResult> {
    return this.requestJson("/v1/auth/oauth", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  changePassword(payload: {
    current_auth_verifier: string;
    new_auth_verifier: string;
    new_client_kdf_salt: string;
    vault?: CloudVaultPayload;
  }): Promise<{ ok: boolean }> {
    return this.requestJson(
      "/v1/auth/password/change",
      { method: "POST", body: JSON.stringify(payload) },
      true,
    );
  }

  getVault(): Promise<{ vault: (CloudVaultPayload & { key_version: number; updated_at: number }) | null }> {
    return this.requestJson("/v1/vault", { method: "GET" }, true);
  }

  putVault(vault: CloudVaultPayload): Promise<{ ok: boolean; vault: CloudVaultPayload & { key_version: number } }> {
    return this.requestJson("/v1/vault", { method: "PUT", body: JSON.stringify(vault) }, true);
  }

  getAccount(): Promise<CloudAccountOverview> {
    return this.requestJson("/v1/account", { method: "GET" }, true);
  }

  revokeDeviceSession(sessionId: string): Promise<{ ok: boolean; revoked: boolean }> {
    return this.requestJson(`/v1/auth/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" }, true);
  }

  deleteAccountPermanently(): Promise<{
    ok: boolean;
    message: string;
    deleted_oplogs: number;
    deleted_blobs: number;
    deleted_sessions: number;
  }> {
    return this.requestJson("/v1/account", { method: "DELETE" }, true);
  }

  getQuota(): Promise<{ quota: CloudQuota }> {
    return this.requestJson("/v1/quota", { method: "GET" }, true);
  }

  pushOplogs(
    epoch: string,
    items: Array<{
      client_key: string;
      hlc_from: string;
      hlc_to: string;
      schema_version: number;
      ciphertext_b64: string;
    }>,
  ): Promise<CloudPushResponse> {
    return this.requestJson(
      "/v1/sync/push",
      { method: "POST", body: JSON.stringify({ epoch, items }) },
      true,
    );
  }

  pullDelta(epoch: string, afterSeq: number, limit = 200): Promise<CloudPullResponse> {
    const q = new URLSearchParams({
      epoch,
      after_seq: String(Math.max(0, afterSeq)),
      limit: String(limit),
    });
    return this.requestJson(`/v1/sync/pull?${q.toString()}`, { method: "GET" }, true);
  }

  listSnapshots(): Promise<{ blobs: CloudBlobSummary[]; quota: CloudQuota }> {
    return this.requestJson("/v1/blobs?kind=snapshot", { method: "GET" }, true);
  }

  putSnapshotBlob(
    blobKey: string,
    bytes: Uint8Array,
  ): Promise<{ meta: CloudBlobSummary; quota: CloudQuota }> {
    return this.requestJson(
      `/v1/blobs/snapshot/${encodeURIComponent(blobKey)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream" },
        body: bytes as BodyInit,
      },
      true,
    );
  }

  getSnapshotBlob(blobKey: string): Promise<Uint8Array> {
    return this.requestBinary(`/v1/blobs/snapshot/${encodeURIComponent(blobKey)}`, { method: "GET" }, true);
  }

  deleteSnapshotBlob(
    blobKey: string,
  ): Promise<{ ok: boolean; deleted: boolean; quota: CloudQuota }> {
    return this.requestJson(`/v1/blobs/snapshot/${encodeURIComponent(blobKey)}`, { method: "DELETE" }, true);
  }
}

/**
 * 前景極省電 WebSocket 即時推播通道：
 *   - 僅在前景啟動；切入背景自動斷開省電，回到前景瞬間重連；
 *   - 收到另一台裝置推送的 `delta` 事件後於 0.2s 內自動觸發 `onDelta` 增量拉齊。
 */
export class CloudRealtimeChannel {
  private ws: WebSocket | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private backoffMs = 1_000;
  private stopped = true;
  private readonly getWsUrl: () => string | null;
  private readonly onDelta: (event: CloudDeltaEvent) => void;
  private readonly onStateChange?: (state: RealtimeChannelState) => void;

  constructor(opts: {
    getWsUrl: () => string | null;
    onDelta: (event: CloudDeltaEvent) => void;
    onStateChange?: (state: RealtimeChannelState) => void;
  }) {
    this.getWsUrl = opts.getWsUrl;
    this.onDelta = opts.onDelta;
    this.onStateChange = opts.onStateChange;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.backoffMs = 1_000;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    if (this.ws) {
      try {
        this.ws.close(1000, "client_sleep");
      } catch {
        /* ignore */
      }
      this.ws = null;
    }
    this.onStateChange?.("disconnected");
  }

  private clearTimers(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private connect(): void {
    if (this.stopped || typeof WebSocket === "undefined") return;
    const url = this.getWsUrl();
    if (!url) {
      this.onStateChange?.("disconnected");
      return;
    }
    this.clearTimers();
    this.onStateChange?.("connecting");

    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.addEventListener("open", () => {
        if (this.ws !== ws || this.stopped) return;
        this.backoffMs = 1_000;
        this.onStateChange?.("connected");
        this.pingTimer = setInterval(() => {
          if (this.ws === ws && ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({ type: "ping" }));
            } catch {
              /* ignore */
            }
          }
        }, 25_000);
      });

      ws.addEventListener("message", (ev) => {
        if (typeof ev.data !== "string") return;
        try {
          const parsed = JSON.parse(ev.data) as { type?: string };
          if (parsed.type === "delta") {
            this.onDelta(parsed as CloudDeltaEvent);
          }
        } catch {
          /* ignore pong or non-json */
        }
      });

      const scheduleReconnect = () => {
        if (this.ws === ws) this.ws = null;
        this.clearTimers();
        this.onStateChange?.("disconnected");
        if (this.stopped) return;
        const delay = this.backoffMs;
        this.backoffMs = Math.min(30_000, this.backoffMs * 2);
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          this.connect();
        }, delay);
      };

      ws.addEventListener("close", scheduleReconnect);
      ws.addEventListener("error", () => {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
      });
    } catch {
      this.onStateChange?.("disconnected");
    }
  }
}
