# Prod（線上 Demo）CI/CD 一次性設定指南 (`prod-cicd-setup.md`)

本文件整理將本專案透過 GitHub Actions 部署至 **Prod（線上 Demo 環境，無自訂網域）** 所需的一次性外部設定指令與欄位清單。

* 環境分級：
  * **`dev`**：本地開發環境（Docker Compose + PostgreSQL 19 + `EMAIL_PROVIDER=console`）。
  * **`prod`**：線上 Demo 環境（GCP Cloud Run + Neon PostgreSQL + Resend + Google OAuth + Cloudflare Pages）。
* 觸發規則：
  * Push 至 `main` 或建立 PR → 僅執行 `ci.yml` 檢查，**不部署、不讀取 Secret**。
  * Push `v*` Git Tag（如 `v0.1.0`）或手動執行 `workflow_dispatch` → 執行 `deploy-prod.yml`（先通過 `ci.yml` 檢查後再部署）。

---

## 1. 前置變數設定（本地終端機執行）

> [!CAUTION]
> 以下操作請在你的本機終端機執行，**絕勿將任何金鑰、`.pem`、`.env` 或連線字串提交至任何 Public Repo**。

```bash
export PROJECT_ID="<你的-GCP-Project-ID>"
export PROJECT_NUMBER="$(gcloud projects describe "${PROJECT_ID}" --format='value(projectNumber)')"
export REGION="asia-southeast1"
export AR_REPO="member-service"
export SERVICE_NAME="member-service"
export GITHUB_REPO="brionac626/member-service"
export DEPLOYER_SA_NAME="github-deployer"
export DEPLOYER_SA="${DEPLOYER_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
export RUNTIME_SA="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"
export WIF_POOL="github-actions-pool"
export WIF_PROVIDER="github-provider"
```

---

## 2. GCP 基礎設施、WIF 與 IAM

### 2.1 啟用必要 API 與建立 Artifact Registry

```bash
gcloud config set project "${PROJECT_ID}"

gcloud services enable \
  run.googleapis.com \
  artifactregistry.googleapis.com \
  secretmanager.googleapis.com \
  iam.googleapis.com \
  iamcredentials.googleapis.com \
  sts.googleapis.com

gcloud artifacts repositories create "${AR_REPO}" \
  --repository-format=docker \
  --location="${REGION}" \
  --description="Docker repository for member-service"
```

### 2.2 建立 Deployer Service Account 與最小權限

```bash
gcloud iam service-accounts create "${DEPLOYER_SA_NAME}" \
  --display-name="GitHub Actions Cloud Run Deployer"

# 推送 Docker image
gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:${DEPLOYER_SA}" \
  --role="roles/artifactregistry.writer"

# 部署 Cloud Run 服務（含設定公開存取）
gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:${DEPLOYER_SA}" \
  --role="roles/run.admin"

# 允許 Deployer SA 以 Cloud Run Runtime SA 身分掛載部署
gcloud iam service-accounts add-iam-policy-binding "${RUNTIME_SA}" \
  --member="serviceAccount:${DEPLOYER_SA}" \
  --role="roles/iam.serviceAccountUser"
```

### 2.3 設定 Workload Identity Federation (WIF)

> Public Repo 請務必加上 `attribute-condition`，限定僅允許 `brionac626/member-service` 且宣告 `environment: prod` 的 workflow 換取憑證。

```bash
gcloud iam workload-identity-pools create "${WIF_POOL}" \
  --location="global" \
  --display-name="GitHub Actions Pool"

gcloud iam workload-identity-pools providers create-oidc "${WIF_PROVIDER}" \
  --location="global" \
  --workload-identity-pool="${WIF_POOL}" \
  --display-name="GitHub OIDC Provider" \
  --issuer-uri="https://token.actions.githubusercontent.com" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.environment=assertion.environment" \
  --attribute-condition="assertion.repository == '${GITHUB_REPO}' && assertion.environment == 'prod'"

gcloud iam service-accounts add-iam-policy-binding "${DEPLOYER_SA}" \
  --role="roles/iam.workloadIdentityUser" \
  --member="principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${WIF_POOL}/attribute.repository/${GITHUB_REPO}"

# 取得填入 GitHub Variable GCP_WIF_PROVIDER 的完整資源名稱：
gcloud iam workload-identity-pools providers describe "${WIF_PROVIDER}" \
  --location="global" \
  --workload-identity-pool="${WIF_POOL}" \
  --format='value(name)'
```

---

## 3. 產生金鑰並寫入 GCP Secret Manager

