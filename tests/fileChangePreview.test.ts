import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  commandCalls,
  resetVscodeMock,
  respondToNextWarning,
  textDocumentContentProviders,
  Uri,
  warningCalls,
} from 'vscode';
import { FileChangePreview } from '../src/generators/fileChangePreview';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  resetVscodeMock();
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      fs.rm(directory, { recursive: true, force: true })
    )
  );
});

describe('FileChangePreview', () => {
  it('previews changes, backs up originals, applies with WorkspaceEdit, and safely undoes', async () => {
    const workspacePath = await fs.mkdtemp(path.join(os.tmpdir(), 'hosteday-preview-'));
    temporaryDirectories.push(workspacePath);
    const target = path.join(workspacePath, 'config.json');
    await fs.writeFile(target, '{"user":true}\n');
    respondToNextWarning('Back Up & Apply');

    const preview = new FileChangePreview();
    const result = await preview.previewAndApply(workspacePath, [
      { path: target, content: '{"generated":true}\n' },
      { path: path.join(workspacePath, 'new.txt'), content: 'new content\n' },
    ]);

    expect(result?.files).toEqual(['config.json', 'new.txt']);
    expect(result?.backups).toHaveLength(1);
    const diffCalls = commandCalls.filter((call) => call.command === 'vscode.diff');
    expect(diffCalls).toHaveLength(2);
    expect(warningCalls.at(-1)?.actions).toEqual(['Apply Changes', 'Back Up & Apply']);
    const newFileDiff = diffCalls.find((call) =>
      String(call.args[2]).includes('New new.txt')
    );
    expect(newFileDiff).toBeDefined();
    const [beforeUri, afterUri] = newFileDiff?.args as [Uri, Uri];
    expect(beforeUri.scheme).toBe('hosteday-preview');
    expect(afterUri.scheme).toBe('hosteday-preview');
    const provider = textDocumentContentProviders.get('hosteday-preview');
    expect(provider?.provideTextDocumentContent(beforeUri)).toBe('');
    expect(provider?.provideTextDocumentContent(afterUri)).toBe('new content\n');
    expect(await fs.readFile(target, 'utf8')).toBe('{"generated":true}\n');
    expect(await fs.readFile(path.join(workspacePath, result!.backups[0]), 'utf8')).toBe(
      '{"user":true}\n'
    );
    expect(await fs.readFile(path.join(workspacePath, 'new.txt'), 'utf8')).toBe('new content\n');

    await expect(preview.undoLast()).resolves.toBe(true);
    expect(await fs.readFile(target, 'utf8')).toBe('{"user":true}\n');
    await expect(fs.stat(path.join(workspacePath, 'new.txt'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('refuses to overwrite a file changed while the diff was under review', async () => {
    const workspacePath = await fs.mkdtemp(path.join(os.tmpdir(), 'hosteday-preview-'));
    temporaryDirectories.push(workspacePath);
    const target = path.join(workspacePath, 'config.json');
    await fs.writeFile(target, 'before\n');

    const preview = new FileChangePreview();
    respondToNextWarning('Apply Changes');
    const vscodeMock = await import('vscode');
    vi.spyOn(vscodeMock.window, 'showWarningMessage').mockImplementation(async () => {
      await fs.writeFile(target, 'concurrent user edit\n');
      return 'Apply Changes';
    });

    await expect(
      preview.previewAndApply(workspacePath, [{ path: target, content: 'generated\n' }])
    ).rejects.toThrow(/changed.*during review/i);
    expect(await fs.readFile(target, 'utf8')).toBe('concurrent user edit\n');
  });

  it('refuses to undo when a generated file has since been edited by the user', async () => {
    const workspacePath = await fs.mkdtemp(path.join(os.tmpdir(), 'hosteday-preview-'));
    temporaryDirectories.push(workspacePath);
    const target = path.join(workspacePath, 'new.ts');
    respondToNextWarning('Apply Changes');
    const preview = new FileChangePreview();
    await preview.previewAndApply(workspacePath, [{ path: target, content: 'generated\n' }]);
    await fs.writeFile(target, 'user edit\n');

    await expect(preview.undoLast()).rejects.toThrow(/changed.*HosteDay generated/i);
    expect(await fs.readFile(target, 'utf8')).toBe('user edit\n');
  });

  it('refuses to write through a workspace symlink to a file outside the workspace', async () => {
    const workspacePath = await fs.mkdtemp(path.join(os.tmpdir(), 'hosteday-preview-'));
    const outsidePath = await fs.mkdtemp(path.join(os.tmpdir(), 'hosteday-outside-'));
    temporaryDirectories.push(workspacePath, outsidePath);
    const outsideFile = path.join(outsidePath, 'user.txt');
    await fs.writeFile(outsideFile, 'keep this file\n');
    const linkPath = path.join(workspacePath, 'linked');
    await fs.symlink(outsidePath, linkPath, 'dir');

    await expect(
      new FileChangePreview().previewAndApply(workspacePath, [
        { path: path.join(linkPath, 'user.txt'), content: 'generated\n' },
      ])
    ).rejects.toThrow(/symbolic link/i);
    expect(await fs.readFile(outsideFile, 'utf8')).toBe('keep this file\n');
  });

  it('refuses to undo through a symlink substituted after generation', async () => {
    const workspacePath = await fs.mkdtemp(path.join(os.tmpdir(), 'hosteday-preview-'));
    const outsidePath = await fs.mkdtemp(path.join(os.tmpdir(), 'hosteday-outside-'));
    temporaryDirectories.push(workspacePath, outsidePath);
    const target = path.join(workspacePath, 'generated.txt');
    const outsideFile = path.join(outsidePath, 'user.txt');
    await fs.writeFile(outsideFile, 'keep this file\n');

    respondToNextWarning('Apply Changes');
    const preview = new FileChangePreview();
    await preview.previewAndApply(workspacePath, [{ path: target, content: 'generated\n' }]);
    await fs.rm(target);
    await fs.symlink(outsideFile, target);

    await expect(preview.undoLast()).rejects.toThrow(/symbolic link/i);
    expect(await fs.readFile(outsideFile, 'utf8')).toBe('keep this file\n');
  });
});
