import { t as tr } from '../localization/i18n';
import { SessionManager } from '../auth/sessionManager';
import {
  IdeDynamicRoute,
  IdeEnvironment,
  IdeEnvironmentConfig,
  IdeTableRelation,
  IdeTableSchema,
  IdeUser,
} from '../types/hosteday';

export class HostedayApiError extends Error {
  public readonly statusCode: number;
  public readonly details?: unknown;
  public readonly retryAfterSeconds?: number;

  constructor(
    message: string,
    statusCode: number,
    details?: unknown,
    retryAfterSeconds?: number
  ) {
    super(message);
    this.name = 'HostedayApiError';
    this.statusCode = statusCode;
    this.details = details;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

interface RequestOptions {
  readonly method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly tokenOverride?: string;
  readonly body?: Record<string, unknown>;
  readonly signal?: AbortSignal;
}

/**
 * Unified HTTP client for the Hosteday Control Plane IDE API (`dash.hosteday.com`).
 * Uses Node.js 18+ built-in `fetch` with zero external HTTP dependencies.
 */
export interface EnvironmentLogEntry {
  name: string;
  path: string;
  type: 'directory' | 'file' | 'symlink';
  size: number;
  modified_at: number;
}

export interface EnvironmentLogsListing {
  path: string;
  entries: EnvironmentLogEntry[];
}

export interface EnvironmentLogFile {
  path: string;
  content: string;
  size: number;
  modified_at: number;
}

export interface EnvironmentLogDownload {
  content: Uint8Array;
  fileName: string;
  contentType: string;
}

export class HostedayApiClient {
  private static readonly USER_AGENT = 'hosteday_vscode/1.0.0';

  constructor(private readonly sessionManager: SessionManager) {}

  /**
   * `GET /api/ide/me` — Verify the current session and return developer profile.
   */
  public async getMe(tokenOverride?: string): Promise<IdeUser> {
    const payload = await this.request<unknown>('/api/ide/me', {
      method: 'GET',
      tokenOverride,
    });
    const unwrapped = this.unwrapObject<IdeUser>(payload, ['user', 'data']);
    if (!unwrapped || typeof unwrapped !== 'object') {
      throw new HostedayApiError(tr("Invalid response from /api/ide/me."), 500, payload);
    }
    return unwrapped;
  }

  /**
   * `DELETE /api/ide/tokens/current` — Revoke the active IDE token on sign-out.
   */
  public async revokeCurrentToken(): Promise<void> {
    await this.request<unknown>('/api/ide/tokens/current', {
      method: 'DELETE',
    });
  }

  /**
   * `GET /api/ide/environments` — List environments accessible to the developer
   * (both owned and team memberships with roles and feature flags).
   */
  public async listEnvironments(): Promise<IdeEnvironment[]> {
    const payload = await this.request<unknown>('/api/ide/environments', {
      method: 'GET',
    });
    return this.unwrapArray<IdeEnvironment>(payload, ['environments', 'data']);
  }

  /**
   * `GET /api/ide/environments/{environment_id}/config?include_firebase_files=1`
   * Fetches the full project manifest (`HostedayOptionKeys` + optional Firebase files).
   */
  public async getEnvironmentConfig(
    environmentId: string,
    includeFirebaseFiles = true,
    signal?: AbortSignal
  ): Promise<IdeEnvironmentConfig> {
    const encodedId = encodeURIComponent(environmentId);
    const query = includeFirebaseFiles ? '?include_firebase_files=1' : '';
    const payload = await this.request<unknown>(
      `/api/ide/environments/${encodedId}/config${query}`,
      { method: 'GET', signal }
    );
    const config = this.unwrapObject<IdeEnvironmentConfig>(payload, ['config', 'data']);
    if (!config || typeof config !== 'object') {
      throw new HostedayApiError(
        tr("Invalid environment configuration payload for \"{0}\".", environmentId),
        500,
        payload
      );
    }

    // Preserve sibling `response.firebase_files ?? response.data?.firebase_files`
    const extractedFirebaseFiles = this.extractFirebaseFiles(payload, config);
    if (extractedFirebaseFiles) {
      return {
        ...config,
        firebase_files: extractedFirebaseFiles,
      };
    }

    return config;
  }

  private extractFirebaseFiles(
    payload: unknown,
    config: IdeEnvironmentConfig
  ): IdeEnvironmentConfig['firebase_files'] {
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      const root = payload as Record<string, unknown>;
      if (
        root.firebase_files &&
        typeof root.firebase_files === 'object' &&
        !Array.isArray(root.firebase_files)
      ) {
        return root.firebase_files as IdeEnvironmentConfig['firebase_files'];
      }
      if (root.data && typeof root.data === 'object' && !Array.isArray(root.data)) {
        const dataObj = root.data as Record<string, unknown>;
        if (
          dataObj.firebase_files &&
          typeof dataObj.firebase_files === 'object' &&
          !Array.isArray(dataObj.firebase_files)
        ) {
          return dataObj.firebase_files as IdeEnvironmentConfig['firebase_files'];
        }
      }
    }
    return config.firebase_files ?? null;
  }

  /**
   * `GET /api/ide/environments/{environment_id}/schema`
   * Fetches database tables, columns, SQL types, and per-table dynamic routes.
   * Reads `response.data?.tables` with backward compatibility for root-level arrays/objects.
   */
  public async getEnvironmentSchema(
    environmentId: string,
    signal?: AbortSignal
  ): Promise<IdeTableSchema[]> {
    const encodedId = encodeURIComponent(environmentId);
    const payload = await this.request<unknown>(
      `/api/ide/environments/${encodedId}/schema`,
      { method: 'GET', signal }
    );

    const rawTables = this.extractSchemaTablesArray(payload);
    return rawTables
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => this.normalizeTableSchema(item))
      .filter((table) => table.name.length > 0);
  }

