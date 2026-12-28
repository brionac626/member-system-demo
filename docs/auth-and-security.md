# 驗證與安全設計 (`auth-and-security.md`)

本文件詳細定義 v1 版本的兩條登入路徑（**Email OTP 無密碼登入**、**Google OAuth 2.0**）、JWT/JWKS 簽章機制、Refresh Token Rotation 與資安防護邊界。

---

## 1. Email OTP 無密碼登入流程

相較於 Magic Link 容易遭企業信箱安全掃描器（如 Microsoft Safe Links）預點失效，v1 採用 **6 位數數字 OTP** 作為無密碼驗證機制。

```mermaid
sequenceDiagram
    autonumber
    actor User as 使用者
    participant Web as 前端 (MVP / 其他專案)
    participant API as member-service (Go)
    participant DB as PostgreSQL (Neon)
    participant Mail as Resend Email API

    User->>Web: 輸入 Email 請求登入
    Web->>API: POST /v1/auth/otp/request { email }
    API->>API: 檢查 IP 與 Email 雙重 Rate Limit
    API->>API: 產生加密安全 6 位數 OTP + HMAC-SHA256 雜湊
    API->>DB: Transaction: 作廢該 Email 舊 OTP、寫入 auth_challenges (TTL 5m) + audit_logs
    API->>Mail: 寄送 6 位數驗證碼信件
    API-->>Web: 202 Accepted { expires_in: 300, resend_after: 60 }

    User->>Web: 輸入 6 位數驗證碼
    Web->>API: POST /v1/auth/otp/verify { email, code }
    API->>DB: 查詢未過期、未消耗的最新 auth_challenges
    alt 驗證失敗 (錯碼 / 超時 / 超過 5 次)
        API->>DB: Transaction: attempts + 1 + 寫入 audit_logs (auth.otp.failed)
        API-->>Web: 401 Unauthorized (OTP_INVALID)
    else 驗證成功
        API->>DB: Transaction: 標記 consumed_at、查詢或自動建立 users (email_verified=true)、寫入 refresh_tokens + audit_logs
        API-->>Web: 200 OK { access_token, user } + Set-Cookie (refresh_token)
    end
```

### 安全控制規範
* **加密安全亂數**：使用 Go `crypto/rand` 產生 `000000`–`999999` 均勻分布 6 位數碼，絕不使用 `math/rand`。
* **不存明碼**：資料庫僅存 `HMAC-SHA256(OTP_PEPPER, email + ":" + code)`，比對時使用 `crypto/subtle.ConstantTimeCompare` 防止時序攻擊。
* **短效與限次**：有效期限 **5 分鐘（300 秒）**；同一筆 challenge 最多允許 **5 次失敗**，達上限立即失效。
* **防濫用限流（Rate Limit）**：
  * 同一 Email：每 **60 秒** 最多 1 封、每小時最多 5 封。
  * 同一來源 IP：每小時最多 20 次 `otp/request`。
* **防帳號枚舉**：`POST /v1/auth/otp/request` 不區分該 Email 是否已註冊，統一回傳 `202 Accepted`（被停權帳號於 `verify` 階段阻擋並回傳 `ACCOUNT_SUSPENDED`）。

---

## 2. Google OAuth 2.0 (PKCE) 登入流程

為確保 Google OAuth Client Secret 100% 留在後端且支援前後端獨立部署，採用 **Authorization Code + PKCE + 短效一次性 `exchange_code`** 雙段交換流程：

```mermaid
sequenceDiagram
    autonumber
    actor User as 使用者
    participant Web as 前端 (MVP / 其他專案)
    participant API as member-service (Go)
    participant DB as PostgreSQL (Neon)
    participant Google as Google OAuth / OIDC

    User->>Web: 點擊「使用 Google 登入」
    Web->>API: GET /v1/auth/oauth/google/start?redirect_uri=...
    API->>API: 驗證 redirect_uri 是否在允許白名單內
    API->>DB: 儲存 state + pkce_verifier + redirect_uri (TTL 10m)
    API-->>Web: 302 Redirect -> Google Authorization Endpoint (含 state & code_challenge)

    User->>Google: 同意授權
    Google-->>API: GET /v1/auth/oauth/google/callback?code=...&state=...
    API->>DB: 驗證並消耗 state，取出 pkce_verifier
    API->>Google: 後端直接以 code + client_secret + pkce_verifier 交換 id_token
    API->>API: 驗證 Google id_token 簽章、aud、iss、exp 與 email_verified == true
    API->>DB: Transaction: 查 user_identities -> 若無則依 email_verified 安全關聯或新建 user -> 寫入 exchange_code_hash (TTL 30s) + audit_logs
    API-->>Web: 302 Redirect -> {redirect_uri}?code={exchange_code}

    Web->>API: POST /v1/auth/oauth/exchange { code }
    API->>DB: Transaction: 驗證並消耗 exchange_code_hash、建立 refresh_tokens
    API-->>Web: 200 OK { access_token, user } + Set-Cookie (refresh_token)
```

