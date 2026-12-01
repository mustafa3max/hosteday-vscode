import * as path from 'path';
import { randomBytes } from 'crypto';
import * as vscode from 'vscode';
import { extensionErrorReporter } from '../errors/errorReporter';
import { localizeModelGenerator } from './modelGeneratorI18n';
import {
  createDatabaseResponseJson,
  createDatabaseResponseJsonSchemaForTables,
  createDatabaseJsonSchemaForTables,
  createEditableTableFields,
  parseEditableTableFields,
  toModelName,
  EditableTableFields,
  DatabaseExtractionMode,
} from './databaseSchemaAdapter';
import {
  fileChangePreview,
  PlannedFileChange,
} from './fileChangePreview';
import { MAX_QUICKTYPE_INPUT_BYTES } from './quicktypeLimits';
import { ModelGeneratorLaunchOptions } from './modelGeneratorTypes';
import { QuicktypeWorkerClient } from './quicktypeWorkerClient';
import type { QuicktypeGenerationOptions } from './quicktypeEngine';
import { IdeEnvironment, IdeTableSchema } from '../types/hosteday';

const tr = (message: string, ...values: unknown[]): string =>
  localizeModelGenerator(vscode.env.language, message, ...values);

interface ModelGeneratorMessage {
  readonly type: string;
  readonly source?: ModelGeneratorLaunchOptions['source'];
  readonly extractionMode?: DatabaseExtractionMode;
  readonly json?: string;
  readonly modelName?: string;
  readonly language?: string;
  readonly outputDirectory?: string;
  readonly selectedTables?: readonly string[];
  readonly activeTable?: string;
  readonly fieldsByTable?: Readonly<Record<string, string>>;
  readonly modeJsonByTable?: Readonly<Record<string, string>>;
  readonly options?: QuicktypeGenerationOptions;
}

interface PendingGeneration {
  readonly workspaceRoot: string;
  readonly changes: readonly PlannedFileChange[];
}

interface GeneratorTableView {
  readonly name: string;
  readonly fieldsJson: string;
  readonly indexJson: string;
  readonly showJson: string;
  readonly relations: readonly string[];
}

interface GeneratorInitialState {
  readonly environmentName: string;
  readonly source: ModelGeneratorLaunchOptions['source'];
  readonly initialJson: string;
  readonly tables: readonly GeneratorTableView[];
}

export class ApiModelGeneratorPanel implements vscode.Disposable {
  public static readonly viewType = 'hosteday.apiModelGenerator';
  private static currentPanel: ApiModelGeneratorPanel | undefined;

  public static disposeActive(): void {
    this.currentPanel?.dispose();
  }

  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly worker = new QuicktypeWorkerClient();
  private pendingGeneration: PendingGeneration | null = null;
  private generating = false;
  private disposed = false;
  private initialState: GeneratorInitialState;

  private constructor(
    panel: vscode.WebviewPanel,
    private readonly workspaceFolder: vscode.WorkspaceFolder,
    private readonly environment: IdeEnvironment,
    private readonly tables: readonly IdeTableSchema[],
    launch: ModelGeneratorLaunchOptions
  ) {
    this.panel = panel;
    this.initialState = this.makeInitialState(launch);
    this.panel.webview.html = this.getHtml(this.initialState);
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.panel.webview.onDidReceiveMessage(
      (message: ModelGeneratorMessage) => {
        void this.handleMessage(message).catch(async (error: unknown) => {
          if (!this.disposed) {
            await extensionErrorReporter.report(error, 'generate API models');
            this.send({
              type: 'error',
              message: extensionErrorReporter.getUserMessage(error, 'generate API models'),
            });
          }
        });
      },
      null,
      this.disposables
    );
  }

