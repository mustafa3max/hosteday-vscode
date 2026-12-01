import { t as tr } from '../localization/i18n';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { HostedayApiClient } from '../api/hostedayApiClient';
import {
  ConfigTargetPlatform,
  IdeColumnSchema,
  IdeEnvironment,
  IdeEnvironmentConfig,
  IdeTableSchema,
  MenuScope,
  ScopedAction,
} from '../types/hosteday';
import { filterActionsByScope } from '../wizard/contextualCodeWizard';
import { WorkspaceConfigurator } from './workspaceConfigurator';
import { fileChangePreview, PlannedFileChange } from './fileChangePreview';
import { extensionErrorReporter } from '../errors/errorReporter';

interface ScaffoldPickItem extends vscode.QuickPickItem, ScopedAction {
  readonly templateId: string;
  readonly existingFilePath?: string;
  readonly disabledReason?: string;
}

/**
 * Powers the Explorer "Hosteday: New..." context menu (`hosteday.explorerNewMenu`).
 * Auto-detects the workspace SDK type, shows only matching project templates,
 * enforces One-Time Creation Guard on singleton files, and respects No Auto-Mkdir
 * for root platform folders.
 */
export class ProjectScaffoldGenerator {
  constructor(
    private readonly apiClient: HostedayApiClient,
    private readonly configurator: WorkspaceConfigurator
  ) {}