  private extractSchemaTablesArray(payload: unknown): unknown[] {
    if (Array.isArray(payload)) {
      return payload;
    }
    if (!payload || typeof payload !== 'object') {
      return [];
    }
    const root = payload as Record<string, unknown>;
    // Primary contract: response.data?.tables
    if (root.data && typeof root.data === 'object' && !Array.isArray(root.data)) {
      const dataObj = root.data as Record<string, unknown>;
      if (Array.isArray(dataObj.tables)) {
        return dataObj.tables;
      }
      if (Array.isArray(dataObj.schema)) {
        return dataObj.schema;
      }
    }
    // Backward compatibility: root.tables, root.schema, or root.data as array
    if (Array.isArray(root.tables)) {
      return root.tables;
    }
    if (Array.isArray(root.schema)) {
      return root.schema;
    }
    if (Array.isArray(root.data)) {
      return root.data;
    }
    return [];
  }

  private normalizeTableSchema(raw: Record<string, unknown>): IdeTableSchema {
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    const columns = Array.isArray(raw.columns)
      ? (raw.columns as IdeTableSchema['columns'])
      : [];
    const routes = Array.isArray(raw.routes)
      ? (raw.routes as IdeDynamicRoute[]).map((route) => ({
          ...route,
          table: route.table || route.table_name || name,
        }))
      : [];
    const rawRelations = Array.isArray(raw.relations)
      ? raw.relations
      : Array.isArray(raw.relationships)
        ? raw.relationships
        : [];
    const relations = rawRelations
      .filter(
        (relation): relation is Record<string, unknown> =>
          Boolean(relation && typeof relation === 'object' && !Array.isArray(relation))
      )
      .map((relation): IdeTableRelation => ({
        name: this.readOptionalString(relation.name ?? relation.alias),
        type: this.readOptionalString(relation.type ?? relation.kind),
        relation_type: this.readOptionalString(relation.relation_type),
        cardinality: this.readOptionalString(relation.cardinality),
        column: this.readOptionalString(relation.column ?? relation.local_column),
        foreign_key: this.readOptionalString(relation.foreign_key),
        related_table: this.readOptionalString(
          relation.related_table ?? relation.referenced_table ?? relation.target_table ?? relation.table
        ),
        referenced_table: this.readOptionalString(relation.referenced_table),
        target_table: this.readOptionalString(relation.target_table),
        table: this.readOptionalString(relation.table),
        foreign_column: this.readOptionalString(relation.foreign_column),
        referenced_column: this.readOptionalString(relation.referenced_column),
      }));

    return {
      name,
      columns,
      relations,
      routes,
      row_count: typeof raw.row_count === 'number' ? raw.row_count : undefined,
      resource_path:
        typeof raw.resource_path === 'string' ? raw.resource_path : undefined,
    };
  }

