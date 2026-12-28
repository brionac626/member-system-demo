# ADR-001：採用 Go 打造 Headless 會員驗證微服務

* **狀態**：Accepted
* **日期**：2026-12-28

## 背景
需要建立一個最小功能的會員管理與身份驗證微服務（支援無密碼 Email OTP、Google OAuth、RBAC 與稽核紀錄），作為長期常駐的底層服務供未來多個不同技術棧的專案接入。

## 決策
1. 核心後端服務（`member-service`）採用 **Go** 開發，搭配 `pgx/v5`、`sqlc` 與標準化 HTTP Router。
2. 採用 **Headless API** 模式：不內建集中式 SSO 登入 UI，由各接入專案自行打造 UI 並呼叫 REST API；透過非對稱簽章 JWT 與 `/.well-known/jwks.json` 讓下游服務本地離線驗簽。

## 理由
* **極低資源與極快冷啟動**：Go 編譯為單一靜態執行檔，打包為 distroless 映像檔約 15–20MB，在 GCP Cloud Run（Scale-to-Zero Serverless）環境中冷啟動低於 100ms，長期運作成本極低。
* **強型別與長期可維護性**：底層身份驗證服務生命週期長，Go 語言向後相容性極佳，升級負擔小於動態語言框架。
* **Headless 符合最小功能目標**：省去完整 OIDC Provider 同意頁、跨網域 Session Broker 的複雜度，快速落地 MVP，且未來若需擴充集中式 SSO 仍可於既有基礎上加掛授權頁。

## 影響與取捨
* 相較 TypeScript 生態（如 Better Auth），OAuth / OTP / JWT Rotation 需以 Go 套件（`golang.org/x/oauth2`、`lestrrat-go/jwx`）明確實作，初期開發工時略增，但換得 100% 掌控資料模型與 ACID 稽核事務。
* 不同網域的接入專案各自保有登入畫面，無法自動跨站免登入（非集中式 SSO）。
