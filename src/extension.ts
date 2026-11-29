import * as vscode from 'vscode';
import { SubscriptionsPanel } from './subscriptions/subscriptionsPanel';
import { HostedayApiClient } from './api/hostedayApiClient';
import { SessionManager } from './auth/sessionManager';
import { CodeGenerator } from './generators/codeGenerator';
import { GithubStarterGenerator } from './generators/githubStarterGenerator';
import { ProjectScaffoldGenerator } from './generators/projectScaffoldGenerator';
import { WorkspaceConfigurator } from './generators/workspaceConfigurator';
import {
  ApiPlaygroundPanel,
  PlaygroundOpenTarget,
} from './playground/apiPlaygroundPanel';
import { SchemaCompletionProvider } from './providers/schemaCompletionProvider';
import {
  EnvironmentTreeItem,
  RouteTreeItem,
  TableTreeItem,
  WorkspaceTreeProvider,
} from './providers/workspaceTreeProvider';
import { RealtimeMonitor } from './realtime/realtimeMonitor';
import { IdeEnvironment } from './types/hosteday';
import { ContextualCodeWizard } from './wizard/contextualCodeWizard';

let activeRealtimeMonitor: RealtimeMonitor | null = null;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const sessionManager = new SessionManager(context.secrets);
  const apiClient = new HostedayApiClient(sessionManager);
  const subscriptionsPanel = new SubscriptionsPanel(apiClient);
  context.subscriptions.push(subscriptionsPanel, vscode.commands.registerCommand('hosteday.subscriptions', () => subscriptionsPanel.show()));
  const configurator = new WorkspaceConfigurator();
  const codeGenerator = new CodeGenerator(configurator);
  const scaffoldGenerator = new ProjectScaffoldGenerator(apiClient, configurator);
  const starterGenerator = new GithubStarterGenerator(apiClient, configurator);
  const codeWizard = new ContextualCodeWizard(apiClient);
  const realtimeMonitor = new RealtimeMonitor();
  activeRealtimeMonitor = realtimeMonitor;

  const treeProvider = new WorkspaceTreeProvider(sessionManager, apiClient);
  const schemaCompletionProvider = new SchemaCompletionProvider(
    sessionManager,
    apiClient
  );

  // Restore saved session state and initialize VS Code context keys on startup
  const hasStoredToken = await sessionManager.initialize();
  await updateDynamicContextKeys();
  if (hasStoredToken) {
    // Validate token and preload linked schema in background without blocking activation
    schemaCompletionProvider.invalidateCache();
    void apiClient
      .getMe()
      .then((user) => {
        sessionManager.setCurrentUser(user);
      })
      .catch(() => {
        // Keep token until explicit user action or 401 on refresh
      });
  }

  // Register IntelliSense CompletionItemProvider & HoverProvider for supported SDK languages
  const supportedLanguages: vscode.DocumentSelector = [
    { language: 'dart' },
    { language: 'kotlin' },
    { language: 'python' },
    { language: 'typescript' },
    { language: 'javascript' },
  ];
  const completionProviderDisposable =
    vscode.languages.registerCompletionItemProvider(
      supportedLanguages,
      schemaCompletionProvider,
      "'",
      '"',
      '/'
    );
  const hoverProviderDisposable = vscode.languages.registerHoverProvider(
    supportedLanguages,
    schemaCompletionProvider
  );

  // Register TreeView
  const treeViewDisposable = vscode.window.registerTreeDataProvider(
    'hostedayProjectsView',
    treeProvider
  );

  // Refresh tree, schema cache, and context keys when session, workspace, or active file changes
  const sessionListener = sessionManager.onDidChangeSession(() => {
    treeProvider.refresh();
    schemaCompletionProvider.invalidateCache();
    void updateDynamicContextKeys();
  });

  const configListener = vscode.workspace.onDidChangeConfiguration((event) => {
    if (
      event.affectsConfiguration('hosteday.linkedEnvironmentId') ||
      event.affectsConfiguration('hosteday.dashboardUrl') ||
      event.affectsConfiguration('hosteday.projectType')
    ) {
      treeProvider.refresh();
      schemaCompletionProvider.invalidateCache();
      void updateDynamicContextKeys();
    }
  });

  const activeEditorListener = vscode.window.onDidChangeActiveTextEditor(() => {
    void updateDynamicContextKeys();
  });

  const workspaceFoldersListener = vscode.workspace.onDidChangeWorkspaceFolders(() => {
    treeProvider.refresh();
    schemaCompletionProvider.invalidateCache();
    void updateDynamicContextKeys();
  });

  // Register URI Handler for browser OAuth callback: <scheme>://hosteday.hosteday_vscode/auth-callback
  const uriHandlerDisposable = vscode.window.registerUriHandler({
    handleUri: async (uri: vscode.Uri): Promise<void> => {
      try {
        const user = await sessionManager.handleAuthCallback(uri, (token) =>
          apiClient.getMe(token)
        );
        vscode.window.showInformationMessage(
          `Signed in to Hosteday Cloud as ${user.name} (${user.email}).`
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        vscode.window.showErrorMessage(`Hosteday Sign-In failed: ${message}`);
      }
    },
  });

  // Command: Sign In via Browser
  const signInCmd = vscode.commands.registerCommand('hosteday.signIn', async () => {
    try {
      await sessionManager.beginBrowserSignIn();
      vscode.window.showInformationMessage(
        'Opened Hosteday Cloud in your browser. Approve the IDE connection to finish signing in.'
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      vscode.window.showErrorMessage(`Could not start Hosteday sign-in: ${message}`);
    }
  });

  // Command: Sign In with Personal Access Token (SSH / Codespaces friendly)
  const signInWithTokenCmd = vscode.commands.registerCommand(
    'hosteday.signInWithToken',
    async () => {
      const rawToken = await vscode.window.showInputBox({
        title: 'Hosteday: Sign In with Access Token',
        prompt: 'Paste your Hosteday IDE access token from dash.hosteday.com',
        password: true,
        ignoreFocusOut: true,
        validateInput: (val) => (val.trim().length === 0 ? 'Access token is required.' : null),
      });

      if (!rawToken) {
        return;
      }

      try {
        const user = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: 'Verifying Hosteday access token...',
          },
          () => sessionManager.storeVerifiedToken(rawToken, (token) => apiClient.getMe(token))
        );
        vscode.window.showInformationMessage(
          `Signed in to Hosteday Cloud as ${user.name} (${user.email}).`
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        vscode.window.showErrorMessage(`Hosteday token verification failed: ${message}`);
      }
    }
  );

  // Command: Sign Out (revokes remote token then clears local SecretStorage)
  const signOutCmd = vscode.commands.registerCommand('hosteday.signOut', async () => {
    try {
      realtimeMonitor.stopListening(false);
      await apiClient.revokeCurrentToken().catch(() => {
        // Always clear local session even if remote token was already revoked
      });
      await sessionManager.clearSession();
      vscode.window.showInformationMessage('Signed out of Hosteday Cloud.');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      vscode.window.showErrorMessage(`Error signing out: ${message}`);
    }
  });

  // Command: Refresh Tree & Schema Cache
  const refreshCmd = vscode.commands.registerCommand('hosteday.refresh', () => {
    treeProvider.refresh();
    schemaCompletionProvider.invalidateCache();
  });

  // Command: Open Dashboard
  const openDashboardCmd = vscode.commands.registerCommand(
    'hosteday.openDashboard',
    async () => {
      const url = sessionManager.getDashboardUrl();
      await vscode.env.openExternal(vscode.Uri.parse(url));
    }
  );

  // Command: Link Workspace to Environment
  const linkEnvironmentCmd = vscode.commands.registerCommand(
    'hosteday.linkEnvironment',
    async (item?: EnvironmentTreeItem) => {
      const workspaceFolder = await resolveWorkspaceFolder();
      if (!workspaceFolder) {
        return;
      }

      const environment = await resolveEnvironment(item, treeProvider, apiClient);
      if (!environment) {
        return;
      }

      try {
        const result = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Configuring workspace for ${environment.name}...`,
          },
          async () => {
            const envConfig = await apiClient.getEnvironmentConfig(environment.id, false);
            return configurator.linkWorkspaceEnvironment(
              workspaceFolder,
              environment,
              envConfig,
              true
            );
          }
        );

        treeProvider.refresh();
        await updateDynamicContextKeys();

        const summaryParts: string[] = [];
        if (result.createdFiles.length > 0) {
          summaryParts.push(`Placed: ${result.createdFiles.join(', ')}`);
        }
        if (result.skippedFiles.length > 0) {
          summaryParts.push(
            `Skipped: ${result.skippedFiles.map((s) => `${s.path} (${s.reason})`).join('; ')}`
          );
        }
        const detail = summaryParts.length > 0 ? ` ${summaryParts.join(' | ')}.` : '';
        vscode.window.showInformationMessage(
          `Linked "${environment.name}" (${result.projectType}).${detail} Remember to keep secret config files in .gitignore.`
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        vscode.window.showErrorMessage(`Failed to link environment: ${message}`);
      }
    }
  );

  // Command: Generate Model & Repository for Table
  const generateTableCodeCmd = vscode.commands.registerCommand(
    'hosteday.generateTableCode',
    async (item?: TableTreeItem) => {
      const workspaceFolder = await resolveWorkspaceFolder();
      if (!workspaceFolder) {
        return;
      }

      if (!item || item.kind !== 'table') {
        vscode.window.showWarningMessage(
          'Right-click a table in the Hosteday Environments & Schema view to generate its Model & Repository.'
        );
        return;
      }

      try {
        const generated = await codeGenerator.generateForTable(
          workspaceFolder,
          item.table
        );

        const doc = await vscode.workspace.openTextDocument(generated.repositoryPath);
        await vscode.window.showTextDocument(doc, { preview: false });

        vscode.window.showInformationMessage(
          `Generated ${generated.projectType} code for "${item.table.name}": ${generated.relativePaths.join(', ')}`
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        vscode.window.showErrorMessage(`Code generation failed: ${message}`);
      }
    }
  );

  // Command: Explorer "Hosteday: New..." Scaffold Menu
  const explorerNewMenuCmd = vscode.commands.registerCommand(
    'hosteday.explorerNewMenu',
    async (uri?: vscode.Uri) => {
      await scaffoldGenerator.runExplorerNewMenu(uri);
    }
  );

  // Command: Select Project Language / Type (Required to unlock Config & Firebase downloads)
  const selectProjectTypeCmd = vscode.commands.registerCommand(
    'hosteday.selectProjectType',
    async () => {
      const workspaceFolder = await resolveWorkspaceFolder();
      if (!workspaceFolder) {
        return;
      }

      const detected = configurator.detectProjectType(workspaceFolder.uri.fsPath);
      const currentSetting = configurator.getSelectedProjectType(workspaceFolder) ?? '';

      const options: Array<vscode.QuickPickItem & { value: string }> = [
        {
          label: '$(device-mobile) Flutter (Dart)',
          description:
            currentSetting === 'flutter'
              ? 'Selected'
              : detected === 'flutter'
                ? 'Detected in workspace'
                : undefined,
          value: 'flutter',
        },
        {
          label: '$(device-mobile) Kotlin (Android)',
          description:
            currentSetting === 'kotlin'
              ? 'Selected'
              : detected === 'kotlin'
                ? 'Detected in workspace'
                : undefined,
          value: 'kotlin',
        },
        {
          label: '$(terminal) Python',
          description:
            currentSetting === 'python'
              ? 'Selected'
              : detected === 'python'
                ? 'Detected in workspace'
                : undefined,
          value: 'python',
        },
        {
          label: '$(globe) Web',
          description:
            currentSetting === 'web'
              ? 'Selected'
              : detected === 'general'
                ? 'Detected in workspace'
                : undefined,
          value: 'web',
        },
      ];

      const picked = await vscode.window.showQuickPick(options, {
        title: 'Hosteday: Select Project Language / Type',
        placeHolder: 'Choose your project language/type to unlock Hosteday Config & Firebase downloads',
      });
      if (!picked) {
        return;
      }

      await vscode.workspace
        .getConfiguration('hosteday', workspaceFolder.uri)
        .update('projectType', picked.value, vscode.ConfigurationTarget.Workspace);

      await updateDynamicContextKeys();
      treeProvider.refresh();

      vscode.window.showInformationMessage(
        `Hosteday SDK Target set to "${picked.value}". Config & Firebase download tools are now enabled.`
      );
    }
  );

  // Command: Create Full Starter Project from Official GitHub Examples
  const createStarterProjectCmd = vscode.commands.registerCommand(
    'hosteday.createStarterProject',
    async () => {
      await starterGenerator.run();
      treeProvider.refresh();
      await updateDynamicContextKeys();
    }
  );

  // Command: Download Hosteday Config Only (hosteday_config.json)
  const fetchHostedayConfigCmd = vscode.commands.registerCommand(
    'hosteday.fetchHostedayConfig',
    async (item?: EnvironmentTreeItem) => {
      const workspaceFolder = await resolveWorkspaceFolder();
      if (!workspaceFolder) {
        return;
      }

      if (!configurator.getSelectedProjectType(workspaceFolder)) {
        const action = await vscode.window.showWarningMessage(
          "Please select your project language/type first using 'Hosteday: Select Project Language / Type'.",
          'Select Project Language / Type'
        );
        if (action === 'Select Project Language / Type') {
          await vscode.commands.executeCommand('hosteday.selectProjectType');
        }
        return;
      }

      const environment =
        item && item.kind === 'environment'
          ? item.environment
          : await resolveLinkedOrPickedEnvironment(treeProvider, apiClient);
      if (!environment) {
        return;
      }

      try {
        const syncResult = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Downloading hosteday_config.json for ${environment.name}...`,
          },
          async () => {
            const envConfig = await apiClient.getEnvironmentConfig(environment.id, false);
            return configurator.fetchHostedayConfigOnly(
              workspaceFolder,
              environment,
              envConfig
            );
          }
        );

        if (!syncResult) {
          return;
        }
        const summary = configurator.formatSyncSummary(syncResult);
        if (syncResult.placedFiles.length > 0) {
          vscode.window.showInformationMessage(`Hosteday Config — ${summary}`);
        } else {
          vscode.window.showWarningMessage(`Hosteday Config — ${summary}`);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        vscode.window.showErrorMessage(`Failed to download hosteday_config.json: ${message}`);
      }
    }
  );

  // Command: Setup Firebase Files (Android / iOS / Web)
  const fetchFirebaseConfigsCmd = vscode.commands.registerCommand(
    'hosteday.fetchFirebaseConfigs',
    async (item?: EnvironmentTreeItem) => {
      const workspaceFolder = await resolveWorkspaceFolder();
      if (!workspaceFolder) {
        return;
      }

      const selectedType = configurator.getSelectedProjectType(workspaceFolder);
      if (!selectedType) {
        const action = await vscode.window.showWarningMessage(
          "Please select your project language/type first using 'Hosteday: Select Project Language / Type'.",
          'Select Project Language / Type'
        );
        if (action === 'Select Project Language / Type') {
          await vscode.commands.executeCommand('hosteday.selectProjectType');
        }
        return;
      }

      if (selectedType === 'python') {
        vscode.window.showWarningMessage(
          'Firebase client configs apply to Flutter, Kotlin, and Web projects only.'
        );
        return;
      }

      const environment =
        item && item.kind === 'environment'
          ? item.environment
          : await resolveLinkedOrPickedEnvironment(treeProvider, apiClient);
      if (!environment) {
        return;
      }

      try {
        const syncResult = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Fetching Firebase files for ${environment.name}...`,
          },
          async () => {
            const envConfig = await apiClient.getEnvironmentConfig(environment.id, true);
            return configurator.fetchFirebasePlatformFiles(
              workspaceFolder,
              environment,
              envConfig
            );
          }
        );

        if (!syncResult) {
          return;
        }
        const summary = configurator.formatSyncSummary(syncResult);
        if (syncResult.placedFiles.length > 0) {
          vscode.window.showInformationMessage(`Firebase Setup — ${summary}`);
        } else {
          vscode.window.showWarningMessage(`Firebase Setup — ${summary}`);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        vscode.window.showErrorMessage(`Failed to fetch Firebase files: ${message}`);
      }
    }
  );

  // Command: Contextual Code & Scaffold Wizard (Ctrl+Alt+H / Cmd+Alt+H)
  const codeWizardCmd = vscode.commands.registerCommand('hosteday.codeWizard', async () => {
    await codeWizard.run();
  });

  // Command: Fetch & Place Hosteday & Firebase Config Files (Strict No Auto-Mkdir)
  const syncConfigFilesCmd = vscode.commands.registerCommand(
    'hosteday.syncConfigFiles',
    async (item?: EnvironmentTreeItem) => {
      const workspaceFolder = await resolveWorkspaceFolder();
      if (!workspaceFolder) {
        return;
      }

      const environment = item
        ? item.environment
        : await resolveLinkedOrPickedEnvironment(treeProvider, apiClient);
      if (!environment) {
        return;
      }

      const detectedPlatform = configurator.toConfigPlatform(
        configurator.resolveProjectType(workspaceFolder)
      );
      const prereq = configurator.inspectPlatformPrerequisites(
        workspaceFolder.uri.fsPath,
        detectedPlatform
      );
      if (!prereq.ready) {
        vscode.window.showWarningMessage(
          `Cannot place ${detectedPlatform} config files — missing required project paths: ${prereq.missingReasons.join(', ')}.`
        );
        return;
      }

      try {
        const syncResult = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Fetching Hosteday & Firebase config files for ${environment.name}...`,
          },
          async () => {
            const envConfig = await apiClient.getEnvironmentConfig(environment.id, true);
            return configurator.fetchAndPlacePlatformConfigs(
              workspaceFolder,
              environment,
              envConfig,
              detectedPlatform
            );
          }
        );

        const summary = configurator.formatSyncSummary(syncResult);
        if (syncResult.placedFiles.length > 0) {
          vscode.window.showInformationMessage(`Hosteday Config Sync — ${summary}`);
        } else {
          vscode.window.showWarningMessage(`Hosteday Config Sync — ${summary}`);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        vscode.window.showErrorMessage(`Failed to fetch config files: ${message}`);
      }
    }
  );

  // Command: Open In-Editor API Playground
  const openApiPlaygroundCmd = vscode.commands.registerCommand(
    'hosteday.openApiPlayground',
    async (item?: EnvironmentTreeItem | TableTreeItem | RouteTreeItem) => {
      let target: PlaygroundOpenTarget | undefined;

      if (item && item.kind === 'route') {
        target = {
          environment: item.environment,
          table: item.table,
          route: item.route,
        };
      } else if (item && item.kind === 'table') {
        target = {
          environment: item.environment,
          table: item.table,
        };
      } else if (item && item.kind === 'environment') {
        target = {
          environment: item.environment,
        };
      } else {
        const environment = await resolveLinkedOrPickedEnvironment(
          treeProvider,
          apiClient
        );
        if (!environment) {
          return;
        }
        target = { environment };
      }

      try {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Opening Hosteday API Playground for ${target.environment.name}...`,
          },
          () => ApiPlaygroundPanel.openOrShow(apiClient, configurator, target!)
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        vscode.window.showErrorMessage(`Could not open API Playground: ${message}`);
      }
    }
  );

  // Command: Listen to Realtime Channel
  const listenRealtimeCmd = vscode.commands.registerCommand(
    'hosteday.listenRealtime',
    async (item?: EnvironmentTreeItem) => {
      const environment = await resolveEnvironment(item, treeProvider, apiClient);
      if (!environment) {
        return;
      }

      try {
        const envConfig = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Fetching realtime config for ${environment.name}...`,
          },
          () => apiClient.getEnvironmentConfig(environment.id, false)
        );

        const defaultChannel =
          envConfig.realtime_channel ||
          envConfig.ws_channel ||
          'announcements';

        const channel = await vscode.window.showInputBox({
          title: 'Hosteday: Listen to Realtime Channel',
          prompt: `Enter channel name for "${environment.name}" (e.g. announcements, public-updates)`,
          value: defaultChannel,
          ignoreFocusOut: true,
          validateInput: (val) => (val.trim().length === 0 ? 'Channel name is required.' : null),
        });

        if (!channel) {
          return;
        }

        realtimeMonitor.startListening(envConfig, channel);
        vscode.window.showInformationMessage(
          `Listening to Hosteday realtime channel "${channel.trim()}" in Output > Hosteday Realtime.`
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        vscode.window.showErrorMessage(`Failed to start realtime listener: ${message}`);
      }
    }
  );

  // Command: Stop Realtime Listener
  const stopRealtimeCmd = vscode.commands.registerCommand('hosteday.stopRealtime', () => {
    realtimeMonitor.stopListening(true);
    vscode.window.showInformationMessage('Hosteday realtime listener stopped.');
  });

  context.subscriptions.push(
    sessionManager,
    treeProvider,
    schemaCompletionProvider,
    realtimeMonitor,
    completionProviderDisposable,
    hoverProviderDisposable,
    treeViewDisposable,
    sessionListener,
    configListener,
    activeEditorListener,
    workspaceFoldersListener,
    uriHandlerDisposable,
    signInCmd,
    signInWithTokenCmd,
    signOutCmd,
    refreshCmd,
    openDashboardCmd,
    linkEnvironmentCmd,
    generateTableCodeCmd,
    explorerNewMenuCmd,
    selectProjectTypeCmd,
    createStarterProjectCmd,
    fetchHostedayConfigCmd,
    fetchFirebaseConfigsCmd,
    codeWizardCmd,
    syncConfigFilesCmd,
    openApiPlaygroundCmd,
    listenRealtimeCmd,
    stopRealtimeCmd
  );
}

