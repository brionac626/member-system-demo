# 系統架構與部署演進 (`architecture.md`)

本文件定義會員管理微服務的整體架構、三個 Public Repo 的職責切分，以及從 **Serverless MVP** 平滑演進至 **GCP 正式生產環境** 的技術路線。

---

## 1. 系統邊界與設計原則

1. **單一職責（最小功能集）**：本微服務僅負責「會員身份驗證（無密碼 Email OTP ＋ Google OAuth）」、「會員基本資料 CRUD」、「RBAC 權限控管」與「操作稽核紀錄」。不承載任何特定業務領域（如訂單、內容、金流）。
2. **Headless API 優先**：核心服務不綁定任何特定前端畫面；各接入專案可依自身體驗自刻登入與個人資料介面，並呼叫標準 REST API。
3. **驗證去中心化（Offline JWT Verification）**：`member-service` 以非對稱金鑰簽發短效 Access Token 並公開 `/.well-known/jwks.json`。下游微服務只需快取公鑰即可本地驗證身份，避免成為所有流量的單點瓶頸。
4. **契約驅動（Contract-First）**：所有 API 介面皆以本倉庫的 [`contracts/openapi.yaml`](../contracts/openapi.yaml) 為準。後端據此實作與驗證，前端據此自動生成 TypeScript 型別。

---

## 2. 系統拓樸圖

```mermaid
flowchart TB
    subgraph External["外部系統與接入端"]
        Browser["使用者瀏覽器"]
        OtherApp["其他專案後端 / API Gateway"]
    end

    subgraph Frontend["member-web-mvp (Cloudflare Pages)"]
        SPA["Vite + React SPA\n(登入 / 個人資料 / 管理員後台)"]
        Proxy["選配: /api/* 反代\n(未綁自訂網域時消除跨站 Cookie 限制)"]
    end

    subgraph Backend["member-service (GCP Cloud Run)"]
        Router["HTTP Router & Middleware\n(RequestID / RateLimit / CORS / JWT Auth)"]
        AuthSvc["Auth Service\n(OTP / Google OAuth / Token Rotation)"]
        UserSvc["Member & Admin Service\n(RBAC / Self CRUD / Admin CRUD)"]
        AuditSvc["Audit Service\n(同 Transaction 寫入)"]
    end

    subgraph Data["資料與第三方服務"]
        PG[("Neon PostgreSQL\n(MVP: AWS Singapore)\n後期: GCP Cloud SQL 彰化")]
        Resend["Resend Email API\n(寄送 6 位數 OTP)"]
        Google["Google OAuth 2.0\n& OIDC Discovery"]
    end

    Browser --> SPA
    SPA --> Proxy
    Proxy --> Router
    SPA -.->|"同主網域子網域直連"| Router
    OtherApp -->|"Member / Auth API"| Router
    OtherApp -.->|"快取 /.well-known/jwks.json"| Router

    Router --> AuthSvc
    Router --> UserSvc
    AuthSvc --> AuditSvc
    UserSvc --> AuditSvc

    AuthSvc --> PG
    UserSvc --> PG
    AuditSvc --> PG
    AuthSvc --> Resend
    AuthSvc --> Google
```

---

## 3. 三 Repo 職責與協作流程

| Repo | 所有權與內容 | 禁止放入的內容 |
| :--- | :--- | :--- |
| `member-system-demo` | 架構設計、ADR、DB Schema 規格、`contracts/openapi.yaml`、追蹤儀表板、GitHub Pages 發佈 | Go/React 業務原始碼、任何環境變數金鑰 |
| `member-service` | Go API 原始碼、SQL Migrations、`sqlc` 產生碼、單元與整合測試、Dockerfile、Cloud Run 部署設定 | 前端靜態資源、硬編碼 Secret |
| `member-web-mvp` | MVP 四個畫面（Login、OAuth Callback、Profile、Admin Console）、由 `openapi.yaml` 生成的型別、Cloudflare Pages 設定 | OAuth Client Secret、任何後端商業邏輯 |

