-- ─────────────────────────────────────────────────────────────
-- 私鐵手帳 · 第九本第四梯（v1.43 · 4A）：售票口長線金融合約匣（定存／保單／分期貸款）
-- 鐵則：只 DDL、不種資料；不加 CHECK；不設外鍵；遵循 tk_* 慣例不設同步用 account_id；保持 LF 行尾。
-- ─────────────────────────────────────────────────────────────

CREATE TABLE tk_contracts (
    id                        TEXT PRIMARY KEY,
    kind                      TEXT NOT NULL,
    name                      TEXT NOT NULL,
    status                    TEXT NOT NULL DEFAULT 'active',
    currency                  TEXT NOT NULL DEFAULT 'TWD',
    contract_account_id       TEXT,
    linked_account_id         TEXT,
    category_id               TEXT,
    route_id                  TEXT,
    principal_minor           INTEGER NOT NULL DEFAULT 0,
    remaining_principal_minor INTEGER NOT NULL DEFAULT 0,
    payment_minor             INTEGER NOT NULL DEFAULT 0,
    rate_text                 TEXT NOT NULL DEFAULT '',
    cycle_months              INTEGER NOT NULL DEFAULT 12,
    amortization_kind         TEXT NOT NULL DEFAULT 'equal_payment',
    renewal_mode              TEXT NOT NULL DEFAULT 'return',
    start_on                  TEXT NOT NULL,
    maturity_on               TEXT,
    next_on                   TEXT,
    payment_day               INTEGER,
    total_periods             INTEGER,
    paid_periods              INTEGER NOT NULL DEFAULT 0,
    last_settled_on           TEXT,
    note                      TEXT NOT NULL DEFAULT '',
    position                  INTEGER NOT NULL DEFAULT 0,

    device_id                 TEXT,
    created_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    synced_at                 TEXT,
    deleted_at                TEXT
);

CREATE INDEX idx_tk_contracts_status_pos ON tk_contracts(status, position) WHERE deleted_at IS NULL;
CREATE INDEX idx_tk_contracts_next ON tk_contracts(next_on) WHERE deleted_at IS NULL AND status = 'active';
