import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { commandCalls, resetVscodeMock, respondToNextWarning, setConfiguration } from 'vscode';
import { WorkspaceConfigurator } from '../src/generators/workspaceConfigurator';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  resetVscodeMock();
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      fs.rm(directory, { recursive: true, force: true })
    )
  );
});

describe('WorkspaceConfigurator', () => {
  it('does not replace a user config when the native diff preview is cancelled', async () => {
    const workspacePath = await fs.mkdtemp(path.join(os.tmpdir(), 'hosteday-config-'));
    temporaryDirectories.push(workspacePath);
    const target = path.join(workspacePath, 'assets', 'hosteday_config.json');
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, '{"manual":"keep"}\n');
    setConfiguration('projectType', 'flutter');
    respondToNextWarning('Cancel');

    const result = await new WorkspaceConfigurator().fetchHostedayConfigOnly(
      { uri: { fsPath: workspacePath } } as never,
      { id: 'env-1', name: 'Development', role: 'developer' },
      {
        environment_id: 'env-1',
        project_domain: 'api.example.test',
        api_base_url: 'https://api.example.test',
        project_api_key: 'sensitive-example',
      }
    );

    expect(result).toBeNull();
    expect(await fs.readFile(target, 'utf8')).toBe('{"manual":"keep"}\n');
    expect(commandCalls.some((call) => call.command === 'vscode.diff')).toBe(true);
  });
});
