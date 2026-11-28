import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { HostedayApiClient } from '../api/hostedayApiClient';
import { ConfigTargetPlatform, IdeEnvironment } from '../types/hosteday';
import { WorkspaceConfigurator } from './workspaceConfigurator';

interface GitTreeEntry {
  readonly path: string;
  readonly type: 'blob' | 'tree' | string;
  readonly sha: string;
  readonly size?: number;
  readonly url?: string;
}

interface GitTreeResponse {
  readonly sha: string;
  readonly tree: readonly GitTreeEntry[];
  readonly truncated?: boolean;
}

interface DiscoveredExample {
  readonly name: string;
  readonly prefix: string;
  readonly description: string;
  readonly files: readonly GitTreeEntry[];
}

interface RepoTarget {
  readonly owner: string;
  readonly repo: string;
}

const USER_AGENT = 'hosteday_vscode/1.0.0';
const DOWNLOAD_CONCURRENCY = 6;
const FALLBACK_FLUTTER_VERSION = '2.4.0';
const FALLBACK_KOTLIN_VERSION = '1.0.1';
const FALLBACK_PYTHON_VERSION = '0.1.0';

/**
 * Fetches official Hosteday starter projects directly from GitHub repositories
 * (`mustafa3max/hosteday-flutter`, `hosteday-kotlin`, `hosteday-python`),
 * enforces a strict empty-workspace guard, downloads all files with progress,
 * and auto-injects live Hosteday & Firebase config files when linked.
 */
export class GithubStarterGenerator {
  constructor(
    private readonly apiClient: HostedayApiClient,
    private readonly configurator: WorkspaceConfigurator
  ) {}

  public async run(): Promise<void> {
    // 1. Verify an open workspace folder exists
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
      const action = await vscode.window.showErrorMessage(
        'No workspace folder is open. Please open an empty folder first to create a Hosteday starter project.',
        'Open Folder...'
      );
      if (action === 'Open Folder...') {
        await vscode.commands.executeCommand('vscode.openFolder');
      }
      return;
    }

    // 2. Verify project language/type has been explicitly selected
    const platform = this.configurator.getSelectedProjectType(workspaceFolder);
    if (!platform) {
      const action = await vscode.window.showWarningMessage(
        "Please select your project language/type first using 'Hosteday: Select Project Language / Type'.",
        'Select Project Language / Type'
      );
      if (action === 'Select Project Language / Type') {
        await vscode.commands.executeCommand('hosteday.selectProjectType');
      }
      return;
    }

    const repoTarget = this.resolveRepoTarget(platform);

