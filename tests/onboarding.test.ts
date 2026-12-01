import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetVscodeMock, setConfiguration, workspace } from 'vscode';
import {
  CreateStarterTreeItem,
  SdkTargetTreeItem,
  WorkspaceTreeProvider,
} from '../src/providers/workspaceTreeProvider';

afterEach(() => resetVscodeMock());

describe('Workspace onboarding', () => {
  it('keeps SDK selection available and allows table browsing without a workspace', async () => {
    const environment = { id: 'env-1', name: 'Development', role: 'developer' as const };
    const api = {
      listEnvironments: vi.fn().mockResolvedValue([environment]),
      getEnvironmentSchema: vi.fn().mockResolvedValue([
        { name: 'tasks', columns: [{ name: 'id', type: 'integer' }] },
      ]),
      getEnvironmentRoutes: vi.fn().mockResolvedValue([]),
    };
    const provider = new WorkspaceTreeProvider(
      { isSignedIn: async () => true } as never,
      api as never
    );

    const guidance = vi.fn();
    provider.onDidChangeGuidance(guidance);
    const items = await provider.getChildren();
    expect(api.listEnvironments).toHaveBeenCalledOnce();
    expect(items.some((item) => item.label.includes('workspace folder'))).toBe(false);
    expect(guidance).toHaveBeenCalledWith(expect.stringContaining('workspace folder'));
    expect(items.find((item) => item.kind === 'sdkTarget')?.command).toMatchObject({
      command: 'hosteday.selectProjectType',
    });
    expect(items.find((item) => item.kind === 'createStarter')?.command).toBeUndefined();
    expect(items.some((item) => item.kind === 'generateModels')).toBe(false);

    const environmentItem = items.find((item) => item.kind === 'environment');
    expect(environmentItem).toBeDefined();
    const environmentChildren = await provider.getChildren(environmentItem);
    const generateModels = environmentChildren.find(
      (item) => item.kind === 'generateModels'
    );
    expect(generateModels?.command).toMatchObject({
      command: 'hosteday.openModelGenerator',
      arguments: [{ environment }],
    });
    const schemaSection = environmentChildren.find((item) => item.kind === 'schemaSection');
    const tables = await provider.getChildren(schemaSection);
    expect(tables.some((item) => item.label === 'tasks')).toBe(true);
    expect(api.getEnvironmentSchema).toHaveBeenCalledWith(environment.id);
    expect(await provider.getEnvironmentTables(environment.id)).toEqual([
      { name: 'tasks', columns: [{ name: 'id', type: 'integer' }] },
    ]);
    expect(api.getEnvironmentSchema).toHaveBeenCalledOnce();
  });

  it('uses the saved default SDK target and enables starter creation once a workspace is open', async () => {
    setConfiguration('defaultProjectType', 'flutter');
    const api = { listEnvironments: vi.fn().mockResolvedValue([]) };
    const provider = new WorkspaceTreeProvider(
      { isSignedIn: async () => true } as never,
      api as never
    );

    const noWorkspaceItems = await provider.getChildren();
    expect(noWorkspaceItems.find((item) => item.kind === 'sdkTarget')?.label).toContain('Flutter');
    expect(noWorkspaceItems.find((item) => item.kind === 'createStarter')?.command).toBeUndefined();

    workspace.workspaceFolders = [
      {
        uri: { fsPath: '/workspace', path: '/workspace' },
        name: 'workspace',
        index: 0,
      } as never,
    ];
    provider.refresh();
    const workspaceItems = await provider.getChildren();
    expect(workspaceItems.find((item) => item.kind === 'createStarter')?.command).toMatchObject({
      command: 'hosteday.createStarterProject',
    });
    expect(new SdkTargetTreeItem('').command).toMatchObject({
      command: 'hosteday.selectProjectType',
    });
    expect(new CreateStarterTreeItem(null, true).command).toBeUndefined();
  });

  it('offers SDK selection when the account has no environments', async () => {
    const folder = { uri: { fsPath: '/workspace', path: '/workspace' }, name: 'workspace', index: 0 };
    workspace.workspaceFolders = [folder as never];
    setConfiguration('projectType', '');
    const api = { listEnvironments: vi.fn().mockResolvedValue([]) };
    const provider = new WorkspaceTreeProvider(
      { isSignedIn: async () => true } as never,
      api as never
    );

    const items = await provider.getChildren();
    const action = items.find((item) => item.label.includes('SDK Target'));
    expect(action?.command).toMatchObject({ command: 'hosteday.selectProjectType' });
  });

  it('offers environment linking and highlights the next step for a signed-in workspace', async () => {
    const folder = { uri: { fsPath: '/workspace', path: '/workspace' }, name: 'workspace', index: 0 };
    workspace.workspaceFolders = [folder as never];
    setConfiguration('projectType', '');
    setConfiguration('linkedEnvironmentId', '');
    const api = {
      listEnvironments: vi.fn().mockResolvedValue([
        { id: 'env-1', name: 'Development', role: 'developer' },
      ]),
    };
    const provider = new WorkspaceTreeProvider(
      { isSignedIn: async () => true } as never,
      api as never
    );

    const items = await provider.getChildren();
    expect(items.some((item) => item.command?.command === 'hosteday.linkEnvironment')).toBe(true);
    expect(items.some((item) => item.command?.command === 'hosteday.selectProjectType')).toBe(true);
  });
});
