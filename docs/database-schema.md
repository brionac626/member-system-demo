# 資料庫 Schema 設計 (`database-schema.md`)

本系統使用 **PostgreSQL 19**（Neon 最新支援主版本，純標準 SQL 語法向下相容 PostgreSQL 18 / **GCP Cloud SQL**）。所有主鍵採用應用層產生的 **UUIDv7**（具備時間排序性，對 B-Tree 索引插入友善），時間欄位一律使用 `TIMESTAMPTZ`（UTC）。

---

## 1. ER Diagram

```mermaid
erDiagram
    users ||--o{ user_identities : "has"
    users ||--o{ refresh_tokens : "holds"
    users ||--o{ audit_logs : "acted_by"
    users ||--o{ audit_logs : "targets"

    users {
        uuid id PK
        text email UK
        boolean email_verified
        text display_name
        text avatar_url
        text role
        text status
        timestamptz created_at
        timestamptz updated_at
        timestamptz deleted_at
    }

    user_identities {
        uuid id PK
        uuid user_id FK
        text provider
        text provider_subject
        text provider_email
        timestamptz created_at
    }

    auth_challenges {
        uuid id PK
        text email
        text code_hash
        int attempts
        int max_attempts
        timestamptz expires_at
        timestamptz consumed_at
        inet request_ip
        timestamptz created_at
    }

    oauth_states {
        text state PK
        text pkce_verifier
        text redirect_uri
        text exchange_code_hash
        uuid exchanged_user_id
        timestamptz expires_at
        timestamptz consumed_at
        timestamptz created_at
    }

    refresh_tokens {
        uuid id PK
        uuid user_id FK
        uuid family_id
        text token_hash UK
        text user_agent
        inet ip_address
        timestamptz expires_at
        timestamptz revoked_at
        timestamptz created_at
    }

    audit_logs {
        uuid id PK
        text actor_type
        uuid actor_id FK
        text actor_role
        text action
        text resource_type
        uuid target_user_id FK
        text source_service
        text request_id
        inet ip_address
        text user_agent
        jsonb changes
        timestamptz created_at
    }
```

---

## 2. PostgreSQL DDL 規格（Migration 參考）

### 2.1 `users`（會員主表 — 最小欄位集合）

```sql
CREATE TABLE users (
    id             UUID PRIMARY KEY,
    email          TEXT NOT NULL,
    email_verified BOOLEAN NOT NULL DEFAULT FALSE,
    display_name   TEXT NOT NULL DEFAULT '',
    avatar_url     TEXT NOT NULL DEFAULT '',
    role           TEXT NOT NULL DEFAULT 'user'
                   CHECK (role IN ('user', 'admin')),
    status         TEXT NOT NULL DEFAULT 'active'
                   CHECK (status IN ('active', 'suspended', 'deleted')),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at     TIMESTAMPTZ
);

-- Email 統一小寫正規化唯一索引（軟刪除時會改寫為 deleted_<id>@deleted.invalid 釋放原信箱）
CREATE UNIQUE INDEX idx_users_email_lower ON users (LOWER(email));
CREATE INDEX idx_users_role_status ON users (role, status);
CREATE INDEX idx_users_created_at ON users (created_at DESC);
```

### 2.2 `user_identities`（第三方 OAuth 身份關聯表）

將會員主體與外部登入提供者拆分（1 對多），方便未來擴充 GitHub / LINE 等其他 OAuth Provider 而無需改動 `users`。

```sql
CREATE TABLE user_identities (
    id               UUID PRIMARY KEY,
    user_id          UUID NOT NULL REFERENCES users(id),
    provider         TEXT NOT NULL CHECK (provider IN ('google')),
    provider_subject TEXT NOT NULL,
    provider_email   TEXT NOT NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (provider, provider_subject)
);

CREATE INDEX idx_user_identities_user_id ON user_identities (user_id);
```

### 2.3 `auth_challenges`（Email OTP 短期驗證挑戰）

```sql
CREATE TABLE auth_challenges (
    id           UUID PRIMARY KEY,
    email        TEXT NOT NULL,
    code_hash    TEXT NOT NULL,
    attempts     INT NOT NULL DEFAULT 0,
    max_attempts INT NOT NULL DEFAULT 5,
    expires_at   TIMESTAMPTZ NOT NULL,
    consumed_at  TIMESTAMPTZ,
    request_ip   INET,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_auth_challenges_email_active
    ON auth_challenges (LOWER(email), created_at DESC)
    WHERE consumed_at IS NULL;
CREATE INDEX idx_auth_challenges_expires_at ON auth_challenges (expires_at);
```