export function deactivate(): void {
  ApiPlaygroundPanel.disposeActive();
  if (activeRealtimeMonitor) {
    activeRealtimeMonitor.dispose();
    activeRealtimeMonitor = null;
  }
}

async function resolveWorkspaceFolder(): Promise<vscode.WorkspaceFolder | undefined> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    vscode.window.showWarningMessage(
      'Open a workspace folder first before running this Hosteday command.'
    );
    return undefined;
  }
  if (folders.length === 1) {
    return folders[0];
  }
  return vscode.window.showWorkspaceFolderPick({
    placeHolder: 'Select the workspace folder to configure for Hosteday',
  });
}

async function resolveEnvironment(
  item: EnvironmentTreeItem | undefined,
  treeProvider: WorkspaceTreeProvider,
  apiClient: HostedayApiClient
): Promise<IdeEnvironment | undefined> {
  if (item && item.kind === 'environment') {
    return item.environment;
  }

  let environments = treeProvider.getCachedEnvironments();
  if (!environments) {
    try {
      environments = await apiClient.listEnvironments();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      vscode.window.showErrorMessage(`Could not load environments: ${message}`);
      return undefined;
    }
  }

  if (environments.length === 0) {
    vscode.window.showWarningMessage('No Hosteday environments are available for your account.');
    return undefined;
  }

  const linkedId = vscode.workspace
    .getConfiguration('hosteday', vscode.workspace.workspaceFolders?.[0]?.uri)
    .get<string>('linkedEnvironmentId', '')
    .trim();

  const picked = await vscode.window.showQuickPick(
    environments.map((env) => ({
      label: env.name,
      description: `${env.role}${env.id === linkedId ? ' (Linked)' : ''}`,
      detail: env.project_domain || env.domain || env.id,
      environment: env,
    })),
    {
      title: 'Select a Hosteday Environment',
      placeHolder: 'Choose an environment from your Hosteday Cloud account',
    }
  );

  return picked?.environment;
}