  public async runExplorerNewMenu(clickedUri?: vscode.Uri): Promise<void> {
    const workspaceFolder =
      (clickedUri ? vscode.workspace.getWorkspaceFolder(clickedUri) : undefined) ??
      vscode.workspace.workspaceFolders?.[0];

    if (!workspaceFolder) {
      vscode.window.showWarningMessage(
        tr("Open a workspace folder first to use Hosteday: New...")
      );
      return;
    }

    const workspaceRoot = workspaceFolder.uri.fsPath;
    const projectType = this.configurator.resolveProjectType(workspaceFolder);
    const platform: ConfigTargetPlatform = this.configurator.toConfigPlatform(projectType);

    const targetDir = this.resolveClickedDirectory(clickedUri, workspaceRoot);

    const linkedId = vscode.workspace
      .getConfiguration('hosteday', workspaceFolder.uri)
      .get<string>('linkedEnvironmentId', '')
      .trim();

    let linkedEnv: IdeEnvironment | null = null;
    let envConfig: IdeEnvironmentConfig | null = null;
    let tables: IdeTableSchema[] = [];
    const environmentLoadFailures: Array<{ error: unknown; operation: string }> = [];

    if (linkedId) {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: tr("Loading Hosteday environment schema..."),
        },
        async () => {
          const [envs, cfg, schema] = await Promise.all([
            this.apiClient.listEnvironments().catch((error: unknown) => {
              extensionErrorReporter.log(error, 'load linked environments for scaffolding');
              environmentLoadFailures.push({
                error,
                operation: 'load linked environments for scaffolding',
              });
              return [] as IdeEnvironment[];
            }),
            this.apiClient.getEnvironmentConfig(linkedId, true).catch((error: unknown) => {
              extensionErrorReporter.log(error, 'load linked environment configuration');
              environmentLoadFailures.push({
                error,
                operation: 'load linked environment configuration',
              });
              return null;
            }),
            this.apiClient.getEnvironmentSchema(linkedId).catch((error: unknown) => {
              extensionErrorReporter.log(error, 'load schema for scaffolding');
              environmentLoadFailures.push({
                error,
                operation: 'load schema for scaffolding',
              });
              return [] as IdeTableSchema[];
            }),
          ]);
          linkedEnv = envs.find((e) => e.id === linkedId) ?? null;
          envConfig = cfg;
          tables = schema;
        }
      );
    }

    const loadFailure =
      environmentLoadFailures.find((failure) => failure.operation.includes('schema')) ??
      environmentLoadFailures[0];
    if (loadFailure) {
      await extensionErrorReporter.report(loadFailure.error, loadFailure.operation);
    }

    const selectedProjectType = this.configurator.getSelectedProjectType(workspaceFolder);
    const rawItems = this.buildItemsForPlatform(
      platform,
      workspaceRoot,
      selectedProjectType,
      linkedEnv,
      envConfig,
      tables,
      loadFailure
        ? extensionErrorReporter.getUserMessage(loadFailure.error, loadFailure.operation)
        : undefined
    );
    const items = filterActionsByScope(rawItems, 'explorer_files');

    if (items.length === 0) {
      vscode.window.showInformationMessage(
        tr("No Hosteday file templates are available for this workspace.")
      );
      return;
    }

    const picked = await vscode.window.showQuickPick(items, {
      title: tr("Hosteday: New... ({0})", this.platformLabel(platform)),
      placeHolder: tr("Choose a Hosteday component or configuration template to create"),
    });

    if (!picked) {
      return;
    }

    if (picked.disabledReason) {
      if (picked.disabledReason.includes(tr("Select project language first"))) {
        const action = await vscode.window.showWarningMessage(
          picked.disabledReason,
          tr("Select Project Language / Type")
        );
        if (action === tr("Select Project Language / Type")) {
          await vscode.commands.executeCommand('hosteday.selectProjectType');
        }
      } else {
        vscode.window.showWarningMessage(picked.disabledReason);
      }
      return;
    }

    await this.executeTemplate(
      picked.templateId,
      platform,
      workspaceFolder,
      targetDir,
      envConfig,
      tables
    );
  }

  // ---------------------------------------------------------------------------
  // Template Menu Builders (Per Detected Platform)
  // ---------------------------------------------------------------------------

  private buildItemsForPlatform(
    platform: ConfigTargetPlatform,
    workspaceRoot: string,
    selectedProjectType: ConfigTargetPlatform | null,
    linkedEnv: IdeEnvironment | null,
    envConfig: IdeEnvironmentConfig | null,
    tables: readonly IdeTableSchema[],
    environmentLoadError?: string
  ): ScaffoldPickItem[] {
    const configDisabled = !selectedProjectType
      ? tr("Select project language first")
      : environmentLoadError
        ? environmentLoadError
        : !linkedEnv || !envConfig
        ? tr("Requires a linked Hosteday environment (hosteday.linkedEnvironmentId).")
        : undefined;

    const firebaseDisabled = !selectedProjectType
      ? tr("Select project language first")
      : selectedProjectType === 'python'
        ? tr("Firebase client configs apply to Flutter/Kotlin/Web")
        : environmentLoadError
          ? environmentLoadError
          : !linkedEnv || !envConfig
          ? tr("Requires a linked Hosteday environment (hosteday.linkedEnvironmentId).")
          : undefined;

    const tableDisabled = environmentLoadError
      ? environmentLoadError
      : !linkedEnv
      ? tr("Requires a linked Hosteday environment.")
      : tables.length === 0
        ? tr("No tables found in the linked environment schema.")
        : undefined;

    if (platform === 'flutter') {
      const hasLib = this.dirExists(path.join(workspaceRoot, 'lib'));
      const libMissing = hasLib ? undefined : tr("Missing required directory: lib/");

      return [
        this.makeItem(
          'fetch_hosteday_config',
          '$(file-code)',
          tr("Download Hosteday Config (hosteday_config.json)"),
          tr("assets/hosteday_config.json (existing assets/ folder only)"),
          path.join(workspaceRoot, 'assets', 'hosteday_config.json'),
          configDisabled
        ),
        this.makeItem(
          'fetch_firebase_configs',
          '$(flame)',
          tr("Setup Firebase Files (Android / iOS / Web)"),
          'google-services.json, GoogleService-Info.plist, firebase-config.json & firebase-messaging-sw.js',
          undefined,
          firebaseDisabled
        ),
        this.makeItem(
          'flutter_bootstrap',
          '$(rocket)',
          tr("Hosteday Bootstrap Service"),
          tr("lib/services/hosteday_service.dart (initializeApp + connectivity + token refresh)"),
          path.join(workspaceRoot, 'lib', 'services', 'hosteday_service.dart'),
          libMissing
        ),
        this.makeItem(
          'flutter_base_controller',
          '$(symbol-class)',
          tr("Base Hosteday Controller"),
          tr("lib/controllers/base_hosteday_controller.dart (loading, HostedayException, HostedayPage)"),
          path.join(workspaceRoot, 'lib', 'controllers', 'base_hosteday_controller.dart'),
          libMissing
        ),
        this.makeItem(
          'flutter_auth',
          '$(key)',
          tr("Auth Controller & Service"),
          tr("lib/features/auth/auth_service.dart (signIn, register, reload, updateProfile, authStateChanges)"),
          path.join(workspaceRoot, 'lib', 'features', 'auth', 'auth_service.dart'),
          libMissing
        ),
        this.makeItem(
          'flutter_realtime',
          '$(radio-tower)',
          tr("Realtime & Presence Manager"),
          tr("lib/services/realtime_service.dart (Public, Private, Presence & Whisper)"),
          path.join(workspaceRoot, 'lib', 'services', 'realtime_service.dart'),
          libMissing
        ),
        this.makeItem(
          'table_module',
          '$(table)',
          tr("Table Feature Module (Model + Repository + Controller)"),
          tr("Generate complete CRUD feature module from a live Hosteday table"),
          undefined,
          libMissing ?? tableDisabled
        ),
      ];
    }

    if (platform === 'kotlin') {
      const kotlinPkg = this.detectKotlinPackageDir(workspaceRoot);
      const kotlinMissing = kotlinPkg
        ? undefined
        : tr("Missing Android Kotlin source root (app/src/main/java or app/src/main/kotlin)");
      const baseDir = kotlinPkg?.dir ?? workspaceRoot;

      return [
        this.makeItem(
          'fetch_hosteday_config',
          '$(file-code)',
          tr("Download Hosteday Config (hosteday_config.json)"),
          'app/src/main/assets/hosteday_config.json',
          path.join(workspaceRoot, 'app', 'src', 'main', 'assets', 'hosteday_config.json'),
          configDisabled
        ),
        this.makeItem(
          'fetch_firebase_configs',
          '$(flame)',
          tr("Setup Firebase Files (Android)"),
          tr("app/google-services.json (existing app/ folder only)"),
          path.join(workspaceRoot, 'app', 'google-services.json'),
          firebaseDisabled
        ),
        this.makeItem(
          'kotlin_initializer',
          '$(rocket)',
          tr("Hosteday Application Initializer"),
          tr("HostedayInitializer.kt (initializeFromAsset + FirebaseMessaging sync)"),
          path.join(baseDir, 'HostedayInitializer.kt'),
          kotlinMissing
        ),
        this.makeItem(
          'kotlin_auth',
          '$(key)',
          tr("Auth Repository & Session State"),
          tr("AuthRepository.kt (StateFlow<HostedayUser?> + login/register/signOut)"),
          path.join(baseDir, 'AuthRepository.kt'),
          kotlinMissing
        ),
        this.makeItem(
          'kotlin_realtime',
          '$(radio-tower)',
          tr("Realtime & Presence Service"),
          tr("RealtimeService.kt (Coroutines WebSocket Public/Private/Presence)"),
          path.join(baseDir, 'RealtimeService.kt'),
          kotlinMissing
        ),
        this.makeItem(
          'table_module',
          '$(table)',
          tr("Table Feature Module (Data Model + Repository + ViewModel)"),
          tr("Generate @Serializable Model, Repository & ViewModel from a live table"),
          undefined,
          kotlinMissing ?? tableDisabled
        ),
      ];
    }

    if (platform === 'python') {
      const pyRoot = this.detectPythonPackageDir(workspaceRoot);

      return [
        this.makeItem(
          'fetch_hosteday_config',
          '$(file-code)',
          tr("Download Hosteday Config (hosteday_config.json)"),
          tr("hosteday_config.json in workspace root"),
          path.join(workspaceRoot, 'hosteday_config.json'),
          configDisabled
        ),
        this.makeItem(
          'fetch_firebase_configs',
          '$(flame)',
          tr("Setup Firebase Files (Android / iOS / Web)"),
          tr("Client Firebase files"),
          undefined,
          firebaseDisabled
        ),
        this.makeItem(
          'python_service',
          '$(rocket)',
          tr("Hosteday Client Lifespan / Service"),
          tr("hosteday_service.py (initialize_app / dispose for FastAPI & AsyncIO)"),
          path.join(pyRoot, 'hosteday_service.py')
        ),
        this.makeItem(
          'python_auth',
          '$(key)',
          tr("Auth & Session Manager"),
          tr("auth_service.py (async login, register, reload, update_profile, sign_out)"),
          path.join(pyRoot, 'auth_service.py')
        ),
        this.makeItem(
          'table_module',
          '$(table)',
          tr("Table Feature Module (Dataclass Model + Async Repository)"),
          tr("Generate frozen @dataclass Model + async CRUD Repository from a live table"),
          undefined,
          tableDisabled
        ),
      ];
    }

    // Web / General
    return [
      this.makeItem(
        'fetch_hosteday_config',
        '$(file-code)',
        tr("Download Hosteday Config (hosteday_config.json)"),
        tr("public/hosteday_config.json or hosteday_config.json"),
        path.join(workspaceRoot, 'hosteday_config.json'),
        configDisabled
      ),
      this.makeItem(
        'fetch_firebase_configs',
        '$(flame)',
        tr("Setup Firebase Files (Web)"),
        'firebase-config.json & firebase-messaging-sw.js',
        undefined,
        firebaseDisabled
      ),
    ];
  }

  private makeItem(
    templateId: string,
    icon: string,
    title: string,
    detail: string,
    oneTimePath?: string,
    disabledReason?: string
  ): ScaffoldPickItem {
    const scopeMeta: ScopedAction = {
      id: templateId,
      allowedScopes: ['explorer_files'] as readonly MenuScope[],
      excludedScopes: ['editor_entrypoint', 'editor_code_file'] as readonly MenuScope[],
      alreadyApplied: false,
    };

    if (disabledReason) {
      return {
        ...scopeMeta,
        templateId,
        label: `$(lock) ${title}`,
        description: tr("[Disabled — {0}]", disabledReason),
        detail,
        disabledReason,
      };
    }

    if (oneTimePath && fs.existsSync(oneTimePath)) {
      return {
        ...scopeMeta,
        templateId,
        label: `$(check) ${title}`,
        description: tr("[Already Exists]"),
        detail,
        existingFilePath: oneTimePath,
      };
    }

    return {
      ...scopeMeta,
      templateId,
      label: `${icon} ${title}`,
      detail,
    };
  }

  // ---------------------------------------------------------------------------
  // Template Execution
  // ---------------------------------------------------------------------------

  private async executeTemplate(
    templateId: string,
    platform: ConfigTargetPlatform,
    workspaceFolder: vscode.WorkspaceFolder,
    targetDir: string,
    envConfig: IdeEnvironmentConfig | null,
    tables: readonly IdeTableSchema[]
  ): Promise<void> {
    const workspaceRoot = workspaceFolder.uri.fsPath;

    if (templateId === 'fetch_hosteday_config') {
      await vscode.commands.executeCommand('hosteday.fetchHostedayConfig');
      return;
    }

    if (templateId === 'fetch_firebase_configs') {
      await vscode.commands.executeCommand('hosteday.fetchFirebaseConfigs');
      return;
    }

    if (templateId === 'table_module') {
      const pickedTable = await vscode.window.showQuickPick(
        tables.map((t) => ({
          label: t.name,
          description: tr("{0} columns", t.columns.length),
          table: t,
        })),
        { placeHolder: tr("Select a Hosteday table to scaffold") }
      );
      if (!pickedTable) {
        return;
      }
      await this.scaffoldTableFeatureModule(
        platform,
        workspaceRoot,
        targetDir,
        pickedTable.table
      );
      return;
    }

    // Singleton templates
    let filePath: string;
    let content: string;

    switch (templateId) {
      case 'flutter_bootstrap': {
        filePath = path.join(workspaceRoot, 'lib', 'services', 'hosteday_service.dart');
        content = this.flutterBootstrapTemplate();
        break;
      }
      case 'flutter_base_controller': {
        filePath = path.join(
          workspaceRoot,
          'lib',
          'controllers',
          'base_hosteday_controller.dart'
        );
        content = this.flutterBaseControllerTemplate();
        break;
      }
      case 'flutter_auth': {
        filePath = path.join(workspaceRoot, 'lib', 'features', 'auth', 'auth_service.dart');
        content = this.flutterAuthServiceTemplate();
        break;
      }
      case 'flutter_realtime': {
        filePath = path.join(workspaceRoot, 'lib', 'services', 'realtime_service.dart');
        content = this.flutterRealtimeServiceTemplate(envConfig);
        break;
      }
      case 'kotlin_initializer': {
        const pkg = this.detectKotlinPackageDir(workspaceRoot)!;
        filePath = path.join(pkg.dir, 'HostedayInitializer.kt');
        content = this.kotlinInitializerTemplate(pkg.packageName);
        break;
      }
      case 'kotlin_auth': {
        const pkg = this.detectKotlinPackageDir(workspaceRoot)!;
        filePath = path.join(pkg.dir, 'AuthRepository.kt');
        content = this.kotlinAuthRepositoryTemplate(pkg.packageName);
        break;
      }
      case 'kotlin_realtime': {
        const pkg = this.detectKotlinPackageDir(workspaceRoot)!;
        filePath = path.join(pkg.dir, 'RealtimeService.kt');
        content = this.kotlinRealtimeServiceTemplate(pkg.packageName, envConfig);
        break;
      }
      case 'python_service': {
        const pyRoot = this.detectPythonPackageDir(workspaceRoot);
        filePath = path.join(pyRoot, 'hosteday_service.py');
        content = this.pythonLifespanServiceTemplate();
        break;
      }
      case 'python_auth': {
        const pyRoot = this.detectPythonPackageDir(workspaceRoot);
        filePath = path.join(pyRoot, 'auth_service.py');
        content = this.pythonAuthServiceTemplate();
        break;
      }
      default:
        return;
    }

    const applied = await fileChangePreview.previewAndApply(workspaceRoot, [
      { path: filePath, content },
    ]);
    if (!applied) {
      return;
    }
    const doc = await vscode.workspace.openTextDocument(filePath);
    await vscode.window.showTextDocument(doc, { preview: false });
    await fileChangePreview.showAppliedMessage(
      tr("Created {0}.", this.rel(workspaceRoot, filePath))
    );
  }

  private async scaffoldTableFeatureModule(
    platform: ConfigTargetPlatform,
    workspaceRoot: string,
    targetDir: string,
    table: IdeTableSchema
  ): Promise<void> {
    const singularSnake = this.toSnakeCase(this.singularize(table.name));
    const featureSnake = this.toSnakeCase(table.name);
    const className = this.toPascalCase(singularSnake);
    const resource = (table.resource_path || table.name)
      .trim()
      .replace(/^\/+/, '')
      .replace(/^api\/+/i, '');
    const cols = table.columns.length
      ? table.columns
      : [{ name: 'id', type: 'bigint', primary: true, nullable: false }];

    const created: string[] = [];
    const changes: PlannedFileChange[] = [];

    if (platform === 'flutter') {
      const libRoot = path.join(workspaceRoot, 'lib');
      const baseFeatureDir = targetDir.startsWith(libRoot) && targetDir !== libRoot
        ? path.join(targetDir, featureSnake)
        : path.join(libRoot, 'features', featureSnake);

      const modelPath = path.join(baseFeatureDir, 'models', `${singularSnake}_model.dart`);
      const repoPath = path.join(
        baseFeatureDir,
        'repositories',
        `${singularSnake}_repository.dart`
      );
      const ctrlPath = path.join(
        baseFeatureDir,
        'controllers',
        `${singularSnake}_controller.dart`
      );

      changes.push(
        { path: modelPath, content: this.dartModelFile(className, cols) },
        { path: repoPath, content: this.dartRepoFile(className, singularSnake, resource) },
        { path: ctrlPath, content: this.dartControllerFile(className, singularSnake) }
      );

      created.push(
        this.rel(workspaceRoot, modelPath),
        this.rel(workspaceRoot, repoPath),
        this.rel(workspaceRoot, ctrlPath)
      );
      const doc = await vscode.workspace.openTextDocument(ctrlPath);
      await vscode.window.showTextDocument(doc, { preview: false });
    } else if (platform === 'kotlin') {
      const pkg = this.detectKotlinPackageDir(workspaceRoot)!;
      const featureDir = path.join(pkg.dir, 'features', featureSnake);
      const featurePkg = `${pkg.packageName}.features.${featureSnake}`;

      const modelPath = path.join(featureDir, `${className}.kt`);
      const repoPath = path.join(featureDir, `${className}Repository.kt`);
      const vmPath = path.join(featureDir, `${className}ViewModel.kt`);

      changes.push(
        { path: modelPath, content: this.kotlinModelFile(featurePkg, className, cols) },
        { path: repoPath, content: this.kotlinRepoFile(featurePkg, className, resource) },
        { path: vmPath, content: this.kotlinViewModelFile(featurePkg, className) }
      );

      created.push(
        this.rel(workspaceRoot, modelPath),
        this.rel(workspaceRoot, repoPath),
        this.rel(workspaceRoot, vmPath)
      );
      const doc = await vscode.workspace.openTextDocument(vmPath);
      await vscode.window.showTextDocument(doc, { preview: false });
    } else if (platform === 'python') {
      const pyRoot = this.detectPythonPackageDir(workspaceRoot);
      const featureDir = path.join(pyRoot, featureSnake);
      const modelPath = path.join(featureDir, `${singularSnake}_model.py`);
      const repoPath = path.join(featureDir, `${singularSnake}_repository.py`);
      const initPath = path.join(featureDir, '__init__.py');

      if (!fs.existsSync(initPath)) {
        changes.push({ path: initPath, content: '' });
      }
      changes.push(
        { path: modelPath, content: this.pythonModelFile(className, cols) },
        { path: repoPath, content: this.pythonRepoFile(className, singularSnake, resource) }
      );

      created.push(
        this.rel(workspaceRoot, modelPath),
        this.rel(workspaceRoot, repoPath)
      );
      const doc = await vscode.workspace.openTextDocument(repoPath);
      await vscode.window.showTextDocument(doc, { preview: false });
    }

    if (created.length > 0) {
      const applied = await fileChangePreview.previewAndApply(workspaceRoot, changes);
      if (!applied) {
        return;
      }
      await fileChangePreview.showAppliedMessage(
        tr("Scaffolded \"{0}\" feature module: {1}", table.name, created.join(', '))
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Official SDK Templates — Flutter / Dart
  // ---------------------------------------------------------------------------

  private flutterBootstrapTemplate(): string {
    return [
      "import 'dart:async';",
      "import 'package:flutter/foundation.dart';",
      "import 'package:hosteday_flutter/hosteday_flutter.dart';",
      '',
      '/// Central Hosteday bootstrap service.',
      '/// Initializes SDK from assets/hosteday_config.json, wires connectivity listeners,',
      '/// and syncs push notification token refreshes automatically.',
      'class HostedayService {',
      '  HostedayService._();',
      '  static final HostedayService instance = HostedayService._();',
      '',
      '  StreamSubscription<bool>? _connectivitySub;',
      '',
      '  Future<void> initialize({Stream<String>? fcmTokenRefreshStream}) async {',
      '    if (Hosteday.isInitialized) return;',
      '    await Hosteday.initializeApp(',
      "      assetPath: 'assets/hosteday_config.json',",
      '      connectRealtime: true,',
      '    );',
      '    debugPrint(\'[HostedayService] Initialized: ${Hosteday.config.baseUrl}\');',
      '',
      '    _connectivitySub = Hosteday.connectivity.onStatusChange.listen((online) {',
      '      debugPrint(\'[HostedayService] Connectivity changed: ${online ? "Online" : "Offline"}\');',
      '    });',
      '',
      '    fcmTokenRefreshStream?.listen((token) async {',
      '      if (token.trim().isNotEmpty && Hosteday.features.isNotificationsEnabled) {',
      '        await Hosteday.notifications.syncDeviceToken(token: token);',
      '      }',
      '    });',
      '  }',
      '',
      '  Future<void> dispose() async {',
      '    await _connectivitySub?.cancel();',
      '    await Hosteday.dispose();',
      '  }',
      '}',
      '',
    ].join('\n');
  }

  private flutterBaseControllerTemplate(): string {
    return [
      "import 'package:flutter/foundation.dart';",
      "import 'package:hosteday_flutter/hosteday_flutter.dart';",
      '',
      '/// Unified base controller for loading state, HostedayException display messages,',
      '/// and HostedayPage pagination tracking.',
      'abstract class BaseHostedayController extends ChangeNotifier {',
      '  bool _isLoading = false;',
      '  String _errorMessage = \'\';',
      '  int _currentPage = 1;',
      '  int _lastPage = 1;',
      '',
      '  bool get isLoading => _isLoading;',
      '  String get errorMessage => _errorMessage;',
      '  bool get hasError => _errorMessage.isNotEmpty;',
      '  int get currentPage => _currentPage;',
      '  bool get hasNextPage => _currentPage < _lastPage;',
      '',
      '  void clearError() {',
      '    _errorMessage = \'\';',
      '    notifyListeners();',
      '  }',
      '',
      '  void trackPage(HostedayPage page) {',
      '    _currentPage = page.currentPage ?? 1;',
      '    _lastPage = page.lastPage ?? _currentPage;',
      '    notifyListeners();',
      '  }',
      '',
      '  Future<T?> runWithLoading<T>(Future<T> Function() action) async {',
      '    _isLoading = true;',
      '    _errorMessage = \'\';',
      '    notifyListeners();',
      '    try {',
      '      return await action();',
      '    } on HostedayException catch (e) {',
      '      _errorMessage = e.displayMessage;',
      '      return null;',
      '    } catch (e) {',
      '      _errorMessage = e.toString();',
      '      return null;',
      '    } finally {',
      '      _isLoading = false;',
      '      notifyListeners();',
      '    }',
      '  }',
      '}',
      '',
    ].join('\n');
  }

  private flutterAuthServiceTemplate(): string {
    return [
      "import 'package:hosteday_flutter/hosteday_flutter.dart';",
      '',
      '/// Ready-to-use Hosteday Authentication service.',
      'class HostedayAuthService {',
      '  Stream<HostedayUser?> get authStateChanges => Hosteday.auth.authStateChanges();',
      '  HostedayUser? get currentUser => Hosteday.auth.currentUser;',
      '',
      '  Future<HostedayUser> signIn(String email, String password) async {',
      '    final cred = await Hosteday.auth.signInWithEmailAndPassword(',
      '      email: email,',
      '      password: password,',
      '    );',
      '    return cred.user;',
      '  }',
      '',
      '  Future<HostedayUser> register(String name, String email, String password) async {',
      '    final cred = await Hosteday.auth.createUserWithEmailAndPassword(',
      '      name: name,',
      '      email: email,',
      '      password: password,',
      '    );',
      '    return cred.user;',
      '  }',
      '',
      '  Future<HostedayUser?> reload() => Hosteday.auth.reload();',
      '',
      '  Future<HostedayUser> updateProfile({String? name}) {',
      '    return Hosteday.auth.updateProfile(name: name);',
      '  }',
      '',
      '  Future<void> signOut() => Hosteday.auth.signOut();',
      '}',
      '',
    ].join('\n');
  }

  private flutterRealtimeServiceTemplate(envConfig: IdeEnvironmentConfig | null): string {
    const defaultChannel = envConfig?.realtime_channel || 'announcements';
    return [
      "import 'package:hosteday_flutter/hosteday_flutter.dart';",
      '',
      '/// Manages Public, Private, and Presence WebSocket channels with Whisper support.',
      'class HostedayRealtimeService {',
      '  Future<void> subscribePublic({',
      `    String channel = '${defaultChannel}',`,
      "    String event = 'NotificationReceived',",
      '    required void Function(HostedayRealtimeEvent event) onEvent,',
      '  }) {',
      '    return Hosteday.realtime.listenPublic(',
      '      channel: channel,',
      '      event: event,',
      '      onEvent: onEvent,',
      '    );',
      '  }',
      '',
      '  Future<void> subscribePrivateUser({',
      '    required Object userId,',
      "    String event = 'NotificationReceived',",
      '    required void Function(HostedayRealtimeEvent event) onEvent,',
      '  }) {',
      '    return Hosteday.realtime.listenPrivate(',
      "      channel: 'user.$userId',",
      '      event: event,',
      '      onEvent: onEvent,',
      '    );',
      '  }',
      '',
      '  Future<void> joinPresenceRoom({',
      '    required String roomName,',
      '    required void Function(HostedayRealtimeEvent membersEvent) onMembers,',
      '    required void Function(HostedayRealtimeEvent event) onEvent,',
      "    String event = 'MessageSent',",
      '  }) async {',
      '    await Hosteday.realtime.subscribePresence(roomName);',
      '    await Hosteday.realtime.listenPresenceMembersList(',
      '      channel: roomName,',
      '      onEvent: onMembers,',
      '    );',
      '    await Hosteday.realtime.listenPresence(',
      '      channel: roomName,',
      '      event: event,',
      '      onEvent: onEvent,',
      '    );',
      '  }',
      '',
      '  Future<void> sendWhisper(String roomName, String eventName, Map<String, dynamic> data) async {',
      '    final room = await Hosteday.realtime.subscribePresence(roomName);',
      '    await room.whisper(eventName, data);',
      '  }',
      '}',
      '',
    ].join('\n');
  }

  private dartModelFile(className: string, cols: readonly IdeColumnSchema[]): string {
    const fields = cols
      .map((c) => {
        const dt = this.dartType(c);
        const opt = c.nullable && !(c.primary || c.is_primary) ? '?' : '';
        return `  final ${dt}${opt} ${this.toCamelCase(c.name)};`;
      })
      .join('\n');
    const params = cols
      .map((c) => {
        const opt = c.nullable && !(c.primary || c.is_primary);
        return `    ${opt ? '' : 'required '}this.${this.toCamelCase(c.name)},`;
      })
      .join('\n');
    return [
      `class ${className} {`,
      fields,
      '',
      `  const ${className}({`,
      params,
      '  });',
      '',
      `  factory ${className}.fromJson(Map<String, dynamic> json) => ${className}(`,
      ...cols.map((c) => `        ${this.toCamelCase(c.name)}: json['${c.name}'],`),
      '      );',
      '',
      '  Map<String, dynamic> toJson() => <String, dynamic>{',
      ...cols.map((c) => `        '${c.name}': ${this.toCamelCase(c.name)},`),
      '      };',
      '}',
      '',
    ].join('\n');
  }

  private dartRepoFile(
    className: string,
    singularSnake: string,
    resource: string
  ): string {
    return [
      "import 'package:hosteday_flutter/hosteday_flutter.dart';",
      `import '../models/${singularSnake}_model.dart';`,
      '',
      `class ${className}Repository {`,
      `  static const String resource = '${resource}';`,
      '',
      '  Future<HostedayPage> indexPage({',
      '    int? page,',
      '    String? search,',
      '    Map<String, Object?>? filters,',
      '  }) {',
      '    return Hosteday.client.index(',
      '      resource,',
      '      page: page,',
      '      search: search,',
      '      filters: filters,',
      '      withAuth: true,',
      '    );',
      '  }',
      '',
      `  Future<${className}> show(Object id) async =>`,
      `      ${className}.fromJson(await Hosteday.client.show(resource, id: id, withAuth: true));`,
      '',
      `  Future<${className}> create(Map<String, dynamic> body) async =>`,
      `      ${className}.fromJson(await Hosteday.client.create(resource, body: body, withAuth: true));`,
      '',
      `  Future<${className}> update(Object id, Map<String, dynamic> body) async =>`,
      `      ${className}.fromJson(await Hosteday.client.update(resource, id: id, body: body, withAuth: true));`,
      '',
      '  Future<Map<String, dynamic>> delete(Object id) =>',
      '      Hosteday.client.delete(resource, id: id, withAuth: true);',
      '}',
      '',
    ].join('\n');
  }

  private dartControllerFile(className: string, singularSnake: string): string {
    return [
      "import 'package:flutter/foundation.dart';",
      "import 'package:hosteday_flutter/hosteday_flutter.dart';",
      `import '../models/${singularSnake}_model.dart';`,
      `import '../repositories/${singularSnake}_repository.dart';`,
      '',
      `class ${className}Controller extends ChangeNotifier {`,
      `  final ${className}Repository _repository = ${className}Repository();`,
      `  List<${className}> items = <${className}>[];`,
      '  bool isLoading = false;',
      '  String errorMessage = \'\';',
      '',
      '  Future<void> load({int page = 1, String? search}) async {',
      '    isLoading = true;',
      '    errorMessage = \'\';',
      '    notifyListeners();',
      '    try {',
      '      final result = await _repository.indexPage(page: page, search: search);',
      `      items = result.items.map(${className}.fromJson).toList();`,
      '    } on HostedayException catch (e) {',
      '      errorMessage = e.displayMessage;',
      '    } finally {',
      '      isLoading = false;',
      '      notifyListeners();',
      '    }',
      '  }',
      '}',
      '',
    ].join('\n');
  }

  // ---------------------------------------------------------------------------
  // Official SDK Templates — Kotlin / Android
  // ---------------------------------------------------------------------------

  private kotlinInitializerTemplate(packageName: string): string {
    return [
      `package ${packageName}`,
      '',
      'import android.content.Context',
      'import com.google.firebase.messaging.FirebaseMessaging',
      'import com.hosteday.sdk.android.HostedayAndroid',
      'import com.hosteday.sdk.core.Hosteday',
      'import com.hosteday.sdk.core.HostedayClient',
      'import kotlinx.coroutines.CoroutineScope',
      'import kotlinx.coroutines.Dispatchers',
      'import kotlinx.coroutines.launch',
      '',
      'object HostedayInitializer {',
      '    suspend fun initialize(context: Context): HostedayClient {',
      '        if (Hosteday.isInitialized) return Hosteday.client',
      '        val client = HostedayAndroid.initialize(context = context.applicationContext)',
      '        syncFcmToken()',
      '        return client',
      '    }',
      '',
      '    private fun syncFcmToken() {',
      '        FirebaseMessaging.getInstance().token.addOnSuccessListener { token ->',
      '            if (token.isNotBlank()) {',
      '                CoroutineScope(Dispatchers.IO).launch {',
      '                    Hosteday.notifications?.syncDeviceToken(token = token)',
      '                }',
      '            }',
      '        }',
      '    }',
      '}',
      '',
    ].join('\n');
  }

  private kotlinAuthRepositoryTemplate(packageName: string): string {
    return [
      `package ${packageName}`,
      '',
      'import com.hosteday.sdk.core.Hosteday',
      'import com.hosteday.sdk.core.auth.HostedayUser',
      'import kotlinx.coroutines.flow.MutableStateFlow',
      'import kotlinx.coroutines.flow.StateFlow',
      'import kotlinx.coroutines.flow.asStateFlow',
      '',
      'class AuthRepository {',
      '    private val _currentUser = MutableStateFlow<HostedayUser?>(null)',
      '    val currentUser: StateFlow<HostedayUser?> = _currentUser.asStateFlow()',
      '',
      '    suspend fun signIn(email: String, password: String): HostedayUser {',
      '        val cred = Hosteday.auth.signInWithEmailAndPassword(email = email, password = password)',
      '        _currentUser.value = cred.user',
      '        return cred.user',
      '    }',
      '',
      '    suspend fun register(name: String, email: String, password: String): HostedayUser {',
      '        val cred = Hosteday.auth.createUserWithEmailAndPassword(',
      '            name = name,',
      '            email = email,',
      '            password = password',
      '        )',
      '        _currentUser.value = cred.user',
      '        return cred.user',
      '    }',
      '',
      '    suspend fun signOut() {',
      '        Hosteday.auth.signOut()',
      '        _currentUser.value = null',
      '    }',
      '}',
      '',
    ].join('\n');
  }

  private kotlinRealtimeServiceTemplate(
    packageName: string,
    envConfig: IdeEnvironmentConfig | null
  ): string {
    const channel = envConfig?.realtime_channel || 'announcements';
    return [
      `package ${packageName}`,
      '',
      'import com.hosteday.sdk.core.Hosteday',
      '',
      'class RealtimeService {',
      '    suspend fun connectAndListenPublic(',
      `        channel: String = "${channel}",`,
      '        event: String = "NotificationReceived",',
      '        onMessage: (String) -> Unit',
      '    ) {',
      '        Hosteday.realtime?.connect()',
      '        Hosteday.realtime?.listenPublic(channel = channel, event = event) { ev ->',
      '            onMessage(ev.payload.toString())',
      '        }',
      '    }',
      '',
      '    suspend fun subscribePrivateUser(userId: Any, event: String, onMessage: (String) -> Unit) {',
      '        Hosteday.realtime?.listenPrivate(channel = "user.$userId", event = event) { ev ->',
      '            onMessage(ev.payload.toString())',
      '        }',
      '    }',
      '',
      '    suspend fun subscribePresence(room: String) {',
      '        Hosteday.realtime?.subscribePresence(room)',
      '    }',
      '}',
      '',
    ].join('\n');
  }

  private kotlinModelFile(
    packageName: string,
    className: string,
    cols: readonly IdeColumnSchema[]
  ): string {
    const props = cols
      .map((c) => {
        const kt = this.kotlinType(c);
        const opt = c.nullable && !(c.primary || c.is_primary) ? '? = null' : '';
        return `    val ${this.toCamelCase(c.name)}: ${kt}${opt}`;
      })
      .join(',\n');
    return [
      `package ${packageName}`,
      '',
      'import kotlinx.serialization.Serializable',
      '',
      '@Serializable',
      `data class ${className}(`,
      props,
      ')',
      '',
    ].join('\n');
  }

  private kotlinRepoFile(
    packageName: string,
    className: string,
    resource: string
  ): string {
    return [
      `package ${packageName}`,
      '',
      'import com.hosteday.sdk.core.Hosteday',
      'import kotlinx.serialization.json.Json',
      'import kotlinx.serialization.json.decodeFromJsonElement',
      '',
      `class ${className}Repository(private val json: Json = Json { ignoreUnknownKeys = true }) {`,
      `    companion object { const val RESOURCE = "${resource}" }`,
      '',
      `    suspend fun index(page: Int = 1, search: String? = null): List<${className}> =`,
      '        Hosteday.client.index(RESOURCE, page = page, search = search, withAuth = true)',
      `            .items.map { json.decodeFromJsonElement<${className}>(it) }`,
      '',
      `    suspend fun show(id: Any): ${className} =`,
      `        json.decodeFromJsonElement(Hosteday.client.show(RESOURCE, id = id, withAuth = true))`,
      '',
      `    suspend fun create(body: Map<String, Any?>): ${className} =`,
      `        json.decodeFromJsonElement(Hosteday.client.create(RESOURCE, body = body, withAuth = true))`,
      '',
      `    suspend fun update(id: Any, body: Map<String, Any?>): ${className} =`,
      `        json.decodeFromJsonElement(Hosteday.client.update(RESOURCE, id = id, body = body, withAuth = true))`,
      '',
      '    suspend fun delete(id: Any) = Hosteday.client.delete(RESOURCE, id = id, withAuth = true)',
      '}',
      '',
    ].join('\n');
  }

  private kotlinViewModelFile(packageName: string, className: string): string {
    return [
      `package ${packageName}`,
      '',
      'import kotlinx.coroutines.flow.MutableStateFlow',
      'import kotlinx.coroutines.flow.StateFlow',
      'import kotlinx.coroutines.flow.asStateFlow',
      '',
      `class ${className}ViewModel(`,
      `    private val repository: ${className}Repository = ${className}Repository()`,
      ') {',
      `    private val _items = MutableStateFlow<List<${className}>>(emptyList())`,
      `    val items: StateFlow<List<${className}>> = _items.asStateFlow()`,
      '',
      '    private val _isLoading = MutableStateFlow(false)',
      '    val isLoading: StateFlow<Boolean> = _isLoading.asStateFlow()',
      '',
      '    suspend fun load(page: Int = 1, search: String? = null) {',
      '        _isLoading.value = true',
      '        try {',
      '            _items.value = repository.index(page = page, search = search)',
      '        } finally {',
      '            _isLoading.value = false',
      '        }',
      '    }',
      '}',
      '',
    ].join('\n');
  }

  // ---------------------------------------------------------------------------
  // Official SDK Templates — Python
  // ---------------------------------------------------------------------------

  private pythonLifespanServiceTemplate(): string {
    return [
      '"""Hosteday SDK lifecycle manager for FastAPI & AsyncIO applications."""',
      '',
      'from __future__ import annotations',
      '',
      'from collections.abc import AsyncIterator',
      'from contextlib import asynccontextmanager',
      'from pathlib import Path',
      'from typing import Any',
      '',
      'from hosteday import Hosteday, JsonFileHostedayAuthStorage',
      '',
      '',
      'async def init_hosteday(connect_realtime: bool = False) -> None:',
      '    if Hosteday.is_initialized:',
      '        return',
      '    await Hosteday.initialize_app(',
      '        config_path=Path("hosteday_config.json"),',
      '        auth_storage=JsonFileHostedayAuthStorage(Path(".hosteday_session.json")),',
      '        connect_realtime=connect_realtime,',
      '    )',
      '',
      '',
      'async def shutdown_hosteday() -> None:',
      '    if Hosteday.is_initialized:',
      '        await Hosteday.dispose()',
      '',
      '',
      '@asynccontextmanager',
      'async def hosteday_lifespan(_app: Any) -> AsyncIterator[None]:',
      '    """Drop-in FastAPI lifespan context manager."""',
      '    await init_hosteday(connect_realtime=False)',
      '    try:',
      '        yield',
      '    finally:',
      '        await shutdown_hosteday()',
      '',
    ].join('\n');
  }

  private pythonAuthServiceTemplate(): string {
    return [
      '"""Async Hosteday Auth & Session manager."""',
      '',
      'from __future__ import annotations',
      '',
      'from hosteday import Hosteday, HostedayAuthException, HostedayUser',
      '',
      '',
      'class HostedayAuthService:',
      '    async def sign_in(self, email: str, password: str) -> HostedayUser:',
      '        cred = await Hosteday.auth.sign_in_with_email_and_password(',
      '            email=email,',
      '            password=password,',
      '        )',
      '        return cred.user',
      '',
      '    async def register(self, name: str, email: str, password: str) -> HostedayUser:',
      '        cred = await Hosteday.auth.create_user_with_email_and_password(',
      '            name=name,',
      '            email=email,',
      '            password=password,',
      '        )',
      '        return cred.user',
      '',
      '    async def reload(self) -> HostedayUser | None:',
      '        try:',
      '            return await Hosteday.auth.reload()',
      '        except HostedayAuthException:',
      '            return None',
      '',
      '    async def update_profile(self, *, name: str) -> HostedayUser:',
      '        return await Hosteday.auth.update_profile(name=name)',
      '',
      '    async def sign_out(self) -> None:',
      '        await Hosteday.auth.sign_out()',
      '',
    ].join('\n');
  }

  private pythonModelFile(className: string, cols: readonly IdeColumnSchema[]): string {
    const sorted = [
      ...cols.filter((c) => !c.nullable || c.primary || c.is_primary),
      ...cols.filter((c) => c.nullable && !(c.primary || c.is_primary)),
    ];
    const fields = sorted.map((c) => {
      const pt = this.pythonType(c);
      const opt = c.nullable && !(c.primary || c.is_primary);
      return opt
        ? `    ${this.toSnakeCase(c.name)}: ${pt} | None = None`
        : `    ${this.toSnakeCase(c.name)}: ${pt}`;
    });
    return [
      'from __future__ import annotations',
      '',
      'from dataclasses import dataclass',
      'from typing import Any',
      '',
      '',
      '@dataclass(frozen=True, slots=True)',
      `class ${className}:`,
      ...fields,
      '',
      '    @classmethod',
      `    def from_dict(cls, data: dict[str, Any]) -> ${className}:`,
      '        return cls(',
      ...sorted.map((c) => `            ${this.toSnakeCase(c.name)}=data.get("${c.name}"),`),
      '        )',
      '',
    ].join('\n');
  }

  private pythonRepoFile(
    className: string,
    singularSnake: string,
    resource: string
  ): string {
    return [
      'from __future__ import annotations',
      '',
      'from typing import Any',
      '',
      'from hosteday import Hosteday',
      '',
      `from .${singularSnake}_model import ${className}`,
      '',
      '',
      `class ${className}Repository:`,
      `    resource: str = "${resource}"`,
      '',
      '    async def index(',
      '        self,',
      '        *,',
      '        page: int = 1,',
      '        per_page: int = 20,',
      '        search: str | None = None,',
      '        filters: dict[str, Any] | None = None,',
      `    ) -> list[${className}]:`,
      '        res = await Hosteday.client.index(',
      '            self.resource,',
      '            page=page,',
      '            per_page=per_page,',
      '            search=search,',
      '            filters=filters,',
      '            with_auth=True,',
      '        )',
      `        return [${className}.from_dict(item) for item in res.items]`,
      '',
      `    async def show(self, record_id: int | str) -> ${className}:`,
      '        record = await Hosteday.client.show(self.resource, id=record_id, with_auth=True)',
      `        return ${className}.from_dict(record)`,
      '',
      `    async def create(self, body: dict[str, Any]) -> ${className}:`,
      '        record = await Hosteday.client.create(self.resource, body=body, with_auth=True)',
      `        return ${className}.from_dict(record)`,
      '',
      `    async def update(self, record_id: int | str, body: dict[str, Any]) -> ${className}:`,
      '        record = await Hosteday.client.update(self.resource, id=record_id, body=body, with_auth=True)',
      `        return ${className}.from_dict(record)`,
      '',
      '    async def delete(self, record_id: int | str) -> dict[str, Any]:',
      '        return await Hosteday.client.delete(self.resource, id=record_id, with_auth=True)',
      '',
    ].join('\n');
  }

  // ---------------------------------------------------------------------------
  // Filesystem & Naming Helpers
  // ---------------------------------------------------------------------------

  private detectKotlinPackageDir(
    workspaceRoot: string
  ): { dir: string; packageName: string } | null {
    const roots = [
      path.join(workspaceRoot, 'app', 'src', 'main', 'java'),
      path.join(workspaceRoot, 'app', 'src', 'main', 'kotlin'),
    ];
    for (const srcRoot of roots) {
      if (!this.dirExists(srcRoot)) {
        continue;
      }
      // Walk single-child package directories (e.g. com/example/app)
      let current = srcRoot;
      const parts: string[] = [];
      for (let depth = 0; depth < 6; depth++) {
        const entries = fs.readdirSync(current, { withFileTypes: true });
        const subdirs = entries.filter((e) => e.isDirectory());
        const hasKtFiles = entries.some((e) => e.isFile() && e.name.endsWith('.kt'));
        if (hasKtFiles || subdirs.length !== 1) {
          break;
        }
        parts.push(subdirs[0].name);
        current = path.join(current, subdirs[0].name);
      }
      return {
        dir: current,
        packageName: parts.length > 0 ? parts.join('.') : 'com.hosteday.app',
      };
    }
    return null;
  }

  private detectPythonPackageDir(workspaceRoot: string): string {
    const appDir = path.join(workspaceRoot, 'app');
    if (this.dirExists(appDir)) {
      return appDir;
    }
    const srcDir = path.join(workspaceRoot, 'src');
    if (this.dirExists(srcDir)) {
      const subdirs = fs
        .readdirSync(srcDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'));
      if (subdirs.length === 1) {
        return path.join(srcDir, subdirs[0].name);
      }
    }
    return workspaceRoot;
  }

  private resolveClickedDirectory(
    clickedUri: vscode.Uri | undefined,
    workspaceRoot: string
  ): string {
    if (!clickedUri) {
      return workspaceRoot;
    }
    const fsPath = clickedUri.fsPath;
    try {
      return fs.statSync(fsPath).isDirectory() ? fsPath : path.dirname(fsPath);
    } catch {
      return workspaceRoot;
    }
  }

  private dirExists(dirPath: string): boolean {
    try {
      return fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory();
    } catch {
      return false;
    }
  }

  private rel(root: string, abs: string): string {
    return path.relative(root, abs).replace(/\\/g, '/');
  }

  private platformLabel(platform: ConfigTargetPlatform): string {
    if (platform === 'flutter') return 'Flutter / Dart';
    if (platform === 'kotlin') return 'Kotlin / Android';
    if (platform === 'python') return 'Python';
    return 'Web / General';
  }

  private dartType(col: IdeColumnSchema): string {
    const t = (col.data_type || col.type || 'string').toLowerCase();
    if (t === 'tinyint(1)' || t === 'bool' || t === 'boolean') return 'bool';
    if (/(int|serial|year)/.test(t)) return 'int';
    if (/(decimal|numeric|float|double|real)/.test(t)) return 'double';
    if (/(timestamp|datetime|date)/.test(t)) return 'DateTime';
    if (/(json|jsonb|object)/.test(t)) return 'Map<String, dynamic>';
    return 'String';
  }

  private kotlinType(col: IdeColumnSchema): string {
    const t = (col.data_type || col.type || 'string').toLowerCase();
    if (t === 'tinyint(1)' || t === 'bool' || t === 'boolean') return 'Boolean';
    if (t.includes('bigint') || t.includes('bigserial')) return 'Long';
    if (/(int|serial|year)/.test(t)) return 'Int';
    if (/(decimal|numeric|float|double|real)/.test(t)) return 'Double';
    return 'String';
  }

  private pythonType(col: IdeColumnSchema): string {
    const t = (col.data_type || col.type || 'string').toLowerCase();
    if (t === 'tinyint(1)' || t === 'bool' || t === 'boolean') return 'bool';
    if (/(int|serial|year)/.test(t)) return 'int';
    if (/(decimal|numeric|float|double|real)/.test(t)) return 'float';
    if (/(json|jsonb|object)/.test(t)) return 'dict[str, Any]';
    return 'str';
  }

  private singularize(word: string): string {
    const lower = word.trim();
    if (lower.endsWith('ies') && lower.length > 3) return `${lower.slice(0, -3)}y`;
    if (/(ses|xes|zes|ches|shes)$/.test(lower) && lower.length > 3) return lower.slice(0, -2);
    if (lower.endsWith('s') && !lower.endsWith('ss') && lower.length > 2) return lower.slice(0, -1);
    return lower;
  }

  private toSnakeCase(input: string): string {
    return input
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .replace(/[^a-zA-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .toLowerCase();
  }

  private toCamelCase(input: string): string {
    const parts = this.toSnakeCase(input).split('_').filter(Boolean);
    if (parts.length === 0) return 'field';
    return parts[0] + parts.slice(1).map((p) => p[0].toUpperCase() + p.slice(1)).join('');
  }

  private toPascalCase(input: string): string {
    const c = this.toCamelCase(input);
    return c[0].toUpperCase() + c.slice(1);
  }
}