  private readOptionalString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  }

  /**
   * `GET /api/ide/environments/{environment_id}/routes`
   * Fetches dynamic tenant routes (`tenant_routes`) configured for the environment.
   */
  public async getEnvironmentRoutes(
    environmentId: string,
    signal?: AbortSignal
  ): Promise<IdeDynamicRoute[]> {
    const encodedId = encodeURIComponent(environmentId);
    const payload = await this.request<unknown>(
      `/api/ide/environments/${encodedId}/routes`,
      { method: 'GET', signal }
    );
    return this.unwrapArray<IdeDynamicRoute>(payload, ['routes', 'tenant_routes', 'data']);
  }

  /**
   * `GET /api/ide/environments/{environment_id}/logs?path=...`
   * Lists files and directories in the environment logs directory.
   */
  public async listEnvironmentLogs(
    environmentId: string,
    path = '',
    signal?: AbortSignal
  ): Promise<EnvironmentLogsListing> {
    const encodedId = encodeURIComponent(environmentId);
    const query = new URLSearchParams();
    if (path) query.set('path', path);
    const suffix = query.size > 0 ? `?${query.toString()}` : '';
    const payload = await this.request<unknown>(
      `/api/ide/environments/${encodedId}/logs${suffix}`,
      { method: 'GET', signal }
    );
    const root = payload && typeof payload === 'object'
      ? payload as Record<string, unknown>
      : {};
    const data = root.data && typeof root.data === 'object'
      ? root.data as Record<string, unknown>
      : root;
    const entries = Array.isArray(data.entries) ? data.entries : [];
    return {
      path: typeof data.path === 'string' ? data.path : path,
      entries: entries.filter((entry): entry is EnvironmentLogEntry =>
        Boolean(entry && typeof entry === 'object' &&
          typeof (entry as Record<string, unknown>).name === 'string' &&
          typeof (entry as Record<string, unknown>).path === 'string' &&
          ['directory', 'file', 'symlink'].includes(String((entry as Record<string, unknown>).type))
        )
      ),
    };
  }

  /**
   * `GET /api/ide/environments/{environment_id}/logs/file?path=...`
   * Reads a text log file.
   */
  public async readEnvironmentLog(
    environmentId: string,
    path: string,
    signal?: AbortSignal
  ): Promise<EnvironmentLogFile> {
    const encodedId = encodeURIComponent(environmentId);
    const query = new URLSearchParams({ path });
    const payload = await this.request<unknown>(
      `/api/ide/environments/${encodedId}/logs/file?${query.toString()}`,
      { method: 'GET', signal }
    );
    const root = payload && typeof payload === 'object'
      ? payload as Record<string, unknown>
      : {};
    const candidate = root.file && typeof root.file === 'object'
      ? root.file as Record<string, unknown>
      : root.data && typeof root.data === 'object'
        ? root.data as Record<string, unknown>
        : root;
    if (typeof candidate.path !== 'string' || typeof candidate.content !== 'string') {
      throw new HostedayApiError(tr("Invalid logs file response."), 500, payload);
    }
    return {
      path: candidate.path,
      content: candidate.content,
      size: typeof candidate.size === 'number' ? candidate.size : 0,
      modified_at: typeof candidate.modified_at === 'number' ? candidate.modified_at : 0,
    };
  }

  /**
   * `GET /api/ide/environments/{environment_id}/logs/download?path=...`
   * Downloads a log file without attempting to parse its response as JSON.
   */
  public async downloadEnvironmentLog(
    environmentId: string,
    path: string,
    signal?: AbortSignal
  ): Promise<EnvironmentLogDownload> {
    const encodedId = encodeURIComponent(environmentId);
    const query = new URLSearchParams({ path });
    const endpoint = `/api/ide/environments/${encodedId}/logs/download?${query.toString()}`;
    const token = await this.sessionManager.getToken();
    if (!token) {
      throw new HostedayApiError(
        tr("You are not signed in to Hosteday Cloud. Run \"Hosteday: Sign In\" first."),
        401
      );
    }

    const baseUrl = this.sessionManager.getDashboardUrl();
    const targetUrl = this.resolveLockedControlPlaneUrl(baseUrl, endpoint);
    let response: Response;
    try {
      response = await fetch(targetUrl.toString(), {
        method: 'GET',
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'text/plain, application/octet-stream, */*',
          'User-Agent': HostedayApiClient.USER_AGENT,
        },
        signal,
      });
    } catch (err) {
      if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) throw err;
      const detail = err instanceof Error ? err.message : String(err);
      throw new HostedayApiError(
        tr("Network error while contacting {0}: {1}", baseUrl, detail), 0, err
      );
    }

    if (!response.ok) {
      const rawText = await response.text();
      const parsed = this.tryParseJson(rawText);
      const error = this.buildHttpError(response, parsed, rawText);
      if (response.status === 401) await this.sessionManager.clearSession();
      throw error;
    }

    const disposition = response.headers.get('content-disposition') ?? '';
    const encodedName = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
    const plainName = disposition.match(/filename="?([^";]+)"?/i)?.[1];
    let fileName = encodedName ? decodeURIComponent(encodedName) : (plainName ?? path.split('/').pop() ?? 'log.txt');
    fileName = fileName.replace(/[\\/\0-\x1f\x7f]/g, '') || 'log.txt';

    return {
      content: new Uint8Array(await response.arrayBuffer()),
      fileName,
      contentType: response.headers.get('content-type') ?? 'application/octet-stream',
    };
  }

  /**
   * `DELETE /api/ide/environments/{environment_id}/logs/file`
   * Deletes a regular log file from the environment logs directory.
   */
  public async deleteEnvironmentLog(
    environmentId: string,
    path: string,
    signal?: AbortSignal
  ): Promise<void> {
    const encodedId = encodeURIComponent(environmentId);
    const payload = await this.request<unknown>(
      `/api/ide/environments/${encodedId}/logs/file`,
      {
        method: 'DELETE',
        body: { path },
        signal,
      }
    );

    const root = payload && typeof payload === 'object'
      ? payload as Record<string, unknown>
      : {};
    if (root.success !== true) {
      throw new HostedayApiError(
        typeof root.message === 'string'
          ? root.message
          : tr("Unable to delete the log file."),
        500,
        payload
      );
    }
  }

  public async listSubscriptionPlans(signal?: AbortSignal): Promise<SubscriptionPlan[]> {
    const result = await this.request<{ data: SubscriptionPlan[] }>(
      '/api/v1/subscriptions/plans',
      { signal }
    );
    if (!Array.isArray(result.data)) { throw new HostedayApiError(tr("Invalid plans response"), 500); }
    return result.data.filter(plan => plan.available === true && typeof plan.id === 'string' && typeof plan.name === 'string' && typeof plan.yearly_price === 'string' && Number.isFinite(Number(plan.yearly_price)) && typeof plan.currency === 'string' && Array.isArray(plan.features));
  }

  public async createSubscriptionCheckout(
    planId: string,
    signal?: AbortSignal
  ): Promise<string> {
    const result = await this.request<{ data: { checkout_url: string } }>(
      `/api/v1/subscriptions/plans/${encodeURIComponent(planId)}/checkout`,
      { method: 'POST', body: {}, signal }
    );
    const value = result.data?.checkout_url;
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== 'dash.hosteday.com' || url.username || url.password || (url.port && url.port !== '443')) {
      throw new HostedayApiError(tr("Invalid checkout URL"), 500);
    }
    return value;
  }

  private async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const token = options.tokenOverride ?? (await this.sessionManager.getToken());
    if (!token) {
      throw new HostedayApiError(
        tr("You are not signed in to Hosteday Cloud. Run \"Hosteday: Sign In\" first."),
        401
      );
    }

    const baseUrl = path.startsWith('/api/v1/subscriptions/') ? 'https://dash.hosteday.com' : this.sessionManager.getDashboardUrl();
    const targetUrl = this.resolveLockedControlPlaneUrl(baseUrl, path);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'User-Agent': HostedayApiClient.USER_AGENT,
    };

    const init: RequestInit = {
      method: options.method ?? 'GET',
      redirect: 'error',
      headers,
      signal: options.signal,
    };

    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }

    let response: Response;
    try {
      response = await fetch(targetUrl.toString(), init);
    } catch (err) {
      if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        throw err;
      }
      const detail = err instanceof Error ? err.message : String(err);
      throw new HostedayApiError(
        tr("Network error while contacting {0}: {1}", baseUrl, detail),
        0,
        err
      );
    }

    const rawText = await response.text();
    const parsed = this.tryParseJson(rawText);

    if (!response.ok) {
      const error = this.buildHttpError(response, parsed, rawText);
      if (response.status === 401 && !options.tokenOverride) {
        await this.sessionManager.clearSession();
      }
      throw error;
    }

    if (response.status === 204 || rawText.trim().length === 0) {
      return {} as T;
    }

    return (parsed ?? rawText) as T;
  }

  /**
   * Enforces Origin Lock and Path Traversal Guard so Authorization tokens are
   * never transmitted to any host outside `https://dash.hosteday.com` or `*.hosteday.com`.
   */
  private resolveLockedControlPlaneUrl(baseUrl: string, path: string): URL {
    let base: URL;
    try {
      base = new URL(baseUrl);
    } catch {
      throw new HostedayApiError(
        tr("Invalid hosteday.dashboardUrl \"{0}\". Expected https://dash.hosteday.com.", baseUrl),
        400
      );
    }

    const host = base.hostname.toLowerCase();
    const isAllowedHost =
      host === 'dash.hosteday.com' ||
      host === 'hosteday.com' ||
      host.endsWith('.hosteday.com');

    if (base.protocol !== 'https:' || !isAllowedHost) {
      throw new HostedayApiError(
        tr("Origin Lock blocked request to \"{0}\". Tokens may only be sent to https://dash.hosteday.com or *.hosteday.com.", base.origin),
        403
      );
    }

    if (path.includes('..')) {
      throw new HostedayApiError(tr("Path Traversal Guard: \"..\" segments are not allowed."), 400);
    }

    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    const resolved = new URL(normalizedPath, base.origin);
    if (resolved.origin !== base.origin) {
      throw new HostedayApiError(
        tr("Origin Lock violation: resolved request URL does not match Control Plane origin."),
        403
      );
    }
    return resolved;
  }

  private buildHttpError(
    response: Response,
    parsed: unknown,
    rawText: string
  ): HostedayApiError {
    const status = response.status;
    const serverMessage = this.extractErrorMessage(parsed) || rawText.trim();

    if (status === 401) {
      return new HostedayApiError(
        serverMessage ||
          tr("Your Hosteday session is invalid or has expired (401). Please sign in again."),
        401,
        parsed
      );
    }

    if (status === 403) {
      return new HostedayApiError(
        serverMessage ||
          tr("You do not have permission to access this Hosteday resource (403)."),
        403,
        parsed
      );
    }

    if (status === 422) {
      return new HostedayApiError(
        serverMessage || tr("Hosteday rejected the request due to validation errors (422)."),
        422,
        parsed
      );
    }

    if (status === 429) {
      const retryHeader = response.headers.get('retry-after');
      const retryAfterSeconds = retryHeader ? (/^\d+$/.test(retryHeader) ? Number(retryHeader) : Math.max(0, Math.ceil((Date.parse(retryHeader) - Date.now()) / 1000))) : undefined;
      const retryNote =
        retryAfterSeconds && Number.isFinite(retryAfterSeconds)
          ? tr(" Retry after {0}s.", retryAfterSeconds)
          : '';
      return new HostedayApiError(
        (serverMessage || tr("Rate limit exceeded (429).")) + retryNote,
        429,
        parsed,
        Number.isFinite(retryAfterSeconds) ? retryAfterSeconds : undefined
      );
    }

    return new HostedayApiError(
      serverMessage || tr("Hosteday API request failed with HTTP {0}.", status),
      status,
      parsed
    );
  }

  private extractErrorMessage(parsed: unknown): string | null {
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    if (typeof record.message === 'string' && record.message.trim().length > 0) {
      // Append first validation error if present (Laravel 422 shape)
      if (record.errors && typeof record.errors === 'object') {
        const errorMap = record.errors as Record<string, unknown>;
        const firstKey = Object.keys(errorMap)[0];
        if (firstKey) {
          const val = errorMap[firstKey];
          if (Array.isArray(val) && typeof val[0] === 'string') {
            return `${record.message.trim()} (${val[0]})`;
          }
        }
      }
      return record.message.trim();
    }
    if (typeof record.error === 'string' && record.error.trim().length > 0) {
      return record.error.trim();
    }
    return null;
  }

  private tryParseJson(text: string): unknown {
    const trimmed = text.trim();
    if (!trimmed) {
      return null;
    }
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return null;
    }
  }

  private unwrapObject<T>(payload: unknown, keys: readonly string[]): T {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return payload as T;
    }
    const record = payload as Record<string, unknown>;
    for (const key of keys) {
      const candidate = record[key];
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        // Handle nested `{ data: { user: ... } }` or `{ data: { ... } }`
        if (key === 'data') {
          const inner = candidate as Record<string, unknown>;
          for (const innerKey of keys) {
            if (
              innerKey !== 'data' &&
              inner[innerKey] &&
              typeof inner[innerKey] === 'object' &&
              !Array.isArray(inner[innerKey])
            ) {
              return inner[innerKey] as T;
            }
          }
        }
        return candidate as T;
      }
    }
    return payload as T;
  }

  private unwrapArray<T>(payload: unknown, keys: readonly string[]): T[] {
    if (Array.isArray(payload)) {
      return payload as T[];
    }
    if (!payload || typeof payload !== 'object') {
      return [];
    }
    const record = payload as Record<string, unknown>;
    for (const key of keys) {
      const candidate = record[key];
      if (Array.isArray(candidate)) {
        return candidate as T[];
      }
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        const nested = candidate as Record<string, unknown>;
        for (const innerKey of keys) {
          if (Array.isArray(nested[innerKey])) {
            return nested[innerKey] as T[];
          }
        }
      }
    }
    return [];
  }
}

export interface SubscriptionPlan {
  id: string; name: string; description: string | null; yearly_price: string;
  currency: string; features: string[]; level: number | null; available: boolean;
}