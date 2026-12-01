import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resetVscodeMock, respondToNextWarning } from 'vscode';
import { CodeGenerator } from '../src/generators/codeGenerator';
import { WorkspaceConfigurator } from '../src/generators/workspaceConfigurator';
import { IdeTableSchema } from '../src/types/hosteday';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  resetVscodeMock();
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      fs.rm(directory, { recursive: true, force: true })
    )
  );
});

describe('CodeGenerator', () => {
  it('creates a model and repository from actual table schema in a Flutter workspace', async () => {
    const workspacePath = await fs.mkdtemp(path.join(os.tmpdir(), 'hosteday-generator-'));
    temporaryDirectories.push(workspacePath);
    await fs.writeFile(path.join(workspacePath, 'pubspec.yaml'), 'name: example\n');
    respondToNextWarning('Apply Changes');

    const workspace = {
      uri: { fsPath: workspacePath },
    } as never;
    const table: IdeTableSchema = {
      name: 'blog_posts',
      resource_path: 'blog-posts',
      columns: [
        { name: 'id', type: 'integer', primary: true },
        { name: 'title', type: 'string', nullable: false },
      ],
    };

    const result = await new CodeGenerator(new WorkspaceConfigurator()).generateForTable(
      workspace,
      table
    );
    const model = await fs.readFile(result.modelPath, 'utf8');
    const repository = await fs.readFile(result.repositoryPath, 'utf8');

    expect(result.projectType).toBe('flutter');
    expect(model).toContain('class BlogPost');
    expect(model).toContain('final String title;');
    expect(repository).toContain('blog-posts');
    expect(await fs.stat(result.modelPath)).toBeDefined();
    expect(await fs.stat(result.repositoryPath)).toBeDefined();
  });

  it('leaves existing user files untouched when the preview is cancelled', async () => {
    const workspacePath = await fs.mkdtemp(path.join(os.tmpdir(), 'hosteday-generator-'));
    temporaryDirectories.push(workspacePath);
    await fs.writeFile(path.join(workspacePath, 'pubspec.yaml'), 'name: example\n');
    const modelPath = path.join(workspacePath, 'lib', 'models', 'blog_post.dart');
    await fs.mkdir(path.dirname(modelPath), { recursive: true });
    await fs.writeFile(modelPath, 'user-owned content\n');
    respondToNextWarning('Cancel');

    const result = await new CodeGenerator(new WorkspaceConfigurator()).generateForTable(
      { uri: { fsPath: workspacePath } } as never,
      {
        name: 'blog_posts',
        columns: [{ name: 'id', type: 'integer', primary: true }],
      }
    );

    expect(result).toBeNull();
    expect(await fs.readFile(modelPath, 'utf8')).toBe('user-owned content\n');
    await expect(
      fs.stat(path.join(workspacePath, 'lib', 'repositories', 'blog_post_repository.dart'))
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
