import { t as tr } from '../localization/i18n';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import * as vscode from 'vscode';

export interface PlannedFileChange {
  readonly path: string;
  readonly content: string | Uint8Array;
}

export interface FileChangeResult {
  readonly files: readonly string[];
  readonly backups: readonly string[];
}

interface FileSnapshot {
  readonly workspaceRoot: string;
  readonly path: string;
  readonly uri: vscode.Uri;
  readonly exists: boolean;
  readonly diskBefore: Uint8Array | null;
  readonly documentBefore: string | null;
  readonly documentVersion: number | null;
  readonly after: string | Uint8Array;
}

function isMissingFile(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === 'ENOENT'
  );
}

function getText(content: string | Uint8Array): string | null {
  if (typeof content === 'string') {
    return content;
  }
  const buffer = Buffer.from(content);
  const decoded = buffer.toString('utf8');
  return Buffer.from(decoded, 'utf8').equals(buffer) ? decoded : null;
}

function getBinaryPreview(content: Uint8Array | null): string {
  if (!content) {
    return tr("[New binary file]");
  }
  const buffer = Buffer.from(content);
  const sample = buffer.subarray(0, 64).toString('hex').match(/.{1,2}/g)?.join(' ') ?? '';
  const hash = createHash('sha256').update(buffer).digest('hex');
  return [
    `[Binary file: ${buffer.byteLength} bytes]`,
    `SHA-256: ${hash}`,
    `First ${Math.min(buffer.byteLength, 64)} bytes (hex): ${sample}`,
  ].join('\n');
}

function needsBinaryWrite(snapshot: FileSnapshot): boolean {
  return (
    getText(snapshot.after) === null ||
    (snapshot.diskBefore !== null && getText(snapshot.diskBefore) === null)
  );
}

const previewScheme = 'hosteday-preview';
const previewDocuments = new Map<string, string>();
let previewDocumentId = 0;
let previewProvider: vscode.Disposable | undefined;
let previewCloseListener: vscode.Disposable | undefined;

function ensurePreviewProvider(): void {
  if (previewProvider) {
    return;
  }
  previewProvider = vscode.workspace.registerTextDocumentContentProvider(previewScheme, {
    provideTextDocumentContent(uri) {
      const content = previewDocuments.get(uri.toString());
      if (content === undefined) {
        throw new Error(`Preview content is no longer available for "${uri.toString()}".`);
      }
      return content;
    },
  });
  previewCloseListener = vscode.workspace.onDidCloseTextDocument((document) => {
    if (document.uri.scheme === previewScheme) {
      previewDocuments.delete(document.uri.toString());
    }
  });
}

export class FileChangePreview implements vscode.Disposable {
  private lastApplied: readonly FileSnapshot[] | null = null;

  public dispose(): void {
    previewProvider?.dispose();
    previewProvider = undefined;
    previewCloseListener?.dispose();
    previewCloseListener = undefined;
    previewDocuments.clear();
    this.lastApplied = null;
  }

  public async previewTextDocumentEdit(
    document: vscode.TextDocument,
    range: vscode.Range,
    replacement: string,
    title: string
  ): Promise<boolean> {
    const originalText = document.getText();
    const originalVersion = document.version;
    const start = document.offsetAt(range.start);
    const end = document.offsetAt(range.end);
    const proposedText = `${originalText.slice(0, start)}${replacement}${originalText.slice(end)}`;
    const proposedDocument = await vscode.workspace.openTextDocument({
      language: document.languageId,
      content: proposedText,
    });
    await vscode.commands.executeCommand(
      'vscode.diff',
      document.uri,
      proposedDocument.uri,
      `HosteDay: ${title}`
    );
    const choice = await vscode.window.showWarningMessage(
      tr("Review this code change in the VS Code Diff Editor before applying it."),
      { modal: true },
      tr("Apply Code Change")
    );
    if (choice !== tr("Apply Code Change")) {
      return false;
    }

    if (document.version !== originalVersion || document.getText() !== originalText) {
      throw new Error(tr("The active document changed during review. Preview the code change again."));
    }
    const edit = new vscode.WorkspaceEdit();
    edit.replace(
      document.uri,
      new vscode.Range(document.positionAt(0), document.positionAt(originalText.length)),
      proposedText
    );
    if (!(await vscode.workspace.applyEdit(edit))) {
      throw new Error(tr("VS Code could not apply the reviewed code change."));
    }
    return true;
  }

