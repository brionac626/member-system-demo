# RBAC 權限矩陣與稽核規範 (`rbac-and-audit.md`)

本文件明確界定「一般使用者 (`user`)」與「管理員 (`admin`)」的操作邊界、防提權規則、軟刪除行為，以及所有認證與寫入操作的稽核紀錄標準。

---

## 1. 角色定義

| 角色 | 說明 | 取得方式 |
| :--- | :--- | :--- |
| `user` | 一般會員，僅能管理自己的帳號資料與登入 Session | 首次透過 Email OTP 或 Google OAuth 登入自動賦予（預設角色） |
| `admin` | 系統管理員，可對全體會員進行 CRUD、權限管理與檢視稽核紀錄 | 透過 `BOOTSTRAP_ADMIN_EMAILS` 初始賦予，或由既有管理員透過 `POST/PATCH /v1/admin/users` 指派 |

---

## 2. 完整 RBAC 權限矩陣

路由上嚴格將「自我操作 (`/v1/users/me`)」與「管理員操作 (`/v1/admin/*`)」分離，避免共用 Handler 發生 IDOR（不安全物件直接參考）漏洞：

| 端點 | Public | `user` | `admin` | 權限規則與安全限制 |
| :--- | :---: | :---: | :---: | :--- |
| `GET /healthz` | ✅ | ✅ | ✅ | 系統健康檢查 |
| `GET /.well-known/jwks.json` | ✅ | ✅ | ✅ | 公鑰探索端點 |
| `POST /v1/auth/otp/request` | ✅ | ✅ | ✅ | 雙重 Rate Limit（IP + Email） |
| `POST /v1/auth/otp/verify` | ✅ | ✅ | ✅ | 首次驗證自動建立 `user`（或在 bootstrap 名單中建立 `admin`） |
| `GET /v1/auth/oauth/google/start` | ✅ | ✅ | ✅ | 必須通過 `redirect_uri` 白名單檢查 |
| `GET /v1/auth/oauth/google/callback` | ✅ | ✅ | ✅ | 僅由 Google 回調，須驗證 `state` 與 `email_verified` |
| `POST /v1/auth/oauth/exchange` | ✅ | ✅ | ✅ | 一次性短效 `exchange_code` 換 Token |
| `POST /v1/auth/refresh` | ✅* | ✅* | ✅* | 須持有有效 Refresh Token（Cookie 或 Body） |
| `POST /v1/auth/logout` | ❌ | ✅ | ✅ | 撤銷當前 Refresh Session |
| `GET /v1/users/me` | ❌ | ✅（僅自己） | ✅（僅自己） | 目標 ID 一律取自 JWT `sub`，不接受路徑或 Query 傳入 ID |
| `PATCH /v1/users/me` | ❌ | ✅（僅自己） | ✅（僅自己） | **欄位白名單**：僅允許 `display_name`、`avatar_url`（嚴防 Mass Assignment） |
| `DELETE /v1/users/me` | ❌ | ✅（僅自己） | ✅（僅自己）* | 軟刪除＋匿名化；若為**最後一位 `active` admin** 則拒絕（回傳 `409 Conflict`） |
| `GET /v1/admin/users` | ❌ | ❌ (`403`) | ✅（全部） | 支援分頁與搜尋 |
| `POST /v1/admin/users` | ❌ | ❌ (`403`) | ✅（全部） | 管理員預建會員，可指定 `email`、`display_name`、`avatar_url`、`role` |
| `GET /v1/admin/users/{id}` | ❌ | ❌ (`403`) | ✅（全部） | 檢視任意會員資料與已綁定 OAuth 身份 |
| `PATCH /v1/admin/users/{id}` | ❌ | ❌ (`403`) | ✅（全部） | 可改 `display_name`、`avatar_url`、`role`、`status`；禁止降權／停權最後一位 `active` admin |
| `DELETE /v1/admin/users/{id}` | ❌ | ❌ (`403`) | ✅（全部） | 軟刪除＋匿名化；禁止刪除最後一位 `active` admin |
| `GET /v1/admin/audit-logs` | ❌ | ❌ (`403`) | ✅（全部） | 僅管理員可查閱稽核紀錄 |

---

## 3. 軟刪除與個資匿名化規則

當執行 `DELETE /v1/users/me` 或 `DELETE /v1/admin/users/{id}` 時，於同一個資料庫 Transaction 內執行：