    // 3. Fetch GitHub repository tree and discover official starter examples
    let treeData: GitTreeResponse;
    try {
      treeData = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Fetching official examples from ${repoTarget.owner}/${repoTarget.repo}...`,
        },
        () => this.fetchGitTree(repoTarget)
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      vscode.window.showErrorMessage(
        `Failed to fetch examples from GitHub (${repoTarget.owner}/${repoTarget.repo}): ${msg}`
      );
      return;
    }

    const examples = this.discoverExamples(platform, treeData.tree);
    if (examples.length === 0) {
      vscode.window.showWarningMessage(
        `No starter examples were found in ${repoTarget.owner}/${repoTarget.repo}.`
      );
      return;
    }

    const picked = await vscode.window.showQuickPick(
      examples.map((ex) => ({
        label: `$(repo) ${ex.name}`,
        description: `${ex.files.length} files`,
        detail: `${repoTarget.owner}/${repoTarget.repo}/${ex.prefix} — ${ex.description}`,
        example: ex,
      })),
      {
        title: `Create Full Starter Project (${platform})`,
        placeHolder: `Select an official starter project from ${repoTarget.owner}/${repoTarget.repo}`,
      }
    );

    if (!picked) {
      return;
    }

    const workspaceRoot = workspaceFolder.uri.fsPath;
    const savedLinkedEnvId = vscode.workspace
      .getConfiguration('hosteday', workspaceFolder.uri)
      .get<string>('linkedEnvironmentId', '')
      .trim();

    // 4. Strict Empty Workspace Guard
    const existingEntries = await fs.promises.readdir(workspaceRoot);
    let shouldWipe = false;
    if (existingEntries.length > 0) {
      const confirmation = await vscode.window.showErrorMessage(
        'WARNING: The current workspace folder is NOT empty. Creating a starter project requires a completely empty folder because all existing files and folders will be wiped and overwritten. Please open an empty folder first, or confirm to wipe this folder.',
        { modal: true },
        'Wipe Folder & Continue'
      );

      if (confirmation !== 'Wipe Folder & Continue') {
        return;
      }
      shouldWipe = true;
    }

    // 5. Wipe (if confirmed) and download all files from GitHub with live progress
    try {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Creating "${picked.example.name}" starter project...`,
          cancellable: true,
        },
        async (progress, token) => {
          if (shouldWipe) {
            progress.report({ message: 'Wiping existing workspace files...' });
            await this.wipeDirectoryContents(workspaceRoot);
          }

          await this.downloadExampleFiles(
            repoTarget,
            treeData.sha,
            picked.example,
            workspaceRoot,
            progress,
            token
          );

          progress.report({ message: 'Resolving latest official Hosteday SDK version...' });
          await this.rewriteStarterManifestVersions(workspaceRoot, platform);
        }
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      vscode.window.showErrorMessage(`Starter project download failed: ${msg}`);
      return;
    }

    // Restore workspace settings (`projectType` and `linkedEnvironmentId`) after wipe
    const wsConfig = vscode.workspace.getConfiguration('hosteday', workspaceFolder.uri);
    await wsConfig.update('projectType', platform, vscode.ConfigurationTarget.Workspace);
    if (savedLinkedEnvId) {
      await wsConfig.update(
        'linkedEnvironmentId',
        savedLinkedEnvId,
        vscode.ConfigurationTarget.Workspace
      );
    }

    // 6. Auto-inject real Hosteday config & Firebase files if linked to an environment
    let configSummary = '';
    if (savedLinkedEnvId) {
      try {
        const [envs, envConfig] = await Promise.all([
          this.apiClient.listEnvironments().catch(() => [] as IdeEnvironment[]),
          this.apiClient.getEnvironmentConfig(savedLinkedEnvId, true),
        ]);
        const env: IdeEnvironment = envs.find((e) => e.id === savedLinkedEnvId) ?? {
          id: savedLinkedEnvId,
          name: envConfig.app_name || 'Hosteday Project',
          role: 'owner',
        };

        const placed: string[] = [];
        const cfgResult = await this.configurator.fetchHostedayConfigOnly(
          workspaceFolder,
          env,
          envConfig
        );
        if (cfgResult) {
          placed.push(...cfgResult.placedFiles);
        }

        if (platform !== 'python') {
          const fbResult = await this.configurator.fetchFirebasePlatformFiles(
            workspaceFolder,
            env,
            envConfig
          );
          if (fbResult) {
            placed.push(...fbResult.placedFiles);
          }
        }

        if (placed.length > 0) {
          configSummary = ` Auto-configured: ${placed.join(', ')}.`;
        }
      } catch {
        // Non-fatal: starter files are already in place
      }
    }

    // 7. Open the main entry file for the developer
    const entryFile = this.findEntryFile(workspaceRoot, platform);
    if (entryFile) {
      const doc = await vscode.workspace.openTextDocument(entryFile);
      await vscode.window.showTextDocument(doc, { preview: false });
    }

    vscode.window.showInformationMessage(
      `Hosteday starter project "${picked.example.name}" created (${picked.example.files.length} files).${configSummary}`
    );
  }

  // ---------------------------------------------------------------------------
  // GitHub API & Example Discovery
  // ---------------------------------------------------------------------------

  private resolveRepoTarget(platform: ConfigTargetPlatform): RepoTarget {
    switch (platform) {
      case 'flutter':
        return { owner: 'mustafa3max', repo: 'hosteday-flutter' };
      case 'kotlin':
        return { owner: 'mustafa3max', repo: 'hosteday-kotlin' };
      case 'python':
      case 'web':
      default:
        return { owner: 'mustafa3max', repo: 'hosteday-python' };
    }
  }

  private async fetchGitTree(target: RepoTarget): Promise<GitTreeResponse> {
    const url = `https://api.github.com/repos/${target.owner}/${target.repo}/git/trees/HEAD?recursive=1`;
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': USER_AGENT,
      },
    });

    if (!response.ok) {
      throw new Error(`GitHub API returned HTTP ${response.status} ${response.statusText}`);
    }

    const data = (await response.json()) as GitTreeResponse;
    if (!data || !Array.isArray(data.tree)) {
      throw new Error('Unexpected GitHub Git Trees API response.');
    }
    return data;
  }

  private discoverExamples(
    platform: ConfigTargetPlatform,
    tree: readonly GitTreeEntry[]
  ): DiscoveredExample[] {
    const blobs = tree.filter(
      (entry) =>
        entry.type === 'blob' &&
        !this.shouldSkipRepoPath(entry.path)
    );

    const examples: DiscoveredExample[] = [];

    if (platform === 'flutter') {
      // Primary official example at `example/`
      const exampleBlobs = blobs.filter((b) => b.path.startsWith('example/'));
      if (exampleBlobs.length > 0) {
        examples.push({
          name: 'Flutter Full Example App',
          prefix: 'example',
          description: 'Complete Flutter app with Auth, CRUD, Realtime, Push & Themes',
          files: exampleBlobs,
        });
      }

      // Any nested examples under `examples/<name>/`
      this.collectSubdirExamples(blobs, 'examples', examples, 'Flutter example project');
      return examples;
    }

    if (platform === 'kotlin') {
      const candidateRoots = ['sample-app', 'sample', 'example', 'app'];
      for (const root of candidateRoots) {
        const matched = blobs.filter((b) => b.path.startsWith(`${root}/`));
        if (matched.length > 0) {
          examples.push({
            name: `Kotlin Android (${root})`,
            prefix: root,
            description: 'Official Kotlin & Jetpack Compose Android starter app',
            files: matched,
          });
        }
      }
      this.collectSubdirExamples(blobs, 'examples', examples, 'Kotlin starter example');
      return examples;
    }

    if (platform === 'web') {
      const webBlobs = blobs.filter((b) => b.path.startsWith('examples/web/'));
      if (webBlobs.length > 0) {
        examples.push({
          name: 'Hosteday Full-Stack Web App (SPA)',
          prefix: 'examples/web',
          description: 'Full-stack web starter with BFF auth, Realtime & Web Push',
          files: webBlobs,
        });
      }
      this.collectSubdirExamples(blobs, 'examples', examples, 'Hosteday web/Python example');
      return examples;
    }

    // Python: collect each subdirectory under `examples/`
    this.collectSubdirExamples(blobs, 'examples', examples, 'Official Python SDK example');
    return examples;
  }

  private collectSubdirExamples(
    blobs: readonly GitTreeEntry[],
    parentDir: string,
    targetList: DiscoveredExample[],
    defaultDescription: string
  ): void {
    const grouped = new Map<string, GitTreeEntry[]>();
    const prefixWithSlash = `${parentDir}/`;

    for (const blob of blobs) {
      if (!blob.path.startsWith(prefixWithSlash)) {
        continue;
      }
      const rest = blob.path.slice(prefixWithSlash.length);
      const slashIdx = rest.indexOf('/');
      if (slashIdx <= 0) {
        continue;
      }
      const subName = rest.slice(0, slashIdx);
      if (subName === 'config') {
        continue;
      }
      const fullPrefix = `${parentDir}/${subName}`;
      if (targetList.some((e) => e.prefix === fullPrefix)) {
        continue;
      }
      const list = grouped.get(subName) ?? [];
      list.push(blob);
      grouped.set(subName, list);
    }

    for (const [subName, files] of grouped.entries()) {
      targetList.push({
        name: this.humanizeExampleName(subName),
        prefix: `${parentDir}/${subName}`,
        description: defaultDescription,
        files,
      });
    }
  }

  private shouldSkipRepoPath(repoPath: string): boolean {
    const normalized = repoPath.toLowerCase();
    return (
      normalized.includes('/.git/') ||
      normalized.includes('/build/') ||
      normalized.includes('/.dart_tool/') ||
      normalized.includes('/__pycache__/') ||
      normalized.includes('/.gradle/') ||
      normalized.endsWith('.ds_store')
    );
  }

  // ---------------------------------------------------------------------------
  // Downloading & Workspace File Operations
  // ---------------------------------------------------------------------------

  private async downloadExampleFiles(
    target: RepoTarget,
    treeSha: string,
    example: DiscoveredExample,
    workspaceRoot: string,
    progress: vscode.Progress<{ message?: string; increment?: number }>,
    token: vscode.CancellationToken
  ): Promise<void> {
    const total = example.files.length;
    const prefixWithSlash = `${example.prefix}/`;
    let completed = 0;

    const queue = [...example.files];

    const worker = async (): Promise<void> => {
      while (queue.length > 0) {
        if (token.isCancellationRequested) {
          throw new Error('Cancelled by user.');
        }
        const entry = queue.shift();
        if (!entry) {
          return;
        }

        const relPath = entry.path.startsWith(prefixWithSlash)
          ? entry.path.slice(prefixWithSlash.length)
          : entry.path;

        if (!relPath || relPath.includes('..')) {
          continue;
        }

        const content = await this.fetchBlobContent(target, treeSha, entry);
        const destPath = path.join(workspaceRoot, relPath);
        await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
        await fs.promises.writeFile(destPath, content);

        completed++;
        progress.report({
          increment: 100 / Math.max(total, 1),
          message: `(${completed}/${total}) ${relPath}`,
        });
      }
    };

    const workers = Array.from(
      { length: Math.min(DOWNLOAD_CONCURRENCY, total) },
      () => worker()
    );
    await Promise.all(workers);
  }

  private async fetchBlobContent(
    target: RepoTarget,
    treeSha: string,
    entry: GitTreeEntry
  ): Promise<Buffer> {
    const encodedPath = entry.path
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    const rawUrl = `https://raw.githubusercontent.com/${target.owner}/${target.repo}/${treeSha}/${encodedPath}`;

    const response = await fetch(rawUrl, {
      method: 'GET',
      headers: { 'User-Agent': USER_AGENT },
    });

    if (response.ok) {
      const arrayBuf = await response.arrayBuffer();
      return Buffer.from(arrayBuf);
    }

    // Fallback to GitHub Git Blobs API
    if (entry.url) {
      const blobRes = await fetch(entry.url, {
        method: 'GET',
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': USER_AGENT,
        },
      });
      if (blobRes.ok) {
        const json = (await blobRes.json()) as { content?: string; encoding?: string };
        if (typeof json.content === 'string') {
          return json.encoding === 'base64'
            ? Buffer.from(json.content.replace(/\n/g, ''), 'base64')
            : Buffer.from(json.content, 'utf8');
        }
      }
    }

    throw new Error(`Could not download "${entry.path}" (HTTP ${response.status}).`);
  }

  // ---------------------------------------------------------------------------
  // Live Registry Version Resolution & Starter Manifest Rewriting
  // ---------------------------------------------------------------------------

  /**
   * Fetches the latest published version of `hosteday_flutter` from pub.dev.
   * Falls back safely to `2.4.0` if pub.dev is temporarily unreachable.
   */
  public async fetchLatestPubVersion(): Promise<string> {
    try {
      const res = await fetch('https://pub.dev/api/packages/hosteday_flutter', {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': USER_AGENT,
        },
      });
      if (!res.ok) {
        return FALLBACK_FLUTTER_VERSION;
      }
      const data = (await res.json()) as { latest?: { version?: string } };
      const version = data?.latest?.version?.trim();
      return version && version.length > 0 ? version : FALLBACK_FLUTTER_VERSION;
    } catch {
      return FALLBACK_FLUTTER_VERSION;
    }
  }

  /**
   * Fetches the latest published version of `hosteday-kotlin` from Maven Central
   * (`com.hosteday:hosteday-core`) or JitPack (`com.github.mustafa3max/hosteday-kotlin`).
   */
  public async fetchLatestKotlinVersion(): Promise<string> {
    // 1. Try JitPack latest build API
    try {
      const jitRes = await fetch(
        'https://jitpack.io/api/builds/com.github.mustafa3max/hosteday-kotlin/latest',
        {
          method: 'GET',
          headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
        }
      );
      if (jitRes.ok) {
        const jitData = (await jitRes.json()) as { version?: string };
        const raw = jitData?.version?.trim().replace(/^v/i, '');
        if (raw && /^\d+\.\d+/.test(raw)) {
          return raw;
        }
      }
    } catch {
      // Fallback to Maven Central
    }

    // 2. Try Maven Central (`com.hosteday:hosteday-core`)
    try {
      const mvnRes = await fetch(
        'https://search.maven.org/solrsearch/select?q=g:com.hosteday+AND+a:hosteday-core&rows=1&wt=json',
        {
          method: 'GET',
          headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
        }
      );
      if (mvnRes.ok) {
        const mvnData = (await mvnRes.json()) as {
          response?: { docs?: Array<{ latestVersion?: string }> };
        };
        const latest = mvnData?.response?.docs?.[0]?.latestVersion?.trim();
        if (latest && latest.length > 0) {
          return latest;
        }
      }
    } catch {
      // Fallback below
    }

    return FALLBACK_KOTLIN_VERSION;
  }

  /**
   * Fetches the latest published version of `hosteday_python` from PyPI.
   */
  public async fetchLatestPyPiVersion(): Promise<string> {
    try {
      const res = await fetch('https://pypi.org/pypi/hosteday_python/json', {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': USER_AGENT,
        },
      });
      if (!res.ok) {
        return FALLBACK_PYTHON_VERSION;
      }
      const data = (await res.json()) as { info?: { version?: string } };
      const version = data?.info?.version?.trim();
      return version && version.length > 0 ? version : FALLBACK_PYTHON_VERSION;
    } catch {
      return FALLBACK_PYTHON_VERSION;
    }
  }

  private async rewriteStarterManifestVersions(
    workspaceRoot: string,
    platform: ConfigTargetPlatform
  ): Promise<void> {
    if (platform === 'flutter') {
      const pubspecPath = path.join(workspaceRoot, 'pubspec.yaml');
      if (!fs.existsSync(pubspecPath)) {
        return;
      }
      const latestVersion = await this.fetchLatestPubVersion();
      const raw = await fs.promises.readFile(pubspecPath, 'utf8');
      // Replace local `hosteday_flutter:\n    path: ../` while preserving YAML indentation
      const updated = raw.replace(
        /^([ \t]*)hosteday_flutter:\s*\r?\n[ \t]+path:\s*\.\.\/?[^\r\n]*/m,
        `$1hosteday_flutter: ^${latestVersion}`
      );
      if (updated !== raw) {
        await fs.promises.writeFile(pubspecPath, updated, 'utf8');
      }
      return;
    }

    if (platform === 'kotlin') {
      const latestVersion = await this.fetchLatestKotlinVersion();
      const gradleCandidates = [
        path.join(workspaceRoot, 'build.gradle.kts'),
        path.join(workspaceRoot, 'app', 'build.gradle.kts'),
        path.join(workspaceRoot, 'build.gradle'),
        path.join(workspaceRoot, 'app', 'build.gradle'),
      ];
      for (const gradlePath of gradleCandidates) {
        if (!fs.existsSync(gradlePath)) {
          continue;
        }
        const raw = await fs.promises.readFile(gradlePath, 'utf8');
        let updated = raw.replace(
          /implementation\(\s*project\(\s*["']:hosteday-([a-z0-9-]+)["']\s*\)\s*\)/g,
          `implementation("com.hosteday:hosteday-$1:${latestVersion}")`
        );
        updated = updated.replace(
          /(com\.hosteday:hosteday-[a-z0-9-]+:)[^"'\s)]+/g,
          `$1${latestVersion}`
        );
        updated = updated.replace(
          /(com\.github\.mustafa3max:hosteday-kotlin:)[^"'\s)]+/g,
          `$1v${latestVersion}`
        );
        if (updated !== raw) {
          await fs.promises.writeFile(gradlePath, updated, 'utf8');
        }
      }
      return;
    }

    // Python / Web (hosteday_python)
    const latestVersion = await this.fetchLatestPyPiVersion();
    const reqPath = path.join(workspaceRoot, 'requirements.txt');
    if (fs.existsSync(reqPath)) {
      const raw = await fs.promises.readFile(reqPath, 'utf8');
      const updated = /^hosteday[_-]python.*$/im.test(raw)
        ? raw.replace(/^hosteday[_-]python.*$/im, `hosteday_python>=${latestVersion}`)
        : `${raw.replace(/\s*$/, '')}\nhosteday_python>=${latestVersion}\n`;
      if (updated !== raw) {
        await fs.promises.writeFile(reqPath, updated, 'utf8');
      }
    }

    const pyprojectPath = path.join(workspaceRoot, 'pyproject.toml');
    if (fs.existsSync(pyprojectPath)) {
      const raw = await fs.promises.readFile(pyprojectPath, 'utf8');
      const updated = raw.replace(
        /(["'])hosteday[_-]python(?:[><=!~][^"']*)?(\[[^\]]+\])?(?:[><=!~][^"']*)?\1/g,
        (_m, quote: string, extras: string | undefined) =>
          `${quote}hosteday_python${extras ?? ''}>=${latestVersion}${quote}`
      );
      if (updated !== raw) {
        await fs.promises.writeFile(pyprojectPath, updated, 'utf8');
      }
    }
  }

  private async wipeDirectoryContents(dirPath: string): Promise<void> {
    const entries = await fs.promises.readdir(dirPath);
    for (const name of entries) {
      const fullPath = path.join(dirPath, name);
      await fs.promises.rm(fullPath, { recursive: true, force: true });
    }
  }

  private findEntryFile(
    workspaceRoot: string,
    platform: ConfigTargetPlatform
  ): string | null {
    const candidates: string[] =
      platform === 'flutter'
        ? ['lib/main.dart', 'lib/app.dart']
        : platform === 'kotlin'
          ? [
              'src/main/java/com/hosteday/sdk/sample/MainActivity.kt',
              'app/src/main/java/MainActivity.kt',
              'build.gradle.kts',
            ]
          : ['app/main.py', 'main.py', 'fastapi_integration.py', 'full_sdk_demo.py'];

    for (const rel of candidates) {
      const abs = path.join(workspaceRoot, rel);
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
        return abs;
      }
    }

    // Fallback: search shallowly for MainActivity.kt or main.py
    const targetName =
      platform === 'flutter'
        ? 'main.dart'
        : platform === 'kotlin'
          ? 'MainActivity.kt'
          : 'main.py';

    return this.findFileRecursive(workspaceRoot, targetName, 4);
  }

  private findFileRecursive(
    dir: string,
    fileName: string,
    maxDepth: number
  ): string | null {
    if (maxDepth < 0) {
      return null;
    }
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isFile() && entry.name === fileName) {
          return path.join(dir, entry.name);
        }
      }
      for (const entry of entries) {
        if (
          entry.isDirectory() &&
          !entry.name.startsWith('.') &&
          entry.name !== 'node_modules' &&
          entry.name !== 'build'
        ) {
          const found = this.findFileRecursive(
            path.join(dir, entry.name),
            fileName,
            maxDepth - 1
          );
          if (found) {
            return found;
          }
        }
      }
    } catch {
      return null;
    }
    return null;
  }

  private humanizeExampleName(raw: string): string {
    return raw
      .split(/[-_]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
  }
}
