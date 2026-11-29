import * as vscode from 'vscode';
import { strings } from '../subscriptions/i18n';
import { HostedayApiClient } from '../api/hostedayApiClient';
import { SessionManager } from '../auth/sessionManager';
import {
  IdeColumnSchema,
  IdeDynamicRoute,
  IdeEnvironment,
  IdeTableSchema,
} from '../types/hosteday';

export type HostedayTreeItem =
  | SubscriptionsTreeItem
  | SdkTargetTreeItem
  | CreateStarterTreeItem
  | EnvironmentTreeItem
  | SchemaSectionTreeItem
  | CustomRoutesSectionTreeItem
  | TableTreeItem
  | ColumnTreeItem
  | RouteTreeItem
  | InfoTreeItem;

export class SubscriptionsTreeItem extends vscode.TreeItem {
  public readonly kind = 'subscriptions' as const;
  constructor() {
    super(strings.subscriptions, vscode.TreeItemCollapsibleState.None);
    this.iconPath = new vscode.ThemeIcon('credit-card');
    this.command = { command: 'hosteday.subscriptions', title: strings.subscriptions };
  }
}

export class CreateStarterTreeItem extends vscode.TreeItem {
  public readonly kind = 'createStarter' as const;

  constructor(selectedType: string) {
    super('Create Full Starter Project', vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'createStarter';
    this.description = `Clone & initialize from official hosteday-${selectedType} examples`;
    this.tooltip = new vscode.MarkdownString(
      `Clone an official **hosteday-${selectedType}** starter project from GitHub into an empty workspace and auto-configure your linked environment.`
    );
    this.iconPath = new vscode.ThemeIcon(
      'rocket',
      new vscode.ThemeColor('charts.green')
    );
    this.command = {
      command: 'hosteday.createStarterProject',
      title: 'Hosteday: Create Full Starter Project',
    };
  }
}

export class SdkTargetTreeItem extends vscode.TreeItem {
  public readonly kind = 'sdkTarget' as const;

  constructor(selectedType: string) {
    const labelMap: Record<string, string> = {
      flutter: 'Flutter',
      kotlin: 'Kotlin (Android)',
      python: 'Python',
      web: 'Web',
    };
    const friendly = labelMap[selectedType];
    const title = friendly
      ? `SDK Target: ${friendly}`
      : 'SDK Target: Not Selected — Click to Choose';

    super(title, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'sdkTarget';
    this.description = friendly ? 'Click to change' : 'Required for Config & Firebase';
    this.iconPath = new vscode.ThemeIcon(
      friendly ? 'layers' : 'lock',
      new vscode.ThemeColor(friendly ? 'charts.green' : 'charts.yellow')
    );
    this.command = {
      command: 'hosteday.selectProjectType',
      title: 'Hosteday: Select Project Language / Type',
    };
  }
}

export class EnvironmentTreeItem extends vscode.TreeItem {
  public readonly kind = 'environment' as const;

  constructor(
    public readonly environment: IdeEnvironment,
    public readonly isLinked: boolean
  ) {
    super(environment.name, vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'environment';
    const domain = environment.project_domain || environment.domain || '';
    const linkedSuffix = isLinked ? ' (Linked)' : '';
    const statusSuffix = environment.status ? ` • ${environment.status}` : '';
    this.description = `${environment.role}${statusSuffix}${linkedSuffix}`;
    this.tooltip = new vscode.MarkdownString(
      [
        `**${environment.name}**${linkedSuffix}`,
        domain ? `- Domain: \`${domain}\`` : null,
        `- Environment ID: \`${environment.id}\``,
        `- Role: \`${environment.role}\``,
        environment.status ? `- Status: \`${environment.status}\`` : null,
      ]
        .filter(Boolean)
        .join('\n')
    );
    this.iconPath = new vscode.ThemeIcon(
      isLinked ? 'cloud' : 'server-environment',
      isLinked ? new vscode.ThemeColor('charts.green') : undefined
    );
  }
}

export class SchemaSectionTreeItem extends vscode.TreeItem {
  public readonly kind = 'schemaSection' as const;

  constructor(public readonly environment: IdeEnvironment) {
    super('Tables & Schema', vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'schemaSection';
    this.iconPath = new vscode.ThemeIcon('database');
  }
}

export class CustomRoutesSectionTreeItem extends vscode.TreeItem {
  public readonly kind = 'customRoutesSection' as const;

  constructor(
    public readonly environment: IdeEnvironment,
    public readonly routes: readonly IdeDynamicRoute[]
  ) {
    super('Custom Routes', vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'customRoutesSection';
    this.description = `${routes.length}`;
    this.iconPath = new vscode.ThemeIcon('globe');
  }
}

export class TableTreeItem extends vscode.TreeItem {
  public readonly kind = 'table' as const;

