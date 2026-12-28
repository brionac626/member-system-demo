# Member System Architecture Hub (`member-system-demo`)

本倉庫為「**最小化會員管理與身份驗證微服務**」的三 Repo 架構中樞（Single Source of Truth）。**本 Repo 不包含前後端業務程式碼**，專責維護系統架構文件、安全與稽核規格、前後端共用的 OpenAPI 3.1 API 契約，以及自動發佈至 GitHub Pages 的專案追蹤儀表板。

> **線上入口（啟用 GitHub Pages 後可用）**
> - 📊 專案追蹤儀表板：`https://brionac626.github.io/member-system-demo/`
> - 📖 互動式 API 文件（Scalar）：`https://brionac626.github.io/member-system-demo/api-docs.html`

---

## 三 Repo 拓樸（皆為 Public）

| Repo | 角色 | 狀態 | 技術棧 | 託管平台 |
| :--- | :--- | :--- | :--- | :--- |
| [**member-system-demo**](https://github.com/brionac626/member-system-demo)（本倉庫） | 架構文件、OpenAPI 契約、追蹤儀表板 | 階段一已完成（CI 通過） | Markdown, OpenAPI 3.1, Vanilla HTML/CSS/JS | GitHub Pages |
| [**member-service**](https://github.com/brionac626/member-service) | 核心會員管理與驗證微服務（Headless API） | 階段二實作完成（CI 通過，待部署上雲） | Go 1.27.5, `chi/v5`, `pgx/v5`, `sqlc`, Neon PG 19, Ed25519, Resend | GCP Cloud Run |
| [**member-web-mvp**](https://github.com/brionac626/member-web-mvp) | MVP 展示與基礎管理前端（僅供 MVP 驗證） | 階段三實作完成（CI 通過，待部署上雲） | Vite, React 19, TypeScript, Tailwind CSS v4, TanStack Query, `pnpm` | Cloudflare Pages |

---

## 系統核心設計摘要

* **驗證方式（v1）**：無密碼登入（**6 位數 Email OTP**）＋ **Google OAuth 2.0 (PKCE)**，不儲存密碼雜湊。
* **微服務整合方式**：Headless API（各接入專案自刻 UI），透過非對稱金鑰簽發短期 Access Token（JWT）並公開 `/.well-known/jwks.json`，讓外部專案可**本地離線驗簽**。
* **角色與權限（RBAC）**：
  * `user`（一般使用者）：僅能對**自己的資料**執行檢視、白名單欄位修改、軟刪除（透過 `/v1/users/me`）。
  * `admin`（管理員）：可對**全體會員**執行 CRUD、角色與停權管理、查詢稽核紀錄（透過 `/v1/admin/*`）。
* **稽核紀錄（Audit Log）**：僅記錄**認證事件與所有寫入操作（CUD）**，不含讀取（Read）；與資料異動在**同一個 PostgreSQL Transaction** 內同步寫入，確保不可遺漏。
* **演進路線**：Serverless MVP（Cloud Run 新加坡 ＋ Neon 新加坡 ＋ Cloudflare Pages）起步，後期無痛遷移至 GCP 彰化機房（Cloud Run ＋ Cloud SQL）。

```mermaid
flowchart LR
    subgraph Clients["接入端"]
        MVP["member-web-mvp\n(Vite + React on Cloudflare Pages)"]
        Other["未來其他專案\n(各專案自刻 UI + 後端)"]
    end

    subgraph Core["member-service (Go on GCP Cloud Run)"]
        API["REST API\n/v1/auth/*, /v1/users/me, /v1/admin/*"]
        JWKS["/.well-known/jwks.json\n(Ed25519 / RS256 公鑰)"]
    end

    subgraph Infra["外部託管服務 (MVP -> GCP)"]
        DB[("Neon PostgreSQL\n後期可遷 Cloud SQL")]
        Mail["Resend\n(Email OTP 寄信)"]
        Google["Google OAuth 2.0 / OIDC"]
    end

    MVP -->|"HTTPS + Bearer JWT / Refresh Cookie"| API
    Other -->|"登入與會員 API"| API
    Other -.->|"定期快取公鑰，本地離線驗簽"| JWKS
    API -->|"pgx/v5 ACID Transaction\n(資料異動 + Audit Log)"| DB
    API --> Mail
    API --> Google
```

---

## 文件導覽

### 核心設計文件
* [系統架構與部署演進](docs/architecture.md) — 三 Repo 邊界、網路拓樸、Serverless MVP 至 GCP 遷移路徑
* [驗證與安全設計](docs/auth-and-security.md) — Email OTP、Google OAuth (PKCE)、JWT/JWKS、Refresh Token Rotation 與跨網域策略
* [資料庫 Schema 設計](docs/database-schema.md) — ER 圖、6 張核心資料表 DDL、Neon PgBouncer 與 Go `pgx` 注意事項
* [RBAC 權限矩陣與稽核規範](docs/rbac-and-audit.md) — 角色權限邊界、防提權／防 IDOR、軟刪除與稽核事件清單
* [外部專案接入指南](docs/integration-guide.md) — 如何在其他 Go / TypeScript 專案透過 JWKS 離線驗簽與串接 API

### API 契約
* [OpenAPI 3.1 規格 (`contracts/openapi.yaml`)](contracts/openapi.yaml) — 18 個端點完整定義、Schema 與錯誤碼規範

### 架構決策紀錄（ADR）
* [ADR-001：採用 Go 打造 Headless 會員驗證微服務](docs/adr/001-go-backend-headless-api.md)
* [ADR-002：MVP 資料庫選擇 Neon 而非 Supabase](docs/adr/002-neon-postgres-over-supabase.md)
* [ADR-003：三 Repo 分離與獨立 MVP 前端策略](docs/adr/003-multi-repo-and-mvp-frontend.md)
* [ADR-004：稽核紀錄僅收錄認證與寫入操作（不含 Read）](docs/adr/004-write-and-auth-audit-only.md)

---

## 本地預覽儀表板與 API 文件

不需安裝任何前端建置工具，直接執行預覽腳本即可在本地瀏覽追蹤儀表板與互動式 Scalar API 文件：

```bash
./scripts/preview-dashboard.sh
```

預設開啟 `http://localhost:8080/`（儀表板）與 `http://localhost:8080/api-docs.html`（API 文件）。

---

## Public Repo 資安守則（三 Repo 共同遵守）

1. **零機密入版控**：`DATABASE_URL`、Google OAuth Client Secret、Resend API Key、JWT 私鑰與 `BOOTSTRAP_ADMIN_EMAILS` 一律透過雲端環境變數 / Secret Manager 注入；Repo 內僅提供 `.env.example`。
2. **啟用 GitHub Secret Scanning**：三個 Public Repo 皆開啟 GitHub 內建免費的 Secret Scanning 與 Push Protection。
3. **公開設定不硬編碼敏感端點**：`dashboard/data/tracker.json` 內的正式環境 URL 與健康檢查位址僅於確認可公開展示後填入。
4. **啟用 GitHub Pages**：前往本 Repo 的 **Settings → Pages**，將 Build and deployment Source 設為 **GitHub Actions**，推送 `main` 即自動發佈儀表板並使用內建 `GITHUB_TOKEN` 同步三個 Public Repo 狀態。