  public static open(
    workspaceFolder: vscode.WorkspaceFolder,
    environment: IdeEnvironment,
    tables: readonly IdeTableSchema[],
    launch: ModelGeneratorLaunchOptions
  ): void {
    if (this.currentPanel) {
      if (
        this.currentPanel.workspaceFolder.uri.fsPath === workspaceFolder.uri.fsPath &&
        this.currentPanel.environment.id === environment.id
      ) {
        this.currentPanel.panel.reveal(vscode.ViewColumn.Beside);
        this.currentPanel.setInitialState(launch);
        return;
      }
      this.currentPanel.dispose();
    }

    const panel = vscode.window.createWebviewPanel(
      this.viewType,
      tr('API Model Generator'),
      vscode.ViewColumn.Beside,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    this.currentPanel = new ApiModelGeneratorPanel(
      panel,
      workspaceFolder,
      environment,
      tables,
      launch
    );
  }

  private makeInitialState(launch: ModelGeneratorLaunchOptions): GeneratorInitialState {
    let initialJson = launch.initialJson ?? '';
    if (Buffer.byteLength(initialJson, 'utf8') > MAX_QUICKTYPE_INPUT_BYTES) {
      vscode.window.showWarningMessage(
        tr('This API response is larger than the 1 MiB model generator limit.')
      );
      initialJson = '';
    }
    return {
      environmentName: this.environment.name,
      source: launch.source ?? 'database',
      initialJson,
      tables: this.tables.map((table) => ({
        name: table.name,
        ...this.getTableEditorDocuments(table),
        relations: this.getRelationDescriptions(table),
      })),
    };
  }

  private getTableEditorDocuments(
    table: IdeTableSchema
  ): Pick<GeneratorTableView, 'fieldsJson' | 'indexJson' | 'showJson'> {
    const fieldsJson = createEditableTableFields(table);
    const fields =
      fieldsJson === '{}' ? {} : parseEditableTableFields(fieldsJson);
    return {
      fieldsJson,
      indexJson: createDatabaseResponseJson(fields, 'index'),
      showJson: createDatabaseResponseJson(fields, 'show'),
    };
  }

  private setInitialState(launch: ModelGeneratorLaunchOptions): void {
    this.initialState = this.makeInitialState(launch);
    this.pendingGeneration = null;
    this.send({ type: 'initialState', state: this.initialState });
  }

  private async handleMessage(message: ModelGeneratorMessage): Promise<void> {
    switch (message.type) {
      case 'ready': {
        const languages = await this.worker.getLanguages();
        if (!this.disposed) {
          this.send({
            type: 'initialize',
            state: this.initialState,
            languages,
          });
        }
        break;
      }
      case 'generate': {
        await this.generate(message);
        break;
      }
      case 'preview': {
        await this.preview();
        break;
      }
      case 'browseOutput': {
        await this.browseOutputDirectory();
        break;
      }
    }
  }

  private async generate(message: ModelGeneratorMessage): Promise<void> {
    if (this.generating) {
      return;
    }
    this.generating = true;
    this.pendingGeneration = null;
    this.send({ type: 'generating' });
    try {
      const source = message.source ?? 'database';
      const extractionMode = message.extractionMode ?? 'structure';
      if (!['structure', 'index', 'show'].includes(extractionMode)) {
        throw new Error(tr('Unknown database extraction mode.'));
      }
      const modelName = message.modelName?.trim() || 'ApiModel';
      const language = message.language ?? '';
      const outputDirectory = this.resolveOutputDirectory(
        message.outputDirectory ?? 'models'
      );
      const generationOptions = message.options ?? {};
      let generated;

      if (source === 'database') {
        const selectedNames = Array.from(new Set(message.selectedTables ?? []));
        if (selectedNames.length === 0) {
          throw new Error(tr('Select at least one database table before generating models.'));
        }
        const tableByName = new Map(
          this.tables.map((table) => [table.name.toLowerCase(), table])
        );
        const selectedTables = selectedNames.map((name) => {
          const table = tableByName.get(name.toLowerCase());
          if (!table) {
            throw new Error(tr('A selected table is not part of the current environment.'));
          }
          return table;
        });
        const fieldsByTable = this.parseFieldDocuments(
          message.fieldsByTable ?? {},
          selectedTables.map((table) => table.name)
        );
        const usedModelNames = new Set<string>();
        const selectedModels = selectedTables.map((table, index) => {
          const baseName =
            extractionMode === 'structure'
              ? index === 0
                ? modelName
                : toModelName(table.name)
              : index === 0
                ? modelName
                : toModelName(table.name);
          let selectedModelName = baseName;
          let suffix = 2;
          while (usedModelNames.has(selectedModelName)) {
            selectedModelName = `${baseName}${suffix++}`;
          }
          usedModelNames.add(selectedModelName);
          return {
            table,
            modelName: selectedModelName,
            fields:
              fieldsByTable.get(table.name.toLowerCase()) ??
              parseEditableTableFields(createEditableTableFields(table)),
          };
        });
        const schema =
          extractionMode === 'structure'
            ? createDatabaseJsonSchemaForTables(
                selectedModels,
                this.tables,
                fieldsByTable,
                generationOptions.includeRelationships ?? true,
                generationOptions.nullableTypes ?? true
              )
            : createDatabaseResponseJsonSchemaForTables(
                selectedModels,
                this.tables,
                fieldsByTable,
                extractionMode,
                new Map(
                  Object.entries(message.modeJsonByTable ?? {}).map(([name, value]) => [
                    name.toLowerCase(),
                    value,
                  ])
                ),
                generationOptions.includeRelationships ?? true,
                generationOptions.nullableTypes ?? true
              );
        const schemas = [{ name: modelName, schema: JSON.stringify(schema) }];
        generated = await this.withProgress(language, () =>
          this.worker.generateSchemas(schemas, language, generationOptions)
        );
      } else {
        const json = message.json ?? '';
        if (!json.trim()) {
          throw new Error(
            source === 'api'
              ? tr('No API response is available. Generate models from an API Playground response or paste JSON.')
              : tr('Enter JSON before generating models.')
          );
        }
        generated = await this.withProgress(language, () =>
          this.worker.generate(json, modelName, language, generationOptions)
        );
      }

      if (this.disposed) {
        return;
      }
      const changes = generated.map((file) => {
        if (
          path.basename(file.name) !== file.name ||
          file.name === '.' ||
          file.name === '..'
        ) {
          throw new Error(
            tr('Quicktype returned an unsafe output filename: {0}', file.name)
          );
        }
        return {
          path: path.join(outputDirectory, file.name),
          content: file.content,
        };
      });
      this.pendingGeneration = {
        workspaceRoot: this.workspaceFolder.uri.fsPath,
        changes,
      };
      this.send({
        type: 'generated',
        files: generated.map((file) => ({
          name: path.relative(
            this.workspaceFolder.uri.fsPath,
            path.join(outputDirectory, file.name)
          ),
          content: file.content,
        })),
      });
    } finally {
      this.generating = false;
    }
  }

  private parseFieldDocuments(
    documents: Readonly<Record<string, string>>,
    selectedTableNames: readonly string[]
  ): ReadonlyMap<string, EditableTableFields> {
    const tableByName = new Map(
      this.tables.map((table) => [table.name.toLowerCase(), table])
    );
    const parsed = new Map<string, EditableTableFields>();
    for (const tableName of selectedTableNames) {
      const value = documents[tableName];
      if (value === undefined) {
        continue;
      }
      const table = tableByName.get(tableName.toLowerCase());
      if (!table) {
        throw new Error(tr('A field definition does not belong to the current environment.'));
      }
      parsed.set(table.name.toLowerCase(), parseEditableTableFields(value));
    }
    return parsed;
  }

  private async withProgress<T>(
    language: string,
    task: () => Promise<T>
  ): Promise<T> {
    return vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: tr('Generating API models with Quicktype ({0})...', language),
        cancellable: false,
      },
      task
    );
  }

  private async preview(): Promise<void> {
    const pending = this.pendingGeneration;
    if (!pending) {
      throw new Error(tr('Generate models before previewing their files.'));
    }
    const result = await fileChangePreview.previewAndApply(
      pending.workspaceRoot,
      pending.changes
    );
    if (!result) {
      this.send({ type: 'previewCancelled' });
      return;
    }
    this.pendingGeneration = null;
    await fileChangePreview.showAppliedMessage(
      tr('Generated {0} API model file(s).', result.files.length)
    );
    this.send({ type: 'applied', files: result.files });
  }

  private async browseOutputDirectory(): Promise<void> {
    const selected = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: tr('Use Output Directory'),
      defaultUri: vscode.Uri.file(this.workspaceFolder.uri.fsPath),
    });
    const folder = selected?.[0];
    if (!folder) {
      return;
    }
    const relative = path.relative(this.workspaceFolder.uri.fsPath, folder.fsPath);
    if (
      relative === '..' ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      await vscode.window.showWarningMessage(
        tr('Choose an output directory inside the current workspace.')
      );
      return;
    }
    this.send({ type: 'outputDirectory', value: relative || '.' });
  }

  private getRelationDescriptions(table: IdeTableSchema): string[] {
    const descriptions = (table.relations ?? []).map(
      (relation) =>
        relation.name ??
        relation.related_table ??
        relation.referenced_table ??
        relation.target_table ??
        relation.table ??
        ''
    );
    for (const column of table.columns) {
      const reference =
        column.referenced_table ??
        column.foreign_table ??
        (typeof column.references === 'string'
          ? column.references.split(/[.(]/)[0]
          : column.references?.table);
      if (typeof reference === 'string' && reference.trim()) {
        descriptions.push(reference.trim());
      }
    }
    return Array.from(new Set(descriptions.filter(Boolean)));
  }

  private resolveOutputDirectory(value: string): string {
    const root = path.resolve(this.workspaceFolder.uri.fsPath);
    const requested = value.trim() || 'models';
    if (path.isAbsolute(requested)) {
      throw new Error(tr('Output Directory must be inside the current workspace.'));
    }
    const target = path.resolve(root, requested);
    const relative = path.relative(root, target);
    if (
      relative === '..' ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw new Error(tr('Output Directory must be inside the current workspace.'));
    }
    return target;
  }

  private send(message: unknown): void {
    if (!this.disposed) {
      void this.panel.webview.postMessage(message);
    }
  }

  private getHtml(initialState: GeneratorInitialState): string {
    const nonce = randomBytes(24).toString('hex');
    const serializedState = JSON.stringify(initialState).replace(/</g, '\\u003c');
    const locale = vscode.env.language.toLowerCase().startsWith('ar') ? 'ar' : 'en';
    const direction = locale === 'ar' ? 'rtl' : 'ltr';
    return `<!DOCTYPE html>
<html lang="${locale}" dir="${direction}">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<style nonce="${nonce}">
:root {
  --hd-accent: #10B981;
  --hd-accent-hover: #059669;
  --hd-accent-soft: rgba(16, 185, 129, 0.14);
  --hd-accent-ink: #062A20;
  --hd-radius: 8px;
}
body.vscode-dark,body.vscode-high-contrast {
  --hd-accent: #34D399;
  --hd-accent-hover: #10B981;
  --hd-accent-soft: rgba(52, 211, 153, 0.14);
  --hd-accent-ink: #10231D;
}
body.vscode-light,body.vscode-high-contrast-light {
  --hd-accent: #0DBD86;
  --hd-accent-hover: #059669;
  --hd-accent-soft: rgba(13, 189, 134, 0.13);
  --hd-accent-ink: #082B20;
}
*{box-sizing:border-box}
html,body{width:100%;min-width:0;overflow-x:hidden}
body{width:100%;max-width:none;margin:0;padding:12px 8px;color:var(--vscode-foreground);background:var(--vscode-editor-background);font-family:var(--vscode-font-family)}
header{padding:10px 18px 14px;margin-bottom:14px;border-bottom:2px solid var(--hd-accent);background:linear-gradient(90deg,var(--hd-accent-soft),transparent 65%)}
h1{font-size:22px;margin:0 0 6px;padding-inline-start:10px;border-inline-start:4px solid var(--hd-accent)}
h2{font-size:16px;margin:0 0 14px;padding-inline-start:9px;border-inline-start:3px solid var(--hd-accent)}
p{margin:8px 0}
.subtle,.hint{color:var(--vscode-descriptionForeground);font-size:12px}
.section{border:1px solid var(--vscode-panel-border);border-inline-start:3px solid var(--hd-accent);border-radius:var(--hd-radius);padding:18px;margin:8px 0;background:var(--vscode-sideBar-background,var(--vscode-editor-background));box-shadow:0 2px 8px rgba(0,0,0,.06)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:12px}
.field{min-width:0}
.field label{display:block;font-weight:600;margin:0 0 6px}
input,select,textarea{width:100%;padding:8px;color:var(--vscode-input-foreground);background:var(--vscode-input-background);border:1px solid var(--vscode-input-border,var(--vscode-panel-border));border-radius:6px;font:inherit;transition:border-color .15s ease}
input:focus,select:focus,textarea:focus{outline:none;border-color:var(--hd-accent)}
input:focus-visible,select:focus-visible,textarea:focus-visible,button:focus-visible{outline:2px solid var(--hd-accent);outline-offset:2px}
select[multiple]{min-height:110px}
textarea{min-height:250px;resize:vertical;font-family:var(--vscode-editor-font-family,monospace);direction:ltr;text-align:left;white-space:pre}
.toolbar,.actions{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0}
.toolbar button{font-size:12px}
button{padding:8px 14px;color:var(--hd-accent-ink);background:var(--hd-accent);border:0;border-radius:6px;cursor:pointer;transition:background-color .15s ease,transform .15s ease}
button:hover:not(:disabled){background:var(--hd-accent-hover)}
button:active:not(:disabled){transform:translateY(1px)}
button:disabled{opacity:.55;cursor:default}
button.secondary{color:var(--vscode-button-secondaryForeground);background:var(--vscode-button-secondaryBackground);border:1px solid var(--vscode-panel-border)}
button.secondary:hover:not(:disabled){background:var(--vscode-button-secondaryHoverBackground,var(--vscode-button-secondaryBackground))}
.checkbox{display:flex;align-items:center;gap:8px;margin:8px 0}
.checkbox input{width:auto;accent-color:var(--hd-accent)}
.hidden{display:none!important}
#status{min-height:22px;margin:10px 0;padding:8px 10px;color:var(--vscode-descriptionForeground);border-inline-start:3px solid transparent;border-radius:4px}
#status:not(:empty){border-inline-start-color:var(--hd-accent);background:var(--hd-accent-soft)}
#status.error:not(:empty){color:var(--vscode-errorForeground)!important;border-inline-start-color:var(--vscode-errorForeground);background:var(--vscode-inputValidation-errorBackground,var(--vscode-textBlockQuote-background))}
#relations{padding:8px 10px;border-inline-start:3px solid var(--hd-accent);border-radius:4px;background:var(--hd-accent-soft)}
.extraction-modes{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;margin:12px 0}
.mode-button{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;min-height:58px;padding:8px 10px;color:var(--vscode-foreground);background:var(--vscode-button-secondaryBackground);border:1px solid var(--vscode-panel-border);border-radius:6px}
.mode-button[aria-pressed="true"]{color:var(--hd-accent-ink);background:var(--hd-accent);border-color:var(--hd-accent)}
.mode-badge{padding:2px 6px;border-radius:10px;background:var(--hd-accent-soft);font-size:10px}
.mode-description{font-size:10px;font-weight:400}
#files{min-height:34px}
#codePreview{max-height:430px;overflow:auto;white-space:pre;direction:ltr;text-align:left;border:1px solid var(--vscode-panel-border);border-radius:6px;padding:12px;background:var(--vscode-textCodeBlock-background)}
::selection{background:var(--hd-accent-soft)}
@media(max-width:600px){body{padding:10px 8px}header{padding-inline:12px}.section{padding:12px}}
</style></head>
<body>
<header><h1>${tr('API Model Generator')}</h1><p class="subtle">${tr('Generate model classes locally with Quicktype and review all file changes before applying them.')}</p></header>
<section class="section">
 <h2>${tr('Data Source')}</h2>
 <div class="grid">
  <div class="field"><label>${tr('Environment')}</label><input id="environment" readonly></div>
  <div class="field"><label for="source">${tr('Source Type')}</label><select id="source"><option value="database">${tr('Database Table')}</option><option value="json">${tr('JSON Input')}</option><option value="api">${tr('API Response')}</option></select></div>
 </div>
</section>
<section id="databaseSection" class="section">
 <h2>${tr('Database Tables')}</h2>
 <p class="hint">${tr('Tables and schema are loaded only from the selected environment.')}</p>
 <div class="extraction-modes" role="group" aria-label="${tr('JSON Extraction Mode')}">
  <button id="modeStructure" class="mode-button" type="button" aria-pressed="true"><span>${tr('Structure')} <span class="mode-badge">${tr('Default')}</span></span><small class="mode-description">${tr('Fields and types only')}</small></button>
  <button id="modeIndex" class="mode-button" type="button" aria-pressed="false"><span>${tr('Index')}</span><small class="mode-description">${tr('List response with pagination')}</small></button>
  <button id="modeShow" class="mode-button" type="button" aria-pressed="false"><span>${tr('Show')}</span><small class="mode-description">${tr('Single-record response')}</small></button>
 </div>
 <p id="modeDescription" class="hint"></p>
 <div class="grid">
  <div class="field"><label for="selectedTables">${tr('Select one or more tables')}</label><select id="selectedTables" multiple size="5"></select><p class="hint">${tr('Use Ctrl or Command to select multiple tables.')}</p></div>
  <div class="field"><label for="activeTable">${tr('Edit fields JSON for table')}</label><select id="activeTable"></select><p id="relations" class="hint"></p></div>
 </div>
 <div class="field"><label id="fieldsLabel" for="fieldsJson">${tr('Table Fields JSON')}</label><textarea id="fieldsJson" spellcheck="false"></textarea><p id="fieldsHelp" class="hint">${tr('Edit the field definition JSON. Types and nullability are converted to JSON Schema for Quicktype.')}</p></div>
 <div class="toolbar"><button id="formatFields" class="secondary">${tr('Format JSON')}</button><button id="resetFields" class="secondary">${tr('Reset')}</button></div>
</section>
<section id="jsonSection" class="section hidden">
 <h2>${tr('JSON Source')}</h2>
 <p id="sourceHint" class="hint"></p>
 <div class="field"><label for="json">${tr('JSON Input')}</label><textarea id="json" spellcheck="false" maxlength="${MAX_QUICKTYPE_INPUT_BYTES}" placeholder='{"id": 1, "name": "Example"}'></textarea></div>
</section>
<section class="section">
 <h2>${tr('Model Settings')}</h2>
 <div class="grid">
  <div class="field"><label for="modelName">${tr('Model Name')}</label><input id="modelName" value="ApiModel" maxlength="80"></div>
  <div class="field"><label for="language">${tr('Target Language')}</label><select id="language" disabled></select></div>
  <div class="field"><label for="architecture">${tr('Model Type / Architecture')}</label><select id="architecture" disabled></select><p id="architectureHint" class="hint"></p></div>
  <div id="namespaceField" class="field hidden"><label id="namespaceLabel" for="namespace"></label><input id="namespace"></div>
 </div>
 <div class="grid">
  <label id="immutableOption" class="checkbox hidden"><input id="immutable" type="checkbox">${tr('Immutable model')}</label>
  <label id="separateFilesOption" class="checkbox hidden"><input id="separateFiles" type="checkbox">${tr('One file per model')}</label>
  <label id="nullableOption" class="checkbox"><input id="nullableTypes" type="checkbox" checked>${tr('Use nullable types')}</label>
  <label id="relationsOption" class="checkbox"><input id="includeRelations" type="checkbox" checked>${tr('Include available relationships')}</label>
 </div>
 <div id="namingField" class="field hidden"><label for="propertyNaming">${tr('Property Naming')}</label><select id="propertyNaming"></select></div>
 <div class="field"><label for="outputDirectory">${tr('Output Directory')}</label><div class="toolbar"><input id="outputDirectory" value="models" placeholder="models"><button id="browseOutput" class="secondary">${tr('Browse...')}</button></div><div class="hint">${tr('Path must be inside the current workspace.')}</div></div>
</section>
<section class="section">
 <h2>${tr('Generation Preview')}</h2>
 <p id="status" role="status" aria-live="polite"></p>
 <div class="field"><label for="files">${tr('Files to be generated')}</label><select id="files" disabled></select></div>
 <div class="field"><label>${tr('Code Preview')}</label><pre id="codePreview"></pre></div>
 <div class="actions"><button id="generate" disabled>${tr('Generate Models')}</button><button id="preview" class="secondary" disabled>${tr('Review Diff and Apply')}</button></div>
</section>
<script nonce="${nonce}">
const vscode=acquireVsCodeApi();let initialState=${serializedState};
const $=id=>document.getElementById(id);
const source=$('source'),databaseSection=$('databaseSection'),jsonSection=$('jsonSection'),selectedTables=$('selectedTables'),activeTable=$('activeTable'),fieldsJson=$('fieldsJson'),json=$('json'),modelName=$('modelName'),language=$('language'),architecture=$('architecture'),namespace=$('namespace'),outputDirectory=$('outputDirectory'),files=$('files'),codePreview=$('codePreview'),generate=$('generate'),preview=$('preview'),status=$('status');
let tableState=new Map(),tableOriginal=new Map(),modeDocuments=new Map(),modeDirty=new Set(),extractionMode='structure',languages=[],generatedFiles=[],modelNameEdited=false,loadingTable=false;
modelName.addEventListener('input',()=>{modelNameEdited=true});
function post(type,extra={}){vscode.postMessage({type,...extra})}
function setBusy(value){generate.disabled=value||!language.value;preview.disabled=value}
function setStatus(message,error=false){status.textContent=message;status.classList.toggle('error',error);status.style.color=error?'var(--vscode-errorForeground)':'var(--vscode-descriptionForeground)'}
function initialize(state,languageList){
 languages=languageList; $('environment').value=state.environmentName;source.value=state.source||'database';json.value=state.initialJson||'';
 tableState=new Map(state.tables.map(table=>[table.name,table.fieldsJson]));tableOriginal=new Map(state.tables.map(table=>[table.name,table.fieldsJson]));
 modeDocuments=new Map();modeDirty=new Set();
 for(const table of state.tables){modeDocuments.set('index:'+table.name,table.indexJson);modeDocuments.set('show:'+table.name,table.showJson)}
 selectedTables.replaceChildren(...state.tables.map(table=>{const option=document.createElement('option');option.value=table.name;option.textContent=table.name;return option}));
 if(state.source==='database'&&state.tables.length)selectedTables.options[0].selected=true;
 language.replaceChildren(...languages.map(item=>{const option=document.createElement('option');option.value=item.name;option.textContent=item.displayName;return option}));language.disabled=false;
 if(languages.length){language.value=languages[0].name;updateLanguageSettings()}
 updateSource();updateSelectedTables();setStatus(${JSON.stringify(tr('Quicktype is ready.'))});setBusy(false)
}
function selectedTableNames(){return Array.from(selectedTables.selectedOptions).map(option=>option.value)}
function documentKey(name,mode=extractionMode){return mode+':'+name}
function defaultResponseDocument(name,mode){
 const definitions=JSON.parse(tableState.get(name)||'{}');
 const record=Object.fromEntries(Object.entries(definitions).map(([field,item])=>{if(item.nullable)return[field,null];switch(String(item.type).toLowerCase()){case'integer':case'number':return[field,1];case'boolean':return[field,true];case'array':return[field,[]];case'object':return[field,{}];default:return[field,'']}}));
 const value=mode==='show'?{success:true,message:null,data:record}:{success:true,message:null,data:{current_page:1,current_page_url:'',data:[record],first_page_url:'',from:1,next_page_url:null,path:'',per_page:15,prev_page_url:null,to:1}};
 return JSON.stringify(value,null,2)
}
function refreshDefaultResponseDocuments(name){
 try{for(const mode of ['index','show']){const key=documentKey(name,mode);if(!modeDirty.has(key)){const value=defaultResponseDocument(name,mode);modeDocuments.set(key,value)}}}catch(error){if(error instanceof SyntaxError)return;throw error}
}
function saveCurrentDocument(){const name=activeTable.value;if(!name||loadingTable)return;if(extractionMode==='structure'){tableState.set(name,fieldsJson.value);refreshDefaultResponseDocuments(name)}else{const key=documentKey(name);modeDocuments.set(key,fieldsJson.value);modeDirty.add(key)}}
function updateSelectedTables(){
 const names=selectedTableNames(),previous=activeTable.value;
 activeTable.replaceChildren(...names.map(name=>{const option=document.createElement('option');option.value=name;option.textContent=name;return option}));
 activeTable.value=names.includes(previous)?previous:(names[0]||'');
 updateActiveTable();
 if(names.length===1&&!modelNameEdited){modelName.value=names[0].replace(/(^|[^A-Za-z0-9])([A-Za-z0-9])/g,(_,p,c)=>c.toUpperCase()).replace(/[^A-Za-z0-9_]/g,'')||'Model'}
}
function updateActiveTable(){
 const name=activeTable.value,key=documentKey(name);loadingTable=true;
 if(extractionMode!=='structure'&&!modeDirty.has(key))refreshDefaultResponseDocuments(name);
 fieldsJson.value=extractionMode==='structure'?(tableState.get(name)||'{}'):(modeDocuments.get(key)||'{}');
 $('fieldsLabel').textContent=extractionMode==='structure'?${JSON.stringify(tr('Table Fields JSON'))}:extractionMode==='index'?${JSON.stringify(tr('Index Response JSON'))}:${JSON.stringify(tr('Show Response JSON'))};
 $('fieldsHelp').textContent=extractionMode==='structure'?${JSON.stringify(tr('Edit the field definition JSON. Types and nullability are converted to JSON Schema for Quicktype.'))}:${JSON.stringify(tr('This is an illustrative payload for model generation only. It is not sent to an API.'))};
 $('modeDescription').textContent=extractionMode==='structure'?${JSON.stringify(tr('Generate models from the selected table schema only. No API payload is required.'))}:extractionMode==='index'?${JSON.stringify(tr('Generate a paginated list response with records in data.data.'))}:${JSON.stringify(tr('Generate a single-record response with the record in data.'))};
 $('modeStructure').setAttribute('aria-pressed',String(extractionMode==='structure'));$('modeIndex').setAttribute('aria-pressed',String(extractionMode==='index'));$('modeShow').setAttribute('aria-pressed',String(extractionMode==='show'));
 loadingTable=false;
 const item=initialState.tables.find(table=>table.name===name);$('relations').textContent=item&&item.relations.length?${JSON.stringify(tr('Relationships available'))}+': '+item.relations.join(', '):${JSON.stringify(tr('No relationship metadata is available for this table.'))}
}
function updateMode(nextMode){if(nextMode===extractionMode)return;saveCurrentDocument();extractionMode=nextMode;updateActiveTable()}
function updateSource(){
 const isDatabase=source.value==='database';databaseSection.classList.toggle('hidden',!isDatabase);jsonSection.classList.toggle('hidden',isDatabase);
 $('nullableOption').classList.toggle('hidden',!isDatabase);$('relationsOption').classList.toggle('hidden',!isDatabase);
 $('sourceHint').textContent=source.value==='api'?${JSON.stringify(tr('Paste an API response here or open this generator from API Playground to transfer the response automatically.'))}:${JSON.stringify(tr('Paste a JSON object or array to generate models.'))};
}
function optionFor(item,name){return item.options.find(option=>option.name===name)}
function addSelectOption(select,value,label){const option=document.createElement('option');option.value=value;option.textContent=label;select.append(option)}
function updateLanguageSettings(){
 const item=languages.find(candidate=>candidate.name===language.value);if(!item)return;
 architecture.replaceChildren();addSelectOption(architecture,'default',${JSON.stringify(tr('Quicktype default architecture'))});
 const framework=optionFor(item,'framework'),features=optionFor(item,'features'),plain=optionFor(item,'just-types')||(framework||{}).choices?.includes('just-types')||(features||{}).choices?.includes('just-types');
 if(framework?.choices.length)framework.choices.filter(value=>value!=='just-types').forEach(value=>addSelectOption(architecture,'framework:'+value,value));
 if(plain)addSelectOption(architecture,'plain',${JSON.stringify(tr('Plain model without serializers'))});
 architecture.value=framework?.defaultValue&&framework.defaultValue!=='just-types'?'framework:'+framework.defaultValue:'default';
 architecture.disabled=architecture.options.length<2;$('architectureHint').textContent=architecture.options.length>1?'':${JSON.stringify(tr('This language provides one Quicktype model architecture.'))};
 const immutable=optionFor(item,'final-props')||optionFor(item,'readonly')||optionFor(item,'mutable-properties');
 $('immutableOption').classList.toggle('hidden',!immutable);$('immutable').checked=Boolean(immutable)&&(immutable.name==='mutable-properties'?!Boolean(immutable.defaultValue):Boolean(immutable.defaultValue));
 const separate=optionFor(item,'multi-file-output');$('separateFilesOption').classList.toggle('hidden',!separate);$('separateFiles').checked=Boolean(separate?.defaultValue);
 const naming=optionFor(item,'acronym-style'),nice=optionFor(item,'nice-property-names'),keep=optionFor(item,'keep-property-name');
 const namingSelect=$('propertyNaming');namingSelect.replaceChildren();
 if(naming?.choices.length){addSelectOption(namingSelect,'default',${JSON.stringify(tr('Language default'))});naming.choices.forEach(value=>addSelectOption(namingSelect,value,value))}
 else if(nice||keep){addSelectOption(namingSelect,'default',${JSON.stringify(tr('Language default'))});if(nice)addSelectOption(namingSelect,'idiomatic',${JSON.stringify(tr('Idiomatic property names'))});if(nice||keep)addSelectOption(namingSelect,'original',${JSON.stringify(tr('Original property names'))})}
 $('namingField').classList.toggle('hidden',namingSelect.options.length<2);
 const packageOption=optionFor(item,'package'),namespaceOption=optionFor(item,'namespace'),qualifier=packageOption||namespaceOption;
 $('namespaceField').classList.toggle('hidden',!qualifier);$('namespaceLabel').textContent=packageOption?${JSON.stringify(tr('Package'))}:${JSON.stringify(tr('Namespace'))};namespace.value=qualifier?.defaultValue||''
}
source.addEventListener('change',updateSource);language.addEventListener('change',updateLanguageSettings);
selectedTables.addEventListener('change',()=>{saveCurrentDocument();updateSelectedTables()});activeTable.addEventListener('change',()=>{saveCurrentDocument();updateActiveTable()});
$('modeStructure').addEventListener('click',()=>updateMode('structure'));$('modeIndex').addEventListener('click',()=>updateMode('index'));$('modeShow').addEventListener('click',()=>updateMode('show'));
fieldsJson.addEventListener('input',saveCurrentDocument);
$('browseOutput').addEventListener('click',()=>post('browseOutput'));
$('formatFields').addEventListener('click',()=>{try{fieldsJson.value=JSON.stringify(JSON.parse(fieldsJson.value),null,2);saveCurrentDocument();setStatus(${JSON.stringify(tr('JSON formatted.'))})}catch(error){const prefix=extractionMode==='structure'?${JSON.stringify(tr('Invalid field definition JSON: '))}:${JSON.stringify(tr('Invalid JSON: '))};setStatus(prefix+(error.message||String(error)),true)}});
$('resetFields').addEventListener('click',()=>{const name=activeTable.value;if(name){if(extractionMode==='structure'){fieldsJson.value=tableOriginal.get(name)||'{}';tableState.set(name,fieldsJson.value);refreshDefaultResponseDocuments(name)}else{const key=documentKey(name);try{const value=defaultResponseDocument(name,extractionMode);modeDirty.delete(key);fieldsJson.value=value;modeDocuments.set(key,value)}catch(error){setStatus(${JSON.stringify(tr('Invalid field definition JSON: '))}+(error.message||String(error)),true);return}}setStatus(${JSON.stringify(tr('Original JSON restored.'))})}});
function generationOptions(){
 const item=languages.find(candidate=>candidate.name===language.value),result={architecture:architecture.value,immutable:$('immutable').checked,separateFiles:$('separateFiles').checked,nullableTypes:$('nullableTypes').checked,includeRelationships:$('includeRelations').checked,namespace:namespace.value};
 const naming=$('propertyNaming').value;if(naming&&naming!=='default')result.propertyNaming=naming;
 if(!optionFor(item,'final-props')&&!optionFor(item,'readonly')&&!optionFor(item,'mutable-properties'))result.immutable=false;
 if(!optionFor(item,'multi-file-output'))result.separateFiles=false;
 if(!item||!optionFor(item,'package')&&!optionFor(item,'namespace'))result.namespace='';
 return result
}
generate.addEventListener('click',()=>{
 generatedFiles=[];files.replaceChildren();files.disabled=true;codePreview.textContent='';preview.disabled=true;
 saveCurrentDocument();
 if(source.value==='database'){
  const names=selectedTableNames();if(!names.length){setStatus(${JSON.stringify(tr('Select at least one database table before generating models.'))},true);return}
  try{for(const name of names)JSON.parse(extractionMode==='structure'?(tableState.get(name)||'{}'):(modeDocuments.get(documentKey(name))||'{}'))}catch(error){const prefix=extractionMode==='structure'?${JSON.stringify(tr('Invalid field definition JSON: '))}:${JSON.stringify(tr('Invalid JSON: '))};setStatus(prefix+(error.message||String(error)),true);return}
 }else if(!json.value.trim()){setStatus(source.value==='api'?${JSON.stringify(tr('No API response is available. Generate models from an API Playground response or paste JSON.'))}:${JSON.stringify(tr('Enter JSON before generating models.'))},true);return}
 setBusy(true);setStatus(${JSON.stringify(tr('Generating models in the Extension Host...'))});
 const names=selectedTableNames(),fieldDocuments=Object.fromEntries(names.map(name=>[name,tableState.get(name)||'{}']));
 const responseDocuments=Object.fromEntries(names.map(name=>[name,modeDocuments.get(documentKey(name))||'{}']));
 post('generate',{source:source.value,extractionMode,json:json.value,modelName:modelName.value,language:language.value,outputDirectory:outputDirectory.value,selectedTables:names,fieldsByTable:fieldDocuments,modeJsonByTable:responseDocuments,options:generationOptions()})
});
files.addEventListener('change',()=>{const file=generatedFiles.find(item=>item.name===files.value);codePreview.textContent=file?.content||''});
preview.addEventListener('click',()=>{preview.disabled=true;setStatus(${JSON.stringify(tr('Opening native Diff preview...'))});post('preview')});
window.addEventListener('message',({data:message})=>{
 if(message.type==='initialize')initialize(message.state,message.languages);
 if(message.type==='initialState'){initialState=message.state;source.value=message.state.source||'database';json.value=message.state.initialJson||'';updateSource()}
 if(message.type==='generating'){setBusy(true);setStatus(${JSON.stringify(tr('Generating models in the Extension Host...'))})}
 if(message.type==='generated'){setBusy(false);generatedFiles=message.files;files.replaceChildren(...generatedFiles.map(file=>{const option=document.createElement('option');option.value=file.name;option.textContent=file.name;return option}));files.disabled=false;files.selectedIndex=0;codePreview.textContent=generatedFiles[0]?.content||'';preview.disabled=false;setStatus(${JSON.stringify(tr('Review the code and file names, then open the VS Code Diff editors before applying.'))})}
 if(message.type==='error'){setBusy(false);setStatus(message.message,true)}
 if(message.type==='previewCancelled'){setBusy(false);preview.disabled=false;setStatus(${JSON.stringify(tr('Preview cancelled; no files were changed.'))})}
 if(message.type==='applied'){setBusy(false);preview.disabled=true;setStatus(${JSON.stringify(tr('Generated files were applied. Use Undo Last Generation to revert safely.'))})}
 if(message.type==='outputDirectory'){outputDirectory.value=message.value}
});
post('ready');
</script></body></html>`;
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    ApiModelGeneratorPanel.currentPanel = undefined;
    this.worker.dispose();
    this.panel.dispose();
    while (this.disposables.length > 0) {
      this.disposables.pop()?.dispose();
    }
  }
}
