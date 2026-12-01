import { t as tr } from '../localization/i18n';
import * as path from 'path';
import * as vscode from 'vscode';
import { HostedayApiClient } from '../api/hostedayApiClient';
import {
  IdeColumnSchema,
  IdeEnvironment,
  IdeEnvironmentConfig,
  IdeTableSchema,
  MenuScope,
  ScopedAction,
} from '../types/hosteday';
import { fileChangePreview } from '../generators/fileChangePreview';
import { extensionErrorReporter } from '../errors/errorReporter';

type WizardLanguage = 'flutter' | 'kotlin' | 'python';

type ToolId =
  | 'initSdk'
  | 'scaffoldModule'
  | 'insertAuth'
  | 'insertRealtimePush'
  | 'insertRealtimeListener'
  | 'checkDrift';

interface ToolPickItem extends vscode.QuickPickItem, ScopedAction {
  readonly toolId: ToolId;
  readonly disabledReason?: string;
}

/**
 * Central scope & idempotency filter ensuring commands never leak across
 * sidebar_toolbar, explorer_files, editor_entrypoint, and editor_code_file,
 * and never re-offer actions already applied in the current file.
 */
export function filterActionsByScope<T extends ScopedAction>(
  actions: readonly T[],
  currentScope: MenuScope
): T[] {
  return actions.filter((action) => {
    if (!action.allowedScopes.includes(currentScope)) {
      return false;
    }
    if (action.excludedScopes && action.excludedScopes.includes(currentScope)) {
      return false;
    }
    if (action.alreadyApplied) {
      return false;
    }
    return true;
  });
}

interface ParsedField {
  readonly name: string;
  readonly type: string;
}

/**
 * Contextual Code & Scaffold Wizard (`Ctrl+Alt+H` / `Cmd+Alt+H` or Editor Context Menu).
 * Enforces strict file-extension matching and prerequisite guards before enabling tools.
 */
export class ContextualCodeWizard {
  constructor(private readonly apiClient: HostedayApiClient) {}

  public async run(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showWarningMessage(
        tr("Open a saved .dart, .kt, or .py file first to launch the Hosteday Code & Scaffold Wizard.")
      );
      return;
    }

    const document = editor.document;
    if (document.isUntitled) {
      vscode.window.showWarningMessage(
        tr("Please save the current file to disk (.dart, .kt, or .py) before running the Hosteday Wizard.")
      );
      return;
    }

    const activeLang = this.detectLanguageFromFile(document.fileName);
    if (!activeLang) {
      const ext = path.extname(document.fileName) || '(no extension)';
      vscode.window.showWarningMessage(
        tr("Unsupported file extension \"{0}\". Hosteday Code Wizard supports .dart (Flutter), .kt (Kotlin), and .py (Python) files.", ext)
      );
      return;
    }

    // Step 1: Infer language directly from file extension (zero extra language prompt)
    const workspaceFolder =
      vscode.workspace.getWorkspaceFolder(document.uri) ??
      vscode.workspace.workspaceFolders?.[0];