### 跨 Repo 變更流程
1. 新增或調整 API 欄位／端點時，先在 `member-system-demo` 更新 `contracts/openapi.yaml` 並通過 `@redocly/cli lint`。
2. `member-service` 依新契約實作 Go Handler 與測試，並更新儀表板進度。
3. `member-web-mvp` 重新從 `openapi.yaml` 生成 TypeScript 型別並完成頁面串接。

---

## 4. 部署演進路線：Serverless MVP → GCP 生產環境

### 階段 A：Serverless MVP（低流量近乎 \$0 起步）

| 元件 | 選型 | 區域建議 | 選擇理由 |
| :--- | :--- | :--- | :--- |
| Go 微服務運算 | **GCP Cloud Run** | `asia-southeast1`（新加坡） | 每月 200 萬次請求免費額度、縮容至 0 不收費；Go 靜態映像檔冷啟動 < 100ms，與 Neon 同區延遲最低 |
| PostgreSQL 資料庫 | **Neon (Free Plan)** | `aws-ap-southeast-1`（新加坡） | 1 GB 免費儲存、自動 Scale-to-Zero 且請求時數百毫秒自動喚醒（無 Supabase 7 天手動暫停痛點）、支援 DB Branching |
| 短期狀態（OTP / State / Token） | **Neon PostgreSQL**（MVP 零額外依賴） | 同上 | MVP 期少維護一套 Redis；靠索引與背景/請求時清理過期資料即可 |
| 寄信服務 | **Resend (Free Plan)** | Global | 每月 3,000 封免費、純 REST API、高送達率 |
| MVP 前端 | **Cloudflare Pages** | Global Edge（含台灣節點） | 免費不限流量、推 GitHub 自動部署與 PR Preview |
| 文件與儀表板 | **GitHub Pages** | Global CDN | Public Repo 免費、免 PAT 自動同步三 Repo 狀態 |

### 階段 B：後期擴展至全 GCP（低延遲、高可用）

當接入專案增多、台灣流量穩定成長時，只需調整基礎設施設定，**Go 程式碼幾乎零修改**：

1. **資料庫遷移**：使用標準 `pg_dump` / `pg_restore`（或 GCP Database Migration Service）將乾淨的 Neon Postgres 遷至 **GCP Cloud SQL (PostgreSQL)**，機房設於 **台灣彰化 (`asia-east1`)**。
2. **運算同區搬遷**：將 Cloud Run 切換至 `asia-east1` 並透過 Direct VPC Egress 走私網連接 Cloud SQL，App ↔ DB 延遲降至個位數毫秒。
3. **引入快取與分散式限流**：當單一實例記憶體限流不足或多實例併發上升時，接入 **GCP Memorystore for Redis**（或 **Upstash Redis**）處理 Rate Limit 與即時 Token 撤銷黑名單。
4. **金鑰管理升級**：將 JWT 簽章私鑰與 OAuth Client Secret 統一交由 **GCP Secret Manager** 管理並定期輪換 `kid`。

---

## 5. 跨網域（CORS & Cookie）部署策略

前後端分開部署於 Cloudflare Pages 與 Cloud Run 時，Refresh Token Cookie 的處理依是否綁定自訂網域而定：

* **推薦（綁定同一主網域）**：
  * 前端：`https://member-mvp.yourdomain.com`
  * 後端：`https://member-api.yourdomain.com`
  * Refresh Token Cookie 設定為 `HttpOnly; Secure; SameSite=Lax; Path=/v1/auth`（同站請求，完全不受瀏覽器封鎖第三方 Cookie 影響）。
* **MVP 過渡（尚未綁定自訂網域）**：
  * 透過 Cloudflare Pages Functions 將前端 `/api/*` 反向代理至 Cloud Run URL，讓瀏覽器視為完全同源（Same-Origin），無須放寬 `SameSite=None`。
