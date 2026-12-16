import { t as tr } from '../localization/i18n';
import * as vscode from 'vscode';
import { strings } from '../subscriptions/i18n';
import { HostedayApiClient, EnvironmentLogEntry } from '../api/hostedayApiClient';
import { SessionManager } from '../auth/sessionManager';
import { extensionErrorReporter } from '../errors/errorReporter';
import { ModelGeneratorLaunchOptions } from '../generators/modelGeneratorTypes';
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
  | GenerateModelsTreeItem
  | SchemaSectionTreeItem
  | DeveloperSectionTreeItem
  | LogsTreeItem
  | LogDirectoryTreeItem
  | LogEntryTreeItem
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

  constructor(selectedType: string | null, hasWorkspace: boolean) {
    super(tr("Create Full Starter Project"), vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'createStarter';
    const enabled = Boolean(selectedType && hasWorkspace);
    this.description = !selectedType
      ? tr("Select SDK Target first")
      : !hasWorkspace
        ? tr("Open a workspace folder first")
        : tr("Clone & initialize from official hosteday-{0} examples", selectedType);
    this.tooltip = new vscode.MarkdownString(
      enabled
        ? tr("Clone an official **hosteday-{0}** starter project from GitHub into the workspace and auto-configure your linked environment.", selectedType)
        : tr("Select an SDK Target and open a workspace folder to enable starter project creation.")
    );
    this.iconPath = new vscode.ThemeIcon(
      enabled ? 'rocket' : 'lock',
      new vscode.ThemeColor(enabled ? 'charts.green' : 'disabledForeground')
    );
    if (enabled) {
      this.command = {
        command: 'hosteday.createStarterProject',
        title: tr("Hosteday: Create Full Starter Project"),
      };
    }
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
      ? tr("SDK Target: {0}", friendly)
      : tr("SDK Target: Not Selected — Click to Choose");

    super(title, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'sdkTarget';
    this.description = friendly ? tr("Click to change") : tr("Required for Config & Firebase");
    this.iconPath = new vscode.ThemeIcon(
      friendly ? 'layers' : 'lock',
      new vscode.ThemeColor(friendly ? 'charts.green' : 'charts.yellow')
    );
    this.command = {
      command: 'hosteday.selectProjectType',
      title: tr("Hosteday: Select Project Language / Type"),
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
    const linkedSuffix = isLinked ? tr(" (Linked)") : '';
    const statusSuffix = environment.status ? ` • ${environment.status}` : '';
    this.description = `${environment.role}${statusSuffix}${linkedSuffix}`;
    this.tooltip = new vscode.MarkdownString(
      [
        `**${environment.name}**${linkedSuffix}`,
        domain ? tr("- Domain: `{0}`", domain) : null,
        tr("- Environment ID: `{0}`", environment.id),
        tr("- Role: `{0}`", environment.role),
        environment.status ? tr("- Status: `{0}`", environment.status) : null,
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

export class GenerateModelsTreeItem extends vscode.TreeItem {
  public readonly kind = 'generateModels' as const;

  constructor(public readonly environment: IdeEnvironment) {
    super(tr('Generate Models'), vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'generateModels';
    this.description = environment.name;
    this.iconPath = new vscode.ThemeIcon('symbol-class');
    const launchOptions: ModelGeneratorLaunchOptions = {
      environment,
      source: 'database',
    };
    this.command = {
      command: 'hosteday.openModelGenerator',
      title: tr('Generate Models'),
      arguments: [launchOptions],
    };
    this.tooltip = tr('Generate models using only the schema from this environment.');
  }
}

export class SchemaSectionTreeItem extends vscode.TreeItem {
  public readonly kind = 'schemaSection' as const;

  constructor(public readonly environment: IdeEnvironment) {
    super(tr("Tables & Schema"), vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'schemaSection';
    this.iconPath = new vscode.ThemeIcon('database');
    this.tooltip = new vscode.MarkdownString(
      tr("Expand to browse this environment’s tables, columns, SQL types, and available dynamic routes. Requires a signed-in HosteDay account and an environment you can access.")
    );
  }
}

export class DeveloperSectionTreeItem extends vscode.TreeItem {
  public readonly kind = 'developerSection' as const;

  constructor(public readonly environment: IdeEnvironment) {
    super('Developer', vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'developerSection';
    this.iconPath = new vscode.ThemeIcon('tools');
    this.tooltip = 'Developer tools for this environment.';
  }
}

export class LogsTreeItem extends vscode.TreeItem {
  public readonly kind = 'logs' as const;

  constructor(
    public readonly environment: IdeEnvironment,
    public readonly path = ''
  ) {
    super(
      path ? path.split('/').pop() || 'Logs' : 'Logs',
      vscode.TreeItemCollapsibleState.Collapsed
    );
    this.contextValue = 'environmentLogs';
    this.iconPath = new vscode.ThemeIcon('folder');
    this.description = path ? undefined : 'storage/logs';
    this.tooltip = path
      ? `Browse ${path}`
      : `Browse log files for ${environment.name}.`;
  }
}

export class LogDirectoryTreeItem extends vscode.TreeItem {
  public readonly kind = 'logDirectory' as const;

  constructor(
    public readonly environment: IdeEnvironment,
    public readonly entry: EnvironmentLogEntry
  ) {
    super(entry.name, vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'environmentLogDirectory';
    this.iconPath = new vscode.ThemeIcon('folder');
    this.tooltip = entry.path;
  }
}

export class LogEntryTreeItem extends vscode.TreeItem {
  public readonly kind = 'logEntry' as const;

  constructor(
    public readonly environment: IdeEnvironment,
    public readonly entry: EnvironmentLogEntry
  ) {
    super(entry.name, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'environmentLogFile';
    this.description = entry.type === 'symlink'
      ? 'symlink'
      : `${entry.size.toLocaleString()} bytes`;
    this.iconPath = new vscode.ThemeIcon(
      entry.type === 'symlink' ? 'file-symlink-file' : 'file-text'
    );
    this.tooltip = entry.path;
    if (entry.type === 'file') {
      this.command = {
        command: 'hosteday.openEnvironmentLog',
        title: 'Open Log File',
        arguments: [environment, entry],
      };
    }
  }
}

export class CustomRoutesSectionTreeItem extends vscode.TreeItem {
  public readonly kind = 'customRoutesSection' as const;

  constructor(
    public readonly environment: IdeEnvironment,
    public readonly routes: readonly IdeDynamicRoute[]
  ) {
    super(tr("Custom Routes"), vscode.TreeItemCollapsibleState.Collapsed);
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
      ? tr("{0} cols • {1}", colCount, routeMethods)
      : tr("{0} cols", colCount);
    this.tooltip = new vscode.MarkdownString(
      [
        tr("**Table `{0}`**", table.name),
        tr("- Columns: {0}", colCount),
        routes.length > 0
          ? tr("- Dynamic Routes: {0}", routes.map((r) => `\`${r.method.toUpperCase()} ${r.path || r.uri || ''}\``).join(', '))
          : tr("- Dynamic Routes: none"),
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
      flags.push(tr("nullable"));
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
    const authLabel = route.auth_required ? tr("auth") : tr("public");
    this.description = route.action ? `${route.action} • ${authLabel}` : authLabel;
    this.iconPath = new vscode.ThemeIcon('symbol-interface');
  }
}

export class InfoTreeItem extends vscode.TreeItem {
  public readonly kind = 'info' as const;

  constructor(label: string, icon = 'info', command?: vscode.Command) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'info';
    this.iconPath = new vscode.ThemeIcon(icon);
    this.command = command;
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

  private readonly guidanceEmitter = new vscode.EventEmitter<string | undefined>();
  public readonly onDidChangeGuidance = this.guidanceEmitter.event;

  private environmentsCache: IdeEnvironment[] | null = null;
  private readonly detailsCache = new Map<string, CachedEnvironmentDetails>();

  constructor(
    private readonly sessionManager: SessionManager,
    private readonly apiClient: HostedayApiClient
  ) {}

  public refresh(): void {
    this.guidanceEmitter.fire(undefined);
    this.environmentsCache = null;
    this.detailsCache.clear();
    this.changeEmitter.fire();
  }

  public getCachedEnvironments(): readonly IdeEnvironment[] | null {
    return this.environmentsCache;
  }

  public async getEnvironmentTables(
    environmentId: string
  ): Promise<readonly IdeTableSchema[]> {
    return (await this.loadEnvironmentDetails(environmentId)).tables;
  }

  public getTreeItem(element: HostedayTreeItem): vscode.TreeItem {
    return element;
  }

  public async getChildren(element?: HostedayTreeItem): Promise<HostedayTreeItem[]> {
    const signedIn = await this.sessionManager.isSignedIn();
    if (!element) { this.guidanceEmitter.fire(undefined); }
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
      case 'generateModels':
        return [];
      case 'schemaSection':
        return this.getSchemaSectionChildren(element.environment);
      case 'developerSection':
        return [new LogsTreeItem(element.environment)];
      case 'logs':
        return this.getLogsChildren(element.environment, element.path);
      case 'logDirectory':
        return this.getLogsChildren(element.environment, element.entry.path);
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
    const selectedType = (
      vscode.workspace
        .getConfiguration('hosteday', folder?.uri)
        .get<string>('projectType', '') ||
      vscode.workspace.getConfiguration('hosteday').get<string>('defaultProjectType', '')
    )
      .trim()
      .toLowerCase();
    const hasSelectedProjectType =
      selectedType === 'flutter' ||
      selectedType === 'kotlin' ||
      selectedType === 'python' ||
      selectedType === 'web';
    const headerItems: HostedayTreeItem[] = [
      new SubscriptionsTreeItem(),
      new SdkTargetTreeItem(selectedType),
      new CreateStarterTreeItem(hasSelectedProjectType ? selectedType : null, Boolean(folder)),
    ];
    if (!folder) { this.guidanceEmitter.fire(strings.onboardingOpenWorkspace); }

    try {
      const environments =
        this.environmentsCache ?? (await this.apiClient.listEnvironments());
      this.environmentsCache = environments;

      if (environments.length === 0) {
        if (!hasSelectedProjectType) {
          headerItems.push(
            new InfoTreeItem(strings.onboardingChooseSdk, 'layers', {
              command: 'hosteday.selectProjectType',
              title: strings.onboardingChooseSdk,
            })
          );
        }
        return [...headerItems, new InfoTreeItem(tr("No Hosteday environments found."))];
      }

      const linkedId = folder ? this.getLinkedEnvironmentId() : '';
      if (folder && (!linkedId || !environments.some((environment) => environment.id === linkedId))) {
        headerItems.push(
          new InfoTreeItem(strings.onboardingLinkEnvironment, 'cloud', {
            command: 'hosteday.linkEnvironment',
            title: strings.onboardingLinkEnvironment,
          })
        );
      }
      if (!hasSelectedProjectType) {
        headerItems.push(
          new InfoTreeItem(strings.onboardingChooseSdk, 'layers', {
            command: 'hosteday.selectProjectType',
            title: strings.onboardingChooseSdk,
          })
        );
      }
      if (linkedId && environments.some((environment) => environment.id === linkedId)) {
        this.guidanceEmitter.fire(strings.onboardingFeatures);
      }
      return [
        ...headerItems,
        ...environments.map(
          (env) => new EnvironmentTreeItem(env, Boolean(linkedId && env.id === linkedId))
        ),
      ];
    } catch (error) {
      extensionErrorReporter.log(error, 'load environments');
      return [
        ...headerItems,
        new InfoTreeItem(extensionErrorReporter.getUserMessage(error, 'load environments'), 'error'),
      ];
    }
  }

  private async getEnvironmentChildren(
    environment: IdeEnvironment
  ): Promise<HostedayTreeItem[]> {
    const items: HostedayTreeItem[] = [
      new GenerateModelsTreeItem(environment),
      new SchemaSectionTreeItem(environment),
      new DeveloperSectionTreeItem(environment),
    ];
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
    } catch (error) {
      // Schema section expansion will surface any error cleanly
      extensionErrorReporter.log(error, 'load environment routes');
    }
    return items;
  }

  private async getLogsChildren(
    environment: IdeEnvironment,
    path: string
  ): Promise<HostedayTreeItem[]> {
    try {
      const listing = await this.apiClient.listEnvironmentLogs(environment.id, path);
      if (listing.entries.length === 0) {
        return [new InfoTreeItem('No log files found.', 'info')];
      }

      return listing.entries.map((entry) =>
        entry.type === 'directory'
          ? new LogDirectoryTreeItem(environment, entry)
          : new LogEntryTreeItem(environment, entry)
      );
    } catch (error) {
      extensionErrorReporter.log(error, 'load environment logs');
      return [
        new InfoTreeItem(
          extensionErrorReporter.getUserMessage(error, 'load environment logs'),
          'error'
        ),
      ];
    }
  }

  private async getSchemaSectionChildren(
    environment: IdeEnvironment
  ): Promise<HostedayTreeItem[]> {
    try {
      const details = await this.loadEnvironmentDetails(environment.id);
      if (details.tables.length === 0) {
        return [new InfoTreeItem(tr("No tables found in this environment."))];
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
      extensionErrorReporter.log(error, 'load schema');
      return [new InfoTreeItem(extensionErrorReporter.getUserMessage(error, 'load schema'), 'error')];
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
      return [new InfoTreeItem(tr("No columns or routes found."))];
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
      this.apiClient.getEnvironmentRoutes(environmentId).catch((error: unknown) => {
        extensionErrorReporter.log(error, 'load environment routes');
        return [] as IdeDynamicRoute[];
      }),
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
    this.guidanceEmitter.dispose();
  }
}