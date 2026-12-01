import { t as tr } from '../localization/i18n';
import * as vscode from 'vscode';
import { HostedayApiClient } from '../api/hostedayApiClient';
import { SessionManager } from '../auth/sessionManager';
import {
  IdeColumnSchema,
  IdeDynamicRoute,
  IdeTableSchema,
} from '../types/hosteday';
import { extensionErrorReporter } from '../errors/errorReporter';

interface CachedSchemaState {
  readonly environmentId: string;
  readonly tables: readonly IdeTableSchema[];
  readonly routes: readonly IdeDynamicRoute[];
}

/**
 * Provides smart IntelliSense completions (table/route names and column/filter keys)
 * and instant Markdown Hover documentation for Hosteday SDK calls across Dart,
 * Kotlin, Python, TypeScript, and JavaScript.
 */
export class SchemaCompletionProvider
  implements vscode.CompletionItemProvider, vscode.HoverProvider, vscode.Disposable
{
  private cache: CachedSchemaState | null = null;
  private inFlightLoad: Promise<CachedSchemaState | null> | null = null;
  private readonly reportedLoadFailures = new Set<string>();
  private failedEnvironmentId: string | null = null;
  private failedLoadAt = 0;

  constructor(
    private readonly sessionManager: SessionManager,
    private readonly apiClient: HostedayApiClient
  ) {}

  /**
   * Clears cached schema/routes and preloads the currently linked environment if signed in.
   */
  public invalidateCache(): void {
    this.cache = null;
    this.inFlightLoad = null;
    this.reportedLoadFailures.clear();
    this.failedEnvironmentId = null;
    this.failedLoadAt = 0;
    void this.ensureSchemaLoaded().catch((error: unknown) => {
      extensionErrorReporter.log(error, 'load schema for IntelliSense');
    });
  }

  public async provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position
  ): Promise<vscode.CompletionItem[] | undefined> {
    const schema = await this.ensureSchemaLoaded();
    if (!schema || (schema.tables.length === 0 && schema.routes.length === 0)) {
      return undefined;
    }

    const linePrefix = document.lineAt(position.line).text.slice(0, position.character);

    // 1) Resource / Route name completion inside Hosteday SDK calls
    if (this.isRouteArgumentContext(linePrefix)) {
      return this.buildRouteAndTableCompletions(schema);
    }

    // 2) Column / Filter key completion inside filters / body / mapOf blocks
    const windowText = this.getPrecedingWindowText(document, position, 25);
    if (this.isFilterOrBodyKeyContext(windowText, linePrefix)) {
      const inferredTable = this.inferEnclosingTable(windowText, schema.tables);
      if (inferredTable) {
        return this.buildColumnCompletions(inferredTable, false);
      }
      // Fallback: suggest columns from all tables grouped clearly with table name
      const allItems: vscode.CompletionItem[] = [];
      for (const table of schema.tables) {
        allItems.push(...this.buildColumnCompletions(table, true));
      }
      return allItems;
    }

    return undefined;
  }

  public async provideHover(
    document: vscode.TextDocument,
    position: vscode.Position
  ): Promise<vscode.Hover | undefined> {
    const schema = await this.ensureSchemaLoaded();
    if (!schema || schema.tables.length === 0) {
      return undefined;
    }

    const literal = this.extractStringLiteralAtPosition(document, position);
    if (!literal) {
      return undefined;
    }

    const normalized = this.normalizeResourceName(literal.value);
    if (!normalized) {
      return undefined;
    }

    // Match either exact table name or first path segment (e.g. "auctions/1" -> "auctions")
    const firstSegment = normalized.split('/')[0];
    const table = schema.tables.find(
      (t) =>
        t.name.toLowerCase() === normalized.toLowerCase() ||
        t.name.toLowerCase() === firstSegment.toLowerCase() ||
        (t.resource_path &&
          this.normalizeResourceName(t.resource_path).toLowerCase() ===
            normalized.toLowerCase())
    );

    if (!table) {
      return undefined;
    }

    const matchingRoutes = this.getRoutesForTable(table, schema.routes);
    const md = this.buildTableHoverMarkdown(table, matchingRoutes);
    return new vscode.Hover(md, literal.range);
  }

  // ---------------------------------------------------------------------------
  // Context Detection Helpers
  // ---------------------------------------------------------------------------

  private isRouteArgumentContext(linePrefix: string): boolean {
    // Matches e.g.:
    //   Hosteday.client.index('
    //   Hosteday.client.create("
    //   Hosteday.http.get('/
    //   client.update('
    const pattern =
      /(?:Hosteday\.(?:client|http)|client)\.(?:index|show|create|update|delete|get|post|put|patch|request)\s*\(\s*(?:path\s*[:=]\s*)?['"][^'"]*$/;
    return pattern.test(linePrefix);
  }

  private isFilterOrBodyKeyContext(windowText: string, linePrefix: string): boolean {
    // Must currently be typing inside a string literal key
    const insideString = /['"][a-zA-Z0-9_]*$/.test(linePrefix);
    if (!insideString) {
      return false;
    }

    // Check if cursor is after a map/dict opening for filters or body or Kotlin mapOf(...)
    const hasFilterOrBodyAnchor =
      /(?:filters\s*[:=]\s*\{|body\s*[:=]\s*(?:\{|mapOf\s*\()|(?:create|update|post|put|patch)\s*\([^)]*mapOf\s*\(|filters\s*=\s*listOf\s*\()/i.test(
        windowText
      );
    if (!hasFilterOrBodyAnchor) {
      return false;
    }

    // Avoid suggesting column names when typing a map value right after `:` or `to`
    const isValuePosition = /(?::\s*['"][^'"]*$|=>\s*['"][^'"]*$|\bto\s+['"][^'"]*$)/.test(
      linePrefix
    );
    return !isValuePosition;
  }

  private inferEnclosingTable(
    windowText: string,
    tables: readonly IdeTableSchema[]
  ): IdeTableSchema | undefined {
    // Find the last Hosteday SDK call resource argument before the cursor
    const callRegex =
      /(?:Hosteday\.(?:client|http)|client)\.(?:index|show|create|update|delete|get|post|put|patch)\s*\(\s*(?:path\s*[:=]\s*)?['"]([^'"]+)['"]/g;
    let lastResource: string | null = null;
    let match: RegExpExecArray | null;
    while ((match = callRegex.exec(windowText)) !== null) {
      lastResource = match[1];
    }

    if (!lastResource) {
      return undefined;
    }

    const normalized = this.normalizeResourceName(lastResource).split('/')[0].toLowerCase();
    return tables.find(
      (t) =>
        t.name.toLowerCase() === normalized ||
        (t.resource_path &&
          this.normalizeResourceName(t.resource_path).toLowerCase() === normalized)
    );
  }

  private getPrecedingWindowText(
    document: vscode.TextDocument,
    position: vscode.Position,
    maxLinesBack: number
  ): string {
    const startLine = Math.max(0, position.line - maxLinesBack);
    const range = new vscode.Range(
      new vscode.Position(startLine, 0),
      position
    );
    return document.getText(range);
  }

  private extractStringLiteralAtPosition(
    document: vscode.TextDocument,
    position: vscode.Position
  ): { value: string; range: vscode.Range } | null {
    const lineText = document.lineAt(position.line).text;
    const regex = /(['"])([^'"\\]+)\1/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(lineText)) !== null) {
      const start = match.index + 1;
      const end = start + match[2].length;
      if (position.character >= match.index && position.character <= end + 1) {
        return {
          value: match[2],
          range: new vscode.Range(
            new vscode.Position(position.line, start),
            new vscode.Position(position.line, end)
          ),
        };
      }
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Completion & Hover Builders
  // ---------------------------------------------------------------------------

  private buildRouteAndTableCompletions(
    schema: CachedSchemaState
  ): vscode.CompletionItem[] {
    const items: vscode.CompletionItem[] = [];
    const seen = new Set<string>();

    for (const table of schema.tables) {
      const cleanName = this.normalizeResourceName(table.resource_path || table.name);
      const tableRoutes = this.getRoutesForTable(table, schema.routes);
      const methods = Array.from(
        new Set(tableRoutes.map((r) => r.method.toUpperCase()))
      );

      if (!seen.has(cleanName)) {
        seen.add(cleanName);
        const item = new vscode.CompletionItem(
          cleanName,
          vscode.CompletionItemKind.Module
        );
        item.detail = tr("Hosteday Table ({0} cols{1})", table.columns.length, methods.length ? ` • ${methods.join('/')}` : '');
        item.documentation = this.buildTableHoverMarkdown(table, tableRoutes);
        item.sortText = `0_${cleanName}`;
        items.push(item);
      }
    }

    // Also include distinct dynamic routes not already listed verbatim
    for (const route of schema.routes) {
      const rawPath = (route.path || route.uri || '').trim();
      if (!rawPath) {
        continue;
      }
      const cleanPath = this.normalizeResourceName(rawPath);
      if (!cleanPath || seen.has(cleanPath)) {
        continue;
      }
      seen.add(cleanPath);
      const method = (route.method || 'GET').toUpperCase();
      const item = new vscode.CompletionItem(
        cleanPath,
        vscode.CompletionItemKind.Interface
      );
      item.detail = tr("Hosteday Route ({0})", method);
      item.documentation = new vscode.MarkdownString(
        tr("**Dynamic Route:** `{0} /{1}`\n\n", method, cleanPath) +
          tr("- Auth required: `{0}`", route.auth_required ? tr("yes") : tr("no")) +
          (route.description ? `\n- ${route.description}` : '')
      );
      item.sortText = `1_${cleanPath}`;
      items.push(item);
    }

    return items;
  }

  private buildColumnCompletions(
    table: IdeTableSchema,
    includeTablePrefix: boolean
  ): vscode.CompletionItem[] {
    return table.columns.map((col: IdeColumnSchema) => {
      const sqlType = col.data_type || col.type || 'string';
      const isPk = Boolean(col.primary || col.is_primary);
      const flags: string[] = [];
      if (isPk) {
        flags.push('PK');
      }
      if (col.nullable) {
        flags.push(tr("nullable"));
      }
      const flagSuffix = flags.length ? ` (${flags.join(', ')})` : '';

      const item = new vscode.CompletionItem(
        col.name,
        isPk ? vscode.CompletionItemKind.Keyword : vscode.CompletionItemKind.Field
      );
      item.detail = includeTablePrefix
        ? `${table.name}.${col.name} • ${sqlType}${flagSuffix}`
        : `${sqlType}${flagSuffix}`;
      item.documentation = new vscode.MarkdownString(
        [
          tr("**Column `{0}.{1}`**", table.name, col.name),
          tr("- Type: `{0}`", sqlType),
          tr("- Nullable: `{0}`", col.nullable ? tr("Yes") : tr("No")),
          isPk ? tr("- Key: `Primary Key`") : null,
          col.default !== undefined && col.default !== null
            ? tr("- Default: `{0}`", String(col.default))
            : null,
        ]
          .filter(Boolean)
          .join('\n')
      );
      item.sortText = includeTablePrefix ? `1_${table.name}_${col.name}` : `0_${col.name}`;
      return item;
    });
  }

  private buildTableHoverMarkdown(
    table: IdeTableSchema,
    routes: readonly IdeDynamicRoute[]
  ): vscode.MarkdownString {
    const md = new vscode.MarkdownString();
    md.isTrusted = false;

    md.appendMarkdown(
      tr("### Hosteday Table: `{0}` ({1} columns)\n\n", table.name, table.columns.length)
    );

    if (table.columns.length > 0) {
      md.appendMarkdown(tr('| Column | Type | Nullable | Key |\n'));
      md.appendMarkdown('| :--- | :--- | :---: | :---: |\n');
      for (const col of table.columns) {
        const sqlType = col.data_type || col.type || 'string';
        const nullable = col.nullable ? tr("Yes") : tr("No");
        const key = col.primary || col.is_primary ? 'PK' : '—';
        md.appendMarkdown(`| \`${col.name}\` | \`${sqlType}\` | ${nullable} | ${key} |\n`);
      }
    }

    if (routes.length > 0) {
      md.appendMarkdown(tr('\n**Dynamic Routes:**\n'));
      for (const route of routes) {
        const method = (route.method || 'GET').toUpperCase();
        const routePath = this.normalizeResourceName(route.path || route.uri || table.name);
        const authTag = route.auth_required ? tr("Auth required") : tr("Public");
        md.appendMarkdown(`- \`${method} /${routePath}\` — *${authTag}*\n`);
      }
    }

    return md;
  }

  private getRoutesForTable(
    table: IdeTableSchema,
    routes: readonly IdeDynamicRoute[]
  ): IdeDynamicRoute[] {
    const lowerTable = table.name.toLowerCase();
    return routes.filter((route) => {
      const explicit = (route.table || route.table_name || '').trim().toLowerCase();
      if (explicit && explicit === lowerTable) {
        return true;
      }
      const seg = this.normalizeResourceName(route.path || route.uri || '')
        .split('/')[0]
        ?.toLowerCase();
      return seg === lowerTable;
    });
  }

  // ---------------------------------------------------------------------------
  // Linked Environment Schema Cache
  // ---------------------------------------------------------------------------

  private async ensureSchemaLoaded(): Promise<CachedSchemaState | null> {
    const signedIn = await this.sessionManager.isSignedIn();
    if (!signedIn) {
      return null;
    }

    const linkedId = this.getLinkedEnvironmentId();
    if (!linkedId) {
      return null;
    }

    if (this.cache && this.cache.environmentId === linkedId) {
      return this.cache;
    }

    if (
      this.failedEnvironmentId === linkedId &&
      Date.now() - this.failedLoadAt < 15_000
    ) {
      return null;
    }

    if (this.inFlightLoad) {
      return this.inFlightLoad;
    }

    this.inFlightLoad = (async (): Promise<CachedSchemaState | null> => {
      try {
        const [tables, envRoutes] = await Promise.all([
          this.apiClient.getEnvironmentSchema(linkedId),
          this.apiClient.getEnvironmentRoutes(linkedId).catch((error: unknown) => {
            this.logLoadFailure(error, linkedId, 'load dynamic routes for IntelliSense');
            return [] as IdeDynamicRoute[];
          }),
        ]);
        const seen = new Set<string>();
        const routes: IdeDynamicRoute[] = [];
        for (const table of tables) {
          for (const route of table.routes ?? []) {
            const key = `${(route.method || 'GET').toUpperCase()}:${this.normalizeResourceName(route.path || route.uri || '').toLowerCase()}`;
            if (!seen.has(key)) {
              seen.add(key);
              routes.push({
                ...route,
                table: route.table || route.table_name || table.name,
              });
            }
          }
        }
        for (const route of envRoutes) {
          const key = `${(route.method || 'GET').toUpperCase()}:${this.normalizeResourceName(route.path || route.uri || '').toLowerCase()}`;
          if (!seen.has(key)) {
            seen.add(key);
            routes.push(route);
          }
        }
        this.cache = { environmentId: linkedId, tables, routes };
        this.failedEnvironmentId = null;
        this.failedLoadAt = 0;
        return this.cache;
      } catch (error) {
        this.failedEnvironmentId = linkedId;
        this.failedLoadAt = Date.now();
        this.logLoadFailure(error, linkedId, 'load schema for IntelliSense');
        return null;
      } finally {
        this.inFlightLoad = null;
      }
    })();

    return this.inFlightLoad;
  }

  private logLoadFailure(error: unknown, environmentId: string, operation: string): void {
    const key = `${environmentId}:${operation}`;
    if (this.reportedLoadFailures.has(key)) {
      return;
    }
    this.reportedLoadFailures.add(key);
    extensionErrorReporter.log(error, operation);
  }

  private getLinkedEnvironmentId(): string {
    const folder = vscode.workspace.workspaceFolders?.[0];
    return vscode.workspace
      .getConfiguration('hosteday', folder?.uri)
      .get<string>('linkedEnvironmentId', '')
      .trim();
  }

  private normalizeResourceName(raw: string): string {
    return raw
      .trim()
      .replace(/^\/+/, '')
      .replace(/^api\/+/i, '')
      .replace(/\/+$/, '');
  }

  public dispose(): void {
    this.cache = null;
    this.inFlightLoad = null;
  }
}
