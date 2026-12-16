import * as fs from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

export class EventEmitter<T> {
  private readonly listeners = new Set<(event: T) => void>();

  public readonly event = (listener: (event: T) => void): { dispose: () => void } => {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  };

  public fire(event: T): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  public dispose(): void {
    this.listeners.clear();
  }
}

export class TreeItem {
  public contextValue?: string;
  public description?: string;
  public tooltip?: unknown;
  public iconPath?: unknown;
  public command?: unknown;

  constructor(
    public label: string,
    public collapsibleState = 0
  ) {}
}

export class ThemeIcon {
  constructor(public readonly id: string, public readonly color?: unknown) {}
}

export class ThemeColor {
  constructor(public readonly id: string) {}
}

export class MarkdownString {
  constructor(public readonly value: string) {}
}

export class Uri {
  public readonly path: string;
  public readonly query: string;
  public readonly fsPath: string;
  public readonly scheme: string;

  private constructor(public readonly value: string) {
    const parsed = new URL(value);
    this.path = parsed.pathname;
    this.query = parsed.search.slice(1);
    this.scheme = parsed.protocol.slice(0, -1);
    this.fsPath = parsed.protocol === 'file:' ? fileURLToPath(parsed) : parsed.pathname;
  }

  public static parse(value: string): Uri {
    return new Uri(value);
  }

  public static file(value: string): Uri {
    return new Uri(pathToFileURL(value).toString());
  }

  public toString(): string {
    return this.value;
  }
}

export class Position {
  constructor(public readonly line: number, public readonly character: number) {}
}

export class Range {
  constructor(public readonly start: Position, public readonly end: Position) {}
}

export class MockTextDocument {
  public version = 1;
  public readonly languageId = 'plaintext';
  public readonly fileName: string;

  constructor(public readonly uri: Uri, private text: string) {
    this.fileName = uri.fsPath;
  }

  public getText(): string {
    return this.text;
  }

  public positionAt(offset: number): Position {
    return new Position(0, offset);
  }

  public offsetAt(position: Position): number {
    return position.character;
  }

  public update(text: string): void {
    this.text = text;
    this.version += 1;
  }
}

type MockEditOperation =
  | { type: 'create'; uri: Uri }
  | { type: 'insert'; uri: Uri; content: string }
  | { type: 'replace'; uri: Uri; content: string }
  | { type: 'delete'; uri: Uri };

export class WorkspaceEdit {
  public readonly operations: MockEditOperation[] = [];

  public createFile(uri: Uri): void {
    this.operations.push({ type: 'create', uri });
  }

  public insert(uri: Uri, _position: Position, content: string): void {
    this.operations.push({ type: 'insert', uri, content });
  }

  public replace(uri: Uri, _range: Range, content: string): void {
    this.operations.push({ type: 'replace', uri, content });
  }

  public deleteFile(uri: Uri): void {
    this.operations.push({ type: 'delete', uri });
  }
}

export class OutputChannel {
  public readonly lines: string[] = [];
  public disposed = false;

  public appendLine(value: string): void {
    this.lines.push(value);
  }

  public show(): void {}
  public dispose(): void {
    this.disposed = true;
  }
}

export const TreeItemCollapsibleState = { None: 0, Collapsed: 1, Expanded: 2 };
export const ProgressLocation = { Notification: 15 };
export const ViewColumn = { One: 1 };
export const ConfigurationTarget = { Workspace: 2 };

export const commandHandlers = new Map<string, (...args: unknown[]) => unknown>();
export const commandCalls: Array<{ command: string; args: unknown[] }> = [];
export const outputChannels: OutputChannel[] = [];
export const windowMessages: Array<{ type: string; message: string }> = [];
export const warningResponses: string[] = [];
export const warningCalls: Array<{ message: string; actions: string[] }> = [];
export const informationResponses: string[] = [];
export const quickPickResponses: unknown[] = [];
export const textDocumentContentProviders = new Map<
  string,
  { provideTextDocumentContent: (uri: Uri) => string }
>();
export const webviewPanels: Array<{
  webview: {
    html: string;
    onDidReceiveMessage: (listener: (message: unknown) => unknown) => { dispose: () => void };
    postMessage: (message: unknown) => Promise<boolean>;
    listener?: (message: unknown) => unknown;
    postedMessages: unknown[];
  };
  onDidDispose: (listener: () => void) => { dispose: () => void };
  reveal: () => void;
  dispose: () => void;
}> = [];

const settings = new Map<string, unknown>();

export const commands = {
  executeCommand: async (command: string, ...args: unknown[]): Promise<unknown> => {
    commandCalls.push({ command, args });
    return commandHandlers.get(command)?.(...args);
  },
  registerCommand: (command: string, callback: (...args: unknown[]) => unknown) => {
    commandHandlers.set(command, callback);
    return { dispose: () => commandHandlers.delete(command) };
  },
};

export const languages = {
  registerCompletionItemProvider: () => ({ dispose: () => undefined }),
  registerHoverProvider: () => ({ dispose: () => undefined }),
};

export const env = {
  uriScheme: 'vscode',
  appName: 'Visual Studio Code',
  language: 'en',
  remoteName: undefined as string | undefined,
  openExternal: async (): Promise<boolean> => true,
};

