# ADR-003：三 Repo 分離與獨立 MVP 前端策略

* **狀態**：Accepted
* **日期**：2026-12-28

## 背景
為了在 MVP 階段能直觀驗證一般使用者與管理員的完整登入與 CRUD 流程，需要提供一個輕量前端；但長期而言，會員系統的核心交付物是獨立的 Go 微服務，前端可能被汰換或由各接入專案各自開發。

## 決策
將整個系統拆分為三個獨立的 **Public** GitHub Repo：
1. `brionac626/member-system-demo`：僅存放系統架構文件、ADR、OpenAPI 3.1 契約與 GitHub Pages 追蹤儀表板（Single Source of Truth）。
2. `brionac626/member-service`：Go 後端微服務。
3. `brionac626/member-web-mvp`：僅限 MVP 使用的 Vite + React + TypeScript SPA 前端，部署於 Cloudflare Pages。

## 理由
* **生命週期解耦**：後端微服務長期維護、獨立發版；MVP 前端完成驗證任務後可隨時封存或演進為純管理後台，不會污染後端 Repo 的 Git 歷史與 CI。
* **契約驅動跨 Repo 協作**：以中樞 Repo 的 `contracts/openapi.yaml` 作為唯一介面契約，前端透過 `openapi-typescript` 自動生成型別，確保獨立 Repo 仍保持高度同步。
* **全 Public 降低維運摩擦**：三個 Repo 皆設為 Public，免去跨 Private Repo 同步所需的 PAT 輪換成本，並免費享有 GitHub Pages、無限 Actions 分鐘數與內建 Secret Scanning。

## 影響與取捨
* 需要嚴格遵守「零機密入版控」紀律，所有環境金鑰僅能存於雲端 Secret Manager 或環境變數。
* 變更 API 時須先更新中樞 Repo 的 `openapi.yaml`，再同步至前後端 Repo。