先產生 Ed25519 私鑰與隨機 `OTP_PEPPER`：

```bash
# 1. 產生 Ed25519 PKCS#8 私鑰（直接保留原始多行 PEM，無須轉單行 \n）
openssl genpkey -algorithm ED25519 -out /tmp/ed25519-private.pem

# 2. 產生 OTP Pepper (64 hex chars = 32 bytes)
OTP_PEPPER_VAL="$(openssl rand -hex 32)"
```

建立 6 個 Secret（執行前請替換佔位值），並授權 Cloud Run Runtime SA 讀取：

> Cloud Run 掛載 Secret Manager **原生支援多行**；直接以 `--data-file=/tmp/ed25519-private.pem` 寫入原始 PEM，可避免手動轉單行時發生雙重跳脫（`\\n`）或引號殘留，導致啟動出現 `failed to decode PEM block`。

```bash
printf '%s' "postgres://<NEON_POOLED_URL_WITH_-pooler>" | gcloud secrets create member-prod-db-url --data-file=-
gcloud secrets create member-prod-jwt-key --data-file=/tmp/ed25519-private.pem
printf '%s' "${OTP_PEPPER_VAL}"                       | gcloud secrets create member-prod-otp-pepper --data-file=-
printf '%s' "<RESEND_API_KEY>"                        | gcloud secrets create member-prod-resend-key --data-file=-
printf '%s' "<GOOGLE_CLIENT_SECRET>"                  | gcloud secrets create member-prod-google-secret --data-file=-
printf '%s' "<你的管理員小寫Email>"                     | gcloud secrets create member-prod-bootstrap-admins --data-file=-

# 授權 Cloud Run Runtime SA 讀取這些 Secret（否則部署後啟動會 Permission Denied）
for SECRET in \
  member-prod-db-url \
  member-prod-jwt-key \
  member-prod-otp-pepper \
  member-prod-resend-key \
  member-prod-google-secret \
  member-prod-bootstrap-admins; do
  gcloud secrets add-iam-policy-binding "${SECRET}" \
    --member="serviceAccount:${RUNTIME_SA}" \
    --role="roles/secretmanager.secretAccessor"
done

# 清除本地暫存私鑰
rm -f /tmp/ed25519-private.pem
unset OTP_PEPPER_VAL
```

> 若之後要更新 Secret，一般字串請使用 `printf '%s' "<新值>" | gcloud secrets versions add <SECRET_NAME> --data-file=-`；若要更新 JWT 私鑰，請直接用 `gcloud secrets versions add member-prod-jwt-key --data-file=/path/to/ed25519-private.pem`。

---

## 4. GitHub Environments (`prod`) 設定

請分別在兩個 Repo 的 **Settings → Environments → New environment** 建立名為 **`prod`** 的環境，並在 **Deployment branches and tags** 選 **Selected branches and tags**，新增：

* Tag pattern：`v*`
* （選配）Branch：`main`（若需要從 `main` 手動觸發 `workflow_dispatch`）

### 4.1 `brionac626/member-service` (`prod` Environment)

| 類型 | 名稱 | 值 / 說明 |
| :--- | :--- | :--- |
| **Secret** | `DATABASE_DIRECT_URL` | Neon **Direct** 連線字串（主機名稱**不含** `-pooler`），僅用於 Migration |
| **Variable** | `GCP_WIF_PROVIDER` | 步驟 2.3 產出的完整 provider 資源名稱 |
| **Variable** | `GCP_DEPLOYER_SA` | `github-deployer@<PROJECT_ID>.iam.gserviceaccount.com` |
| **Variable** | `ARTIFACT_REGISTRY_IMAGE` | `asia-southeast1-docker.pkg.dev/<PROJECT_ID>/member-service/member-service` |
| **Variable** | `CLOUD_RUN_SERVICE` | `member-service` |
| **Variable** | `EMAIL_FROM` | 無自訂網域時填 `Member Service <onboarding@resend.dev>` |
| **Variable** | `JWT_KEY_ID` | 例：`prod-key-2026-12` |
| **Variable** | `JWT_ISSUER` | `https://<cloud-run-url>`（首次部署取得後回填） |
| **Variable** | `CORS_ALLOWED_ORIGINS` | `https://<project>.pages.dev` |
| **Variable** | `OAUTH_ALLOWED_REDIRECT_URIS` | `https://<project>.pages.dev/auth/callback` |
| **Variable** | `GOOGLE_CLIENT_ID` | Google OAuth Client ID |
| **Variable** | `GOOGLE_REDIRECT_URL` | `https://<cloud-run-url>/v1/auth/oauth/google/callback`（首次部署取得後回填） |

