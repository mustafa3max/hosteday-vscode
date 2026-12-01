import * as crypto from 'crypto';
import * as vscode from 'vscode';

/**
 * Renders the self-contained, CSP-protected HTML/CSS/JS UI for the
 * Hosteday In-Editor REST API Playground Webview.
 */
export function buildPlaygroundHtml(webview: vscode.Webview): string {
  const nonce = crypto.randomBytes(16).toString('base64');

  return /* html */ `<!DOCTYPE html>
<html lang="en" dir="ltr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta
    http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src ${webview.cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';"
  />
  <title>Hosteday API Playground</title>
  <style nonce="${nonce}">
    :root {
      --hd-emerald: #10B981;
      --hd-emerald-hover: #059669;
      --hd-emerald-pressed: #047857;
      --hd-emerald-soft: rgba(16, 185, 129, 0.14);
      --hd-get: #10B981;
      --hd-post: #F59E0B;
      --hd-put: #3B82F6;
      --hd-patch: #8B5CF6;
      --hd-delete: #EF4444;
      --radius: 6px;
    }

    * {
      box-sizing: border-box;
    }

    body {
      margin: 0;
      padding: 14px 16px 24px;
      font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, sans-serif);
      font-size: var(--vscode-font-size, 13px);
      color: var(--vscode-foreground);
      background-color: var(--vscode-editor-background);
      line-height: 1.45;
    }

    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding-bottom: 12px;
      margin-bottom: 14px;
      border-bottom: 1px solid var(--vscode-panel-border);
      flex-wrap: wrap;
    }

    .header-title {
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 600;
      font-size: 14px;
    }

    .env-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 2px 9px;
      border-radius: 999px;
      background: var(--hd-emerald-soft);
      color: var(--hd-emerald);
      font-size: 11px;
      font-weight: 600;
      border: 1px solid rgba(16, 185, 129, 0.3);
    }

    .base-url {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
    }

    .request-bar {
      display: grid;
      grid-template-columns: 110px 1fr auto;
      gap: 8px;
      margin-bottom: 10px;
    }

    .request-subbar {
      display: grid;
      grid-template-columns: 1fr 180px;
      gap: 8px;
      margin-bottom: 14px;
    }

    @media (max-width: 640px) {
      .request-bar,
      .request-subbar {
        grid-template-columns: 1fr;
      }
    }

    select,
    input[type="text"],
    input[type="email"],
    input[type="password"],
    input[type="number"],
    textarea {
      width: 100%;
      padding: 6px 9px;
      border-radius: var(--radius);
      border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      font-family: inherit;
      font-size: 12.5px;
      outline: none;
    }

    select:focus,
    input:focus,
    textarea:focus {
      border-color: var(--hd-emerald);
    }

    .method-select {
      font-weight: 700;
      letter-spacing: 0.4px;
    }

    .method-GET { color: var(--hd-get); }
    .method-POST { color: var(--hd-post); }
    .method-PUT { color: var(--hd-put); }
    .method-PATCH { color: var(--hd-patch); }
    .method-DELETE { color: var(--hd-delete); }

    .mono {
      font-family: var(--vscode-editor-font-family, monospace);
    }

    button {
      cursor: pointer;
      border: none;
      border-radius: var(--radius);
      padding: 6px 12px;
      font-family: inherit;
      font-size: 12.5px;
      font-weight: 500;
      transition: background 0.12s ease, opacity 0.12s ease;
    }

    .btn-primary {
      background: var(--hd-emerald);
      color: #ffffff;
      font-weight: 600;
      padding: 6px 16px;
      white-space: nowrap;
    }

    .btn-primary:hover {
      background: var(--hd-emerald-hover);
    }

    .btn-primary:active {
      background: var(--hd-emerald-pressed);
    }

    .btn-primary:disabled {
      opacity: 0.55;
      cursor: wait;
    }

    .btn-secondary {
      background: var(--vscode-button-secondaryBackground, rgba(128, 128, 128, 0.18));
      color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
      border: 1px solid var(--vscode-panel-border);
    }

    .btn-secondary:hover {
      background: var(--vscode-button-secondaryHoverBackground, rgba(128, 128, 128, 0.28));
    }

    .btn-sm {
      padding: 4px 9px;
      font-size: 11.5px;
    }

    .btn-danger {
      background: rgba(239, 68, 68, 0.14);
      color: #ef4444;
      border: 1px solid rgba(239, 68, 68, 0.3);
    }

    .tabs {
      display: flex;
      gap: 4px;
      border-bottom: 1px solid var(--vscode-panel-border);
      margin-bottom: 12px;
    }

    .tab-btn {
      background: transparent;
      color: var(--vscode-descriptionForeground);
      border-radius: var(--radius) var(--radius) 0 0;
      padding: 6px 12px;
      border-bottom: 2px solid transparent;
    }

    .tab-btn.active {
      color: var(--vscode-foreground);
      border-bottom-color: var(--hd-emerald);
      font-weight: 600;
    }

    .tab-panel {
      display: none;
      margin-bottom: 16px;
    }

    .tab-panel.active {
      display: block;
    }

    .toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 8px;
      flex-wrap: wrap;
    }

    .toolbar-group {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }

    textarea.json-editor {
      min-height: 150px;
      resize: vertical;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 12px;
      line-height: 1.5;
      tab-size: 2;
    }

    .query-grid {
      display: grid;
      grid-template-columns: 120px 1fr;
      gap: 8px;
      margin-bottom: 10px;
    }

    .field-label {
      display: block;
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
      margin-bottom: 4px;
      font-weight: 500;
    }

    .filter-row {
      display: grid;
      grid-template-columns: 1fr 1fr auto;
      gap: 6px;
      margin-bottom: 6px;
      align-items: center;
    }

    .card {
      padding: 10px 12px;
      border: 1px solid var(--vscode-panel-border);
      border-radius: var(--radius);
      background: var(--vscode-sideBar-background, rgba(128, 128, 128, 0.05));
      margin-bottom: 10px;
    }

    .card-title {
      font-size: 12px;
      font-weight: 600;
      margin-bottom: 8px;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }

    .login-grid {
      display: grid;
      grid-template-columns: 1fr 1fr auto;
      gap: 8px;
      align-items: end;
    }

    @media (max-width: 640px) {
      .login-grid {
        grid-template-columns: 1fr;
      }
    }

    .checkbox-row {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-bottom: 8px;
      font-size: 12px;
    }

    .response-section {
      border-top: 1px solid var(--vscode-panel-border);
      padding-top: 12px;
    }

    .response-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
      margin-bottom: 8px;
    }

    .meta-badges {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }

    .badge {
      display: inline-flex;
      align-items: center;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11.5px;
      font-weight: 600;
      font-family: var(--vscode-editor-font-family, monospace);
    }

    .badge-2xx { background: rgba(16, 185, 129, 0.16); color: #10B981; }
    .badge-3xx { background: rgba(59, 130, 246, 0.16); color: #3B82F6; }
    .badge-4xx { background: rgba(245, 158, 11, 0.16); color: #F59E0B; }
    .badge-5xx { background: rgba(239, 68, 68, 0.16); color: #EF4444; }
    .badge-neutral {
      background: rgba(128, 128, 128, 0.16);
      color: var(--vscode-descriptionForeground);
    }

    .final-url {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
      word-break: break-all;
      margin-bottom: 8px;
    }

    pre.response-viewer {
      margin: 0;
      padding: 12px;
      border-radius: var(--radius);
      border: 1px solid var(--vscode-panel-border);
      background: var(--vscode-textCodeBlock-background, rgba(0, 0, 0, 0.15));
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 12px;
      line-height: 1.5;
      overflow-x: auto;
      max-height: 420px;
      overflow-y: auto;
      white-space: pre-wrap;
      word-break: break-word;
    }

    .json-key { color: #10B981; }
    .json-string { color: #CE9178; }
    .json-number { color: #B5CEA8; }
    .json-boolean { color: #569CD6; font-weight: 600; }
    .json-null { color: #808080; font-style: italic; }

    .status-note {
      font-size: 11.5px;
      color: var(--vscode-descriptionForeground);
    }

    .status-note.ok { color: var(--hd-emerald); }
    .status-note.err { color: #EF4444; }

    .mono, .json-editor, .response-viewer, .base-url, .final-url, code,
    #pathInput, #resourceIdInput, #manualBearerInput, #loginEmailInput { direction: ltr; text-align: left; unicode-bidi: isolate; }
    .hidden { display: none !important; }
  </style>
</head>
<body>
  <div class="header">
    <div class="header-title">
      <span>Hosteday API Playground</span>
      <span id="envBadge" class="env-pill">Loading...</span>
    </div>
    <span id="baseUrlLabel" class="base-url"></span>
  </div>

  <!-- Top Request Bar -->
  <div class="request-bar">
    <select id="methodSelect" class="method-select method-GET" aria-label="HTTP Method">
      <option value="GET">GET</option>
      <option value="POST">POST</option>
      <option value="PUT">PUT</option>
      <option value="PATCH">PATCH</option>
      <option value="DELETE">DELETE</option>
    </select>
    <input
      id="pathInput"
      type="text"
      class="mono"
      placeholder="e.g. notes or notes/{id}"
      aria-label="Resource Path"
    />
    <button id="sendBtn" class="btn-primary" title="Send Request (Ctrl+Enter)">
      Send Request
    </button>
  </div>

  <!-- Table/Route Quick Selector & Resource ID -->
  <div class="request-subbar">
    <div>
      <label class="field-label" for="routePresetSelect">Table / Dynamic Route</label>
      <select id="routePresetSelect">
        <option value="">-- Select table or route --</option>
      </select>
    </div>
    <div id="resourceIdWrap">
      <label class="field-label" for="resourceIdInput">Resource ID ({id})</label>
      <input
        id="resourceIdInput"
        type="text"
        class="mono"
        placeholder="e.g. 1"
      />
    </div>
  </div>

  <!-- Request Configuration Tabs -->
  <div class="tabs" role="tablist">
    <button class="tab-btn active" data-tab="body" role="tab">Body (JSON)</button>
    <button class="tab-btn" data-tab="query" role="tab">Filters &amp; Query</button>
    <button class="tab-btn" data-tab="auth" role="tab">Auth &amp; Headers</button>
  </div>

  <!-- Tab 1: Body (JSON) -->
  <div id="tab-body" class="tab-panel active">
    <div class="toolbar">
      <span class="status-note" id="bodyHint">JSON payload sent with POST / PUT / PATCH requests</span>
      <div class="toolbar-group">
        <button id="autoFillBtn" class="btn-secondary btn-sm">Auto-Fill from Schema</button>
        <button id="formatJsonBtn" class="btn-secondary btn-sm">Format JSON</button>
      </div>
    </div>
    <textarea
      id="bodyEditor"
      class="json-editor"
      spellcheck="false"
      placeholder='{\n  "title": "sample_value"\n}'
    ></textarea>
  </div>

  <!-- Tab 2: Filters & Query -->
  <div id="tab-query" class="tab-panel">
    <div class="query-grid">
      <div>
        <label class="field-label" for="pageInput">page</label>
        <input id="pageInput" type="number" min="1" placeholder="1" />
      </div>
      <div>
        <label class="field-label" for="searchInput">search</label>
        <input id="searchInput" type="text" placeholder="Search keyword..." />
      </div>
    </div>

    <div class="toolbar">
      <span class="field-label" style="margin: 0;">Laravel Filters (<code>filters[column]=value</code>)</span>
      <button id="addFilterBtn" class="btn-secondary btn-sm">+ Add Filter</button>
    </div>
    <div id="filtersContainer"></div>
  </div>

  <!-- Tab 3: Auth & Headers -->
  <div id="tab-auth" class="tab-panel">
    <div class="card">
      <div class="card-title">
        <span>Project API Key</span>
        <span id="apiKeyStatus" class="badge badge-neutral">Checking...</span>
      </div>
      <div class="status-note">
        Automatically injected by Extension Host as <code id="apiKeyHeaderName">X-Api-Token</code> alongside <code>Accept: application/json</code>.
      </div>
    </div>

    <div class="card">
      <div class="card-title">
        <span>Tenant User Bearer Token</span>
        <span id="bearerStatus" class="badge badge-neutral">Not signed in</span>
      </div>
      <label class="checkbox-row">
        <input id="useBearerCheckbox" type="checkbox" checked />
        <span>Attach <code>Authorization: Bearer &lt;token&gt;</code> when available</span>
      </label>

      <div style="margin-bottom: 10px;">
        <label class="field-label" for="manualBearerInput">Manual Bearer Token (optional override)</label>
        <input
          id="manualBearerInput"
          type="password"
          class="mono"
          placeholder="Paste a tenant JWT / Sanctum token or use quick login below"
        />
      </div>

      <div class="field-label">Quick Login via <code>POST /api/auth/login</code></div>
      <div class="login-grid">
        <input id="loginEmailInput" type="email" placeholder="user@example.com" />
        <input id="loginPasswordInput" type="password" placeholder="Password" />
        <div class="toolbar-group">
          <button id="quickLoginBtn" class="btn-primary btn-sm">Sign In</button>
          <button id="clearTokenBtn" class="btn-danger btn-sm hidden">Clear</button>
        </div>
      </div>
      <div id="loginFeedback" class="status-note" style="margin-top: 6px;"></div>
    </div>
  </div>

  <!-- Response Viewer -->
  <div class="response-section">
    <div class="response-meta">
      <div class="meta-badges">
        <strong style="font-size: 13px;">Response</strong>
        <span id="statusBadge" class="badge badge-neutral">Ready</span>
        <span id="durationBadge" class="badge badge-neutral hidden">0 ms</span>
        <span id="sizeBadge" class="badge badge-neutral hidden">0 B</span>
      </div>
      <div class="toolbar-group">
        <button id="copyResponseBtn" class="btn-secondary btn-sm" disabled>Copy Response JSON</button>
        <button id="generateModelsBtn" class="btn-secondary btn-sm" disabled>Generate API Models</button>
        <button id="copySdkBtn" class="btn-secondary btn-sm" disabled>Copy as SDK Code</button>
      </div>
    </div>

    <div id="finalUrlDisplay" class="final-url"></div>
    <pre id="responseViewer" class="response-viewer">Click "Send Request" (or press Ctrl+Enter) to execute a live request against your Hosteday environment.</pre>
  </div>

  <script nonce="${nonce}">
    (function () {
      const vscode = acquireVsCodeApi();
      const tr = (key) => key;

      let state = {
        environmentName: '',
        apiBaseUrl: '',
        projectType: 'general',
        tables: [],
        routes: [],
        hasBearerToken: false,
        authenticatedUserId: null,
        lastResponseBody: '',
        lastSdkCode: '',
      };

      const $ = (id) => document.getElementById(id);

      const methodSelect = $('methodSelect');
      const pathInput = $('pathInput');
      const sendBtn = $('sendBtn');
      const routePresetSelect = $('routePresetSelect');
      const resourceIdInput = $('resourceIdInput');
      const resourceIdWrap = $('resourceIdWrap');
      const bodyEditor = $('bodyEditor');
      const pageInput = $('pageInput');
      const searchInput = $('searchInput');
      const filtersContainer = $('filtersContainer');
      const addFilterBtn = $('addFilterBtn');
      const autoFillBtn = $('autoFillBtn');
      const formatJsonBtn = $('formatJsonBtn');
      const useBearerCheckbox = $('useBearerCheckbox');
      const manualBearerInput = $('manualBearerInput');
      const loginEmailInput = $('loginEmailInput');
      const loginPasswordInput = $('loginPasswordInput');
      const quickLoginBtn = $('quickLoginBtn');
      const clearTokenBtn = $('clearTokenBtn');
      const loginFeedback = $('loginFeedback');
      const statusBadge = $('statusBadge');
      const durationBadge = $('durationBadge');
      const sizeBadge = $('sizeBadge');
      const finalUrlDisplay = $('finalUrlDisplay');
      const responseViewer = $('responseViewer');
      const copyResponseBtn = $('copyResponseBtn');
      const generateModelsBtn = $('generateModelsBtn');
      const copySdkBtn = $('copySdkBtn');

      // Tabs switching
      document.querySelectorAll('.tab-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const target = btn.getAttribute('data-tab');
          document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
          document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
          btn.classList.add('active');
          const panel = $('tab-' + target);
          if (panel) panel.classList.add('active');
        });
      });

      function updateMethodColor() {
        const m = methodSelect.value;
        methodSelect.className = 'method-select method-' + m;
        syncResourceIdVisibility();
      }

      function syncResourceIdVisibility() {
        const path = pathInput.value || '';
        const method = methodSelect.value;
        const needsId = path.includes('{id}') || path.includes(':id') || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
        resourceIdWrap.style.opacity = needsId ? '1' : '0.6';
      }

      methodSelect.addEventListener('change', () => {
        updateMethodColor();
        const method = methodSelect.value;
        if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
          if (!bodyEditor.value.trim()) {
            autoFillBodyFromSelectedTable();
          }
        }
      });

      pathInput.addEventListener('input', syncResourceIdVisibility);

      // Ctrl+Enter / Cmd+Enter to send request
      document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          sendRequest();
        }
      });

      sendBtn.addEventListener('click', sendRequest);

      routePresetSelect.addEventListener('change', () => {
        const val = routePresetSelect.value;
        if (!val) return;
        try {
          const preset = JSON.parse(val);
          methodSelect.value = preset.method || 'GET';
          pathInput.value = preset.path || '';
          updateMethodColor();

          if (preset.method === 'POST' || preset.method === 'PUT' || preset.method === 'PATCH') {
            autoFillBodyFromTableName(preset.tableName);
            activateTab('body');
          } else if (preset.method === 'GET' && !String(preset.path || '').includes('{id}')) {
            rebuildFilterFieldOptions(preset.tableName);
          }
        } catch (_) {}
      });

      autoFillBtn.addEventListener('click', () => {
        autoFillBodyFromSelectedTable();
      });

      formatJsonBtn.addEventListener('click', () => {
        const raw = bodyEditor.value.trim();
        if (!raw) return;
        try {
          bodyEditor.value = JSON.stringify(JSON.parse(raw), null, 2);
        } catch (err) {
          responseViewer.textContent = tr("Invalid JSON in request body: ") + err.message;
        }
      });

      addFilterBtn.addEventListener('click', () => {
        addFilterRow('', '');
      });

      quickLoginBtn.addEventListener('click', () => {
        const email = loginEmailInput.value.trim();
        const password = loginPasswordInput.value;
        if (!email || !password) {
          loginFeedback.textContent = tr("Please enter both email and password.");
          loginFeedback.className = 'status-note err';
          return;
        }
        quickLoginBtn.disabled = true;
        loginFeedback.textContent = tr("Signing in via POST /api/auth/login...");
        loginFeedback.className = 'status-note';
        vscode.postMessage({ type: 'quickLogin', email, password });
      });

      clearTokenBtn.addEventListener('click', () => {
        manualBearerInput.value = '';
        vscode.postMessage({ type: 'clearBearerToken' });
      });

      copyResponseBtn.addEventListener('click', () => {
        if (!state.lastResponseBody) return;
        vscode.postMessage({
          type: 'copyText',
          text: state.lastResponseBody,
          label: tr("Response JSON"),
        });
      });

      copySdkBtn.addEventListener('click', () => {
        if (!state.lastSdkCode) return;
        vscode.postMessage({
          type: 'copyText',
          text: state.lastSdkCode,
          label: tr("SDK Code"),
        });
      });

      generateModelsBtn.addEventListener('click', () => {
        if (!state.lastResponseBody) return;
        vscode.postMessage({
          type: 'generateModels',
          json: state.lastResponseBody,
        });
      });

      function activateTab(tabName) {
        document.querySelectorAll('.tab-btn').forEach((b) => {
          b.classList.toggle('active', b.getAttribute('data-tab') === tabName);
        });
        document.querySelectorAll('.tab-panel').forEach((p) => {
          p.classList.toggle('active', p.id === 'tab-' + tabName);
        });
      }

      function getActiveTableName() {
        const presetVal = routePresetSelect.value;
        if (presetVal) {
          try {
            const parsed = JSON.parse(presetVal);
            if (parsed.tableName) return parsed.tableName;
          } catch (_) {}
        }
        const cleaned = (pathInput.value || '')
          .trim()
          .replace(/^\\/+/, '')
          .replace(/^api\\/+/i, '');
        const seg = cleaned.split('/')[0];
        const found = state.tables.find((t) => t.name.toLowerCase() === seg.toLowerCase());
        return found ? found.name : (state.tables[0] ? state.tables[0].name : '');
      }

      function generateSampleForTable(tableName) {
        const table = state.tables.find((t) => t.name === tableName);
        if (!table || !Array.isArray(table.columns)) {
          return {};
        }
        const skip = new Set(['id', 'created_at', 'updated_at', 'deleted_at']);
        const obj = {};
        for (const col of table.columns) {
          const name = (col.name || '').toLowerCase();
          if (!name || skip.has(name) || col.primary || col.is_primary) {
            continue;
          }
          if (name === 'user_id') {
            if (state.authenticatedUserId !== null && state.authenticatedUserId !== undefined) {
              obj[col.name] = state.authenticatedUserId;
            }
            continue;
          }
          const t = String(col.data_type || col.type || 'string').toLowerCase();
          if (t === 'tinyint(1)' || t === 'bool' || t === 'boolean') {
            obj[col.name] = true;
          } else if (/(int|serial|year)/.test(t)) {
            obj[col.name] = 1;
          } else if (/(decimal|numeric|float|double|real)/.test(t)) {
            obj[col.name] = 10.5;
          } else if (/(json|jsonb|object)/.test(t)) {
            obj[col.name] = {};
          } else if (name.includes('email')) {
            obj[col.name] = 'user@example.com';
          } else if (t === 'date') {
            obj[col.name] = '2026-01-01';
          } else if (/(datetime|timestamp)/.test(t)) {
            obj[col.name] = '2026-01-01T12:00:00Z';
          } else {
            obj[col.name] = 'sample_value';
          }
        }
        return obj;
      }

      function autoFillBodyFromTableName(tableName) {
        const target = tableName || getActiveTableName();
        const sample = generateSampleForTable(target);
        bodyEditor.value = JSON.stringify(sample, null, 2);
      }

      function autoFillBodyFromSelectedTable() {
        autoFillBodyFromTableName(getActiveTableName());
      }

      function getActiveColumns(tableName) {
        const target = tableName || getActiveTableName();
        const table = state.tables.find((t) => t.name === target);
        return table && Array.isArray(table.columns) ? table.columns.map((c) => c.name) : [];
      }

      function addFilterRow(field, value) {
        const row = document.createElement('div');
        row.className = 'filter-row';

        const cols = getActiveColumns();
        const fieldEl = document.createElement('input');
        fieldEl.type = 'text';
        fieldEl.className = 'mono filter-field';
        fieldEl.placeholder = cols.length ? tr("column (e.g. ") + cols[0] + ')' : tr("column_name");
        fieldEl.value = field || '';
        fieldEl.setAttribute('list', 'activeColumnsDatalist');

        const valueEl = document.createElement('input');
        valueEl.type = 'text';
        valueEl.className = 'mono filter-value';
        valueEl.placeholder = tr("value (comma for multiple)");
        valueEl.value = value || '';

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'btn-danger btn-sm';
        removeBtn.textContent = '×';
        removeBtn.title = 'Remove filter';
        removeBtn.addEventListener('click', () => row.remove());

        row.appendChild(fieldEl);
        row.appendChild(valueEl);
        row.appendChild(removeBtn);
        filtersContainer.appendChild(row);
      }

      function rebuildFilterFieldOptions(tableName) {
        let datalist = $('activeColumnsDatalist');
        if (!datalist) {
          datalist = document.createElement('datalist');
          datalist.id = 'activeColumnsDatalist';
          document.body.appendChild(datalist);
        }
        datalist.innerHTML = '';
        for (const col of getActiveColumns(tableName)) {
          const opt = document.createElement('option');
          opt.value = col;
          datalist.appendChild(opt);
        }
      }

      function collectFilters() {
        const rows = filtersContainer.querySelectorAll('.filter-row');
        const list = [];
        rows.forEach((row) => {
          const f = row.querySelector('.filter-field').value.trim();
          const v = row.querySelector('.filter-value').value.trim();
          if (f && v) {
            list.push({ field: f, value: v });
          }
        });
        return list;
      }

      function sendRequest() {
        const method = methodSelect.value;
        const path = pathInput.value.trim();
        if (!path) {
          responseViewer.textContent = tr("Please enter a resource path (e.g. notes) before sending.");
          return;
        }

        sendBtn.disabled = true;
        sendBtn.textContent = tr("Sending...");
        statusBadge.textContent = tr("Pending...");
        statusBadge.className = 'badge badge-neutral';

        vscode.postMessage({
          type: 'sendRequest',
          request: {
            method,
            path,
            resourceId: resourceIdInput.value.trim(),
            page: pageInput.value.trim(),
            search: searchInput.value.trim(),
            filters: collectFilters(),
            body: bodyEditor.value,
            useBearerAuth: useBearerCheckbox.checked,
            manualBearerToken: manualBearerInput.value.trim(),
            customHeaders: [],
          },
        });
      }

      function escapeHtml(str) {
        return str
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');
      }

      function highlightJson(jsonText) {
        const escaped = escapeHtml(jsonText);
        return escaped.replace(
          /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g,
          (match) => {
            if (/^"/.test(match)) {
              if (/:$/.test(match)) {
                return '<span class="json-key">' + match + '</span>';
              }
              return '<span class="json-string">' + match + '</span>';
            }
            if (/true|false/.test(match)) {
              return '<span class="json-boolean">' + match + '</span>';
            }
            if (/null/.test(match)) {
              return '<span class="json-null">' + match + '</span>';
            }
            return '<span class="json-number">' + match + '</span>';
          }
        );
      }

      function formatBytes(bytes) {
        if (bytes < 1024) return bytes + ' B';
        return (bytes / 1024).toFixed(1) + ' KB';
      }

      function populatePresets() {
        routePresetSelect.replaceChildren(new Option(tr('-- Select table or dynamic route --'), ''));

        if (state.routes.length > 0) {
          const routesGroup = document.createElement('optgroup');
          routesGroup.label = 'Dynamic Routes';
          for (const route of state.routes) {
            const method = String(route.method || 'GET').toUpperCase();
            const rPath = String(route.path || route.uri || '').replace(/^\\/+/, '').replace(/^api\\/+/i, '');
            const tableName = route.table || route.table_name || rPath.split('/')[0] || '';
            const opt = document.createElement('option');
            opt.value = JSON.stringify({ method, path: rPath, tableName });
            opt.textContent = method + ' /' + rPath + (route.auth_required ? tr(" (auth)") : '');
            routesGroup.appendChild(opt);
          }
          routePresetSelect.appendChild(routesGroup);
        }

        if (state.tables.length > 0) {
          const tablesGroup = document.createElement('optgroup');
          tablesGroup.label = 'Tables (Standard CRUD)';
          for (const table of state.tables) {
            const resource = table.resource_path || table.name;
            const crudPresets = [
              { method: 'GET', path: resource, label: 'GET /' + resource + ' (index)' },
              { method: 'GET', path: resource + '/{id}', label: 'GET /' + resource + '/{id} (show)' },
              { method: 'POST', path: resource, label: 'POST /' + resource + ' (create)' },
              { method: 'PUT', path: resource + '/{id}', label: 'PUT /' + resource + '/{id} (update)' },
              { method: 'DELETE', path: resource + '/{id}', label: 'DELETE /' + resource + '/{id} (delete)' },
            ];
            for (const p of crudPresets) {
              const opt = document.createElement('option');
              opt.value = JSON.stringify({ method: p.method, path: p.path, tableName: table.name });
              opt.textContent = p.label;
              tablesGroup.appendChild(opt);
            }
          }
          routePresetSelect.appendChild(tablesGroup);
        }
      }

      window.addEventListener('message', (event) => {
        const msg = event.data;
        if (!msg || !msg.type) return;

        if (msg.type === 'init') {
          const payload = msg.state;
          state.environmentName = payload.environmentName;
          state.apiBaseUrl = payload.apiBaseUrl;
          state.projectType = payload.projectType;
          state.tables = payload.tables || [];
          state.routes = payload.routes || [];
          state.hasBearerToken = Boolean(payload.hasBearerToken);
          state.hasProjectApiKey = Boolean(payload.hasProjectApiKey);
          state.authenticatedUserId =
            payload.authenticatedUserId !== undefined ? payload.authenticatedUserId : null;

          $('envBadge').textContent = payload.environmentName;
          $('baseUrlLabel').textContent = payload.apiBaseUrl;
          $('apiKeyHeaderName').textContent = payload.apiTokenHeader || 'X-Api-Token';

          const apiKeyBadge = $('apiKeyStatus');
          if (payload.hasProjectApiKey) {
            apiKeyBadge.textContent = tr("Active");
            apiKeyBadge.className = 'badge badge-2xx';
          } else {
            apiKeyBadge.textContent = tr("Not set");
            apiKeyBadge.className = 'badge badge-neutral';
          }

          updateBearerBadge(state.hasBearerToken, payload.bearerUserLabel);
          populatePresets();

          if (payload.initialSelection) {
            const sel = payload.initialSelection;
            methodSelect.value = sel.method || 'GET';
            pathInput.value = sel.path || '';
            if (sel.resourceId) {
              resourceIdInput.value = sel.resourceId;
            }
            if (sel.sampleBody) {
              bodyEditor.value = sel.sampleBody;
            }
            updateMethodColor();
            rebuildFilterFieldOptions(sel.tableName);

            if (sel.method === 'POST' || sel.method === 'PUT' || sel.method === 'PATCH') {
              activateTab('body');
            } else if (sel.method === 'GET' && !String(sel.path || '').includes('{id}')) {
              activateTab('query');
            }
          }

          if (filtersContainer.children.length === 0) {
            addFilterRow('', '');
          }
          return;
        }

        if (msg.type === 'response') {
          sendBtn.disabled = false;
          sendBtn.textContent = tr("Send Request");

          const res = msg.response;
          state.lastResponseBody = res.bodyText || '';
          state.lastSdkCode = res.sdkCode || '';

          copyResponseBtn.disabled = !state.lastResponseBody;
          generateModelsBtn.disabled = !res.isJson || (res.sizeBytes || 0) > 1024 * 1024;
          copySdkBtn.disabled = !state.lastSdkCode;

          if (res.error) {
            statusBadge.textContent = tr("Error");
            statusBadge.className = 'badge badge-5xx';
            durationBadge.classList.add('hidden');
            sizeBadge.classList.add('hidden');
            finalUrlDisplay.textContent = res.finalUrl || '';
            responseViewer.textContent = res.error;
            return;
          }

          const statusClass =
            res.status >= 200 && res.status < 300
              ? 'badge-2xx'
              : res.status >= 300 && res.status < 400
                ? 'badge-3xx'
                : res.status >= 400 && res.status < 500
                  ? 'badge-4xx'
                  : 'badge-5xx';

          statusBadge.textContent = res.status + ' ' + (res.statusText || '');
          statusBadge.className = 'badge ' + statusClass;

          durationBadge.textContent = res.durationMs + ' ms';
          durationBadge.classList.remove('hidden');

          sizeBadge.textContent = formatBytes(res.sizeBytes || 0);
          sizeBadge.classList.remove('hidden');

          finalUrlDisplay.textContent = res.method + ' ' + res.finalUrl;

          if (res.isJson) {
            responseViewer.innerHTML = highlightJson(res.bodyText);
          } else {
            responseViewer.textContent = res.bodyText || tr("(Empty response body)");
          }
          return;
        }

        if (msg.type === 'loginResult') {
          quickLoginBtn.disabled = false;
          loginFeedback.textContent = msg.message;
          loginFeedback.className = 'status-note ' + (msg.ok ? 'ok' : 'err');
          if (msg.ok) {
            state.hasBearerToken = true;
            state.authenticatedUserId =
              msg.authenticatedUserId !== undefined ? msg.authenticatedUserId : null;
            loginPasswordInput.value = '';
            updateBearerBadge(true, msg.userLabel);
            syncBodyUserIdAfterLogin(state.authenticatedUserId);
          }
          return;
        }

        if (msg.type === 'authCleared') {
          state.hasBearerToken = false;
          state.authenticatedUserId = null;
          updateBearerBadge(false, null);
          loginFeedback.textContent = tr("Session token cleared.");
          loginFeedback.className = 'status-note';
        }
      });

      function syncBodyUserIdAfterLogin(userId) {
        const raw = bodyEditor.value.trim();
        if (!raw) return;
        try {
          const parsed = JSON.parse(raw);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return;
          }
          if (parsed.user_id === 'sample_value') {
            if (userId !== null && userId !== undefined) {
              parsed.user_id = userId;
            } else {
              delete parsed.user_id;
            }
            bodyEditor.value = JSON.stringify(parsed, null, 2);
          }
        } catch (_) {}
      }

      function updateBearerBadge(hasToken, userLabel) {
        const badge = $('bearerStatus');
        if (hasToken) {
          state.bearerUserLabel = userLabel;
          badge.textContent = userLabel ? tr("Signed in: ") + userLabel : tr("Token active");
          badge.className = 'badge badge-2xx';
          clearTokenBtn.classList.remove('hidden');
        } else {
          badge.textContent = tr("Not signed in");
          badge.className = 'badge badge-neutral';
          clearTokenBtn.classList.add('hidden');
        }
      }

      vscode.postMessage({ type: 'ready' });
    })();
  </script>
</body>
</html>`;
}