1. 確認目標不是系統內最後一位 `status = 'active'` 的 `admin`（否則回傳 `409 Conflict` / `LAST_ADMIN_PROTECTED`）。
2. 更新 `users`：
   * `status = 'deleted'`
   * `deleted_at = NOW()`
   * `email = 'deleted_' || id::text || '@deleted.invalid'`（釋放原始 Email，避免影響唯一索引）
   * `display_name = 'Deleted User'`
   * `avatar_url = ''`
   * `updated_at = NOW()`
3. 刪除 `user_identities` 中該會員的外部 OAuth 綁定（避免未來重新註冊衝突）。
4. 將該會員所有未撤銷的 `refresh_tokens` 標記 `revoked_at = NOW()`。
5. 寫入稽核紀錄（`user.self_deleted` 或 `admin.user.deleted`）。

---

## 4. 稽核紀錄（Audit Log）規範

### 4.1 紀錄範圍（ADR-004）
* **必須記錄**：所有**認證事件**與所有**資料寫入操作（Create / Update / Delete / Role & Status Change）**。
* **不予記錄**：單純讀取操作（`GET /healthz`、`GET /.well-known/jwks.json`、`GET /v1/users/me`、`GET /v1/admin/users*`、`GET /v1/admin/audit-logs`），避免主庫無謂膨脹。
* **原子性保證**：所有會改動資料庫的操作，都必須在**同一個 PostgreSQL Transaction** 內寫入 `audit_logs`。若稽核寫入失敗，整個業務操作必須 Rollback。

### 4.2 標準化事件清單（`action`）

| 分類 | `action` 值 | 觸發時機 | `changes` JSONB 內容範例 |
| :--- | :--- | :--- | :--- |
| 認證 | `auth.otp.requested` | 寄出 OTP 驗證碼 | `{ "email_masked": "a***@example.com" }` |
| 認證 | `auth.otp.verified` | OTP 驗證成功登入 | `{ "method": "email_otp", "is_new_user": false }` |
| 認證 | `auth.otp.failed` | OTP 驗碼失敗或超過次數 | `{ "email_masked": "a***@example.com", "reason": "invalid_code", "attempts": 2 }` |
| 認證 | `auth.oauth.login` | Google OAuth 登入成功 | `{ "provider": "google", "is_new_user": false }` |
| 認證 | `auth.oauth.linked` | OAuth 首次自動關聯既有 Email 帳號 | `{ "provider": "google" }` |
| 認證 | `auth.token.refreshed` | Refresh Token 成功輪換 | `{ "family_id": "..." }` |
| 認證 | `auth.token.reuse_detected` | 偵測到已撤銷 Refresh Token 遭重用 | `{ "family_id": "...", "revoked_family": true }` |
| 認證 | `auth.logout` | 使用者主動登出 | `{ "family_id": "..." }` |
| 會員 | `user.created` | 首次登入自動建立會員（含 bootstrap admin） | `{ "after": { "role": "user", "status": "active", "via": "email_otp" } }` |
| 會員 | `user.self_updated` | 一般使用者修改自己的資料 | `{ "before": { "display_name": "Old" }, "after": { "display_name": "New" } }` |
| 會員 | `user.self_deleted` | 使用者自行軟刪除帳號 | `{ "before": { "status": "active" }, "after": { "status": "deleted" } }` |
| 管理 | `admin.user.created` | 管理員新增會員 | `{ "after": { "role": "user", "status": "active" } }` |
| 管理 | `admin.user.updated` | 管理員修改會員基本資料 | `{ "before": { "display_name": "A" }, "after": { "display_name": "B" } }` |
| 管理 | `admin.user.role_changed` | 管理員變更會員角色 | `{ "before": { "role": "user" }, "after": { "role": "admin" } }` |
| 管理 | `admin.user.status_changed` | 管理員停權或復權會員 | `{ "before": { "status": "active" }, "after": { "status": "suspended" } }` |
| 管理 | `admin.user.deleted` | 管理員軟刪除會員 | `{ "before": { "status": "active" }, "after": { "status": "deleted" } }` |

### 4.3 敏感資訊脫敏原則
* **嚴禁寫入 `changes`**：OTP 明碼、OTP 雜湊、Refresh Token、Access Token、OAuth `code` / `pkce_verifier` / `id_token`。
* **僅記錄變更欄位（Diff）**：更新操作只記錄有實際變動的欄位 `before` 與 `after`，並針對匿名階段的 Email 做局部遮罩（如 `a***@example.com`）。
* **來源追蹤**：下游專案呼叫本服務時可帶入 `X-Source-Service` 標頭，寫入 `audit_logs.source_service` 方便跨專案稽核追查。