### 4.2 `brionac626/member-web-mvp` (`prod` Environment)

先至 Cloudflare 建立 API Token（**My Profile → API Tokens → Create Custom Token**），權限只需：

* `Account` → `Cloudflare Pages` → `Edit`

並於 Cloudflare Dashboard 先建立空的 Pages 專案（名稱例如 `member-web-mvp`），確認其 `*.pages.dev` 網址與 **Account ID**：

| 類型 | 名稱 | 值 / 說明 |
| :--- | :--- | :--- |
| **Secret** | `CLOUDFLARE_API_TOKEN` | 上述最小權限 API Token |
| **Secret** | `CLOUDFLARE_ACCOUNT_ID` | Cloudflare Account ID |
| **Variable** | `CF_PAGES_PROJECT` | Cloudflare Pages 專案名稱（例：`member-web-mvp`） |
| **Variable** | `PROD_FRONTEND_URL` | 固定網址（例：`https://member-web-mvp.pages.dev`） |

另外在 **Cloudflare Dashboard → Workers & Pages → `<你的專案>` → Settings → Variables and Secrets（Production）** 設定：

* `MEMBER_API_ORIGIN` = `https://<cloud-run-url>`（不要加結尾斜線）

> **注意**：`deploy-prod.yml` 固定帶入 `--branch=main`，確保每次推送 `v*` tag 都更新 Production 網址而非產生臨時 preview 網址；同時直接呼叫 `npx --yes wrangler@4` 而非 `cloudflare/wrangler-action`，以避免 action 動態執行 `pnpm add` 時在 `pnpm@12` 下觸發 `workerd` 的 `ERR_PNPM_IGNORED_BUILDS` 錯誤。

---

## 5. Google OAuth Console 與首次上線回填順序

1. **先建好**：Neon DB、GCP Artifact Registry / WIF / Secret Manager、Cloudflare Pages 空專案（取得 `https://<project>.pages.dev`）。
2. **先填佔位值並推後端第一個 tag**：
   ```bash
   # 於 member-service
   git tag v0.1.0 && git push origin v0.1.0
   ```
   完成後從 GitHub Actions output 或 Cloud Run 主控台取得 **`https://<cloud-run-url>`**。
3. **回填交叉參照網址**：
   * **`member-service` GitHub `prod` Variables**：更新 `JWT_ISSUER`、`GOOGLE_REDIRECT_URL`。
   * **Google Cloud Console → APIs & Services → Credentials → OAuth 2.0 Client**：新增 Authorized redirect URI `https://<cloud-run-url>/v1/auth/oauth/google/callback`。
   * **Cloudflare Pages → Settings → Variables (Production)**：新增/更新 `MEMBER_API_ORIGIN=https://<cloud-run-url>`。
4. **生效與部署前端**：
   * 在 `member-service` 的 GitHub Actions 手動重跑一次 `Deploy Prod (Cloud Run)`（`workflow_dispatch`），套用正確的 `JWT_ISSUER` 與 `GOOGLE_REDIRECT_URL`。
   * 在 `member-web-mvp` 推送第一個 tag：
     ```bash
     git tag v0.1.0 && git push origin v0.1.0
     ```
   * 確認 workflow 內建的 Smoke Test（`<pages-url>/api/health`）回傳 `status: "ok"` 且 `database: "ok"`。

---

## 6. 上線後注意事項

* **Resend 無自訂網域限制**：`onboarding@resend.dev` 僅能寄信給 Resend 帳號擁有者本人驗證過的信箱；其他測試帳號可改用 Google OAuth 登入。未來綁定自訂網域後，只需在 Resend 完成 DNS 驗證並更新 `EMAIL_FROM`。
* **快速驗證清單**：開啟 `https://<project>.pages.dev/login`，驗證 Email OTP 登入、Google OAuth 登入、DevTools 中的 `refresh_token` Cookie（`HttpOnly`、`Secure`、`SameSite=Lax`、`Path=/api/v1/auth`）、F5 重整頁面自動續期、管理員專區 `/admin/users` 與 `/admin/audit-logs`，以及登出清除 Cookie。
* **回滾方式**：`member-service` 可直接在 Cloud Run 切換至前一版 revision（或重跑舊 tag）；`member-web-mvp` 可於 Cloudflare Pages Dashboard 一鍵 rollback 至前一版 deployment。
