# ADR-002：MVP 資料庫選擇 Neon 而非 Supabase

* **狀態**：Accepted
* **日期**：2026-12-28

## 背景
系統預計以 Serverless 低成本方式啟動 MVP，後期視流量遷移至 GCP（Cloud Run + Cloud SQL）。需要選擇一套支援 PostgreSQL 的免費／低門檻託管資料庫作為 MVP 起點。

## 決策
MVP 階段採用 **Neon (Serverless PostgreSQL)**（AWS 新加坡 `ap-southeast-1` 節點），與部署在 GCP Cloud Run 新加坡（`asia-southeast1`）的 Go 微服務搭配。

## 理由
* **無 7 天人工暫停痛點**：Supabase 免費方案於 7 天無流量後會強制 Pause 且不會自動喚醒（導致服務中斷直到人工點 Restore）；Neon 雖會 Scale-to-Zero，但有請求進入時會於數百毫秒內自動喚醒，更適合間歇性測試的微服務 MVP。
* **純淨原生 PostgreSQL，零平台綁定**：由於認證與 API 邏輯皆由 Go 自寫，不需要 Supabase 的 PostgREST / Supabase Auth / Storage 全家桶；Neon 沒有額外的系統 Schema，後期以標準 `pg_dump` 遷移至 GCP Cloud SQL 最乾淨。
* **更友善的免費額度與升級曲線**：Neon 提供 1 GB 免費儲存、Database Branching（方便 CI 與 migration 測試），升級付費無底消（按量計費）；相較 Supabase 取消暫停即須跳至 \$25/月 Pro 方案更具彈性。

## 影響與取捨
* Neon 亞太區目前位於新加坡（無東京機房），對台灣端到端延遲比東京多約 15–25ms；透過將 MVP 階段的 Cloud Run 同樣放新加坡可最小化 App ↔ DB 延遲，後期正式環境再雙雙遷回 GCP 彰化（`asia-east1`）。
* Go `pgx/v5` 連接 Neon Pooled Connection（PgBouncer Transaction Mode）時需設定 `QueryExecModeSimpleProtocol`，且 Migration 一律使用 Direct Connection。
