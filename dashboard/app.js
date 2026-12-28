(() => {
  const COLOR_SCHEME_KEY = "color-scheme";
  const metaColorScheme = document.querySelector('meta[name="color-scheme"]');

  function getSystemScheme() {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function getStoredScheme() {
    try {
      const value = localStorage.getItem(COLOR_SCHEME_KEY);
      return value === "light" || value === "dark" ? value : null;
    } catch {
      return null;
    }
  }

  function applyColorScheme(value) {
    if (!metaColorScheme) return;
    metaColorScheme.content = value === "light" || value === "dark" ? value : "light dark";
  }

  function toggleColorScheme() {
    const system = getSystemScheme();
    const currentRendered = getStoredScheme() ?? system;
    const target = currentRendered === "dark" ? "light" : "dark";

    try {
      if (target === system) {
        localStorage.removeItem(COLOR_SCHEME_KEY);
        applyColorScheme(null);
      } else {
        localStorage.setItem(COLOR_SCHEME_KEY, target);
        applyColorScheme(target);
      }
    } catch {
      applyColorScheme(target);
    }
  }

  const themeToggleBtn = document.getElementById("theme-toggle");
  if (themeToggleBtn) {
    themeToggleBtn.addEventListener("click", toggleColorScheme);
  }

  window.addEventListener("storage", (event) => {
    if (event.key === COLOR_SCHEME_KEY) {
      applyColorScheme(getStoredScheme());
    }
  });

  function statusBadge(status) {
    const map = {
      done: { label: "已完成", cls: "badge-ok" },
      active: { label: "運作中", cls: "badge-ok" },
      success: { label: "CI 通過", cls: "badge-ok" },
      in_progress: { label: "進行中", cls: "badge-info" },
      pending: { label: "待實作", cls: "badge-neutral" },
      planned: { label: "待建立", cls: "badge-warn" },
      none: { label: "尚無 CI", cls: "badge-neutral" },
      failure: { label: "CI 失敗", cls: "badge-danger" },
      "n/a": { label: "不適用", cls: "badge-neutral" },
    };
    const item = map[status] ?? { label: status || "未知", cls: "badge-neutral" };
    return `<span class="badge ${item.cls}">${escapeHtml(item.label)}</span>`;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatDate(iso) {
    if (!iso) return "尚未推送";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString("zh-TW", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }

  async function probeHealth(url, btn, statusEl) {
    btn.disabled = true;
    statusEl.textContent = "檢測中...";
    try {
      const resp = await fetch(url, { method: "GET" });
      if (resp.ok) {
        statusEl.innerHTML = `<span class="badge badge-ok">健康 (HTTP ${resp.status})</span>`;
      } else {
        statusEl.innerHTML = `<span class="badge badge-danger">異常 (HTTP ${resp.status})</span>`;
      }
    } catch {
      statusEl.innerHTML = `<span class="badge badge-warn">無法連線 / CORS 受限</span>`;
    } finally {
      btn.disabled = false;
    }
  }

  function renderKPIs(tracker, repoStatusData) {
    const totalTasks = tracker.milestones.length;
    const doneTasks = tracker.milestones.filter((m) => m.status === "done").length;
    const pct = totalTasks ? Math.round((doneTasks / totalTasks) * 100) : 0;

    document.getElementById("project-name").textContent = tracker.project.name;
    document.getElementById("project-subtitle").textContent = tracker.project.subtitle;
    document.getElementById("kpi-progress").textContent = `${pct}%`;
    document.getElementById("kpi-progress-bar").style.width = `${pct}%`;
    document.getElementById("kpi-progress-meta").textContent = `已完成 ${doneTasks} / ${totalTasks} 項里程碑任務`;

    const statuses = Object.values(repoStatusData.repos || {});
    const activeRepos = statuses.filter((r) => r.exists).length;
    document.getElementById("kpi-repos").textContent = `${activeRepos} / ${tracker.repos.length}`;
    document.getElementById("kpi-repos-meta").textContent = `同步時間：${formatDate(repoStatusData.syncedAt)}`;

    document.getElementById("kpi-endpoints").textContent = `${tracker.endpoints.length} 個`;
    document.getElementById("kpi-contract-version").textContent = `OpenAPI 3.1 • v${tracker.project.contractVersion}`;
    document.getElementById("footer-sync").textContent = `最後狀態同步：${formatDate(repoStatusData.syncedAt)}`;
  }

  function renderRepos(tracker, repoStatusData) {
    const container = document.getElementById("repo-grid");
    container.innerHTML = "";

    tracker.repos.forEach((repo) => {
      const live = (repoStatusData.repos && repoStatusData.repos[repo.fullName]) || {
        exists: false,
        state: "planned",
        visibility: repo.visibility,
        latestCommitSha: null,
        pushedAt: null,
        openIssues: 0,
        ciStatus: "planned",
      };

      const card = document.createElement("article");
      card.className = "repo-card";

      const stackHtml = repo.stack.map((s) => `<span class="stack-tag">${escapeHtml(s)}</span>`).join("");
      const healthAreaId = `health-${repo.id}`;

      card.innerHTML = `
        <div class="repo-card-top">
          <div>
            <h3 class="repo-name"><a href="${escapeHtml(repo.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(repo.name)}</a></h3>
            <p class="repo-role">${escapeHtml(repo.role)}</p>
          </div>
          <div class="repo-badges">
            <span class="badge badge-info">${escapeHtml(live.visibility || repo.visibility)}</span>
            ${statusBadge(live.state)}
          </div>
        </div>
        <div class="repo-meta-grid">
          <div class="repo-meta-item">
            <span>託管平台</span>
            <strong>${escapeHtml(repo.hosting)}</strong>
          </div>
          <div class="repo-meta-item">
            <span>CI 狀態</span>
            <strong>${statusBadge(live.ciStatus)}</strong>
          </div>
          <div class="repo-meta-item">
            <span>最新 Commit</span>
            <strong><code>${escapeHtml(live.latestCommitSha || "尚未建立")}</code></strong>
          </div>
          <div class="repo-meta-item">
            <span>Open Issues</span>
            <strong>${live.exists ? live.openIssues : "--"}</strong>
          </div>
        </div>
        <div class="repo-stack">${stackHtml}</div>
        <div class="repo-footer">
          <span id="${healthAreaId}" class="text-muted">${
            repo.healthcheckUrl ? "點擊檢測線上存活狀態" : "部署 URL 尚未設定"
          }</span>
          ${
            repo.healthcheckUrl
              ? `<button type="button" class="btn btn-sm" data-health-url="${escapeHtml(repo.healthcheckUrl)}" data-health-target="${healthAreaId}">檢測 /healthz</button>`
              : `<a class="btn btn-sm" href="${escapeHtml(repo.url)}" target="_blank" rel="noopener noreferrer">前往 Repo</a>`
          }
        </div>
      `;

      container.appendChild(card);
    });

    container.querySelectorAll("[data-health-url]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const url = btn.getAttribute("data-health-url");
        const target = document.getElementById(btn.getAttribute("data-health-target"));
        if (url && target) probeHealth(url, btn, target);
      });
    });
  }

  function renderMilestones(tracker, phaseFilter = "all") {
    const list = document.getElementById("milestone-list");
    const filtered =
      phaseFilter === "all"
        ? tracker.milestones
        : tracker.milestones.filter((m) => m.phase === phaseFilter);

    list.innerHTML = filtered
      .map(
        (m) => `
      <li class="milestone-item">
        <div class="milestone-main">
          ${statusBadge(m.status)}
          <div>
            <p class="milestone-title">${escapeHtml(m.title)}</p>
            <p class="milestone-sub">${escapeHtml(m.phaseLabel)} • <code>${escapeHtml(m.repo)}</code></p>
          </div>
        </div>
      </li>`
      )
      .join("");
  }

  function renderApiMatrix(tracker, groupFilter = "all") {
    const tbody = document.getElementById("api-matrix-body");
    const filtered =
      groupFilter === "all"
        ? tracker.endpoints
        : tracker.endpoints.filter((e) => e.group === groupFilter);

    tbody.innerHTML = filtered
      .map(
        (ep) => `
      <tr>
        <th scope="row">
          <span class="method-pill method-${escapeHtml(ep.method)}">${escapeHtml(ep.method)}</span>
          <code>${escapeHtml(ep.path)}</code>
        </th>
        <td>${escapeHtml(ep.group)}</td>
        <td>${escapeHtml(ep.roles)}</td>
        <td>${ep.audited ? '<span class="badge badge-info">同步寫入</span>' : '<span class="badge badge-neutral">否</span>'}</td>
        <td>${statusBadge(ep.contract)}</td>
        <td>${statusBadge(ep.backend)}</td>
        <td>${statusBadge(ep.frontend)}</td>
      </tr>`
      )
      .join("");
  }

  function renderDocs(tracker) {
    const grid = document.getElementById("docs-grid");
    const base = `https://github.com/${tracker.project.hubRepo}/blob/main/`;
    grid.innerHTML = tracker.docs
      .map(
        (doc) => `
      <a class="doc-card" href="${escapeHtml(base + doc.path)}" target="_blank" rel="noopener noreferrer">
        <p class="doc-card-title">${escapeHtml(doc.title)}</p>
        <p class="doc-card-desc">${escapeHtml(doc.desc)}</p>
        <p class="doc-card-path"><code>${escapeHtml(doc.path)}</code></p>
      </a>`
      )
      .join("");
  }

  function setupFilterGroup(selector, attr, onSelect) {
    const buttons = document.querySelectorAll(selector);
    buttons.forEach((btn) => {
      btn.addEventListener("click", () => {
        buttons.forEach((b) => {
          b.classList.remove("is-active");
          b.setAttribute("aria-pressed", "false");
        });
        btn.classList.add("is-active");
        btn.setAttribute("aria-pressed", "true");
        onSelect(btn.getAttribute(attr));
      });
    });
  }

  async function init() {
    try {
      const [trackerResp, statusResp] = await Promise.all([
        fetch("./data/tracker.json"),
        fetch("./data/repos-status.json"),
      ]);
      if (!trackerResp.ok) throw new Error("無法載入 tracker.json");
      const tracker = await trackerResp.json();
      const repoStatusData = statusResp.ok ? await statusResp.json() : { syncedAt: null, repos: {} };

      renderKPIs(tracker, repoStatusData);
      renderRepos(tracker, repoStatusData);
      renderMilestones(tracker, "all");
      renderApiMatrix(tracker, "all");
      renderDocs(tracker);

      setupFilterGroup("[data-phase]", "data-phase", (phase) => renderMilestones(tracker, phase));
      setupFilterGroup("[data-group]", "data-group", (group) => renderApiMatrix(tracker, group));
    } catch (err) {
      const grid = document.getElementById("repo-grid");
      if (grid) {
        grid.innerHTML = `<article class="repo-card"><p>載入追蹤資料失敗：${escapeHtml(err.message)}</p></article>`;
      }
    }
  }

  init();
})();