  constructor(
    public readonly environment: IdeEnvironment,
    public readonly table: IdeTableSchema,
    public readonly routes: readonly IdeDynamicRoute[]
  ) {
    super(table.name, vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'table';
    const colCount = table.columns.length;
    const routeMethods = Array.from(
      new Set(routes.map((r) => r.method.toUpperCase()))
    ).join('/');
    this.description = routeMethods
      ? `${colCount} cols • ${routeMethods}`
      : `${colCount} cols`;
    this.tooltip = new vscode.MarkdownString(
      [
        `**Table \`${table.name}\`**`,
        `- Columns: ${colCount}`,
        routes.length > 0
          ? `- Dynamic Routes: ${routes.map((r) => `\`${r.method.toUpperCase()} ${r.path || r.uri || ''}\``).join(', ')}`
          : '- Dynamic Routes: none',
      ].join('\n')
    );
    this.iconPath = new vscode.ThemeIcon('table');
  }
}

export class ColumnTreeItem extends vscode.TreeItem {
  public readonly kind = 'column' as const;

  constructor(public readonly column: IdeColumnSchema) {
    super(column.name, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'column';
    const isPk = Boolean(column.primary || column.is_primary);
    const typeLabel = column.data_type || column.type || 'string';
    const flags: string[] = [];
    if (isPk) {
      flags.push('PK');
    }
    if (column.nullable) {
      flags.push('nullable');
    }
    this.description =
      flags.length > 0 ? `${typeLabel} (${flags.join(', ')})` : typeLabel;
    this.iconPath = new vscode.ThemeIcon(isPk ? 'key' : 'symbol-field');
  }
}

export class RouteTreeItem extends vscode.TreeItem {
  public readonly kind = 'route' as const;

  constructor(
    public readonly environment: IdeEnvironment,
    public readonly route: IdeDynamicRoute,
    public readonly table?: IdeTableSchema
  ) {
    const method = (route.method || 'GET').toUpperCase();
    const routePath = route.path || route.uri || '/';
    super(`${method} ${routePath}`, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'route';
    const authLabel = route.auth_required ? 'auth' : 'public';
    this.description = route.action ? `${route.action} • ${authLabel}` : authLabel;
    this.iconPath = new vscode.ThemeIcon('symbol-interface');
  }
}

export class InfoTreeItem extends vscode.TreeItem {
  public readonly kind = 'info' as const;

  constructor(label: string, icon = 'info') {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'info';
    this.iconPath = new vscode.ThemeIcon(icon);
  }
}

interface CachedEnvironmentDetails {
  readonly tables: readonly IdeTableSchema[];
  readonly routes: readonly IdeDynamicRoute[];
}

/**
 * Interactive TreeDataProvider for the Hosteday Cloud sidebar (`hostedayProjectsView`).
 */
export class WorkspaceTreeProvider
  implements vscode.TreeDataProvider<HostedayTreeItem>, vscode.Disposable
{
  private readonly changeEmitter = new vscode.EventEmitter<
    HostedayTreeItem | undefined | void
  >();
  public readonly onDidChangeTreeData = this.changeEmitter.event;

  private environmentsCache: IdeEnvironment[] | null = null;
  private readonly detailsCache = new Map<string, CachedEnvironmentDetails>();

  constructor(
    private readonly sessionManager: SessionManager,
    private readonly apiClient: HostedayApiClient
  ) {}

  public refresh(): void {
    this.environmentsCache = null;
    this.detailsCache.clear();
    this.changeEmitter.fire();
  }

  public getCachedEnvironments(): readonly IdeEnvironment[] | null {
    return this.environmentsCache;
  }

  public getTreeItem(element: HostedayTreeItem): vscode.TreeItem {
    return element;
  }

  public async getChildren(element?: HostedayTreeItem): Promise<HostedayTreeItem[]> {
    const signedIn = await this.sessionManager.isSignedIn();
    if (!signedIn) {
      // Returning empty lets viewsWelcome render the sign-in CTA cleanly.
      return [];
    }

    if (!element) {
      return this.getRootEnvironments();
    }

    switch (element.kind) {
      case 'environment':
        return this.getEnvironmentChildren(element.environment);
      case 'schemaSection':
        return this.getSchemaSectionChildren(element.environment);
      case 'customRoutesSection':
        return element.routes.map((route) => new RouteTreeItem(element.environment, route));
      case 'table':
        return this.getTableChildren(element.environment, element.table, element.routes);
      default:
        return [];
    }
  }

  private async getRootEnvironments(): Promise<HostedayTreeItem[]> {
    const folder = vscode.workspace.workspaceFolders?.[0];
    const selectedType = vscode.workspace
      .getConfiguration('hosteday', folder?.uri)
      .get<string>('projectType', '')
      .trim()
      .toLowerCase();
    const headerItems: HostedayTreeItem[] = [new SubscriptionsTreeItem(), new SdkTargetTreeItem(selectedType)];
    const hasSelectedProjectType =
      selectedType === 'flutter' ||
      selectedType === 'kotlin' ||
      selectedType === 'python' ||
      selectedType === 'web';
    if (hasSelectedProjectType) {
      headerItems.push(new CreateStarterTreeItem(selectedType));
    }

    try {
      const environments =
        this.environmentsCache ?? (await this.apiClient.listEnvironments());
      this.environmentsCache = environments;

      if (environments.length === 0) {
        return [...headerItems, new InfoTreeItem('No Hosteday environments found.')];
      }

      const linkedId = this.getLinkedEnvironmentId();
      return [
        ...headerItems,
        ...environments.map(
          (env) => new EnvironmentTreeItem(env, Boolean(linkedId && env.id === linkedId))
        ),
      ];
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return [...headerItems, new InfoTreeItem(`Error loading environments: ${message}`, 'error')];
    }
  }

  private async getEnvironmentChildren(
    environment: IdeEnvironment
  ): Promise<HostedayTreeItem[]> {
    const items: HostedayTreeItem[] = [new SchemaSectionTreeItem(environment)];
    try {
      const details = await this.loadEnvironmentDetails(environment.id);
      const tableNames = new Set(details.tables.map((t) => t.name.toLowerCase()));
      const unmappedRoutes = details.routes.filter((route) => {
        const matchedTable = this.matchRouteTableName(route, tableNames);
        return !matchedTable;
      });
      if (unmappedRoutes.length > 0) {
        items.push(new CustomRoutesSectionTreeItem(environment, unmappedRoutes));
      }
    } catch {
      // Schema section expansion will surface any error cleanly
    }
    return items;
  }

  private async getSchemaSectionChildren(
    environment: IdeEnvironment
  ): Promise<HostedayTreeItem[]> {
    try {
      const details = await this.loadEnvironmentDetails(environment.id);
      if (details.tables.length === 0) {
        return [new InfoTreeItem('No tables found in this environment.')];
      }

      const tableNames = new Set(details.tables.map((t) => t.name.toLowerCase()));
      return details.tables.map((table) => {
        const lowerName = table.name.toLowerCase();
        const envRoutesForTable = details.routes.filter(
          (route) => this.matchRouteTableName(route, tableNames) === lowerName
        );
        const mergedRoutes = this.mergeUniqueRoutes(
          table.routes ?? [],
          envRoutesForTable
        );
        return new TableTreeItem(environment, table, mergedRoutes);
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return [new InfoTreeItem(`Error loading schema: ${message}`, 'error')];
    }
  }

  private getTableChildren(
    environment: IdeEnvironment,
    table: IdeTableSchema,
    routes: readonly IdeDynamicRoute[]
  ): HostedayTreeItem[] {
    const items: HostedayTreeItem[] = table.columns.map(
      (col) => new ColumnTreeItem(col)
    );
    for (const route of routes) {
      items.push(new RouteTreeItem(environment, route, table));
    }
    if (items.length === 0) {
      return [new InfoTreeItem('No columns or routes found.')];
    }
    return items;
  }

  private async loadEnvironmentDetails(
    environmentId: string
  ): Promise<CachedEnvironmentDetails> {
    const cached = this.detailsCache.get(environmentId);
    if (cached) {
      return cached;
    }

    const [tables, routes] = await Promise.all([
      this.apiClient.getEnvironmentSchema(environmentId),
      this.apiClient.getEnvironmentRoutes(environmentId).catch(() => [] as IdeDynamicRoute[]),
    ]);

    const details: CachedEnvironmentDetails = { tables, routes };
    this.detailsCache.set(environmentId, details);
    return details;
  }

  private mergeUniqueRoutes(
    primary: readonly IdeDynamicRoute[],
    secondary: readonly IdeDynamicRoute[]
  ): IdeDynamicRoute[] {
    const seen = new Set<string>();
    const merged: IdeDynamicRoute[] = [];
    for (const route of [...primary, ...secondary]) {
      const method = (route.method || 'GET').trim().toUpperCase();
      const normalizedPath = (route.path || route.uri || '')
        .trim()
        .replace(/^\/+/, '')
        .replace(/^api\/+/i, '')
        .toLowerCase();
      const key = `${method}:${normalizedPath}`;
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(route);
      }
    }
    return merged;
  }

  private matchRouteTableName(
    route: IdeDynamicRoute,
    tableNames: ReadonlySet<string>
  ): string | null {
    const explicit = (route.table || route.table_name || '').trim().toLowerCase();
    if (explicit && tableNames.has(explicit)) {
      return explicit;
    }

    const rawPath = (route.path || route.uri || '')
      .trim()
      .replace(/^\/+/, '')
      .replace(/^api\/+/i, '');
    const firstSegment = rawPath.split('/')[0]?.toLowerCase() ?? '';
    if (firstSegment && tableNames.has(firstSegment)) {
      return firstSegment;
    }
    return null;
  }

  private getLinkedEnvironmentId(): string {
    const folder = vscode.workspace.workspaceFolders?.[0];
    return (
      vscode.workspace
        .getConfiguration('hosteday', folder?.uri)
        .get<string>('linkedEnvironmentId', '')
        .trim()
    );
  }

  public dispose(): void {
    this.changeEmitter.dispose();
  }
}