async function resolveLinkedOrPickedEnvironment(
  treeProvider: WorkspaceTreeProvider,
  apiClient: HostedayApiClient
): Promise<IdeEnvironment | undefined> {
  const linkedId = vscode.workspace
    .getConfiguration('hosteday', vscode.workspace.workspaceFolders?.[0]?.uri)
    .get<string>('linkedEnvironmentId', '')
    .trim();

  if (linkedId) {
    let environments = treeProvider.getCachedEnvironments();
    if (!environments) {
      try {
        environments = await apiClient.listEnvironments();
      } catch {
        environments = null;
      }
    }
    const matched = environments?.find((env) => env.id === linkedId);
    if (matched) {
      return matched;
    }
  }

  return resolveEnvironment(undefined, treeProvider, apiClient);
}

async function updateDynamicContextKeys(): Promise<void> {
  const folders = vscode.workspace.workspaceFolders;
  const hasWorkspace = Boolean(folders && folders.length > 0);
  const cfg = vscode.workspace.getConfiguration('hosteday', folders?.[0]?.uri);
  const linkedId = cfg.get<string>('linkedEnvironmentId', '').trim();
  const hasLinkedEnv = linkedId.length > 0;

  const rawProjectType = cfg.get<string>('projectType', '').trim().toLowerCase();
  const isValidProjectType =
    rawProjectType === 'flutter' ||
    rawProjectType === 'kotlin' ||
    rawProjectType === 'python' ||
    rawProjectType === 'web';
  const effectiveProjectType = isValidProjectType ? rawProjectType : '';

  const editor = vscode.window.activeTextEditor;
  const fileName = editor && !editor.document.isUntitled ? editor.document.fileName.toLowerCase() : '';
  const hasActiveSupportedFile =
    fileName.endsWith('.dart') || fileName.endsWith('.kt') || fileName.endsWith('.py');

  await Promise.all([
    vscode.commands.executeCommand('setContext', 'hosteday.hasWorkspace', hasWorkspace),
    vscode.commands.executeCommand('setContext', 'hosteday.hasLinkedEnv', hasLinkedEnv),
    vscode.commands.executeCommand(
      'setContext',
      'hosteday.hasSelectedProjectType',
      isValidProjectType
    ),
    vscode.commands.executeCommand(
      'setContext',
      'hosteday.projectType',
      effectiveProjectType
    ),
    vscode.commands.executeCommand(
      'setContext',
      'hosteday.hasActiveSupportedFile',
      hasActiveSupportedFile
    ),
  ]);
}