### 2.4 `oauth_states`（Google OAuth PKCE State 與一次性 Exchange Code）

```sql
CREATE TABLE oauth_states (
    state              TEXT PRIMARY KEY,
    pkce_verifier      TEXT NOT NULL,
    redirect_uri       TEXT NOT NULL,
    exchange_code_hash TEXT UNIQUE,
    exchanged_user_id  UUID REFERENCES users(id),
    expires_at         TIMESTAMPTZ NOT NULL,
    consumed_at        TIMESTAMPTZ,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_oauth_states_expires_at ON oauth_states (expires_at);
```

### 2.5 `refresh_tokens`（Refresh Token 家族鏈與撤銷追蹤）

```sql
CREATE TABLE refresh_tokens (
    id         UUID PRIMARY KEY,
    user_id    UUID NOT NULL REFERENCES users(id),
    family_id  UUID NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    user_agent TEXT NOT NULL DEFAULT '',
    ip_address INET,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_refresh_tokens_user_active
    ON refresh_tokens (user_id)
    WHERE revoked_at IS NULL;
CREATE INDEX idx_refresh_tokens_family_id ON refresh_tokens (family_id);
CREATE INDEX idx_refresh_tokens_expires_at ON refresh_tokens (expires_at);
```

### 2.6 `audit_logs`（不可竄改稽核紀錄表）

```sql
CREATE TABLE audit_logs (
    id             UUID PRIMARY KEY,
    actor_type     TEXT NOT NULL CHECK (actor_type IN ('user', 'admin', 'system', 'anonymous')),
    actor_id       UUID REFERENCES users(id),
    actor_role     TEXT NOT NULL DEFAULT '',
    action         TEXT NOT NULL,
    resource_type  TEXT NOT NULL DEFAULT 'user',
    target_user_id UUID REFERENCES users(id),
    source_service TEXT NOT NULL DEFAULT 'member-service',
    request_id     TEXT NOT NULL DEFAULT '',
    ip_address     INET,
    user_agent     TEXT NOT NULL DEFAULT '',
    changes        JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_audit_logs_created_at ON audit_logs (created_at DESC);
CREATE INDEX idx_audit_logs_actor_id ON audit_logs (actor_id, created_at DESC);
CREATE INDEX idx_audit_logs_target_user_id ON audit_logs (target_user_id, created_at DESC);
CREATE INDEX idx_audit_logs_action ON audit_logs (action, created_at DESC);
```

---

## 3. 實作與維運注意事項

### 3.1 Neon Pooled Connection 與 Go `pgx/v5`
Neon 的 Pooled 連線字串（主機名稱含 `-pooler`）底層走 PgBouncer Transaction Pooling 模式。在 Go `member-service` 初始化 `pgxpool` 時應注意：
* 將 `ConnConfig.DefaultQueryExecMode` 設為 `pgx.QueryExecModeSimpleProtocol`（或 `pgx.QueryExecModeExec`），避免 transaction pooling 下的 named prepared statement 衝突。
* Migration 工具（如 `golang-migrate` 或 `goose`）一律使用 Neon 的 **Direct（非 pooler）連線字串** 執行 DDL，避免 advisory lock 失效。

### 3.2 `audit_logs` 不可竄改性與長期成長治理
* **資料庫權限最小化**：應用程式連線帳號（如 `member_app`）對 `audit_logs` 僅授予 `INSERT` 與 `SELECT`，**嚴格禁止 `UPDATE` 與 `DELETE`**。
* **外鍵與軟刪除相容**：因為 `users` 永遠只做軟刪除、不做硬刪除，`audit_logs.actor_id` 與 `audit_logs.target_user_id` 的外鍵參照將永久有效。
* **後期分區規劃**：當稽核筆數達數百萬筆以上時，可於 GCP Cloud SQL 階段將 `audit_logs` 轉為以 `created_at` 按月切分（`PARTITION BY RANGE (created_at)`），方便冷資料歸檔至 Cloud Storage。
* **過期暫存清理**：`auth_challenges`、`oauth_states` 與已過期超過 30 天的 `refresh_tokens` 可定期透過輕量排程或 `Cloud Scheduler` 呼叫內部清理任務清除。