### 帳號關聯規則（防 Account Takeover）
1. 優先以 `(provider = 'google', provider_subject = sub)` 查詢 `user_identities`；命中即登入該會員。
2. 若未命中但 `id_token` 中 **`email_verified == true`**：
   * 查詢 `users` 是否已有相同 `email` 且狀態為 `active` 的會員。
   * 若存在，自動新增一筆 `user_identities` 關聯該會員，並寫入稽核事件 `auth.oauth.linked`。
   * 若不存在，自動新建 `users`（`email_verified = true`）與 `user_identities`，寫入 `user.created` 與 `auth.oauth.login`。
3. 若 `email_verified != true`：**拒絕自動合併與登入**，回傳 `403 Forbidden (OAUTH_EMAIL_UNVERIFIED)`。
4. 若對應會員狀態為 `suspended` 或 `deleted`：拒絕登入並回傳 `403 Forbidden`。

---

## 3. Token 與 JWKS 設計

### Access Token（JWT）
* **簽章演算法**：優先 **EdDSA (Ed25519)**（或 **RS256**），標頭必須包含 `kid`（Key ID）以支援零停機金鑰輪換。
* **有效期限**：**15 分鐘（900 秒）**，不可透過資料庫撤銷，靠短效期控制風險窗口。
* **JWKS 端點**：`GET /.well-known/jwks.json` 公開目前與輪換寬限期內的所有公鑰，回應標頭附帶 `Cache-Control: public, max-age=3600`。
* **標準 Claims 結構**：

```json
{
  "iss": "https://member-api.example.com",
  "sub": "0195f1b2-3c4d-7e8f-9a0b-1c2d3e4f5a6b",
  "aud": ["member-service"],
  "exp": 1766905200,
  "iat": 1766904300,
  "jti": "0195f1b2-9999-7000-8000-abcdef123456",
  "email": "alice@example.com",
  "role": "user"
}
```

### Refresh Token Rotation（重用偵測）
* **格式**：32 bytes 加密安全隨機值（Base64URL），資料庫僅存 **SHA-256 雜湊**。
* **有效期限**：**14 天**。
* **輪換與重用防禦**：
  1. 每次登入建立一條新的 `family_id`。
  2. 呼叫 `POST /v1/auth/refresh` 時，舊 Refresh Token 立即標記 `revoked_at = NOW()`，並於同一 `family_id` 下簽發新 Refresh Token 與新 Access Token。
  3. 若收到一個**已被撤銷（`revoked_at IS NOT NULL`）**的 Refresh Token，視為 Token 遭竊重放攻擊：立即撤銷整個 `family_id` 底下的所有 Refresh Token，並寫入高風險稽核事件 `auth.token.reuse_detected`。
* **停權／刪除連動**：管理員停權會員或執行軟刪除時，於同一個 Transaction 撤銷該會員全部未過期的 `refresh_tokens`。

---

## 4. 首位管理員（Bootstrap Admin）與環境變數安全

* **首位管理員初始化**：透過環境變數 `BOOTSTRAP_ADMIN_EMAILS`（逗號分隔小寫 Email，例如 `owner@example.com`）設定。當符合清單的 Email 首次透過 Email OTP 或 Google OAuth 建立帳號時，系統自動賦予 `role = 'admin'` 並寫入 `actor_type = 'system'` 的稽核紀錄。
* **Public Repo 機密管理規則**：
  * 所有金鑰（`DATABASE_URL`、`JWT_PRIVATE_KEY_PEM`、`OTP_PEPPER`、`GOOGLE_CLIENT_SECRET`、`RESEND_API_KEY`、`BOOTSTRAP_ADMIN_EMAILS`）僅透過執行環境的 Secret Manager / 環境變數注入。
  * 嚴禁將 `.env`、金鑰檔或真實連線字串提交至任何 Public Repo；並於 GitHub 開啟 Secret Scanning 與 Push Protection。
