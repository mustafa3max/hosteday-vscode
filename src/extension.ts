import { t as tr } from './localization/i18n';
import * as vscode from 'vscode';
import { SubscriptionsPanel } from './subscriptions/subscriptionsPanel';
import { EnvironmentLogEntry, HostedayApiClient } from './api/hostedayApiClient';
import { SessionManager } from './auth/sessionManager';
import { CodeGenerator } from './generators/codeGenerator';
import { GithubStarterGenerator } from './generators/githubStarterGenerator';
import { ProjectScaffoldGenerator } from './generators/projectScaffoldGenerator';
import { WorkspaceConfigurator } from './generators/workspaceConfigurator';
import { ApiModelGeneratorPanel } from './generators/apiModelGeneratorPanel';
import type { ModelGeneratorLaunchOptions } from './generators/modelGeneratorTypes';
import { fileChangePreview } from './generators/fileChangePreview';
import {
  ApiPlaygroundPanel,
  PlaygroundOpenTarget,
} from './playground/apiPlaygroundPanel';
import { SchemaCompletionProvider } from './providers/schemaCompletionProvider';
import {
  EnvironmentTreeItem,
  LogEntryTreeItem,
  RouteTreeItem,
  TableTreeItem,
  WorkspaceTreeProvider,
} from './providers/workspaceTreeProvider';
import { RealtimeMonitor } from './realtime/realtimeMonitor';
import { IdeEnvironment } from './types/hosteday';
import { ContextualCodeWizard } from './wizard/contextualCodeWizard';
import { extensionErrorReporter } from './errors/errorReporter';