export const workspace = {
  workspaceFolders: undefined as Array<{ uri: Uri; name: string; index: number }> | undefined,
  documents: new Map<string, MockTextDocument>(),
  getConfiguration: () => ({
    get: <T>(key: string, defaultValue?: T): T =>
      (settings.get(key) as T | undefined) ?? (defaultValue as T),
    update: async (key: string, value: unknown): Promise<void> => {
      settings.set(key, value);
    },
  }),
  getWorkspaceFolder: () => undefined,
  openTextDocument: async (
    target: Uri | { language?: string; content: string }
  ): Promise<MockTextDocument> => {
    if ('content' in target) {
      return new MockTextDocument(Uri.parse(`untitled:hosteday-${Math.random()}`), target.content);
    }
    const cached = workspace.documents.get(target.fsPath);
    if (cached) {
      return cached;
    }
    const content = await fs.readFile(target.fsPath, 'utf8');
    const document = new MockTextDocument(target, content);
    workspace.documents.set(target.fsPath, document);
    return document;
  },
  fs: {
    createDirectory: async (uri: Uri) => fs.mkdir(uri.fsPath, { recursive: true }),
  },
  registerTextDocumentContentProvider: (
    scheme: string,
    provider: { provideTextDocumentContent: (uri: Uri) => string }
  ) => {
    textDocumentContentProviders.set(scheme, provider);
    return { dispose: () => textDocumentContentProviders.delete(scheme) };
  },
  onDidCloseTextDocument: () => ({ dispose: () => undefined }),
  onDidChangeTextDocument: () => ({ dispose: () => undefined }),
  applyEdit: async (edit: WorkspaceEdit): Promise<boolean> => {
    const contents = new Map<string, string>();
    for (const operation of edit.operations) {
      const target = operation.uri.fsPath;
      if (operation.type === 'create') {
        contents.set(target, '');
      } else if (operation.type === 'insert') {
        contents.set(target, (contents.get(target) ?? '') + operation.content);
      } else if (operation.type === 'replace') {
        contents.set(target, operation.content);
      } else {
        await fs.rm(target);
        workspace.documents.delete(target);
      }
    }
    for (const [target, content] of contents) {
      await fs.writeFile(target, content, { flag: 'w' });
      const doc = workspace.documents.get(target);
      if (doc) {
        doc.update(content);
      } else {
        workspace.documents.set(target, new MockTextDocument(Uri.file(target), content));
      }
    }
    return true;
  },
  onDidChangeConfiguration: () => ({ dispose: () => undefined }),
  onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined }),
};

export class TextEditorDecorationType {
  public disposed = false;

  constructor(public readonly options: unknown) {}

  public dispose(): void {
    this.disposed = true;
  }
}

export const window = {
  createTextEditorDecorationType: (options: unknown) =>
  new TextEditorDecorationType(options),

  activeTextEditor: undefined as unknown,
  createOutputChannel: (): OutputChannel => {
    const channel = new OutputChannel();
    outputChannels.push(channel);
    return channel;
  },
  showInformationMessage: async (message: string): Promise<string | undefined> => {
    windowMessages.push({ type: 'info', message });
    return informationResponses.shift();
  },
  showWarningMessage: async (
    message: string,
    ...items: unknown[]
  ): Promise<string | undefined> => {
    windowMessages.push({ type: 'warning', message });
    warningCalls.push({
      message,
      actions: items.filter((item): item is string => typeof item === 'string'),
    });
    return warningResponses.shift();
  },
  showErrorMessage: async (message: string): Promise<undefined> => {
    windowMessages.push({ type: 'error', message });
    return undefined;
  },
  showTextDocument: async () => undefined,
  showQuickPick: async <T>(_items: readonly T[], _options?: unknown): Promise<T | undefined> =>
    quickPickResponses.shift() as T | undefined,
  createTreeView: () => ({ message: undefined as string | undefined, dispose: () => undefined }),
  registerTreeDataProvider: () => ({ dispose: () => undefined }),
  registerUriHandler: () => ({ dispose: () => undefined }),
  onDidChangeActiveTextEditor: () => ({ dispose: () => undefined }),
  createWebviewPanel: () => {
    const panel = {
      webview: {
        html: '',
        postedMessages: [] as unknown[],
        listener: undefined as ((message: unknown) => unknown) | undefined,
        onDidReceiveMessage(listener: (message: unknown) => unknown) {
          this.listener = listener;
          return { dispose: () => (this.listener = undefined) };
        },
        postMessage: async (message: unknown) => {
          panel.webview.postedMessages.push(message);
          return true;
        },
      },
      onDidDispose: (_listener: () => void) => ({ dispose: () => undefined }),
      reveal: () => undefined,
      dispose: () => undefined,
    };

    webviewPanels.push(panel);
    return panel;
  },
};

export function setConfiguration(key: string, value: unknown): void {
  settings.set(key, value);
}

export function resetVscodeMock(): void {
  commandHandlers.clear();
  commandCalls.length = 0;
  outputChannels.length = 0;
  windowMessages.length = 0;
  warningResponses.length = 0;
  warningCalls.length = 0;
  informationResponses.length = 0;
  quickPickResponses.length = 0;
  webviewPanels.length = 0;
  workspace.documents.clear();
  settings.clear();
  workspace.workspaceFolders = undefined;
  window.activeTextEditor = undefined;
  env.uriScheme = 'vscode';
  env.language = 'en';
  env.remoteName = undefined;
}

export function respondToNextWarning(response: string): void {
  warningResponses.push(response);
}
