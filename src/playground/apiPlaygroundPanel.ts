import * as vscode from 'vscode';
import { HostedayApiClient } from '../api/hostedayApiClient';
import { WorkspaceConfigurator } from '../generators/workspaceConfigurator';
import {
  DetectedProjectType,
  IdeColumnSchema,
  IdeDynamicRoute,
  IdeEnvironment,
  IdeEnvironmentConfig,
  IdeTableSchema,
} from '../types/hosteday';
import { buildPlaygroundHtml } from './playgroundHtml';

export type PlaygroundHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface PlaygroundOpenTarget {
  readonly environment: IdeEnvironment;
  readonly table?: IdeTableSchema;
  readonly route?: IdeDynamicRoute;
}

interface PlaygroundFilter {
  readonly field: string;
  readonly value: string;
}

interface PlaygroundRequestMessage {
  readonly method: PlaygroundHttpMethod;
  readonly path: string;
  readonly resourceId?: string;
  readonly page?: string;
  readonly search?: string;
  readonly filters?: readonly PlaygroundFilter[];
  readonly body?: string;
  readonly useBearerAuth?: boolean;
  readonly manualBearerToken?: string;
}

interface WebviewIncomingMessage {
  readonly type: string;
  readonly request?: PlaygroundRequestMessage;
  readonly email?: string;
  readonly password?: string;
  readonly text?: string;
  readonly label?: string;
}

/**
 * Manages the Hosteday In-Editor REST API Playground WebviewPanel.
 * All HTTP traffic executes in the Extension Host to bypass Webview CORS limits,
 * enforce Origin Lock, and keep `project_api_key` and Bearer tokens off disk.
 */