    const linkedId = vscode.workspace
      .getConfiguration('hosteday', workspaceFolder?.uri)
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
          title: tr("Loading linked Hosteday environment context..."),
        },
        async () => {
          const [envs, cfg, schema] = await Promise.all([
            this.apiClient.listEnvironments().catch((error: unknown) => {
              extensionErrorReporter.log(error, 'load linked environments for Code Wizard');
              environmentLoadFailures.push({
                error,
                operation: 'load linked environments for Code Wizard',
              });
              return [] as IdeEnvironment[];
            }),
            this.apiClient.getEnvironmentConfig(linkedId, true).catch((error: unknown) => {
              extensionErrorReporter.log(error, 'load linked configuration for Code Wizard');
              environmentLoadFailures.push({
                error,
                operation: 'load linked configuration for Code Wizard',
              });
              return null;
            }),
            this.apiClient.getEnvironmentSchema(linkedId).catch((error: unknown) => {
              extensionErrorReporter.log(error, 'load schema for Code Wizard');
              environmentLoadFailures.push({
                error,
                operation: 'load schema for Code Wizard',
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

    // Step 2: Detect strict editor scope (editor_entrypoint vs editor_code_file) and filter actions
    const fileText = document.getText();
    const currentScope: MenuScope = this.detectEditorScope(document.fileName, fileText);
    const matchedDriftTable = this.findMatchingTableInFile(fileText, tables);
    const allTools = this.buildScopedToolCatalog(
      activeLang,
      fileText,
      linkedEnv,
      envConfig,
      tables,
      matchedDriftTable
    );
    const tools = filterActionsByScope(allTools, currentScope);

    if (tools.length === 0) {
      vscode.window.showInformationMessage(
        tr("No pending Hosteday code actions for this file.")
      );
      return;
    }

    const scopeLabel =
      currentScope === 'editor_entrypoint' ? 'Entrypoint' : tr("Code File");
    const pickedTool = await vscode.window.showQuickPick(tools, {
      title: tr("Hosteday {0} ({1}) — {2}", this.languageTitle(activeLang), scopeLabel, path.basename(document.fileName)),
      placeHolder: tr("Choose a Hosteday code action for this file"),
    });

    if (!pickedTool) {
      return;
    }

    if (pickedTool.disabledReason) {
      vscode.window.showWarningMessage(pickedTool.disabledReason);
      return;
    }

    // Step 3: Execute selected tool
    switch (pickedTool.toolId) {
      case 'initSdk': {
        const snippet = this.buildInitSnippet(activeLang, envConfig);
        await this.insertCodeAtCursor(editor, snippet);
        break;
      }

      case 'scaffoldModule': {
        const selectedTable = await this.pickTable(tables, tr("Select a table to scaffold"));
        if (!selectedTable) {
          return;
        }
        const snippet = this.buildFullTableModule(activeLang, selectedTable);
        await this.insertCodeAtCursor(editor, snippet);
        vscode.window.showInformationMessage(
          tr("Inserted full {0} module for \"{1}\".", this.languageTitle(activeLang), selectedTable.name)
        );
        break;
      }

      case 'insertAuth': {
        const snippet = this.buildAuthFlowSnippet(activeLang);
        await this.insertCodeAtCursor(editor, snippet);
        break;
      }

      case 'insertRealtimePush': {
        const snippet = this.buildRealtimePushSnippet(activeLang, envConfig);
        await this.insertCodeAtCursor(editor, snippet);
        break;
      }

      case 'insertRealtimeListener': {
        const snippet = this.buildRealtimeListenerSnippet(activeLang, envConfig);
        await this.insertCodeAtCursor(editor, snippet);
        break;
      }

      case 'checkDrift': {
        await this.runSchemaDriftCheck(editor, activeLang, tables, matchedDriftTable);
        break;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Prerequisite & QuickPick Builders
  // ---------------------------------------------------------------------------

  private detectLanguageFromFile(fileName: string): WizardLanguage | null {
    const ext = path.extname(fileName).toLowerCase();
    if (ext === '.dart') {
      return 'flutter';
    }
    if (ext === '.kt') {
      return 'kotlin';
    }
    if (ext === '.py') {
      return 'python';
    }
    return null;
  }

  private detectEditorScope(fileName: string, fileText: string): MenuScope {
    const baseName = path.basename(fileName).toLowerCase();
    const isEntrypointName =
      /^(main|app|application|mainactivity|hosteday_initializer|hosteday_service)\.(dart|kt|py)$/i.test(
        baseName
      );
    const hasEntrypointSignature =
      /(void\s+main\s*\(|fun\s+main\s*\(|class\s+\w+\s*:\s*Application|FastAPI\s*\()/m.test(
        fileText
      );
    return isEntrypointName || hasEntrypointSignature
      ? 'editor_entrypoint'
      : 'editor_code_file';
  }

  private buildScopedToolCatalog(
    lang: WizardLanguage,
    fileText: string,
    linkedEnv: IdeEnvironment | null,
    envConfig: IdeEnvironmentConfig | null,
    tables: readonly IdeTableSchema[],
    matchedDriftTable: IdeTableSchema | null
  ): ToolPickItem[] {
    const items: ToolPickItem[] = [];

    const hasInitAlready =
      /Hosteday\.(?:initializeApp|initialize_app|initializeFromAsset)|HostedayAndroid\.initialize/.test(
        fileText
      );
    const hasAuthAlready = /Hosteday\.auth\./.test(fileText);
    const hasRealtimeAlready = /Hosteday\.realtime\./.test(fileText);
    const hasRealtimeOrPushAlready = /Hosteday\.(?:realtime|notifications)\./.test(fileText);

    const realtimeEnabled = Boolean(
      envConfig?.features?.realtime_websockets ??
        linkedEnv?.features?.realtime_websockets ??
        false
    );
    const pushEnabled = Boolean(
      envConfig?.features?.push_notifications ??
        linkedEnv?.features?.push_notifications ??
        envConfig?.notifications_enabled ??
        false
    );

    // -------------------------------------------------------------------------
    // Scope: editor_entrypoint ONLY
    // -------------------------------------------------------------------------
    items.push(
      this.makeToolItem({
        toolId: 'initSdk',
        icon: '$(rocket)',
        title: tr("Initialize Hosteday SDK in Current File"),
        detail: tr("Insert {0} SDK import and initialization boilerplate", this.languageTitle(lang)),
        allowedScopes: ['editor_entrypoint'],
        excludedScopes: ['sidebar_toolbar', 'explorer_files', 'editor_code_file'],
        alreadyApplied: hasInitAlready,
      })
    );

    if (realtimeEnabled || pushEnabled) {
      items.push(
        this.makeToolItem({
          toolId: 'insertRealtimePush',
          icon: '$(radio-tower)',
          title: tr("Insert Realtime & Push Notifications Setup"),
          detail: tr("Insert Hosteday.realtime channel listeners and device token sync"),
          allowedScopes: ['editor_entrypoint'],
          excludedScopes: ['sidebar_toolbar', 'explorer_files', 'editor_code_file'],
          alreadyApplied: hasRealtimeOrPushAlready,
        })
      );
    }

    // -------------------------------------------------------------------------
    // Scope: editor_code_file ONLY
    // -------------------------------------------------------------------------
    if (linkedEnv && tables.length > 0) {
      items.push(
        this.makeToolItem({
          toolId: 'scaffoldModule',
          icon: '$(symbol-class)',
          title: tr("Scaffold Table Module (Model + Repository)"),
          detail: tr("Generate typed Model & Repository CRUD code for a live table"),
          allowedScopes: ['editor_code_file'],
          excludedScopes: ['sidebar_toolbar', 'explorer_files', 'editor_entrypoint'],
          alreadyApplied: false,
        })
      );
    }

    items.push(
      this.makeToolItem({
        toolId: 'insertAuth',
        icon: '$(key)',
        title: tr("Insert Auth Flow (Login, Register, Session)"),
        detail: tr("Insert Hosteday.auth login, registration, profile reload, and sign-out flow"),
        allowedScopes: ['editor_code_file'],
        excludedScopes: ['sidebar_toolbar', 'explorer_files', 'editor_entrypoint'],
        alreadyApplied: hasAuthAlready,
      })
    );

    if (realtimeEnabled) {
      items.push(
        this.makeToolItem({
          toolId: 'insertRealtimeListener',
          icon: '$(broadcast)',
          title: tr("Insert Realtime Channel Listener"),
          detail: tr("Subscribe to a live Hosteday Public / Private / Presence channel"),
          allowedScopes: ['editor_code_file'],
          excludedScopes: ['sidebar_toolbar', 'explorer_files', 'editor_entrypoint'],
          alreadyApplied: hasRealtimeAlready,
        })
      );
    }

    if (matchedDriftTable) {
      items.push(
        this.makeToolItem({
          toolId: 'checkDrift',
          icon: '$(diff)',
          title: tr("Check Schema Drift for '{0}'", matchedDriftTable.name),
          detail: tr("Compare class fields in this file against live Hosteday table columns"),
          allowedScopes: ['editor_code_file'],
          excludedScopes: ['sidebar_toolbar', 'explorer_files', 'editor_entrypoint'],
          alreadyApplied: false,
        })
      );
    }

    return items;
  }

  private findMatchingTableInFile(
    fileText: string,
    tables: readonly IdeTableSchema[]
  ): IdeTableSchema | null {
    if (tables.length === 0) {
      return null;
    }
    const classRegex = /\b(?:data\s+)?class\s+([A-Za-z_][A-Za-z0-9_]*)/g;
    const classNames: string[] = [];
    let match: RegExpExecArray | null;
    while ((match = classRegex.exec(fileText)) !== null) {
      classNames.push(match[1]);
    }
    if (classNames.length === 0) {
      return null;
    }

    for (const cls of classNames) {
      const stripped = cls.replace(/(Model|Entity|Dto|Record)$/i, '');
      const clsLower = stripped.toLowerCase();
      for (const table of tables) {
        const singularPascal = this.toPascalCase(this.singularize(table.name)).toLowerCase();
        const tablePascal = this.toPascalCase(table.name).toLowerCase();
        if (clsLower === singularPascal || clsLower === tablePascal) {
          return table;
        }
      }
    }
    return null;
  }

  private makeToolItem(params: {
    toolId: ToolId;
    icon: string;
    title: string;
    detail: string;
    allowedScopes: readonly MenuScope[];
    excludedScopes?: readonly MenuScope[];
    alreadyApplied?: boolean;
    disabledReason?: string;
  }): ToolPickItem {
    const base: ScopedAction = {
      id: params.toolId,
      allowedScopes: params.allowedScopes,
      excludedScopes: params.excludedScopes,
      alreadyApplied: params.alreadyApplied,
    };
    if (params.disabledReason) {
      return {
        ...base,
        toolId: params.toolId,
        label: `$(lock) ${params.title}`,
        description: tr("[Disabled — {0}]", params.disabledReason),
        detail: params.detail,
        disabledReason: tr("{0} is disabled ({1}).", params.title, params.disabledReason),
      };
    }
    return {
      ...base,
      toolId: params.toolId,
      label: `${params.icon} ${params.title}`,
      detail: params.detail,
    };
  }

  private buildRealtimeListenerSnippet(
    lang: WizardLanguage,
    envConfig: IdeEnvironmentConfig | null
  ): string {
    const channel = envConfig?.realtime_channel || 'announcements';
    if (lang === 'flutter') {
      return [
        "await Hosteday.realtime.listenPublic(",
        `  channel: '${channel}',`,
        "  event: 'NotificationReceived',",
        '  onEvent: (event) => print(event.payload),',
        ');',
        '',
      ].join('\n');
    }
    if (lang === 'kotlin') {
      return [
        `Hosteday.realtime?.listenPublic(channel = "${channel}", event = "NotificationReceived") { event ->`,
        '    println(event.payload)',
        '}',
        '',
      ].join('\n');
    }
    return [
      'await Hosteday.realtime.listen_public(',
      `    channel="${channel}",`,
      '    event="NotificationReceived",',
      '    on_event=lambda ev: print("Realtime event:", ev.payload),',
      ')',
      '',
    ].join('\n');
  }

  // ---------------------------------------------------------------------------
  // Schema Drift Detector
  // ---------------------------------------------------------------------------

  private async runSchemaDriftCheck(
    editor: vscode.TextEditor,
    lang: WizardLanguage,
    tables: readonly IdeTableSchema[],
    preselectedTable?: IdeTableSchema | null
  ): Promise<void> {
    const fileText = editor.document.getText();
    const selectedTable =
      preselectedTable ??
      (await this.pickTable(
        tables,
        tr("Select the live Hosteday table to compare against this file")
      ));
    if (!selectedTable) {
      return;
    }

    const parsedFields = this.extractFileFields(fileText, lang);
    const fileFieldMap = new Map<string, ParsedField>();
    for (const f of parsedFields) {
      fileFieldMap.set(this.toSnakeCase(f.name), f);
    }

    const missingInFile: IdeColumnSchema[] = [];
    const typeMismatches: Array<{ column: IdeColumnSchema; expected: string; actual: string }> =
      [];
    const liveColumnNames = new Set<string>();

    for (const col of selectedTable.columns) {
      const snakeCol = this.toSnakeCase(col.name);
      liveColumnNames.add(snakeCol);
      const localField = fileFieldMap.get(snakeCol);
      if (!localField) {
        missingInFile.push(col);
        continue;
      }

      const expectedType = this.expectedTypeForLanguage(col, lang);
      if (!this.typesCompatible(expectedType, localField.type, lang)) {
        typeMismatches.push({
          column: col,
          expected: expectedType,
          actual: localField.type,
        });
      }
    }

    const extraInFile = parsedFields.filter(
      (f) => !liveColumnNames.has(this.toSnakeCase(f.name))
    );

    if (
      missingInFile.length === 0 &&
      typeMismatches.length === 0 &&
      extraInFile.length === 0
    ) {
      vscode.window.showInformationMessage(
        tr("No schema drift detected: \"{0}\" matches live table \"{1}\" ({2} columns).", path.basename(editor.document.fileName), selectedTable.name, selectedTable.columns.length)
      );
      return;
    }

    const lines: string[] = [
      `# Hosteday Schema Drift Report — \`${selectedTable.name}\``,
      '',
      `**File:** \`${path.basename(editor.document.fileName)}\` (${parsedFields.length} parsed fields vs ${selectedTable.columns.length} live columns)`,
      '',
    ];

    if (missingInFile.length > 0) {
      lines.push(`## Missing Columns in File (${missingInFile.length})`);
      for (const col of missingInFile) {
        const sqlType = col.data_type || col.type || 'string';
        const expected = this.expectedTypeForLanguage(col, lang);
        lines.push(`- \`${col.name}\` (\`${sqlType}\` → expected \`${expected}\`)`);
      }
      lines.push('');
    }

    if (typeMismatches.length > 0) {
      lines.push(`## Type Mismatches (${typeMismatches.length})`);
      for (const m of typeMismatches) {
        const sqlType = m.column.data_type || m.column.type || 'string';
        lines.push(
          `- \`${m.column.name}\`: DB \`${sqlType}\` expects \`${m.expected}\`, found \`${m.actual}\``
        );
      }
      lines.push('');
    }

    if (extraInFile.length > 0) {
      lines.push(`## Extra / Removed Fields in File (${extraInFile.length})`);
      for (const f of extraInFile) {
        lines.push(`- \`${f.name}\`: \`${f.type}\` (not found in live table \`${selectedTable.name}\`)`);
      }
      lines.push('');
    }

    const reportDoc = await vscode.workspace.openTextDocument({
      language: 'markdown',
      content: lines.join('\n'),
    });
    await vscode.window.showTextDocument(reportDoc, {
      viewColumn: vscode.ViewColumn.Beside,
      preview: true,
    });

    vscode.window.showWarningMessage(
      tr("Schema drift detected for \"{0}\": {1} missing, {2} type mismatch(es), {3} extra field(s).", selectedTable.name, missingInFile.length, typeMismatches.length, extraInFile.length)
    );
  }

  private extractFileFields(text: string, lang: WizardLanguage): ParsedField[] {
    const fields: ParsedField[] = [];
    let regex: RegExp;

    if (lang === 'flutter') {
      // Matches Dart class fields: final String? title; or int id;
      regex = /^\s*(?:final|late\s+final|var)?\s*([A-Za-z_][A-Za-z0-9_<>,\s?]*)\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*;/gm;
    } else if (lang === 'kotlin') {
      // Matches Kotlin data class / class properties: val title: String? = null
      regex = /\b(?:val|var)\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*([A-Za-z_][A-Za-z0-9_<>,\s?]*)/g;
    } else {
      // Matches Python dataclass / typed attributes: title: str | None = None
      regex = /^\s{4}([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*([A-Za-z_][A-Za-z0-9_\[\],|\s]*?)(?:\s*=.*)?$/gm;
    }

    const skipKeywords = new Set(['return', 'import', 'package', 'class', 'const', 'static']);
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      const rawType = lang === 'flutter' ? match[1].trim() : match[2].trim();
      const rawName = lang === 'flutter' ? match[2].trim() : match[1].trim();
      if (!rawName || skipKeywords.has(rawName) || skipKeywords.has(rawType)) {
        continue;
      }
      fields.push({ name: rawName, type: rawType });
    }
    return fields;
  }

  private expectedTypeForLanguage(col: IdeColumnSchema, lang: WizardLanguage): string {
    const t = (col.data_type || col.type || 'string').toLowerCase();
    if (lang === 'flutter') {
      if (t === 'tinyint(1)' || t === 'bool' || t === 'boolean') return 'bool';
      if (/(int|serial|year)/.test(t)) return 'int';
      if (/(decimal|numeric|float|double|real)/.test(t)) return 'double';
      if (/(timestamp|datetime|date)/.test(t)) return 'DateTime';
      if (/(json|jsonb|object)/.test(t)) return 'Map<String, dynamic>';
      return 'String';
    }
    if (lang === 'kotlin') {
      if (t === 'tinyint(1)' || t === 'bool' || t === 'boolean') return 'Boolean';
      if (t.includes('bigint') || t.includes('bigserial')) return 'Long';
      if (/(int|serial|year)/.test(t)) return 'Int';
      if (/(decimal|numeric|float|double|real)/.test(t)) return 'Double';
      if (/(json|jsonb|object)/.test(t)) return 'JsonObject';
      return 'String';
    }
    // Python
    if (t === 'tinyint(1)' || t === 'bool' || t === 'boolean') return 'bool';
    if (/(int|serial|year)/.test(t)) return 'int';
    if (/(decimal|numeric|float|double|real)/.test(t)) return 'float';
    if (/(json|jsonb|object)/.test(t)) return 'dict[str, Any]';
    return 'str';
  }

  private typesCompatible(expected: string, actual: string, lang: WizardLanguage): boolean {
    const normActual = actual.replace(/\?$/, '').replace(/\s*\|\s*None/i, '').trim();
    if (normActual === expected) {
      return true;
    }
    if (lang === 'kotlin' && (expected === 'Long' || expected === 'Int') && (normActual === 'Long' || normActual === 'Int')) {
      return true;
    }
    if (lang === 'flutter' && expected === 'DateTime' && normActual === 'String') {
      return true;
    }
    if (lang === 'python' && expected === 'dict[str, Any]' && normActual.startsWith('dict')) {
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Code Generators for Wizard Actions
  // ---------------------------------------------------------------------------

  private buildInitSnippet(
    lang: WizardLanguage,
    envConfig: IdeEnvironmentConfig | null
  ): string {
    const domain = envConfig?.project_domain || 'your-project.hosteday.com';
    if (lang === 'flutter') {
      return [
        "import 'package:hosteday_flutter/hosteday_flutter.dart';",
        '',
        'Future<void> initializeHosteday() async {',
        '  await Hosteday.initializeApp(',
        "    assetPath: 'assets/hosteday_config.json',",
        '    connectRealtime: true,',
        '  );',
        '}',
        '',
      ].join('\n');
    }
    if (lang === 'kotlin') {
      return [
        'import android.content.Context',
        'import com.hosteday.sdk.android.initializeFromAsset',
        'import com.hosteday.sdk.core.Hosteday',
        '',
        'suspend fun initializeHosteday(context: Context) {',
        '    Hosteday.initializeFromAsset(context, "hosteday_config.json")',
        '}',
        '',
      ].join('\n');
    }
    return [
      'from pathlib import Path',
      'from hosteday import Hosteday, JsonFileHostedayAuthStorage',
      '',
      '',
      'async def initialize_hosteday() -> None:',
      `    # Linked domain: ${domain}`,
      '    await Hosteday.initialize_app(',
      '        config_path=Path("hosteday_config.json"),',
      '        auth_storage=JsonFileHostedayAuthStorage(Path(".hosteday_session.json")),',
      '        connect_realtime=True,',
      '    )',
      '',
    ].join('\n');
  }

  private buildAuthFlowSnippet(lang: WizardLanguage): string {
    if (lang === 'flutter') {
      return [
        "import 'package:hosteday_flutter/hosteday_flutter.dart';",
        '',
        'class HostedayAuthService {',
        '  Future<HostedayUser> login(String email, String password) async {',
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
        '  Future<HostedayUser?> currentSession() => Hosteday.auth.reload();',
        '',
        '  Future<void> logout() => Hosteday.auth.signOut();',
        '}',
        '',
      ].join('\n');
    }
    if (lang === 'kotlin') {
      return [
        'import com.hosteday.sdk.core.Hosteday',
        '',
        'class HostedayAuthService {',
        '    suspend fun login(email: String, password: String) =',
        '        Hosteday.auth.signInWithEmailAndPassword(email = email, password = password)',
        '',
        '    suspend fun register(name: String, email: String, password: String) =',
        '        Hosteday.auth.createUserWithEmailAndPassword(name = name, email = email, password = password)',
        '',
        '    suspend fun reloadSession() = Hosteday.auth.reload()',
        '',
        '    suspend fun logout() = Hosteday.auth.signOut()',
        '}',
        '',
      ].join('\n');
    }
    return [
      'from hosteday import Hosteday, HostedayAuthException, HostedayUser',
      '',
      '',
      'class HostedayAuthService:',
      '    async def login(self, email: str, password: str) -> HostedayUser:',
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
      '    async def reload_session(self) -> HostedayUser | None:',
      '        try:',
      '            return await Hosteday.auth.reload()',
      '        except HostedayAuthException:',
      '            return None',
      '',
      '    async def logout(self) -> None:',
      '        await Hosteday.auth.sign_out()',
      '',
    ].join('\n');
  }

  private buildRealtimePushSnippet(
    lang: WizardLanguage,
    envConfig: IdeEnvironmentConfig | null
  ): string {
    const channel = envConfig?.realtime_channel || 'announcements';
    if (lang === 'flutter') {
      return [
        "import 'package:hosteday_flutter/hosteday_flutter.dart';",
        '',
        'Future<void> setupRealtimeAndPush(String fcmToken) async {',
        '  if (Hosteday.features.isRealtimeEnabled) {',
        '    await Hosteday.realtime.listenPublic(',
        `      channel: '${channel}',`,
        "      event: 'NotificationReceived',",
        '      onEvent: (event) => print(event.payload),',
        '    );',
        '  }',
        '  if (Hosteday.features.isNotificationsEnabled) {',
        '    await Hosteday.notifications.syncDeviceToken(token: fcmToken);',
        '  }',
        '}',
        '',
      ].join('\n');
    }
    if (lang === 'kotlin') {
      return [
        'import com.hosteday.sdk.core.Hosteday',
        '',
        'suspend fun setupRealtimeAndPush(fcmToken: String) {',
        '    if (Hosteday.features.realtimeWebsockets) {',
        `        Hosteday.realtime?.listenPublic(channel = "${channel}", event = "NotificationReceived") { event ->`,
        '            println(event.payload)',
        '        }',
        '    }',
        '    if (Hosteday.features.pushNotifications) {',
        '        Hosteday.notifications?.syncDeviceToken(token = fcmToken)',
        '    }',
        '}',
        '',
      ].join('\n');
    }
    return [
      'from hosteday import Hosteday',
      '',
      '',
      'async def setup_realtime_and_push(fcm_token: str) -> None:',
      '    if Hosteday.features.is_realtime_enabled:',
      '        await Hosteday.realtime.listen_public(',
      `            channel="${channel}",`,
      '            event="NotificationReceived",',
      '            on_event=lambda ev: print("Realtime event:", ev.payload),',
      '        )',
      '    if Hosteday.features.is_notifications_enabled:',
      '        await Hosteday.notifications.sync_device_token(token=fcm_token, device_type="web")',
      '',
    ].join('\n');
  }

  private buildFullTableModule(lang: WizardLanguage, table: IdeTableSchema): string {
    const resource = (table.resource_path || table.name)
      .trim()
      .replace(/^\/+/, '')
      .replace(/^api\/+/i, '');
    const className = this.toPascalCase(this.singularize(table.name));
    const cols = table.columns.length
      ? table.columns
      : [{ name: 'id', type: 'bigint', primary: true, nullable: false }];

    if (lang === 'flutter') {
      const fields = cols
        .map((c) => {
          const dt = this.expectedTypeForLanguage(c, 'flutter');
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
        "import 'package:hosteday_flutter/hosteday_flutter.dart';",
        '',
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
        '}',
        '',
        `class ${className}Repository {`,
        `  static const String resource = '${resource}';`,
        '',
        `  Future<List<${className}>> index({int? page, String? search}) async {`,
        '    final res = await Hosteday.client.index(resource, page: page, search: search, withAuth: true);',
        `    return res.items.map(${className}.fromJson).toList();`,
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
        `class ${className}Controller {`,
        `  final ${className}Repository _repo = ${className}Repository();`,
        `  List<${className}> items = <${className}>[];`,
        '',
        '  Future<void> load({int page = 1, String? search}) async {',
        '    items = await _repo.index(page: page, search: search);',
        '  }',
        '}',
        '',
      ].join('\n');
    }

    if (lang === 'kotlin') {
      const props = cols
        .map((c) => {
          const kt = this.expectedTypeForLanguage(c, 'kotlin');
          const opt = c.nullable && !(c.primary || c.is_primary) ? '? = null' : '';
          return `    val ${this.toCamelCase(c.name)}: ${kt}${opt}`;
        })
        .join(',\n');
      return [
        'import com.hosteday.sdk.core.Hosteday',
        'import kotlinx.serialization.Serializable',
        'import kotlinx.serialization.json.Json',
        'import kotlinx.serialization.json.decodeFromJsonElement',
        '',
        '@Serializable',
        `data class ${className}(`,
        props,
        ')',
        '',
        `class ${className}Repository(private val json: Json = Json { ignoreUnknownKeys = true }) {`,
        `    companion object { const val RESOURCE = "${resource}" }`,
        '',
        `    suspend fun index(page: Int = 1, search: String? = null): List<${className}> =`,
        `        Hosteday.client.index(RESOURCE, page = page, search = search, withAuth = true)`,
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
        `class ${className}Service(private val repo: ${className}Repository = ${className}Repository()) {`,
        `    suspend fun listAll(search: String? = null): List<${className}> = repo.index(search = search)`,
        '}',
        '',
      ].join('\n');
    }

    // Python
    const sorted = [
      ...cols.filter((c) => !c.nullable || c.primary || c.is_primary),
      ...cols.filter((c) => c.nullable && !(c.primary || c.is_primary)),
    ];
    const pyFields = sorted
      .map((c) => {
        const pt = this.expectedTypeForLanguage(c, 'python');
        const opt = c.nullable && !(c.primary || c.is_primary);
        return opt
          ? `    ${this.toSnakeCase(c.name)}: ${pt} | None = None`
          : `    ${this.toSnakeCase(c.name)}: ${pt}`;
      })
      .join('\n');

    return [
      'from __future__ import annotations',
      'from dataclasses import dataclass',
      'from typing import Any',
      'from hosteday import Hosteday',
      '',
      '',
      '@dataclass(slots=True)',
      `class ${className}:`,
      pyFields,
      '',
      '    @classmethod',
      `    def from_dict(cls, data: dict[str, Any]) -> ${className}:`,
      '        return cls(',
      ...sorted.map((c) => `            ${this.toSnakeCase(c.name)}=data.get("${c.name}"),`),
      '        )',
      '',
      '',
      `class ${className}Repository:`,
      `    resource: str = "${resource}"`,
      '',
      `    async def index(self, *, page: int = 1, search: str | None = None) -> list[${className}]:`,
      '        res = await Hosteday.client.index(self.resource, page=page, search=search, with_auth=True)',
      `        return [${className}.from_dict(item) for item in res.items]`,
      '',
      `    async def show(self, record_id: int | str) -> ${className}:`,
      `        return ${className}.from_dict(await Hosteday.client.show(self.resource, id=record_id, with_auth=True))`,
      '',
      `    async def create(self, body: dict[str, Any]) -> ${className}:`,
      `        return ${className}.from_dict(await Hosteday.client.create(self.resource, body=body, with_auth=True))`,
      '',
      `    async def update(self, record_id: int | str, body: dict[str, Any]) -> ${className}:`,
      `        return ${className}.from_dict(await Hosteday.client.update(self.resource, id=record_id, body=body, with_auth=True))`,
      '',
      '    async def delete(self, record_id: int | str) -> dict[str, Any]:',
      '        return await Hosteday.client.delete(self.resource, id=record_id, with_auth=True)',
      '',
      '',
      `class ${className}Service:`,
      '    def __init__(self) -> None:',
      `        self.repo = ${className}Repository()`,
      '',
      `    async def list_items(self, search: str | None = None) -> list[${className}]:`,
      '        return await self.repo.index(search=search)',
      '',
    ].join('\n');
  }

  private async pickTable(
    tables: readonly IdeTableSchema[],
    placeHolder: string
  ): Promise<IdeTableSchema | undefined> {
    const picked = await vscode.window.showQuickPick(
      tables.map((t) => ({
        label: t.name,
        description: tr("{0} columns", t.columns.length),
        table: t,
      })),
      { placeHolder }
    );
    return picked?.table;
  }

  private async insertCodeAtCursor(
    editor: vscode.TextEditor,
    code: string
  ): Promise<void> {
    await fileChangePreview.previewTextDocumentEdit(
      editor.document,
      new vscode.Range(editor.selection.active, editor.selection.active),
      code,
      `Insert code in ${path.basename(editor.document.fileName)}`
    );
  }

  private languageTitle(lang: WizardLanguage): string {
    if (lang === 'flutter') return 'Flutter (Dart)';
    if (lang === 'kotlin') return 'Kotlin (Android)';
    return 'Python';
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
