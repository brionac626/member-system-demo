# 外部專案接入指南 (`integration-guide.md`)

本指南說明未來的其他業務專案（前端與後端微服務）如何快速接入 `member-service` 完成會員登入與身份驗證。

---

## 1. 接入架構概覽

```mermaid
sequenceDiagram
    participant Client as 外部專案前端 (自刻 UI)
    participant MemberAPI as member-service (Go)
    participant BizAPI as 外部專案後端 (例如 Order / Blog API)

    Client->>MemberAPI: 1. 登入 (Email OTP 或 Google OAuth)
    MemberAPI-->>Client: 2. 回傳 Access Token (JWT, 15m) + Refresh Cookie

    Client->>BizAPI: 3. 呼叫業務 API (Authorization: Bearer <JWT>)
    BizAPI->>MemberAPI: (僅首次或過期時) GET /.well-known/jwks.json 快取公鑰
    BizAPI->>BizAPI: 4. 本地離線驗簽 JWT、檢查 iss / exp / role
    BizAPI-->>Client: 5. 回傳業務資料

    Note over Client,MemberAPI: Access Token 過期 (401) 時，前端呼叫 POST /v1/auth/refresh 換新 Token
```

---

## 2. 離線驗簽必填檢查清單

外部專案的後端驗證來自 `member-service` 的 Access Token 時，**必須同時驗證以下項目**：

1. **簽章驗證**：使用從 `GET /.well-known/jwks.json` 快取的公鑰（依 JWT Header 的 `kid` 匹配；若遇到未知 `kid`，觸發一次有冷卻保護的 JWKS 重新抓取以支援金鑰輪換）。
2. **演算法白名單**：僅允許 `EdDSA`（或 `RS256`），明確拒絕 `none` 與對稱演算法 `HS256`。
3. **標準聲明驗證**：
   * `iss` 必須完全等於 `member-service` 設定的 Issuer URL。
   * `exp` 必須晚於目前時間（可容許 30 秒時鐘偏差）。
   * `sub` 即為全系統唯一的會員 `user_id (UUIDv7)`，各業務資料庫請一律以 `sub` 作為使用者外鍵。
   * `role` 為 `"user"` 或 `"admin"`，可直接用於業務端權限判斷。

---

## 3. 後端離線驗簽範例

### 3.1 Go 專案接入範例（使用 `lestrrat-go/jwx/v2`）

```go
package authclient

import (
	"context"
	"fmt"
	"time"

	"github.com/lestrrat-go/jwx/v2/jwk"
	"github.com/lestrrat-go/jwx/v2/jwt"
)

type Verifier struct {
	issuer  string
	jwksURL string
	cache   *jwk.Cache
}

type Principal struct {
	UserID string
	Email  string
	Role   string
}

func NewVerifier(ctx context.Context, issuer, jwksURL string) (*Verifier, error) {
	cache := jwk.NewCache(ctx)
	if err := cache.Register(jwksURL, jwk.WithMinRefreshInterval(15*time.Minute)); err != nil {
		return nil, fmt.Errorf("register jwks: %w", err)
	}
	if _, err := cache.Refresh(ctx, jwksURL); err != nil {
		return nil, fmt.Errorf("initial jwks fetch: %w", err)
	}
	return &Verifier{issuer: issuer, jwksURL: jwksURL, cache: cache}, nil
}

func (v *Verifier) Verify(ctx context.Context, rawToken string) (*Principal, error) {
	keySet, err := v.cache.Get(ctx, v.jwksURL)
	if err != nil {
		return nil, fmt.Errorf("get jwks: %w", err)
	}

	tok, err := jwt.ParseString(
		rawToken,
		jwt.WithKeySet(keySet),
		jwt.WithValidate(true),
		jwt.WithIssuer(v.issuer),
		jwt.WithAcceptableSkew(30*time.Second),
	)
	if err != nil {
		return nil, fmt.Errorf("invalid token: %w", err)
	}

	email, _ := tok.Get("email")
	role, _ := tok.Get("role")
	return &Principal{
		UserID: tok.Subject(),
		Email:  fmt.Sprint(email),
		Role:   fmt.Sprint(role),
	}, nil
}
```

### 3.2 TypeScript / Node.js 專案接入範例（使用 `jose`）

```ts
import { createRemoteJWKSet, jwtVerify } from "jose";

const ISSUER = process.env.MEMBER_SERVICE_ISSUER!;
const JWKS = createRemoteJWKSet(
  new URL("/.well-known/jwks.json", ISSUER)
);

export interface MemberPrincipal {
  userId: string;
  email: string;
  role: "user" | "admin";
}

export async function verifyAccessToken(token: string): Promise<MemberPrincipal> {
  const { payload } = await jwtVerify(token, JWKS, {
    issuer: ISSUER,
    algorithms: ["EdDSA", "RS256"],
    clockTolerance: 30,
  });

  if (!payload.sub || typeof payload.role !== "string") {
    throw new Error("Missing required token claims");
  }

  return {
    userId: payload.sub,
    email: String(payload.email ?? ""),
    role: payload.role as "user" | "admin",
  };
}
```

---

## 4. 跨專案呼叫與稽核追蹤建議

* **傳遞來源服務名稱**：當其他專案代表使用者呼叫 `member-service` 的寫入端點時，建議於 HTTP Header 帶入：
  ```http
  X-Source-Service: billing-web
  X-Request-Id: <trace-or-request-uuid>
  ```
  `member-service` 會將其記錄於 `audit_logs.source_service` 與 `request_id`，方便事後跨系統追蹤。
* **從 OpenAPI 契約生成前端型別**：
  ```bash
  npx openapi-typescript https://raw.githubusercontent.com/brionac626/member-system-demo/main/contracts/openapi.yaml -o src/types/member-api.d.ts
  ```
* **會員被軟刪除時的下游處理**：各業務系統儲存會員參照時應保留 `user_id (UUID)`，不應直接複製並快取可變動的 `email` 作為唯一識別鍵；如需顯示會員名稱，可即時從 JWT 或 `GET /v1/users/me` 取得。