let activeRealtimeMonitor: RealtimeMonitor | null = null;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  extensionErrorReporter.initialize(context);
  context.subscriptions.push(fileChangePreview);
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

  // Restore local session state without making an API request during activation.
  await sessionManager.initialize();
  await updateDynamicContextKeys();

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
  const treeViewDisposable = vscode.window.createTreeView(
    'hostedayProjectsView',
    { treeDataProvider: treeProvider }
  );
  treeViewDisposable.title = tr('Environments & Schema');
  context.subscriptions.push(treeProvider.onDidChangeGuidance((message) => {
    treeViewDisposable.message = message;
  }));

  // Remote log documents are provided through a virtual, read-only URI scheme.
  // Firing this emitter asks VS Code to reload the existing virtual document.
  const logDocumentChangedEmitter = new vscode.EventEmitter<vscode.Uri>();
  const logFilters = new Map<string, { level: string; search: string }>();

  const filterLogContent = (
    content: string,
    filter: { level: string; search: string }
  ): string => {
    if (filter.level === 'ALL' && !filter.search) return content;

    const lines = content.split(/\r?\n/);
    const entries: string[][] = [];
    let currentEntry: string[] = [];

    // Laravel log entries begin with a timestamp. Keep continuation lines
    // (including stack traces) together with their parent entry.
    const entryStartPattern = /^\[\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\]/;

    for (const line of lines) {
      if (entryStartPattern.test(line) && currentEntry.length > 0) {
        entries.push(currentEntry);
        currentEntry = [];
      }
      currentEntry.push(line);
    }

    if (currentEntry.length > 0) entries.push(currentEntry);

    const levelPattern = /\b[\w.-]+\.(EMERGENCY|ALERT|CRITICAL|ERROR|WARNING|WARN|NOTICE|INFO|DEBUG):/i;
    const search = filter.search.toLocaleLowerCase();

    return entries
      .filter((entry) => {
        const text = entry.join('\n');

        if (filter.level !== 'ALL') {
          const match = text.match(levelPattern);
          if (!match || match[1].toUpperCase() !== filter.level) return false;
        }

        return !search || text.toLocaleLowerCase().includes(search);
      })
      .map((entry) => entry.join('\n'))
      .join('\n');
  };

  const logDocumentProvider: vscode.TextDocumentContentProvider = {
    onDidChange: logDocumentChangedEmitter.event,
    provideTextDocumentContent: async (uri) => {
      let target: { environmentId: string; path: string };
      try {
        target = JSON.parse(uri.query) as { environmentId: string; path: string };
      } catch {
        throw new Error('Invalid HosteDay log document URI.');
      }
      if (!target.environmentId || !target.path) {
        throw new Error('Missing environment or log file path.');
      }
      const file = await apiClient.readEnvironmentLog(target.environmentId, target.path);
      const filter = logFilters.get(uri.toString());
      return filter ? filterLogContent(file.content, filter) : file.content;
    },
  };
  const logDocumentProviderDisposable = vscode.workspace.registerTextDocumentContentProvider(
    'hosteday-log',
    logDocumentProvider
  );

  // Highlight Laravel and common log severity levels in remote log documents.
  const logSeverityDecorations = {
    error: vscode.window.createTextEditorDecorationType({
      color: new vscode.ThemeColor('errorForeground'),
      fontWeight: 'bold',
      backgroundColor: new vscode.ThemeColor('inputValidation.errorBackground'),
    }),
    warning: vscode.window.createTextEditorDecorationType({
      color: new vscode.ThemeColor('editorWarning.foreground'),
      fontWeight: 'bold',
      backgroundColor: new vscode.ThemeColor('inputValidation.warningBackground'),
    }),
    info: vscode.window.createTextEditorDecorationType({
      color: new vscode.ThemeColor('editorInfo.foreground'),
      fontWeight: 'bold',
    }),
    debug: vscode.window.createTextEditorDecorationType({
      color: new vscode.ThemeColor('descriptionForeground'),
    }),
    notice: vscode.window.createTextEditorDecorationType({
      color: new vscode.ThemeColor('charts.purple'),
    }),
  };

  const applyLogSeverityDecorations = (editor: vscode.TextEditor | undefined): void => {
    if (!editor || editor.document.uri.scheme !== 'hosteday-log') return;

    const ranges: Record<keyof typeof logSeverityDecorations, vscode.Range[]> = {
      error: [], warning: [], info: [], debug: [], notice: [],
    };
    // Match only the severity token in Laravel's "<channel>.<LEVEL>:" prefix.
    // This avoids highlighting words such as "Error" inside the log message.
    const severityPattern = /\b[\w.-]+\.(EMERGENCY|ALERT|CRITICAL|ERROR|WARNING|WARN|NOTICE|INFO|DEBUG):/gi;

    for (let lineNumber = 0; lineNumber < editor.document.lineCount; lineNumber += 1) {
      const line = editor.document.lineAt(lineNumber);
      severityPattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = severityPattern.exec(line.text)) !== null) {
        const level = match[1].toUpperCase();
        const key: keyof typeof logSeverityDecorations =
          ['EMERGENCY', 'ALERT', 'CRITICAL', 'ERROR'].includes(level) ? 'error'
            : ['WARNING', 'WARN'].includes(level) ? 'warning'
              : level === 'INFO' ? 'info'
                : level === 'DEBUG' ? 'debug' : 'notice';
        const levelStart = match.index + match[0].length - match[1].length - 1;
        ranges[key].push(new vscode.Range(
          lineNumber,
          levelStart,
          lineNumber,
          levelStart + match[1].length
        ));
      }
    }

    for (const key of Object.keys(logSeverityDecorations) as Array<keyof typeof logSeverityDecorations>) {
      editor.setDecorations(logSeverityDecorations[key], ranges[key]);
    }
  };

  const refreshLogSeverityDecorations = (): void => {
    for (const editor of vscode.window.visibleTextEditors) {
      applyLogSeverityDecorations(editor);
    }
  };
  const logEditorListener = vscode.window.onDidChangeActiveTextEditor(applyLogSeverityDecorations);
  const logDocumentListener = vscode.workspace.onDidChangeTextDocument((event) => {
    if (event.document.uri.scheme === 'hosteday-log') refreshLogSeverityDecorations();
  });
  context.subscriptions.push(
    ...Object.values(logSeverityDecorations),
    logEditorListener,
    logDocumentListener
  );

  const openEnvironmentLogCmd = vscode.commands.registerCommand(
    'hosteday.openEnvironmentLog',
    async (environment: IdeEnvironment, entry: EnvironmentLogEntry) => {
      if (!environment?.id || !entry?.path || entry.type !== 'file') return;
      try {
        const uri = vscode.Uri.from({
          scheme: 'hosteday-log',
          path: `/${encodeURIComponent(environment.id)}/${encodeURIComponent(entry.path)}`,
          query: JSON.stringify({ environmentId: environment.id, path: entry.path }),
        });
        const document = await vscode.workspace.openTextDocument(uri);
        const editor = await vscode.window.showTextDocument(document, { preview: true, preserveFocus: false });
        applyLogSeverityDecorations(editor);
      } catch (error) {
        await extensionErrorReporter.report(error, 'open environment log');
      }
    }
  );
  const refreshEnvironmentLogCmd = vscode.commands.registerCommand(
    'hosteday.refreshEnvironmentLog',
    async () => {
      const editor = vscode.window.activeTextEditor;

      if (!editor || editor.document.uri.scheme !== 'hosteday-log') {
        return;
      }

      try {
        const target = JSON.parse(editor.document.uri.query) as {
          environmentId: string;
          path: string;
        };

        if (!target.environmentId || !target.path) {
          throw new Error('Invalid log file information.');
        }

        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: 'Refreshing HosteDay log...',
            cancellable: false,
          },
          async () => {
            // VS Code calls provideTextDocumentContent again for this same URI.
            // This keeps the current tab instead of creating an Untitled document.
            logDocumentChangedEmitter.fire(editor.document.uri);
          }
        );
      } catch (error) {
        await extensionErrorReporter.report(error, 'refresh environment log');
      }
    }
  );
  const filterEnvironmentLogCmd = vscode.commands.registerCommand(
    'hosteday.filterEnvironmentLog',
    async () => {
      const editor = vscode.window.activeTextEditor;

      if (!editor || editor.document.uri.scheme !== 'hosteday-log') {
        return;
      }

      const uri = editor.document.uri;
      const currentFilter = logFilters.get(uri.toString());

      const levels: Array<vscode.QuickPickItem & { value: string }> = [
        { label: 'All levels', value: 'ALL', description: 'Show every log entry' },
        { label: '$(error) Emergency', value: 'EMERGENCY' },
        { label: '$(error) Alert', value: 'ALERT' },
        { label: '$(error) Critical', value: 'CRITICAL' },
        { label: '$(error) Error', value: 'ERROR' },
        { label: '$(warning) Warning', value: 'WARNING' },
        { label: '$(info) Notice', value: 'NOTICE' },
        { label: '$(info) Info', value: 'INFO' },
        { label: '$(debug) Debug', value: 'DEBUG' },
      ];

      const selectedLevel = await vscode.window.showQuickPick(levels, {
        title: 'Filter HosteDay Log — Level',
        placeHolder: 'Select a log level',
        matchOnDescription: true,
      });

      if (!selectedLevel) return;

      const search = await vscode.window.showInputBox({
        title: 'Filter HosteDay Log — Search',
        prompt: 'Optionally enter text to search within matching log entries.',
        placeHolder: 'Search log messages (leave empty for no text filter)',
        value: currentFilter?.search ?? '',
        ignoreFocusOut: true,
      });

      if (search === undefined) return;

      const filter = {
        level: selectedLevel.value,
        search: search.trim(),
      };

      if (filter.level === 'ALL' && !filter.search) {
        logFilters.delete(uri.toString());
      } else {
        logFilters.set(uri.toString(), filter);
      }

      logDocumentChangedEmitter.fire(uri);
    }
  );

  const deleteEnvironmentLogCmd = vscode.commands.registerCommand(
    'hosteday.deleteEnvironmentLog',
    async (item: LogEntryTreeItem) => {
      const environment = item?.environment;
      const entry = item?.entry;
      if (!environment?.id || !entry?.path || entry.type !== 'file') return;

      const confirmation = await vscode.window.showWarningMessage(
        `Permanently delete "${entry.name}" from ${environment.name}?`,
        { modal: true, detail: 'This deletes the log file from the remote environment and cannot be undone.' },
        'Delete'
      );
      if (confirmation !== 'Delete') return;

      try {
        await apiClient.deleteEnvironmentLog(environment.id, entry.path);

        const tabsToClose = vscode.window.tabGroups.all
          .flatMap((group) => group.tabs)
          .filter((tab) => {
            const input = tab.input;
            if (!(input instanceof vscode.TabInputText)) return false;
            if (input.uri.scheme !== 'hosteday-log') return false;
            try {
              const target = JSON.parse(input.uri.query) as { environmentId?: string; path?: string };
              return target.environmentId === environment.id && target.path === entry.path;
            } catch {
              return false;
            }
          });
        if (tabsToClose.length > 0) {
          await vscode.window.tabGroups.close(tabsToClose);
        }

        treeProvider.refresh();
        void vscode.window.showInformationMessage(`Deleted log file: ${entry.name}`);
      } catch (error) {
        await extensionErrorReporter.report(error, 'delete environment log');
      }
    }
  );
  context.subscriptions.push(
    logDocumentProviderDisposable,
    logDocumentChangedEmitter,
    openEnvironmentLogCmd,
    deleteEnvironmentLogCmd,
    refreshEnvironmentLogCmd,
    filterEnvironmentLogCmd
  );

  // Refresh tree, schema cache, and context keys when session, workspace, or active file changes
  const sessionListener = sessionManager.onDidChangeSession(() => {
    treeProvider.refresh();
    schemaCompletionProvider.invalidateCache();
    void updateDynamicContextKeys();
  });

  const undoLastGenerationCmd = vscode.commands.registerCommand(
    'hosteday.undoLastGeneration',
    async () => {
      try {
        await fileChangePreview.undoLast();
      } catch (error) {
        await extensionErrorReporter.report(error, 'undo generated files');
      }
    }
  );

  const configListener = vscode.workspace.onDidChangeConfiguration((event) => {
    if (
      event.affectsConfiguration('hosteday.linkedEnvironmentId') ||
      event.affectsConfiguration('hosteday.dashboardUrl') ||
      event.affectsConfiguration('hosteday.projectType') ||
      event.affectsConfiguration('hosteday.defaultProjectType')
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
          tr("Signed in to Hosteday Cloud as {0} ({1}).", user.name, user.email)
        );
      } catch (error) {
        await extensionErrorReporter.report(error, 'complete sign-in');
      }
    },
  });

  // Command: Sign In via Browser
  const signInCmd = vscode.commands.registerCommand('hosteday.signIn', async () => {
    try {
      await sessionManager.beginBrowserSignIn();
      vscode.window.showInformationMessage(
        tr("Opened Hosteday Cloud in your browser. Approve the IDE connection to finish signing in.")
      );
    } catch (error) {
      await extensionErrorReporter.report(error, 'start sign-in');
    }
  });

  // Command: Sign In with Personal Access Token (SSH / Codespaces friendly)
  const signInWithTokenCmd = vscode.commands.registerCommand(
    'hosteday.signInWithToken',
    async () => {
      const rawToken = await vscode.window.showInputBox({
        title: tr("Hosteday: Sign In with Access Token"),
        prompt: tr("Paste your Hosteday IDE access token from dash.hosteday.com"),
        password: true,
        ignoreFocusOut: true,
        validateInput: (val) => (val.trim().length === 0 ? tr("Access token is required.") : null),
      });

      if (!rawToken) {
        return;
      }

      try {
        const user = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: tr("Verifying Hosteday access token..."),
          },
          () => sessionManager.storeVerifiedToken(rawToken, (token) => apiClient.getMe(token))
        );
        vscode.window.showInformationMessage(
          tr("Signed in to Hosteday Cloud as {0} ({1}).", user.name, user.email)
        );
      } catch (error) {
        await extensionErrorReporter.report(error, 'verify access token');
      }
    }
  );

  // Command: Sign Out (revokes remote token then clears local SecretStorage)
  const signOutCmd = vscode.commands.registerCommand('hosteday.signOut', async () => {
    try {
      realtimeMonitor.stopListening(false);
      try {
        await apiClient.revokeCurrentToken();
      } catch (error) {
        extensionErrorReporter.log(error, 'revoke token during sign out');
      }
      await sessionManager.clearSession();
      vscode.window.showInformationMessage(tr("Signed out of Hosteday Cloud."));
    } catch (error) {
      await extensionErrorReporter.report(error, 'sign out');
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
      try {
        const url = sessionManager.getDashboardUrl();
        if (!(await vscode.env.openExternal(vscode.Uri.parse(url)))) {
          throw new Error(tr("VS Code could not open the HosteDay dashboard."));
        }
      } catch (error) {
        await extensionErrorReporter.report(error, 'open HosteDay dashboard');
      }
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
            title: tr("Configuring workspace for {0}...", environment.name),
          },
          async () => {
            const [envConfig, tables] = await Promise.all([
              apiClient.getEnvironmentConfig(environment.id, false),
              apiClient.getEnvironmentSchema(environment.id),
            ]);
            const result = await configurator.linkWorkspaceEnvironment(
              workspaceFolder,
              environment,
              envConfig,
              true
            );
            if (!result) {
              return null;
            }
            return { result, tableCount: tables.length };
          }
        );

        if (!result) {
          return;
        }
        treeProvider.refresh();
        await updateDynamicContextKeys();

        const summaryParts: string[] = [];
        if (result.result.createdFiles.length > 0) {
          summaryParts.push(tr("Placed: {0}", result.result.createdFiles.join(', ')));
        }
        if (result.result.skippedFiles.length > 0) {
          summaryParts.push(
            tr("Skipped: {0}", result.result.skippedFiles.map((s) => `${s.path} (${s.reason})`).join('; '))
          );
        }
        const detail = summaryParts.length > 0 ? ` ${summaryParts.join(' | ')}.` : '';
        const nextStep = await vscode.window.showInformationMessage(
          tr("Connection verified for \"{0}\" ({1} tables). Linked as {2}.{3} Remember to keep secret config files in .gitignore.", environment.name, result.tableCount, result.result.projectType, detail),
          tr("Undo Last Generation"),
          tr("Select SDK Target")
        );
        if (nextStep === tr("Undo Last Generation")) {
          await fileChangePreview.undoLast();
        } else if (nextStep === tr("Select SDK Target")) {
          await vscode.commands.executeCommand('hosteday.selectProjectType');
        }
      } catch (error) {
        await extensionErrorReporter.report(error, 'link workspace environment');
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
          tr("Right-click a table in the Hosteday Environments & Schema view to generate its Model & Repository.")
        );
        return;
      }

      try {
        const generated = await codeGenerator.generateForTable(
          workspaceFolder,
          item.table
        );
        if (!generated) {
          return;
        }

        const doc = await vscode.workspace.openTextDocument(generated.repositoryPath);
        await vscode.window.showTextDocument(doc, { preview: false });

        await fileChangePreview.showAppliedMessage(
          tr("Generated {0} code for \"{1}\": {2}", generated.projectType, item.table.name, generated.relativePaths.join(', '))
        );
      } catch (error) {
        await extensionErrorReporter.report(error, 'generate code');
      }
    }
  );

  // Command: Explorer "Hosteday: New..." Scaffold Menu
  const explorerNewMenuCmd = vscode.commands.registerCommand(
    'hosteday.explorerNewMenu',
    async (uri?: vscode.Uri) => {
      try {
        await scaffoldGenerator.runExplorerNewMenu(uri);
      } catch (error) {
        await extensionErrorReporter.report(error, 'scaffold workspace files');
      }
    }
  );

  // Command: Select Project Language / Type (Required to unlock Config & Firebase downloads)
  const selectProjectTypeCmd = vscode.commands.registerCommand(
    'hosteday.selectProjectType',
    async () => {
      const workspaceFolder = vscode.workspace.workspaceFolders?.length
        ? await resolveWorkspaceFolder()
        : undefined;
      if (vscode.workspace.workspaceFolders?.length && !workspaceFolder) {
        return;
      }

      const detected = workspaceFolder
        ? configurator.detectProjectType(workspaceFolder.uri.fsPath)
        : 'general';
      const currentSetting = configurator.getSelectedProjectType(workspaceFolder) ?? '';

      const options: Array<vscode.QuickPickItem & { value: string }> = [
        {
          label: '$(device-mobile) Flutter (Dart)',
          description:
            currentSetting === 'flutter'
              ? tr("Selected")
              : detected === 'flutter'
                ? tr("Detected in workspace")
                : undefined,
          value: 'flutter',
        },
        {
          label: '$(device-mobile) Kotlin (Android)',
          description:
            currentSetting === 'kotlin'
              ? tr("Selected")
              : detected === 'kotlin'
                ? tr("Detected in workspace")
                : undefined,
          value: 'kotlin',
        },
        {
          label: '$(terminal) Python',
          description:
            currentSetting === 'python'
              ? tr("Selected")
              : detected === 'python'
                ? tr("Detected in workspace")
                : undefined,
          value: 'python',
        },
        {
          label: tr("$(globe) Web"),
          description:
            currentSetting === 'web'
              ? tr("Selected")
              : detected === 'general'
                ? tr("Detected in workspace")
                : undefined,
          value: 'web',
        },
      ];

      const picked = await vscode.window.showQuickPick(options, {
        title: tr("Hosteday: Select Project Language / Type"),
        placeHolder: tr("Choose your project language/type to unlock Hosteday Config & Firebase downloads"),
      });
      if (!picked) {
        return;
      }

      if (workspaceFolder) {
        await vscode.workspace
          .getConfiguration('hosteday', workspaceFolder.uri)
          .update('projectType', picked.value, vscode.ConfigurationTarget.Workspace);
      } else {
        await vscode.workspace
          .getConfiguration('hosteday')
          .update('defaultProjectType', picked.value, vscode.ConfigurationTarget.Global);
      }

      await updateDynamicContextKeys();
      treeProvider.refresh();

      vscode.window.showInformationMessage(
        workspaceFolder
          ? tr("Hosteday SDK Target set to \"{0}\" for this workspace.", picked.value)
          : tr("Default Hosteday SDK Target set to \"{0}\". New workspaces will use it unless they select a different target.", picked.value)
      );
    }
  );

  // Command: Create Full Starter Project from Official GitHub Examples
  const createStarterProjectCmd = vscode.commands.registerCommand(
    'hosteday.createStarterProject',
    async () => {
      try {
        await starterGenerator.run();
        treeProvider.refresh();
        await updateDynamicContextKeys();
      } catch (error) {
        await extensionErrorReporter.report(error, 'create starter project');
      }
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
          tr("Please select your project language/type first using 'Hosteday: Select Project Language / Type'."),
          tr("Select Project Language / Type")
        );
        if (action === tr("Select Project Language / Type")) {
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
            title: tr("Downloading hosteday_config.json for {0}...", environment.name),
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
          await fileChangePreview.showAppliedMessage(tr("Hosteday Config — {0}", summary));
        } else {
          vscode.window.showWarningMessage(tr("Hosteday Config — {0}", summary));
        }
      } catch (error) {
        await extensionErrorReporter.report(error, 'download HosteDay configuration');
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
          tr("Please select your project language/type first using 'Hosteday: Select Project Language / Type'."),
          tr("Select Project Language / Type")
        );
        if (action === tr("Select Project Language / Type")) {
          await vscode.commands.executeCommand('hosteday.selectProjectType');
        }
        return;
      }

      if (selectedType === 'python') {
        vscode.window.showWarningMessage(
          tr("Firebase client configs apply to Flutter, Kotlin, and Web projects only.")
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
            title: tr("Fetching Firebase files for {0}...", environment.name),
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
          await fileChangePreview.showAppliedMessage(tr("Firebase Setup — {0}", summary));
        } else {
          vscode.window.showWarningMessage(tr("Firebase Setup — {0}", summary));
        }
      } catch (error) {
        await extensionErrorReporter.report(error, 'download Firebase configuration');
      }
    }
  );

  // Command: Contextual Code & Scaffold Wizard (Ctrl+Alt+H / Cmd+Alt+H)
  const codeWizardCmd = vscode.commands.registerCommand('hosteday.codeWizard', async () => {
    try {
      await codeWizard.run();
    } catch (error) {
      await extensionErrorReporter.report(error, 'generate contextual code');
    }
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
          tr("Cannot place {0} config files — missing required project paths: {1}.", detectedPlatform, prereq.missingReasons.join(', '))
        );
        return;
      }

      try {
        const syncResult = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: tr("Fetching Hosteday & Firebase config files for {0}...", environment.name),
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

        if (!syncResult) {
          return;
        }
        const summary = configurator.formatSyncSummary(syncResult);
        if (syncResult.placedFiles.length > 0) {
          await fileChangePreview.showAppliedMessage(tr("Hosteday Config Sync — {0}", summary));
        } else {
          vscode.window.showWarningMessage(tr("Hosteday Config Sync — {0}", summary));
        }
      } catch (error) {
        await extensionErrorReporter.report(error, 'synchronize workspace configuration');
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
            title: tr("Opening Hosteday API Playground for {0}...", target.environment.name),
          },
          () => ApiPlaygroundPanel.openOrShow(apiClient, configurator, target!)
        );
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          return;
        }
        await extensionErrorReporter.report(error, 'open API Playground');
      }
    }
  );

  const openModelGeneratorCmd = vscode.commands.registerCommand(
    'hosteday.openModelGenerator',
    async (launch?: ModelGeneratorLaunchOptions) => {
      try {
        if (!launch?.environment?.id) {
          vscode.window.showWarningMessage(
            tr('Open Generate Models from an environment in the HosteDay sidebar.')
          );
          return;
        }
        const workspaceFolder = await resolveWorkspaceFolder();
        if (!workspaceFolder) {
          return;
        }
        const environments =
          treeProvider.getCachedEnvironments() ?? (await apiClient.listEnvironments());
        const environment = environments.find(
          (candidate) => candidate.id === launch.environment.id
        );
        if (!environment) {
          throw new Error(tr('The selected environment is no longer available. Refresh the HosteDay sidebar and try again.'));
        }
        const tables = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: tr('Loading tables for {0}...', environment.name),
            cancellable: false,
          },
          () => treeProvider.getEnvironmentTables(environment.id)
        );
        ApiModelGeneratorPanel.open(
          workspaceFolder,
          environment,
          tables,
          launch
        );
      } catch (error) {
        await extensionErrorReporter.report(error, 'open API Model Generator');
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
            title: tr("Fetching realtime config for {0}...", environment.name),
          },
          () => apiClient.getEnvironmentConfig(environment.id, false)
        );

        const defaultChannel =
          envConfig.realtime_channel ||
          envConfig.ws_channel ||
          'announcements';

        const channel = await vscode.window.showInputBox({
          title: tr("Hosteday: Listen to Realtime Channel"),
          prompt: tr("Enter channel name for \"{0}\" (e.g. announcements, public-updates)", environment.name),
          value: defaultChannel,
          ignoreFocusOut: true,
          validateInput: (val) => (val.trim().length === 0 ? tr("Channel name is required.") : null),
        });

        if (!channel) {
          return;
        }

        realtimeMonitor.startListening(envConfig, channel);
        vscode.window.showInformationMessage(
          tr("Listening to Hosteday realtime channel \"{0}\" in Output > Hosteday Realtime.", channel.trim())
        );
      } catch (error) {
        await extensionErrorReporter.report(error, 'start realtime listener');
      }
    }
  );

  // Command: Stop Realtime Listener
  const stopRealtimeCmd = vscode.commands.registerCommand('hosteday.stopRealtime', () => {
    realtimeMonitor.stopListening(true);
    vscode.window.showInformationMessage(tr("Hosteday realtime listener stopped."));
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
    undoLastGenerationCmd,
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
    openModelGeneratorCmd,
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
      tr("Open a workspace folder first before running this Hosteday command.")
    );
    return undefined;
  }
  if (folders.length === 1) {
    return folders[0];
  }
  return vscode.window.showWorkspaceFolderPick({
    placeHolder: tr("Select the workspace folder to configure for Hosteday"),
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
      await extensionErrorReporter.report(error, 'load environments');
      return undefined;
    }
  }

  if (environments.length === 0) {
    vscode.window.showWarningMessage(tr("No Hosteday environments are available for your account."));
    return undefined;
  }

  const linkedId = vscode.workspace
    .getConfiguration('hosteday', vscode.workspace.workspaceFolders?.[0]?.uri)
    .get<string>('linkedEnvironmentId', '')
    .trim();

  const picked = await vscode.window.showQuickPick(
    environments.map((env) => ({
      label: env.name,
      description: `${env.role}${env.id === linkedId ? tr(" (Linked)") : ''}`,
      detail: env.project_domain || env.domain || env.id,
      environment: env,
    })),
    {
      title: tr("Select a Hosteday Environment"),
      placeHolder: tr("Choose an environment from your Hosteday Cloud account"),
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
      } catch (error) {
        await extensionErrorReporter.report(error, 'load linked environment');
        return undefined;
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

  const rawProjectType = (
    cfg.get<string>('projectType', '') ||
    vscode.workspace.getConfiguration('hosteday').get<string>('defaultProjectType', '')
  )
    .trim()
    .toLowerCase();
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