export class ApiPlaygroundPanel implements vscode.Disposable {
  public static readonly viewType = 'hosteday.apiPlayground';
  private static currentPanel: ApiPlaygroundPanel | undefined;

  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];

  private environment!: IdeEnvironment;
  private envConfig!: IdeEnvironmentConfig;
  private tables: readonly IdeTableSchema[] = [];
  private routes: readonly IdeDynamicRoute[] = [];
  private projectType: DetectedProjectType = 'general';

  // In-memory test session token obtained via Quick Login (never written to disk)
  private sessionBearerToken: string | null = null;
  private sessionUserLabel: string | null = null;
  private authenticatedUserId: string | number | null = null;
  private pendingInitialSelection: {
    method: PlaygroundHttpMethod;
    path: string;
    tableName?: string;
    resourceId?: string;
    sampleBody?: string;
  } | null = null;
  private webviewReady = false;

  private constructor(
    panel: vscode.WebviewPanel,
    private readonly apiClient: HostedayApiClient,
    private readonly configurator: WorkspaceConfigurator
  ) {
    this.panel = panel;
    this.panel.webview.html = buildPlaygroundHtml(this.panel.webview);

    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.panel.webview.onDidReceiveMessage(
      (message: WebviewIncomingMessage) => {
        void this.handleMessage(message);
      },
      null,
      this.disposables
    );
  }

  /**
   * Opens or reuses the API Playground panel in `ViewColumn.Beside` and loads
   * the selected environment's config, schema, and dynamic routes.
   */
  public static async openOrShow(
    apiClient: HostedayApiClient,
    configurator: WorkspaceConfigurator,
    target: PlaygroundOpenTarget
  ): Promise<void> {
    const column = vscode.ViewColumn.Beside;

    if (ApiPlaygroundPanel.currentPanel) {
      ApiPlaygroundPanel.currentPanel.panel.reveal(column);
    } else {
      const panel = vscode.window.createWebviewPanel(
        ApiPlaygroundPanel.viewType,
        `Hosteday Playground — ${target.environment.name}`,
        column,
        {
          enableScripts: true,
          retainContextWhenHidden: true,
        }
      );
      ApiPlaygroundPanel.currentPanel = new ApiPlaygroundPanel(
        panel,
        apiClient,
        configurator
      );
    }

    await ApiPlaygroundPanel.currentPanel.loadContext(target);
  }

  public static disposeActive(): void {
    if (ApiPlaygroundPanel.currentPanel) {
      ApiPlaygroundPanel.currentPanel.dispose();
    }
  }

  private async loadContext(target: PlaygroundOpenTarget): Promise<void> {
    const switchingEnvironment =
      this.environment && this.environment.id !== target.environment.id;

    if (switchingEnvironment) {
      this.sessionBearerToken = null;
      this.sessionUserLabel = null;
      this.authenticatedUserId = null;
    }

    this.environment = target.environment;
    this.panel.title = `Hosteday Playground — ${target.environment.name}`;

    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    this.projectType = workspaceRoot
      ? this.configurator.detectProjectType(workspaceRoot)
      : 'general';

    const [envConfig, tables, routes] = await Promise.all([
      this.apiClient.getEnvironmentConfig(target.environment.id, false),
      this.apiClient.getEnvironmentSchema(target.environment.id).catch(() => []),
      this.apiClient.getEnvironmentRoutes(target.environment.id).catch(() => []),
    ]);

    this.envConfig = envConfig;
    this.tables = tables;
    this.routes = this.mergeTableAndEnvRoutes(tables, routes);
    this.pendingInitialSelection = this.buildInitialSelection(target);

    if (this.webviewReady) {
      await this.postInitState();
    }
  }

  private buildInitialSelection(target: PlaygroundOpenTarget): {
    method: PlaygroundHttpMethod;
    path: string;
    tableName?: string;
    resourceId?: string;
    sampleBody?: string;
  } {
    if (target.route) {
      const method = this.normalizeMethod(target.route.method);
      const cleanPath = this.normalizeResourcePath(
        target.route.path || target.route.uri || target.table?.name || ''
      );
      const tableName =
        target.table?.name ||
        target.route.table ||
        target.route.table_name ||
        cleanPath.split('/')[0];
      const matchedTable =
        target.table || this.tables.find((t) => t.name.toLowerCase() === tableName.toLowerCase());
      const sampleBody =
        method === 'POST' || method === 'PUT' || method === 'PATCH'
          ? JSON.stringify(this.buildSamplePayload(matchedTable?.columns ?? []), null, 2)
          : undefined;

      return {
        method,
        path: cleanPath,
        tableName: matchedTable?.name,
        sampleBody,
      };
    }

    if (target.table) {
      const resource = this.normalizeResourcePath(
        target.table.resource_path || target.table.name
      );
      return {
        method: 'GET',
        path: resource,
        tableName: target.table.name,
        sampleBody: JSON.stringify(this.buildSamplePayload(target.table.columns), null, 2),
      };
    }

    const firstTable = this.tables[0];
    if (firstTable) {
      const resource = this.normalizeResourcePath(
        firstTable.resource_path || firstTable.name
      );
      return {
        method: 'GET',
        path: resource,
        tableName: firstTable.name,
        sampleBody: JSON.stringify(this.buildSamplePayload(firstTable.columns), null, 2),
      };
    }

    return { method: 'GET', path: '' };
  }

  private async postInitState(): Promise<void> {
    if (!this.environment || !this.envConfig) {
      return;
    }
    const baseUrl = this.resolveApiBaseUrl();
    await this.panel.webview.postMessage({
      type: 'init',
      state: {
        environmentName: this.environment.name,
        environmentId: this.environment.id,
        apiBaseUrl: baseUrl,
        hasProjectApiKey: Boolean(this.envConfig.project_api_key?.trim()),
        apiTokenHeader: this.envConfig.api_token_header || 'X-Api-Token',
        projectType: this.projectType,
        tables: this.tables,
        routes: this.routes,
        hasBearerToken: Boolean(this.sessionBearerToken),
        bearerUserLabel: this.sessionUserLabel,
        authenticatedUserId: this.authenticatedUserId,
        initialSelection: this.pendingInitialSelection,
      },
    });
  }

  private async handleMessage(message: WebviewIncomingMessage): Promise<void> {
    switch (message.type) {
      case 'ready': {
        this.webviewReady = true;
        await this.postInitState();
        break;
      }

      case 'sendRequest': {
        if (message.request) {
          await this.executeRequest(message.request);
        }
        break;
      }

      case 'quickLogin': {
        await this.executeQuickLogin(message.email ?? '', message.password ?? '');
        break;
      }

      case 'clearBearerToken': {
        this.sessionBearerToken = null;
        this.sessionUserLabel = null;
        this.authenticatedUserId = null;
        await this.panel.webview.postMessage({ type: 'authCleared' });
        break;
      }

      case 'copyText': {
        if (typeof message.text === 'string' && message.text.length > 0) {
          await vscode.env.clipboard.writeText(message.text);
          vscode.window.showInformationMessage(
            `Copied ${message.label || 'text'} to clipboard.`
          );
        }
        break;
      }
    }
  }

  private async executeRequest(req: PlaygroundRequestMessage): Promise<void> {
    const method = this.normalizeMethod(req.method);
    let targetUrl: URL;

    try {
      targetUrl = this.buildLockedRequestUrl(req);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      await this.panel.webview.postMessage({
        type: 'response',
        response: {
          ok: false,
          status: 0,
          statusText: 'Invalid URL',
          durationMs: 0,
          sizeBytes: 0,
          finalUrl: req.path,
          method,
          headers: {},
          bodyText: '',
          isJson: false,
          error: msg,
          sdkCode: '',
        },
      });
      return;
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
    };

    const apiKey = this.envConfig.project_api_key?.trim();
    if (apiKey) {
      const headerName = this.envConfig.api_token_header?.trim() || 'X-Api-Token';
      headers[headerName] = apiKey;
    }

    const activeBearer = req.manualBearerToken?.trim() || this.sessionBearerToken;
    if (req.useBearerAuth !== false && activeBearer) {
      headers.Authorization = `Bearer ${activeBearer}`;
    }

    let requestBody: string | undefined;
    let parsedBodyForSdk: Record<string, unknown> | undefined;
    if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
      const rawBody = (req.body ?? '').trim();
      if (rawBody.length > 0) {
        try {
          const parsed = JSON.parse(rawBody) as unknown;
          requestBody = JSON.stringify(parsed);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            parsedBodyForSdk = parsed as Record<string, unknown>;
          }
          headers['Content-Type'] = 'application/json';
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          await this.panel.webview.postMessage({
            type: 'response',
            response: {
              ok: false,
              status: 0,
              statusText: 'Invalid JSON',
              durationMs: 0,
              sizeBytes: 0,
              finalUrl: targetUrl.toString(),
              method,
              headers: {},
              bodyText: '',
              isJson: false,
              error: `Request body is not valid JSON: ${detail}`,
              sdkCode: '',
            },
          });
          return;
        }
      }
    }

    const sdkCode = this.generateSdkSnippet(req, parsedBodyForSdk);
    const startTime = Date.now();

    try {
      const response = await fetch(targetUrl.toString(), {
        method,
        headers,
        body: requestBody,
      });
      const durationMs = Date.now() - startTime;
      const rawText = await response.text();
      const sizeBytes = Buffer.byteLength(rawText, 'utf8');

      const responseHeaders: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        responseHeaders[key] = value;
      });

      let formattedBody = rawText;
      let isJson = false;
      if (rawText.trim().length > 0) {
        try {
          const parsedJson = JSON.parse(rawText) as unknown;
          formattedBody = JSON.stringify(parsedJson, null, 2);
          isJson = true;
        } catch {
          isJson = false;
        }
      }

      await this.panel.webview.postMessage({
        type: 'response',
        response: {
          ok: response.ok,
          status: response.status,
          statusText: response.statusText,
          durationMs,
          sizeBytes,
          finalUrl: targetUrl.toString(),
          method,
          headers: responseHeaders,
          bodyText: formattedBody,
          isJson,
          sdkCode,
        },
      });
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const detail = error instanceof Error ? error.message : String(error);
      await this.panel.webview.postMessage({
        type: 'response',
        response: {
          ok: false,
          status: 0,
          statusText: 'Network Error',
          durationMs,
          sizeBytes: 0,
          finalUrl: targetUrl.toString(),
          method,
          headers: {},
          bodyText: '',
          isJson: false,
          error: `Network error: ${detail}`,
          sdkCode,
        },
      });
    }
  }

  private async executeQuickLogin(email: string, password: string): Promise<void> {
    if (!email.trim() || !password) {
      await this.panel.webview.postMessage({
        type: 'loginResult',
        ok: false,
        message: 'Email and password are required.',
      });
      return;
    }

    try {
      const baseUrl = this.resolveApiBaseUrl();
      const loginUrl = new URL('/api/auth/login', baseUrl);
      const headers: Record<string, string> = {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      };
      const apiKey = this.envConfig.project_api_key?.trim();
      if (apiKey) {
        const headerName = this.envConfig.api_token_header?.trim() || 'X-Api-Token';
        headers[headerName] = apiKey;
      }

      const response = await fetch(loginUrl.toString(), {
        method: 'POST',
        headers,
        body: JSON.stringify({ email: email.trim(), password }),
      });

      const rawText = await response.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        // Non-JSON response
      }

      if (!response.ok) {
        const message =
          (typeof parsed.message === 'string' && parsed.message) ||
          `Login failed with HTTP ${response.status}.`;
        await this.panel.webview.postMessage({
          type: 'loginResult',
          ok: false,
          message,
        });
        return;
      }

      const token = this.extractAuthToken(parsed);
      if (!token) {
        await this.panel.webview.postMessage({
          type: 'loginResult',
          ok: false,
          message: 'Login succeeded but no access token was found in the response.',
        });
        return;
      }

      this.sessionBearerToken = token;
      this.sessionUserLabel = email.trim();
      this.authenticatedUserId = this.extractAuthenticatedUserId(parsed);

      await this.panel.webview.postMessage({
        type: 'loginResult',
        ok: true,
        message: `Authenticated as ${this.sessionUserLabel}. Token stored in panel memory.`,
        userLabel: this.sessionUserLabel,
        hasBearerToken: true,
        authenticatedUserId: this.authenticatedUserId,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      await this.panel.webview.postMessage({
        type: 'loginResult',
        ok: false,
        message: `Login request failed: ${detail}`,
      });
    }
  }

  /**
   * Resolves the final API URL with strict Origin Lock and Path Traversal Guard,
   * substituting `{id}` placeholders and appending Laravel bracket-syntax filters.
   */
  private buildLockedRequestUrl(req: PlaygroundRequestMessage): URL {
    const baseUrl = this.resolveApiBaseUrl();
    const expectedOrigin = new URL(baseUrl).origin;

    const rawPath = (req.path || '').trim();
    if (!rawPath) {
      throw new Error('Resource path cannot be empty.');
    }
    if (/^https?:\/\//i.test(rawPath)) {
      throw new Error(
        'Origin Lock violation: enter a clean relative resource path (e.g. "notes"), not an absolute URL.'
      );
    }
    if (rawPath.includes('..')) {
      throw new Error('Path Traversal Guard: ".." segments are not allowed in resource paths.');
    }

    let cleanPath = this.normalizeResourcePath(rawPath);
    const resourceId = (req.resourceId || '').trim();

    if (cleanPath.includes('{id}') || cleanPath.includes(':id')) {
      if (!resourceId) {
        throw new Error('This route requires a Resource ID ({id}). Enter a value in the Resource ID field.');
      }
      cleanPath = cleanPath
        .replace(/\{id\}/g, encodeURIComponent(resourceId))
        .replace(/:id\b/g, encodeURIComponent(resourceId));
    } else if (
      resourceId &&
      (req.method === 'PUT' || req.method === 'PATCH' || req.method === 'DELETE')
    ) {
      cleanPath = `${cleanPath}/${encodeURIComponent(resourceId)}`;
    }

    const finalUrl = new URL(`/api/${cleanPath}`, expectedOrigin);
    if (finalUrl.origin !== expectedOrigin) {
      throw new Error('Origin Lock violation: resolved URL does not match environment origin.');
    }

    if (req.page && req.page.trim().length > 0) {
      finalUrl.searchParams.set('page', req.page.trim());
    }
    if (req.search && req.search.trim().length > 0) {
      finalUrl.searchParams.set('search', req.search.trim());
    }

    // Laravel bracket syntax: filters[field]=value or filters[field][]=v1&filters[field][]=v2
    if (req.filters && req.filters.length > 0) {
      const grouped = new Map<string, string[]>();
      for (const f of req.filters) {
        const field = f.field.trim();
        const rawVal = f.value.trim();
        if (!field || !rawVal) {
          continue;
        }
        const values = rawVal
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean);
        const existing = grouped.get(field) ?? [];
        grouped.set(field, [...existing, ...values]);
      }

      for (const [field, values] of grouped.entries()) {
        if (values.length === 1) {
          finalUrl.searchParams.append(`filters[${field}]`, values[0]);
        } else if (values.length > 1) {
          for (const v of values) {
            finalUrl.searchParams.append(`filters[${field}][]`, v);
          }
        }
      }
    }

    return finalUrl;
  }

  /**
   * Generates a ready-to-paste SDK call matching the executed request and the
   * detected workspace language (Flutter / Dart, Kotlin, Python, or TypeScript).
   */
  private generateSdkSnippet(
    req: PlaygroundRequestMessage,
    bodyObj?: Record<string, unknown>
  ): string {
    const method = this.normalizeMethod(req.method);
    const cleanPath = this.normalizeResourcePath(req.path)
      .replace(/\/\{id\}$/i, '')
      .replace(/\/:id$/i, '');
    const id = (req.resourceId || '').trim();
    const withAuth = req.useBearerAuth !== false;

    const filterMap: Record<string, string | string[]> = {};
    for (const f of req.filters ?? []) {
      const field = f.field.trim();
      const parts = f.value
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean);
      if (field && parts.length === 1) {
        filterMap[field] = parts[0];
      } else if (field && parts.length > 1) {
        filterMap[field] = parts;
      }
    }
    const hasFilters = Object.keys(filterMap).length > 0;
    const bodyJson = JSON.stringify(bodyObj ?? {}, null, 2);

    if (this.projectType === 'python') {
      if (method === 'GET' && id) {
        return `record = await Hosteday.client.show("${cleanPath}", id=${JSON.stringify(id)}, with_auth=${withAuth ? 'True' : 'False'})`;
      }
      if (method === 'GET') {
        const args = [`"${cleanPath}"`];
        if (req.page?.trim()) args.push(`page=${req.page.trim()}`);
        if (req.search?.trim()) args.push(`search=${JSON.stringify(req.search.trim())}`);
        if (hasFilters) args.push(`filters=${JSON.stringify(filterMap)}`);
        args.push(`with_auth=${withAuth ? 'True' : 'False'}`);
        return `page = await Hosteday.client.index(${args.join(', ')})`;
      }
      if (method === 'POST') {
        return `created = await Hosteday.client.create("${cleanPath}", body=${bodyJson}, with_auth=${withAuth ? 'True' : 'False'})`;
      }
      if (method === 'PUT' || method === 'PATCH') {
        return `updated = await Hosteday.client.update("${cleanPath}", id=${JSON.stringify(id || 1)}, body=${bodyJson}, with_auth=${withAuth ? 'True' : 'False'})`;
      }
      return `deleted = await Hosteday.client.delete("${cleanPath}", id=${JSON.stringify(id || 1)}, with_auth=${withAuth ? 'True' : 'False'})`;
    }

    if (this.projectType === 'kotlin') {
      if (method === 'GET' && id) {
        return `val record = Hosteday.client.show("${cleanPath}", id = ${JSON.stringify(id)}, withAuth = ${withAuth})`;
      }
      if (method === 'GET') {
        const args = [`"${cleanPath}"`];
        if (req.page?.trim()) args.push(`page = ${req.page.trim()}`);
        if (req.search?.trim()) args.push(`search = ${JSON.stringify(req.search.trim())}`);
        args.push(`withAuth = ${withAuth}`);
        return `val page = Hosteday.client.index(${args.join(', ')})`;
      }
      if (method === 'POST') {
        return `val created = Hosteday.client.create("${cleanPath}", body = mapOf(/* ${bodyJson.replace(/\s+/g, ' ')} */), withAuth = ${withAuth})`;
      }
      if (method === 'PUT' || method === 'PATCH') {
        return `val updated = Hosteday.client.update("${cleanPath}", id = ${JSON.stringify(id || 1)}, body = mapOf(/* ${bodyJson.replace(/\s+/g, ' ')} */), withAuth = ${withAuth})`;
      }
      return `val deleted = Hosteday.client.delete("${cleanPath}", id = ${JSON.stringify(id || 1)}, withAuth = ${withAuth})`;
    }

    // Flutter (Dart) or General default
    if (method === 'GET' && id) {
      return `final record = await Hosteday.client.show('${cleanPath}', id: ${JSON.stringify(id)}, withAuth: ${withAuth});`;
    }
    if (method === 'GET') {
      const args = [`'${cleanPath}'`];
      if (req.page?.trim()) args.push(`page: ${req.page.trim()}`);
      if (req.search?.trim()) args.push(`search: ${JSON.stringify(req.search.trim())}`);
      if (hasFilters) args.push(`filters: ${JSON.stringify(filterMap)}`);
      args.push(`withAuth: ${withAuth}`);
      return `final page = await Hosteday.client.index(${args.join(', ')});`;
    }
    if (method === 'POST') {
      return `final created = await Hosteday.client.create('${cleanPath}', body: ${bodyJson}, withAuth: ${withAuth});`;
    }
    if (method === 'PUT' || method === 'PATCH') {
      return `final updated = await Hosteday.client.update('${cleanPath}', id: ${JSON.stringify(id || 1)}, body: ${bodyJson}, withAuth: ${withAuth});`;
    }
    return `final deleted = await Hosteday.client.delete('${cleanPath}', id: ${JSON.stringify(id || 1)}, withAuth: ${withAuth});`;
  }

  private buildSamplePayload(
    columns: readonly IdeColumnSchema[]
  ): Record<string, unknown> {
    const skip = new Set(['id', 'created_at', 'updated_at', 'deleted_at']);
    const result: Record<string, unknown> = {};
    for (const col of columns) {
      const lower = col.name.toLowerCase();
      if (skip.has(lower) || col.primary || col.is_primary) {
        continue;
      }
      if (lower === 'user_id') {
        if (this.authenticatedUserId !== null) {
          result[col.name] = this.authenticatedUserId;
        }
        continue;
      }
      const sqlType = (col.data_type || col.type || 'string').toLowerCase();
      if (sqlType === 'tinyint(1)' || sqlType === 'bool' || sqlType === 'boolean') {
        result[col.name] = true;
      } else if (/(int|serial|year)/.test(sqlType)) {
        result[col.name] = 1;
      } else if (/(decimal|numeric|float|double|real)/.test(sqlType)) {
        result[col.name] = 10.5;
      } else if (/(json|jsonb|object)/.test(sqlType)) {
        result[col.name] = {};
      } else if (lower.includes('email')) {
        result[col.name] = 'user@example.com';
      } else if (sqlType === 'date') {
        result[col.name] = '2026-01-01';
      } else if (/(datetime|timestamp)/.test(sqlType)) {
        result[col.name] = '2026-01-01T12:00:00Z';
      } else {
        result[col.name] = 'sample_value';
      }
    }
    return result;
  }

  private extractAuthenticatedUserId(
    payload: Record<string, unknown>
  ): string | number | null {
    const readId = (obj: unknown): string | number | null => {
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        return null;
      }
      const rec = obj as Record<string, unknown>;
      for (const key of ['id', 'uuid']) {
        const val = rec[key];
        if (typeof val === 'number' && Number.isFinite(val)) {
          return val;
        }
        if (typeof val === 'string' && val.trim().length > 0) {
          return val.trim();
        }
      }
      return null;
    };

    const directUser = readId(payload.user);
    if (directUser !== null) {
      return directUser;
    }

    if (payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)) {
      const inner = payload.data as Record<string, unknown>;
      const nestedUser = readId(inner.user);
      if (nestedUser !== null) {
        return nestedUser;
      }
      const innerId = readId(inner);
      if (innerId !== null) {
        return innerId;
      }
    }

    return null;
  }

  private resolveApiBaseUrl(): string {
    const raw =
      this.envConfig.api_base_url ||
      this.envConfig.base_url ||
      (this.envConfig.project_domain ? `https://${this.envConfig.project_domain}` : '');
    const trimmed = raw.trim().replace(/\/+$/, '');
    if (!trimmed) {
      throw new Error('Environment configuration does not contain a valid api_base_url.');
    }
    return trimmed;
  }

  private extractAuthToken(payload: Record<string, unknown>): string | null {
    const directCandidates = [payload.token, payload.access_token];
    for (const c of directCandidates) {
      if (typeof c === 'string' && c.trim().length > 0) {
        return c.trim();
      }
    }
    if (payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)) {
      const inner = payload.data as Record<string, unknown>;
      for (const c of [inner.token, inner.access_token]) {
        if (typeof c === 'string' && c.trim().length > 0) {
          return c.trim();
        }
      }
    }
    return null;
  }

  private mergeTableAndEnvRoutes(
    tables: readonly IdeTableSchema[],
    envRoutes: readonly IdeDynamicRoute[]
  ): IdeDynamicRoute[] {
    const seen = new Set<string>();
    const merged: IdeDynamicRoute[] = [];
    const inlineRoutes: IdeDynamicRoute[] = [];
    for (const table of tables) {
      for (const route of table.routes ?? []) {
        inlineRoutes.push({
          ...route,
          table: route.table || route.table_name || table.name,
        });
      }
    }
    for (const route of [...inlineRoutes, ...envRoutes]) {
      const method = this.normalizeMethod(route.method);
      const normPath = this.normalizeResourcePath(route.path || route.uri || '').toLowerCase();
      const key = `${method}:${normPath}`;
      if (normPath && !seen.has(key)) {
        seen.add(key);
        merged.push(route);
      }
    }
    return merged;
  }

  private normalizeMethod(raw?: string): PlaygroundHttpMethod {
    const upper = (raw || 'GET').trim().toUpperCase();
    if (
      upper === 'GET' ||
      upper === 'POST' ||
      upper === 'PUT' ||
      upper === 'PATCH' ||
      upper === 'DELETE'
    ) {
      return upper;
    }
    return 'GET';
  }

  private normalizeResourcePath(raw: string): string {
    return raw
      .trim()
      .replace(/^\/+/, '')
      .replace(/^api\/+/i, '')
      .replace(/\/+$/, '');
  }

  public dispose(): void {
    ApiPlaygroundPanel.currentPanel = undefined;
    this.sessionBearerToken = null;
    this.sessionUserLabel = null;
    this.authenticatedUserId = null;
    this.panel.dispose();
    while (this.disposables.length > 0) {
      const d = this.disposables.pop();
      d?.dispose();
    }
  }
}
