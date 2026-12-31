/* Shared GitHub Private Repo sync + SWR cache + Settings UI + PWA registration for webapp-signage */
(function (global) {
  "use strict";

  const CONFIG_KEY = "personal_signage_github_config_v1";
  const CACHE_KEYS = {
    board: "personal_signage_cache_board_v1",
    themes: "personal_signage_cache_themes_v1",
    feedback: "personal_signage_cache_feedback_v1"
  };
  const PENDING_KEY = "personal_signage_pending_feedback_v1";
  const MAX_FEEDBACK_ITEMS = 500;
  const MAX_PENDING_ITEMS = 100;
  const DEFAULT_CONFIG = {
    owner: "",
    repo: "",
    branch: "main",
    token: ""
  };
  const API_HEADERS_BASE = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28"
  };

  let modalHandlers = {
    onSaved: null,
    onCleared: null
  };
  let modalOpen = false;
  let flushInFlight = null;

  function readLS(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeLS(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  function removeLS(key) {
    try {
      localStorage.removeItem(key);
    } catch {}
  }

  function getConfig() {
    const saved = readLS(CONFIG_KEY, null);
    if (!saved || typeof saved !== "object") {
      return { ...DEFAULT_CONFIG };
    }
    return {
      owner: String(saved.owner || DEFAULT_CONFIG.owner).trim(),
      repo: String(saved.repo || DEFAULT_CONFIG.repo).trim(),
      branch: String(saved.branch || DEFAULT_CONFIG.branch).trim() || "main",
      token: String(saved.token || "").trim()
    };
  }

  function saveConfig(next) {
    const normalized = {
      owner: String(next.owner || "").trim(),
      repo: String(next.repo || "").trim(),
      branch: String(next.branch || "main").trim() || "main",
      token: String(next.token || "").trim()
    };
    writeLS(CONFIG_KEY, normalized);
    return normalized;
  }

  function clearConfig() {
    removeLS(CONFIG_KEY);
  }

  function isGitHubConfigured(cfg = getConfig()) {
    return Boolean(cfg.owner && cfg.repo && cfg.token);
  }

  function getCache(kind) {
    const key = CACHE_KEYS[kind];
    if (!key) return null;
    const entry = readLS(key, null);
    if (!entry || typeof entry !== "object" || !("data" in entry)) return null;
    return entry;
  }

  function setCache(kind, data, meta = {}) {
    const key = CACHE_KEYS[kind];
    if (!key) return;
    writeLS(key, {
      data,
      sha: meta.sha || null,
      fetchedAt: meta.fetchedAt || new Date().toISOString(),
      source: meta.source || "github"
    });
  }

  function clearAllCaches() {
    Object.values(CACHE_KEYS).forEach(removeLS);
  }

  function getPendingQueue() {
    const q = readLS(PENDING_KEY, []);
    return Array.isArray(q) ? q : [];
  }

  function savePendingQueue(queue) {
    writeLS(PENDING_KEY, queue.slice(-MAX_PENDING_ITEMS));
  }

  function enqueuePending(op) {
    const queue = getPendingQueue();
    if (op.op === "undo") {
      // If undoing a queued add that hasn't been pushed yet, cancel it directly.
      const idx = queue.findIndex((item) => item.op === "add" && item.entry && item.entry.id === op.id);
      if (idx !== -1) {
        queue.splice(idx, 1);
        savePendingQueue(queue);
        return queue;
      }
      if (!queue.some((item) => item.op === "undo" && item.id === op.id)) {
        queue.push({ op: "undo", id: op.id, ts: new Date().toISOString() });
      }
    } else if (op.op === "add" && op.entry) {
      if (!queue.some((item) => item.op === "add" && item.entry && item.entry.id === op.entry.id)) {
        queue.push({ op: "add", entry: op.entry, ts: new Date().toISOString() });
      }
    }
    savePendingQueue(queue);
    return queue;
  }

  function applyPendingToList(baseList) {
    let list = Array.isArray(baseList) ? baseList.slice() : [];
    const queue = getPendingQueue();
    for (const item of queue) {
      if (item.op === "add" && item.entry) {
        list = [item.entry, ...list.filter((x) => x && x.id !== item.entry.id)].slice(0, MAX_FEEDBACK_ITEMS);
      } else if (item.op === "undo" && item.id) {
        list = list.filter((x) => x && x.id !== item.id);
      }
    }
    return list;
  }

  function encodePath(filePath) {
    return String(filePath)
      .split("/")
      .map((part) => encodeURIComponent(part))
      .join("/");
  }

  function base64ToUtf8(b64) {
    const cleaned = String(b64 || "").replace(/\s+/g, "");
    const bin = atob(cleaned);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new TextDecoder("utf-8").decode(bytes);
  }

  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(String(str));
    let bin = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const chunk = bytes.subarray(i, i + chunkSize);
      bin += String.fromCharCode.apply(null, chunk);
    }
    return btoa(bin);
  }

  function makeGitHubError(status, bodyText) {
    let apiMsg = "";
    try {
      const parsed = JSON.parse(bodyText || "{}");
      apiMsg = parsed.message || "";
    } catch {}
    const err = new Error(apiMsg || `GitHub API HTTP ${status}`);
    err.status = status;
    err.apiMessage = apiMsg;
    return err;
  }

  function describeGitHubError(err) {
    const status = err && err.status;
    if (status === 401) {
      return "認証エラー (401): PAT の値または有効期限を確認してください";
    }
    if (status === 403) {
      return "権限/制限エラー (403): PAT の対象リポと Contents 権限を確認してください";
    }
    if (status === 404) {
      return "リポ・ブランチ・ファイルが見つかりません (404)";
    }
    if (status === 409 || status === 422) {
      return "競合エラー: 他端末やAIの更新と重なりました";
    }
    return (err && err.message) || "通信に失敗しました";
  }

  async function githubFetch(url, cfg, options = {}) {
    const headers = {
      ...API_HEADERS_BASE,
      Authorization: `Bearer ${cfg.token}`,
      ...(options.headers || {})
    };
    const res = await fetch(url, {
      ...options,
      headers,
      cache: "no-store"
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw makeGitHubError(res.status, text);
    }
    return res.json();
  }

  async function readGitHubJson(filePath, cfg = getConfig(), options = {}) {
    const base = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`;
    const url = `${base}/contents/${encodePath(filePath)}?ref=${encodeURIComponent(cfg.branch || "main")}`;
    let meta;
    try {
      meta = await githubFetch(url, cfg);
    } catch (err) {
      if (err.status === 404 && options.allowMissing) {
        return { data: options.fallbackValue, sha: null, missing: true };
      }
      throw err;
    }

    let rawText = "";
    if (typeof meta.content === "string" && meta.encoding === "base64") {
      rawText = base64ToUtf8(meta.content);
    } else if (meta.sha) {
      // Fallback for files > 1MB where Contents API omits inline content.
      const blob = await githubFetch(`${base}/git/blobs/${encodeURIComponent(meta.sha)}`, cfg);
      rawText = base64ToUtf8(blob.content || "");
    } else {
      throw new Error(`${filePath} の内容を取得できませんでした`);
    }

    const parsed = JSON.parse(rawText);
    return { data: parsed, sha: meta.sha || null, missing: false };
  }

  async function writeGitHubJson(filePath, value, sha, message, cfg = getConfig()) {
    const base = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`;
    const url = `${base}/contents/${encodePath(filePath)}`;
    const payload = {
      message,
      content: utf8ToBase64(JSON.stringify(value, null, 2) + "\n"),
      branch: cfg.branch || "main"
    };
    if (sha) payload.sha = sha;

    const result = await githubFetch(url, cfg, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    return { sha: result && result.content ? result.content.sha || null : null };
  }

  async function fetchLocalJson(relUrl) {
    const sep = relUrl.includes("?") ? "&" : "?";
    const res = await fetch(`${relUrl}${sep}t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  async function loadJsonResource(kind, filePath, localUrl, options = {}) {
    const cfg = getConfig();
    if (isGitHubConfigured(cfg)) {
      try {
        const res = await readGitHubJson(filePath, cfg, options);
        setCache(kind, res.data, { sha: res.sha, source: "github" });
        return {
          ok: true,
          data: res.data,
          sha: res.sha,
          source: "github",
          needsSetup: false,
          error: null
        };
      } catch (err) {
        const cached = getCache(kind);
        return {
          ok: false,
          data: cached ? cached.data : options.fallbackValue ?? null,
          sha: cached ? cached.sha : null,
          source: cached ? "cache" : "none",
          needsSetup: false,
          error: describeGitHubError(err),
          authError: err && (err.status === 401 || err.status === 403)
        };
      }
    }

    // Phased migration fallback (3-A): try relative local server endpoint if PAT is not set.
    try {
      const data = await fetchLocalJson(localUrl);
      setCache(kind, data, { sha: null, source: "local" });
      return {
        ok: true,
        data,
        sha: null,
        source: "local",
        needsSetup: false,
        error: null
      };
    } catch {
      const cached = getCache(kind);
      return {
        ok: false,
        data: cached ? cached.data : options.fallbackValue ?? null,
        sha: cached ? cached.sha : null,
        source: cached ? "cache" : "none",
        needsSetup: true,
        error: null
      };
    }
  }

  function loadBoard() {
    return loadJsonResource("board", "board.json", "./board.json", {
      fallbackValue: { cards: [], bench: [], hardDeadlines: [] }
    });
  }

  function loadThemes() {
    return loadJsonResource("themes", "themes.json", "./themes.json", {
      fallbackValue: { themes: [] }
    });
  }

  async function loadFeedback() {
    const cfg = getConfig();
    if (isGitHubConfigured(cfg)) {
      try {
        const res = await readGitHubJson("feedback.json", cfg, {
          allowMissing: true,
          fallbackValue: []
        });
        const baseList = Array.isArray(res.data) ? res.data : [];
        setCache("feedback", baseList, { sha: res.sha, source: "github" });
        return {
          ok: true,
          data: applyPendingToList(baseList),
          sha: res.sha,
          source: "github",
          pendingCount: getPendingQueue().length,
          error: null
        };
      } catch (err) {
        const cached = getCache("feedback");
        const baseList = cached && Array.isArray(cached.data) ? cached.data : [];
        return {
          ok: false,
          data: applyPendingToList(baseList),
          sha: cached ? cached.sha : null,
          source: cached ? "cache" : "none",
          pendingCount: getPendingQueue().length,
          error: describeGitHubError(err)
        };
      }
    }

    // Local server.mjs fallback
    try {
      const data = await fetchLocalJson("./api/feedback");
      const list = Array.isArray(data) ? data : [];
      setCache("feedback", list, { sha: null, source: "local" });
      return {
        ok: true,
        data: list,
        sha: null,
        source: "local",
        pendingCount: 0,
        error: null
      };
    } catch {
      const cached = getCache("feedback");
      const list = cached && Array.isArray(cached.data) ? cached.data : [];
      return {
        ok: false,
        data: list,
        sha: null,
        source: cached ? "cache" : "none",
        pendingCount: getPendingQueue().length,
        error: null
      };
    }
  }

  function applyOpToList(list, op) {
    const current = Array.isArray(list) ? list : [];
    if (op.op === "add" && op.entry) {
      return [op.entry, ...current.filter((item) => item && item.id !== op.entry.id)].slice(0, MAX_FEEDBACK_ITEMS);
    }
    if (op.op === "undo" && op.id) {
      return current.filter((item) => item && item.id !== op.id);
    }
    return current;
  }

  async function commitFeedbackOpToGitHub(op, cfg = getConfig()) {
    const maxAttempts = 3;
    let lastErr = null;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        const current = await readGitHubJson("feedback.json", cfg, {
          allowMissing: true,
          fallbackValue: []
        });
        const nextList = applyOpToList(current.data, op);
        const msg =
          op.op === "add"
            ? `chore(feedback): ${op.entry.action} ${op.entry.cardId}`
            : `chore(feedback): undo ${op.id}`;
        const written = await writeGitHubJson("feedback.json", nextList, current.sha, msg, cfg);
        setCache("feedback", nextList, { sha: written.sha, source: "github" });
        return { ok: true, data: nextList, sha: written.sha };
      } catch (err) {
        lastErr = err;
        if (err && (err.status === 409 || err.status === 422) && attempt < maxAttempts - 1) {
          continue;
        }
        break;
      }
    }
    return {
      ok: false,
      error: describeGitHubError(lastErr),
      authError: Boolean(lastErr && (lastErr.status === 401 || lastErr.status === 403))
    };
  }

  async function recordFeedback(payload) {
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      ts: new Date().toISOString(),
      cardId: String(payload.cardId || "").slice(0, 120),
      agent: String(payload.agent || "").slice(0, 60),
      hookType: String(payload.hookType || "").slice(0, 80),
      headline: String(payload.headline || "").slice(0, 200),
      action: String(payload.action || ""),
      label: String(payload.label || payload.action || "").slice(0, 40)
    };

    const cfg = getConfig();
    if (isGitHubConfigured(cfg)) {
      const res = await commitFeedbackOpToGitHub({ op: "add", entry }, cfg);
      if (res.ok) {
        return {
          ok: true,
          entry,
          list: applyPendingToList(res.data),
          destination: "github",
          pendingCount: getPendingQueue().length
        };
      }
      enqueuePending({ op: "add", entry });
      return {
        ok: false,
        queued: true,
        entry,
        destination: "queued",
        error: res.error,
        authError: res.authError,
        pendingCount: getPendingQueue().length
      };
    }

    // Fallback to local server.mjs API
    try {
      const res = await fetch("./api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      return {
        ok: true,
        entry: data.entry || entry,
        destination: "local",
        pendingCount: 0
      };
    } catch {
      return {
        ok: false,
        queued: false,
        entry,
        destination: "browser",
        pendingCount: getPendingQueue().length
      };
    }
  }

  async function undoFeedback(id) {
    const cfg = getConfig();
    if (isGitHubConfigured(cfg)) {
      // Check if it only exists in the pending queue first
      const queue = getPendingQueue();
      const pendingIdx = queue.findIndex((item) => item.op === "add" && item.entry && item.entry.id === id);
      if (pendingIdx !== -1) {
        queue.splice(pendingIdx, 1);
        savePendingQueue(queue);
        return { ok: true, destination: "queued-cancelled", pendingCount: queue.length };
      }

      const res = await commitFeedbackOpToGitHub({ op: "undo", id }, cfg);
      if (res.ok) {
        return {
          ok: true,
          list: applyPendingToList(res.data),
          destination: "github",
          pendingCount: getPendingQueue().length
        };
      }
      enqueuePending({ op: "undo", id });
      return {
        ok: false,
        queued: true,
        destination: "queued",
        error: res.error,
        authError: res.authError,
        pendingCount: getPendingQueue().length
      };
    }

    try {
      const res = await fetch("./api/feedback/undo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return { ok: true, destination: "local", pendingCount: 0 };
    } catch {
      return { ok: false, destination: "browser", pendingCount: getPendingQueue().length };
    }
  }

  async function flushPendingFeedback() {
    if (flushInFlight) return flushInFlight;
    const cfg = getConfig();
    if (!isGitHubConfigured(cfg)) return { flushed: 0, remaining: getPendingQueue().length };
    const initialQueue = getPendingQueue();
    if (!initialQueue.length) return { flushed: 0, remaining: 0 };

    flushInFlight = (async () => {
      let flushed = 0;
      let queue = getPendingQueue();
      while (queue.length > 0) {
        const op = queue[0];
        const res = await commitFeedbackOpToGitHub(op, cfg);
        if (!res.ok) {
          return { flushed, remaining: queue.length, error: res.error, authError: res.authError };
        }
        queue = getPendingQueue().slice(1);
        savePendingQueue(queue);
        flushed += 1;
      }
      return { flushed, remaining: 0, error: null };
    })();

    try {
      return await flushInFlight;
    } finally {
      flushInFlight = null;
    }
  }

  async function testConnection(candidate) {
    const cfg = {
      owner: String(candidate.owner || "").trim(),
      repo: String(candidate.repo || "").trim(),
      branch: String(candidate.branch || "main").trim() || "main",
      token: String(candidate.token || "").trim()
    };
    if (!cfg.owner || !cfg.repo || !cfg.token) {
      return { ok: false, message: "Owner・Repo・PAT をすべて入力してください" };
    }
    try {
      const repoUrl = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`;
      const repo = await githubFetch(repoUrl, cfg);
      const visibility = repo.private ? "Private" : "Public";
      const branch = cfg.branch || repo.default_branch || "main";
      cfg.branch = branch;

      const checks = [];
      for (const file of ["board.json", "themes.json", "feedback.json"]) {
        try {
          await readGitHubJson(file, cfg, { allowMissing: file === "feedback.json", fallbackValue: [] });
          checks.push(`${file}: OK`);
        } catch (err) {
          checks.push(`${file}: NG (${err.status || "err"})`);
        }
      }
      const pushNote = repo.permissions && repo.permissions.push === false
        ? "（※書込不可: feedback.json の保存は端末キュー止まり）"
        : "";
      return {
        ok: true,
        message: `接続成功: ${repo.full_name} (${visibility} / ${branch}) — ${checks.join(" · ")}${pushNote}`
      };
    } catch (err) {
      return { ok: false, message: describeGitHubError(err) };
    }
  }

  function injectModalStyles() {
    if (document.getElementById("signage-sync-style")) return;
    const style = document.createElement("style");
    style.id = "signage-sync-style";
    style.textContent = `
      .sync-overlay {
        position: fixed;
        inset: 0;
        z-index: 60;
        background: rgba(0, 0, 0, 0.74);
        display: none;
        align-items: center;
        justify-content: center;
        padding: 16px;
      }
      .sync-overlay.open { display: flex; }
      .sync-modal {
        width: min(560px, 100%);
        max-height: 92vh;
        overflow-y: auto;
        background: var(--s-modal, #111111);
        border: 1px solid var(--s-tag-border, #333333);
        border-radius: 18px;
        padding: 20px 22px;
        display: flex;
        flex-direction: column;
        gap: 14px;
        color: inherit;
        font-family: var(--font-sans, sans-serif);
      }
      .sync-head {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
      }
      .sync-title {
        font-size: 19px;
        font-weight: 700;
        margin: 0;
      }
      .sync-sub {
        font-size: 12px;
        color: var(--s-muted, #9CA3AF);
        margin-top: 4px;
        line-height: 1.45;
      }
      .sync-close {
        background: transparent;
        border: 1px solid var(--s-tag-border, #333333);
        color: var(--s-muted, #9CA3AF);
        width: 34px;
        height: 34px;
        border-radius: 9px;
        font-size: 16px;
        cursor: pointer;
        flex-shrink: 0;
      }
      .sync-field-grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px;
      }
      @media (max-width: 520px) {
        .sync-field-grid { grid-template-columns: 1fr; }
      }
      .sync-field {
        display: flex;
        flex-direction: column;
        gap: 5px;
      }
      .sync-field label {
        font-size: 12px;
        font-weight: 700;
        color: var(--s-muted, #9CA3AF);
      }
      .sync-input-row {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      .sync-input {
        width: 100%;
        background: var(--s-tag-bg, #141414);
        color: inherit;
        border: 1px solid var(--s-tag-border, #333333);
        border-radius: 10px;
        padding: 10px 12px;
        font-size: 14px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      }
      .sync-input:focus {
        outline: 1px solid var(--s-muted, #9CA3AF);
      }
      .sync-btn-row {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        align-items: center;
      }
      .sync-btn {
        background: var(--s-tag-bg, #141414);
        color: inherit;
        border: 1px solid var(--s-tag-border, #333333);
        border-radius: 10px;
        padding: 9px 14px;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
      }
      .sync-btn.primary {
        background: #E5E7EB;
        color: #0A0A0A;
        border-color: #E5E7EB;
      }
      .display-eink .sync-btn.primary {
        background: #141413;
        color: #EAE8E1;
        border-color: #141413;
      }
      .display-night .sync-btn.primary {
        background: #8E6842;
        color: #090603;
        border-color: #8E6842;
      }
      .sync-btn.danger {
        color: var(--s-danger, #F87171);
        border-color: var(--s-danger, #F87171);
      }
      .sync-status {
        font-size: 12px;
        line-height: 1.5;
        padding: 9px 12px;
        border-radius: 10px;
        border: 1px solid var(--s-border, #262626);
        background: var(--s-tag-bg, #141414);
        color: var(--s-muted, #9CA3AF);
        white-space: pre-wrap;
        word-break: break-word;
      }
      .sync-status.ok {
        color: var(--s-ok, #34D399);
        border-color: var(--s-ok, #34D399);
      }
      .sync-status.err {
        color: var(--s-danger, #F87171);
        border-color: var(--s-danger, #F87171);
      }
      .sync-foot {
        font-size: 11px;
        color: var(--s-dim, #6B7280);
        border-top: 1px solid var(--s-border, #262626);
        padding-top: 10px;
        line-height: 1.5;
      }
      .sync-setup-card {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        text-align: center;
        gap: 14px;
        padding: 28px 20px;
        border: 1px dashed var(--s-tag-border, #333333);
        border-radius: 16px;
        background: var(--s-tag-bg, #141414);
        max-width: 560px;
        margin: auto;
      }
      .sync-setup-title {
        font-size: 20px;
        font-weight: 700;
      }
      .sync-setup-desc {
        font-size: 14px;
        color: var(--s-muted, #9CA3AF);
        line-height: 1.55;
      }
    `;
    document.head.appendChild(style);
  }

  function ensureModalElement() {
    injectModalStyles();
    let overlay = document.getElementById("signage-sync-overlay");
    if (overlay) return overlay;

    const host = document.getElementById("signage") || document.getElementById("app") || document.body;
    overlay = document.createElement("div");
    overlay.id = "signage-sync-overlay";
    overlay.className = "sync-overlay";
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) closeSettings();
    });

    const box = document.createElement("div");
    box.className = "sync-modal";

    // Header
    const head = document.createElement("div");
    head.className = "sync-head";
    const headText = document.createElement("div");
    const title = document.createElement("h2");
    title.className = "sync-title";
    title.textContent = "GitHub 連携・同期設定";
    const sub = document.createElement("div");
    sub.className = "sync-sub";
    sub.textContent = "Fine-grained PAT はこの端末の localStorage のみに保存され、ブラウザから GitHub API へ直接通信します（中継サーバなし）。";
    headText.append(title, sub);
    const closeBtn = document.createElement("button");
    closeBtn.className = "sync-close";
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "閉じる");
    closeBtn.textContent = "✕";
    closeBtn.addEventListener("click", closeSettings);
    head.append(headText, closeBtn);

    // Owner / Repo row
    const grid = document.createElement("div");
    grid.className = "sync-field-grid";

    const ownerField = makeField("GitHub Owner", "sync-owner", "text", "your-username");
    const repoField = makeField("Private Repo 名", "sync-repo", "text", "signage-data");
    grid.append(ownerField.wrap, repoField.wrap);

    const branchField = makeField("Branch", "sync-branch", "text", "main");

    // Token field with toggle
    const tokenWrap = document.createElement("div");
    tokenWrap.className = "sync-field";
    const tokenLabel = document.createElement("label");
    tokenLabel.htmlFor = "sync-token";
    tokenLabel.textContent = "GitHub Fine-grained PAT（Contents: Read and write）";
    const tokenRow = document.createElement("div");
    tokenRow.className = "sync-input-row";
    const tokenInput = document.createElement("input");
    tokenInput.id = "sync-token";
    tokenInput.className = "sync-input";
    tokenInput.type = "password";
    tokenInput.autocomplete = "off";
    tokenInput.spellcheck = false;
    tokenInput.placeholder = "github_pat_...";
    const toggleVisBtn = document.createElement("button");
    toggleVisBtn.type = "button";
    toggleVisBtn.className = "sync-btn";
    toggleVisBtn.style.whiteSpace = "nowrap";
    toggleVisBtn.textContent = "表示";
    toggleVisBtn.addEventListener("click", () => {
      const show = tokenInput.type === "password";
      tokenInput.type = show ? "text" : "password";
      toggleVisBtn.textContent = show ? "隠す" : "表示";
    });
    tokenRow.append(tokenInput, toggleVisBtn);
    tokenWrap.append(tokenLabel, tokenRow);

    // Status line
    const statusBox = document.createElement("div");
    statusBox.id = "sync-status-box";
    statusBox.className = "sync-status";

    // Primary actions
    const btnRow = document.createElement("div");
    btnRow.className = "sync-btn-row";

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "sync-btn primary";
    saveBtn.textContent = "保存して同期";
    saveBtn.addEventListener("click", async () => {
      const next = {
        owner: ownerField.input.value.trim(),
        repo: repoField.input.value.trim(),
        branch: branchField.input.value.trim() || "main",
        token: tokenInput.value.trim()
      };
      if (!next.owner || !next.repo || !next.token) {
        setStatus("Owner・Repo・PAT をすべて入力してください", "err");
        return;
      }
      saveConfig(next);
      setStatus("保存しました。GitHub から同期中…", "");
      closeSettings();
      if (typeof modalHandlers.onSaved === "function") {
        await modalHandlers.onSaved(next);
      }
    });

    const testBtn = document.createElement("button");
    testBtn.type = "button";
    testBtn.className = "sync-btn";
    testBtn.textContent = "接続テスト";
    testBtn.addEventListener("click", async () => {
      setStatus("GitHub API へ接続確認中…", "");
      const res = await testConnection({
        owner: ownerField.input.value,
        repo: repoField.input.value,
        branch: branchField.input.value,
        token: tokenInput.value
      });
      setStatus(res.message, res.ok ? "ok" : "err");
    });

    const flushBtn = document.createElement("button");
    flushBtn.id = "sync-flush-btn";
    flushBtn.type = "button";
    flushBtn.className = "sync-btn";
    flushBtn.style.display = "none";
    flushBtn.addEventListener("click", async () => {
      setStatus("未送信の学習ログを送信中…", "");
      const res = await flushPendingFeedback();
      updateFlushButton();
      if (res.remaining === 0) {
        setStatus(`未送信ログ ${res.flushed} 件を GitHub へ送信しました`, "ok");
        if (typeof modalHandlers.onSaved === "function") await modalHandlers.onSaved(getConfig());
      } else {
        setStatus(`送信失敗（残り ${res.remaining} 件）: ${res.error || ""}`, "err");
      }
    });

    btnRow.append(saveBtn, testBtn, flushBtn);

    // Secondary actions
    const subRow = document.createElement("div");
    subRow.className = "sync-btn-row";

    const clearCacheBtn = document.createElement("button");
    clearCacheBtn.type = "button";
    clearCacheBtn.className = "sync-btn";
    clearCacheBtn.textContent = "キャッシュ消去";
    clearCacheBtn.addEventListener("click", () => {
      clearAllCaches();
      setStatus("ローカルキャッシュ（SWR）を消去しました", "");
    });

    const clearCfgBtn = document.createElement("button");
    clearCfgBtn.type = "button";
    clearCfgBtn.className = "sync-btn danger";
    clearCfgBtn.textContent = "PAT設定を消去";
    clearCfgBtn.addEventListener("click", async () => {
      if (!confirm("この端末から GitHub PAT 設定を消去しますか？（リポジトリ側データは消えません）")) return;
      clearConfig();
      ownerField.input.value = DEFAULT_CONFIG.owner;
      repoField.input.value = DEFAULT_CONFIG.repo;
      branchField.input.value = DEFAULT_CONFIG.branch;
      tokenInput.value = "";
      setStatus("PAT設定を消去しました（未設定時はローカル fetch にフォールバックします）", "");
      if (typeof modalHandlers.onCleared === "function") {
        await modalHandlers.onCleared();
      }
    });

    subRow.append(clearCacheBtn, clearCfgBtn);

    const foot = document.createElement("div");
    foot.className = "sync-foot";
    foot.textContent = "PAT発行: GitHub Settings → Developer settings → Fine-grained tokens → Only select repositories (対象データリポ) → Repository permissions: Contents = Read and write。PWA化は Safari「共有 → ホーム画面に追加」。";

    box.append(head, grid, branchField.wrap, tokenWrap, statusBox, btnRow, subRow, foot);
    overlay.appendChild(box);
    host.appendChild(overlay);

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && modalOpen) closeSettings();
    });

    return overlay;
  }

  function makeField(labelText, id, type, placeholder) {
    const wrap = document.createElement("div");
    wrap.className = "sync-field";
    const label = document.createElement("label");
    label.htmlFor = id;
    label.textContent = labelText;
    const input = document.createElement("input");
    input.id = id;
    input.className = "sync-input";
    input.type = type;
    input.autocomplete = "off";
    input.spellcheck = false;
    input.placeholder = placeholder;
    wrap.append(label, input);
    return { wrap, input };
  }

  function setStatus(text, kind) {
    const box = document.getElementById("sync-status-box");
    if (!box) return;
    box.textContent = text;
    box.className = `sync-status${kind ? ` ${kind}` : ""}`;
  }

  function updateFlushButton() {
    const btn = document.getElementById("sync-flush-btn");
    if (!btn) return;
    const count = getPendingQueue().length;
    if (count > 0 && isGitHubConfigured()) {
      btn.style.display = "inline-block";
      btn.textContent = `未送信ログ送信 (${count})`;
    } else {
      btn.style.display = "none";
    }
  }

  function openSettings() {
    const overlay = ensureModalElement();
    const cfg = getConfig();
    document.getElementById("sync-owner").value = cfg.owner;
    document.getElementById("sync-repo").value = cfg.repo;
    document.getElementById("sync-branch").value = cfg.branch;
    document.getElementById("sync-token").value = cfg.token;
    document.getElementById("sync-token").type = "password";

    const pendingCount = getPendingQueue().length;
    if (isGitHubConfigured(cfg)) {
      const boardCache = getCache("board");
      const lastStamp = boardCache && boardCache.fetchedAt
        ? boardCache.fetchedAt.slice(5, 16).replace("T", " ")
        : "未取得";
      const pendingMsg = pendingCount ? ` / 未送信ログ ${pendingCount} 件` : "";
      setStatus(`接続先: ${cfg.owner}/${cfg.repo} (${cfg.branch}) · 最終同期 ${lastStamp}${pendingMsg}`, "");
    } else {
      setStatus("未設定（ローカル server.mjs がある場合は自動でフォールバックします）", "");
    }
    updateFlushButton();
    overlay.classList.add("open");
    modalOpen = true;
  }

  function closeSettings() {
    const overlay = document.getElementById("signage-sync-overlay");
    if (overlay) overlay.classList.remove("open");
    modalOpen = false;
  }

  function init(handlers = {}) {
    modalHandlers = { ...modalHandlers, ...handlers };
    injectModalStyles();
    if ("serviceWorker" in navigator) {
      const isLocal =
        location.hostname === "localhost" ||
        location.hostname === "127.0.0.1" ||
        location.hostname === "[::1]";
      if (location.protocol === "https:" || isLocal) {
        navigator.serviceWorker.register("./sw.js").catch(() => {});
      }
    }
  }

  global.SignageSync = {
    init,
    getConfig,
    saveConfig,
    clearConfig,
    isGitHubConfigured,
    getCache,
    getPendingCount: () => getPendingQueue().length,
    loadBoard,
    loadThemes,
    loadFeedback,
    recordFeedback,
    undoFeedback,
    flushPendingFeedback,
    testConnection,
    openSettings,
    closeSettings,
    clearAllCaches
  };
})(window);