  public async showAppliedMessage(message: string): Promise<void> {
    const action = await vscode.window.showInformationMessage(
      message,
      tr("Undo Last Generation")
    );
    if (action === tr("Undo Last Generation")) {
      await this.undoLast();
    }
  }

  public async previewAndApply(
    workspaceRoot: string,
    plannedChanges: readonly PlannedFileChange[]
  ): Promise<FileChangeResult | null> {
    const root = path.resolve(workspaceRoot);
    const changes = this.normalizeChanges(root, plannedChanges);
    if (changes.length === 0) {
      return { files: [], backups: [] };
    }

    const snapshots = await this.inspectChanges(root, changes);
    await this.openPreviews(root, snapshots);

    const createdCount = snapshots.filter((snapshot) => !snapshot.exists).length;
    const newPaths = snapshots
      .filter((snapshot) => !snapshot.exists)
      .map((snapshot) => path.relative(root, snapshot.path));
    const modifiedPaths = snapshots
      .filter((snapshot) => snapshot.exists)
      .map((snapshot) => path.relative(root, snapshot.path));
    const choice = await vscode.window.showWarningMessage(
      [
        tr("Review {0} file change(s) in the VS Code Diff editors.", snapshots.length),
        tr("New files ({0}): {1}.", createdCount, newPaths.join(', ') || 'none'),
        tr("Modified files ({0}): {1}.", modifiedPaths.length, modifiedPaths.join(', ') || 'none'),
        tr("Deleted files: none."),
        tr("No files will be deleted."),
        tr("Changes are written only after you choose an apply action."),
      ].join('\n'),
      { modal: true },
      tr("Apply Changes"),
      tr("Back Up & Apply")
    );
    if (choice !== tr("Apply Changes") && choice !== tr("Back Up & Apply")) {
      return null;
    }

    await this.verifyUnchanged(snapshots);
    const directories = new Set(snapshots.map((snapshot) => path.dirname(snapshot.path)));
    for (const directory of directories) {
      await vscode.workspace.fs.createDirectory(vscode.Uri.file(directory));
    }

    const backups: string[] = [];
    if (choice === tr("Back Up & Apply")) {
      for (const snapshot of snapshots) {
        if (snapshot.exists && snapshot.diskBefore) {
          const originalContent = snapshot.documentBefore === null
            ? snapshot.diskBefore
            : Buffer.from(snapshot.documentBefore, 'utf8');
          const backupPath = await this.createBackup(snapshot.path, originalContent);
          backups.push(path.relative(root, backupPath));
        }
      }
    }

    const edit = new vscode.WorkspaceEdit();
    const binarySnapshots: FileSnapshot[] = [];
    for (const snapshot of snapshots) {
      await this.assertNoSymlinkPath(snapshot.workspaceRoot, snapshot.path);
      const afterText = getText(snapshot.after);
      if (needsBinaryWrite(snapshot) || afterText === null) {
        binarySnapshots.push(snapshot);
        continue;
      }

      if (snapshot.exists) {
        const document = await vscode.workspace.openTextDocument(snapshot.uri);
        edit.replace(
          document.uri,
          new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)),
          afterText
        );
      } else {
        edit.createFile(snapshot.uri, { overwrite: false, ignoreIfExists: false });
        edit.insert(snapshot.uri, new vscode.Position(0, 0), afterText);
      }
    }

    const writtenBinaries: FileSnapshot[] = [];
    try {
      for (const snapshot of binarySnapshots) {
        await fs.promises.writeFile(snapshot.path, Buffer.from(snapshot.after));
        writtenBinaries.push(snapshot);
      }

      if (!(await vscode.workspace.applyEdit(edit))) {
        throw new Error(tr("VS Code could not apply the reviewed workspace changes."));
      }
    } catch (error) {
      for (const snapshot of writtenBinaries.reverse()) {
        if (snapshot.diskBefore) {
          await fs.promises.writeFile(snapshot.path, Buffer.from(snapshot.diskBefore));
        } else {
          await fs.promises.rm(snapshot.path, { force: true });
        }
      }
      throw error;
    }

    this.lastApplied = snapshots;
    return {
      files: snapshots.map((snapshot) => path.relative(root, snapshot.path)),
      backups,
    };
  }

  public async undoLast(): Promise<boolean> {
    const snapshots = this.lastApplied;
    if (!snapshots) {
      await vscode.window.showInformationMessage(tr("There is no HosteDay file generation to undo."));
      return false;
    }

    const edit = new vscode.WorkspaceEdit();
    const binarySnapshots: FileSnapshot[] = [];
    for (const snapshot of snapshots) {
      await this.assertNoSymlinkPath(snapshot.workspaceRoot, snapshot.path);
      const afterText = getText(snapshot.after);
      if (needsBinaryWrite(snapshot)) {
        const current = await fs.promises.readFile(snapshot.path).catch((error: unknown) => {
          if (isMissingFile(error)) {
            return null;
          }
          throw error;
        });
        if (!current || !Buffer.from(current).equals(Buffer.from(snapshot.after))) {
          throw new Error(
            tr("Cannot undo safely because \"{0}\" changed after HosteDay generated it.", snapshot.path)
          );
        }
        binarySnapshots.push(snapshot);
        continue;
      }

      const exists = await this.fileExists(snapshot.path);
      if (!exists) {
        throw new Error(
          tr("Cannot undo safely because \"{0}\" is no longer available.", snapshot.path)
        );
      }
      const document = await vscode.workspace.openTextDocument(snapshot.uri);
      if (document.getText() !== afterText) {
        throw new Error(
          tr("Cannot undo safely because \"{0}\" changed after HosteDay generated it.", snapshot.path)
        );
      }
      const currentDisk = await fs.promises.readFile(snapshot.path);
      const afterBytes = Buffer.from(snapshot.after);
      const matchesOriginal = snapshot.diskBefore
        ? Buffer.from(currentDisk).equals(Buffer.from(snapshot.diskBefore))
        : false;
      if (!matchesOriginal && !Buffer.from(currentDisk).equals(afterBytes)) {
        throw new Error(
          tr("Cannot undo safely because \"{0}\" changed on disk after HosteDay generated it.", snapshot.path)
        );
      }
      if (snapshot.exists) {
        const originalText = snapshot.documentBefore ?? '';
        edit.replace(
          document.uri,
          new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)),
          originalText
        );
      } else {
        edit.deleteFile(snapshot.uri, { ignoreIfNotExists: false });
      }
    }

    const binaryRestored: FileSnapshot[] = [];
    try {
      for (const snapshot of binarySnapshots) {
        if (snapshot.diskBefore) {
          await fs.promises.writeFile(snapshot.path, Buffer.from(snapshot.diskBefore));
        } else {
          await fs.promises.rm(snapshot.path);
        }
        binaryRestored.push(snapshot);
      }
      if (!(await vscode.workspace.applyEdit(edit))) {
        throw new Error(tr("VS Code could not undo the reviewed workspace changes."));
      }
    } catch (error) {
      for (const snapshot of binaryRestored.reverse()) {
        await fs.promises.writeFile(snapshot.path, Buffer.from(snapshot.after));
      }
      throw error;
    }

    this.lastApplied = null;
    await vscode.window.showInformationMessage(tr("Undid the last HosteDay file generation."));
    return true;
  }

  private normalizeChanges(
    workspaceRoot: string,
    changes: readonly PlannedFileChange[]
  ): Array<{ path: string; content: string | Uint8Array }> {
    const seen = new Set<string>();
    return changes.map((change) => {
      const target = path.resolve(change.path);
      const relative = path.relative(workspaceRoot, target);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
        throw new Error(tr("Generated file path must stay inside the workspace: {0}", change.path));
      }
      if (seen.has(target)) {
        throw new Error(tr("The generation plan contains the same file more than once: {0}", relative));
      }
      seen.add(target);
      return { path: target, content: change.content };
    });
  }

  private async inspectChanges(
    workspaceRoot: string,
    changes: readonly { path: string; content: string | Uint8Array }[]
  ): Promise<FileSnapshot[]> {
    const snapshots: FileSnapshot[] = [];
    for (const change of changes) {
      await this.assertNoSymlinkPath(workspaceRoot, change.path);
      const uri = vscode.Uri.file(change.path);
      let diskBefore: Uint8Array | null = null;
      try {
        const stat = await fs.promises.stat(change.path);
        if (!stat.isFile()) {
          throw new Error(tr("Cannot generate over \"{0}\" because it is not a file.", change.path));
        }
        diskBefore = await fs.promises.readFile(change.path);
      } catch (error) {
        if (!isMissingFile(error)) {
          throw error;
        }
      }

      let documentBefore: string | null = null;
      let documentVersion: number | null = null;
      if (diskBefore && getText(diskBefore) !== null) {
        const document = await vscode.workspace.openTextDocument(uri);
        documentBefore = document.getText();
        documentVersion = document.version;
      }

      snapshots.push({
        workspaceRoot,
        path: change.path,
        uri,
        exists: diskBefore !== null,
        diskBefore,
        documentBefore,
        documentVersion,
        after: change.content,
      });
    }
    return snapshots;
  }

  private async assertNoSymlinkPath(
    workspaceRoot: string,
    targetPath: string
  ): Promise<void> {
    const relative = path.relative(workspaceRoot, targetPath);
    let currentPath = workspaceRoot;
    for (const segment of relative.split(path.sep)) {
      currentPath = path.join(currentPath, segment);
      try {
        const stat = await fs.promises.lstat(currentPath);
        if (stat.isSymbolicLink()) {
          throw new Error(
            tr("Cannot preview \"{0}\" because \"{1}\" is a symbolic link.", targetPath, currentPath)
          );
        }
      } catch (error) {
        if (isMissingFile(error)) {
          return;
        }
        throw error;
      }
    }
  }

  private async openPreviews(
    workspaceRoot: string,
    snapshots: readonly FileSnapshot[]
  ): Promise<void> {
    ensurePreviewProvider();
    for (const snapshot of snapshots) {
      const beforeText =
        snapshot.documentBefore ??
        (snapshot.diskBefore
          ? getText(snapshot.diskBefore) ?? getBinaryPreview(snapshot.diskBefore)
          : '');
      const afterText =
        getText(snapshot.after) ?? getBinaryPreview(Buffer.from(snapshot.after));
      const relative = path.relative(workspaceRoot, snapshot.path);
      const beforeUri =
        snapshot.exists && snapshot.diskBefore && getText(snapshot.diskBefore) !== null
          ? snapshot.uri
          : this.createPreviewUri(relative, 'before', beforeText);
      const proposedUri = this.createPreviewUri(relative, 'after', afterText);
      const marker = snapshot.exists ? 'Modified' : 'New';
      await vscode.commands.executeCommand(
        'vscode.diff',
        beforeUri,
        proposedUri,
        `HosteDay: ${marker} ${relative}`
      );
    }
  }

  private createPreviewUri(
    relativePath: string,
    side: 'before' | 'after',
    content: string
  ): vscode.Uri {
    const encodedPath = relativePath
      .split(path.sep)
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    const uri = vscode.Uri.parse(
      `${previewScheme}:/${encodedPath}?preview=${++previewDocumentId}&side=${side}`
    );
    previewDocuments.set(uri.toString(), content);
    return uri;
  }

  private async verifyUnchanged(snapshots: readonly FileSnapshot[]): Promise<void> {
    for (const snapshot of snapshots) {
      await this.assertNoSymlinkPath(snapshot.workspaceRoot, snapshot.path);
      if (!snapshot.exists) {
        if (await this.fileExists(snapshot.path)) {
          throw new Error(
            tr("Cannot apply the reviewed changes because \"{0}\" was created meanwhile. Review it again.", snapshot.path)
          );
        }
        continue;
      }

      if (snapshot.documentVersion !== null) {
        const document = await vscode.workspace.openTextDocument(snapshot.uri);
        if (
          document.version !== snapshot.documentVersion ||
          document.getText() !== snapshot.documentBefore
        ) {
          throw new Error(
            tr("Cannot apply the reviewed changes because \"{0}\" changed during review. Preview it again.", snapshot.path)
          );
        }
      }
      const currentDisk = await fs.promises.readFile(snapshot.path);
      if (!Buffer.from(currentDisk).equals(Buffer.from(snapshot.diskBefore ?? []))) {
        throw new Error(
          tr("Cannot apply the reviewed changes because \"{0}\" changed on disk during review. Preview it again.", snapshot.path)
        );
      }
    }
  }

  private async createBackup(filePath: string, content: Uint8Array): Promise<string> {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    let suffix = 0;
    while (true) {
      const backupPath = `${filePath}.hosteday-backup-${timestamp}${suffix ? `-${suffix}` : ''}`;
      try {
        await fs.promises.writeFile(backupPath, Buffer.from(content), { flag: 'wx' });
        return backupPath;
      } catch (error) {
        if (
          error instanceof Error &&
          'code' in error &&
          (error as NodeJS.ErrnoException).code === 'EEXIST'
        ) {
          suffix += 1;
          continue;
        }
        throw error;
      }
    }
  }

  private async fileExists(filePath: string): Promise<boolean> {
    try {
      await fs.promises.access(filePath);
      return true;
    } catch (error) {
      if (isMissingFile(error)) {
        return false;
      }
      throw error;
    }
  }
}

export const fileChangePreview = new FileChangePreview();
