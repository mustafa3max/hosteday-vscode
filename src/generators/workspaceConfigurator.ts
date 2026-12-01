import { t as tr } from '../localization/i18n';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  ConfigTargetPlatform,
  DetectedProjectType,
  IdeEnvironment,
  IdeEnvironmentConfig,
  IdeFirebaseFiles,
  PlatformConfigSyncResult,
  PlatformPrerequisiteCheck,
  SkippedConfigEntry,
  WorkspaceConfigResult,
} from '../types/hosteday';
import { fileChangePreview, PlannedFileChange } from './fileChangePreview';

/**
 * Auto-detects the workspace project type (Flutter, Kotlin/Android, Python, or Web/General)
 * and places official Hosteday SDK & Firebase configuration files strictly inside
 * existing project folders (No Auto-Mkdir policy).
 */
export class WorkspaceConfigurator {
  /**
   * Returns the explicitly selected project type (`flutter` | `kotlin` | `python` | `web`),
   * or `null` if neither the workspace target nor the user's default target is selected.
   */
  public getSelectedProjectType(
    workspaceFolder?: vscode.WorkspaceFolder
  ): ConfigTargetPlatform | null {
    const folder = workspaceFolder ?? vscode.workspace.workspaceFolders?.[0];
    const workspaceType = vscode.workspace
      .getConfiguration('hosteday', folder?.uri)
      .get<string>('projectType', '')
      .trim()
      .toLowerCase();
    const raw =
      workspaceType ||
      vscode.workspace
        .getConfiguration('hosteday')
        .get<string>('defaultProjectType', '')
        .trim()
        .toLowerCase();

    if (raw === 'flutter' || raw === 'kotlin' || raw === 'python' || raw === 'web') {
      return raw;
    }
    return null;
  }

  /**
   * Resolves the effective project type, honoring the explicit workspace target,
   * then the user's default target, before falling back to auto-detection.
   */
  public resolveProjectType(workspaceFolder: vscode.WorkspaceFolder): DetectedProjectType {
    const selected = this.getSelectedProjectType(workspaceFolder);
    if (selected === 'flutter' || selected === 'kotlin' || selected === 'python') {
      return selected;
    }
    if (selected === 'web') {
      return 'general';
    }
    return this.detectProjectType(workspaceFolder.uri.fsPath);
  }

  /**
   * Downloads and places ONLY `hosteday_config.json` (HostedayOptionKeys) into the
   * natural directory for the explicitly selected language/platform (strict No Auto-Mkdir).
   */
  public async fetchHostedayConfigOnly(
    workspaceFolder: vscode.WorkspaceFolder,
    environment: IdeEnvironment,
    config: IdeEnvironmentConfig
  ): Promise<PlatformConfigSyncResult | null> {
    const platform = this.getSelectedProjectType(workspaceFolder);
    if (!platform) {
      await this.promptSelectProjectTypeFirst();
      return null;
    }

    const workspaceRoot = workspaceFolder.uri.fsPath;
    const placedFiles: string[] = [];
    const skippedFiles: SkippedConfigEntry[] = [];
    const changes: PlannedFileChange[] = [];
    const canonicalJson = this.buildCanonicalConfigJson(environment, config);
    const formattedJson = `${JSON.stringify(canonicalJson, null, 2)}\n`;

    switch (platform) {
      case 'flutter': {
        const assetsDir = path.join(workspaceRoot, 'assets');
        changes.push({
          path: path.join(assetsDir, 'hosteday_config.json'),
          content: formattedJson,
        });
        placedFiles.push('assets/hosteday_config.json');
        break;
      }

      case 'kotlin': {
        const mainDir = path.join(workspaceRoot, 'app', 'src', 'main');
        if (this.dirExists(mainDir)) {
          const assetsDir = path.join(mainDir, 'assets');
          changes.push({
            path: path.join(assetsDir, 'hosteday_config.json'),
            content: formattedJson,
          });
          placedFiles.push('app/src/main/assets/hosteday_config.json');
        } else {
          skippedFiles.push({
            path: 'app/src/main/assets/hosteday_config.json',
            reason: tr("directory \"app/src/main/\" does not exist"),
          });
        }
        break;
      }

      case 'python':
      case 'web':
      default: {
        this.writeIntoExistingDir(
          workspaceRoot,
          '',
          'hosteday_config.json',
          formattedJson,
          changes,
          placedFiles,
          skippedFiles
        );
        break;
      }
    }

    const applied = await fileChangePreview.previewAndApply(workspaceRoot, changes);
    if (!applied) {
      return null;
    }

    return {
      platform,
      environmentId: environment.id,
      placedFiles,
      skippedFiles,
    };
  }

  /**
   * Downloads and places platform-specific Firebase files (`google-services.json`,
   * `GoogleService-Info.plist`, `firebase-config.json`, `firebase-messaging-sw.js`)
   * strictly inside existing project folders (No Auto-Mkdir).
   */
  public async fetchFirebasePlatformFiles(
    workspaceFolder: vscode.WorkspaceFolder,
    environment: IdeEnvironment,
    config: IdeEnvironmentConfig
  ): Promise<PlatformConfigSyncResult | null> {
    const platform = this.getSelectedProjectType(workspaceFolder);
    if (!platform) {
      await this.promptSelectProjectTypeFirst();
      return null;
    }

    if (platform === 'python') {
      vscode.window.showWarningMessage(
        tr("Firebase client configs apply to Flutter, Kotlin, and Web projects only.")
      );
      return {
        platform,
        environmentId: environment.id,
        placedFiles: [],
        skippedFiles: [
          {
            path: 'firebase',
            reason: tr("Disabled — Firebase client configs apply to Flutter/Kotlin/Web"),
          },
        ],
      };
    }

    const workspaceRoot = workspaceFolder.uri.fsPath;
    const placedFiles: string[] = [];
    const skippedFiles: SkippedConfigEntry[] = [];
    const changes: PlannedFileChange[] = [];
    const firebaseFiles = config.firebase_files ?? null;

    const androidJson = this.resolveAndroidGoogleServices(firebaseFiles);
    const iosPlist =
      firebaseFiles?.ios_google_service_info_plist ??
      firebaseFiles?.google_service_info_plist ??
      null;
    const webJson = this.resolveWebFirebaseConfig(firebaseFiles) ?? this.buildWebFirebaseJsonFromConfig(config);
    const swContent = this.buildFirebaseMessagingSw(config, firebaseFiles);

    if (platform === 'flutter') {
      // 1. Android: android/app/google-services.json or fallback android/google-services.json
      if (androidJson) {
        if (this.dirExists(path.join(workspaceRoot, 'android', 'app'))) {
          this.writeIntoExistingDir(
            workspaceRoot,
            'android/app',
            'google-services.json',
            androidJson,
            changes,
            placedFiles,
            skippedFiles
          );
        } else if (this.dirExists(path.join(workspaceRoot, 'android'))) {
          this.writeIntoExistingDir(
            workspaceRoot,
            'android',
            'google-services.json',
            androidJson,
            changes,
            placedFiles,
            skippedFiles
          );
        } else {
          skippedFiles.push({
            path: 'android/app/google-services.json',
            reason: tr("neither \"android/app/\" nor \"android/\" exists"),
          });
        }
      } else {
        skippedFiles.push({
          path: 'android/app/google-services.json',
          reason: tr("not configured in environment Firebase settings"),
        });
      }

      // 2. iOS: ios/Runner/GoogleService-Info.plist
      if (typeof iosPlist === 'string' && iosPlist.trim().length > 0) {
        this.writeIntoExistingDir(
          workspaceRoot,
          'ios/Runner',
          'GoogleService-Info.plist',
          iosPlist,
          changes,
          placedFiles,
          skippedFiles
        );
      } else {
        skippedFiles.push({
          path: 'ios/Runner/GoogleService-Info.plist',
          reason: tr("not configured in environment Firebase settings"),
        });
      }

      // 3 & 4. Web: web/firebase-config.json & web/firebase-messaging-sw.js
      if (webJson) {
        this.writeIntoExistingDir(
          workspaceRoot,
          'web',
          'firebase-config.json',
          webJson,
          changes,
          placedFiles,
          skippedFiles
        );
      } else {
        skippedFiles.push({
          path: 'web/firebase-config.json',
          reason: tr("web Firebase config not available in environment"),
        });
      }

      if (swContent) {
        this.writeIntoExistingDir(
          workspaceRoot,
          'web',
          'firebase-messaging-sw.js',
          swContent,
          changes,
          placedFiles,
          skippedFiles
        );
      } else {
        skippedFiles.push({
          path: 'web/firebase-messaging-sw.js',
          reason: tr("Firebase web keys not available to populate firebaseConfig"),
        });
      }
    } else if (platform === 'kotlin') {
      if (androidJson) {
        if (this.dirExists(path.join(workspaceRoot, 'app'))) {
          this.writeIntoExistingDir(
            workspaceRoot,
            'app',
            'google-services.json',
            androidJson,
            changes,
            placedFiles,
            skippedFiles
          );
        } else if (this.dirExists(path.join(workspaceRoot, 'android', 'app'))) {
          this.writeIntoExistingDir(
            workspaceRoot,
            'android/app',
            'google-services.json',
            androidJson,
            changes,
            placedFiles,
            skippedFiles
          );
        } else {
          skippedFiles.push({
            path: 'app/google-services.json',
            reason: tr("neither \"app/\" nor \"android/app/\" exists"),
          });
        }
      } else {
        skippedFiles.push({
          path: 'app/google-services.json',
          reason: tr("not configured in environment Firebase settings"),
        });
      }
    } else if (platform === 'web') {
      const targetRelDir = this.dirExists(path.join(workspaceRoot, 'public'))
        ? 'public'
        : '';
      if (webJson) {
        this.writeIntoExistingDir(
          workspaceRoot,
          targetRelDir,
          'firebase-config.json',
          webJson,
          changes,
          placedFiles,
          skippedFiles
        );
      } else {
        skippedFiles.push({
          path: targetRelDir ? `${targetRelDir}/firebase-config.json` : 'firebase-config.json',
          reason: tr("web Firebase config not available in environment"),
        });
      }

      if (swContent) {
        this.writeIntoExistingDir(
          workspaceRoot,
          targetRelDir,
          'firebase-messaging-sw.js',
          swContent,
          changes,
          placedFiles,
          skippedFiles
        );
      } else {
        skippedFiles.push({
          path: targetRelDir
            ? `${targetRelDir}/firebase-messaging-sw.js`
            : 'firebase-messaging-sw.js',
          reason: tr("Firebase web keys not available to populate firebaseConfig"),
        });
      }
    }

    const applied = await fileChangePreview.previewAndApply(workspaceRoot, changes);
    if (!applied) {
      return null;
    }

    return {
      platform,
      environmentId: environment.id,
      placedFiles,
      skippedFiles,
    };
  }

  private async promptSelectProjectTypeFirst(): Promise<void> {
    const action = await vscode.window.showWarningMessage(
      tr("Please select your project language/type first using 'Hosteday: Select Project Language / Type'."),
      tr("Select Project Language / Type")
    );
    if (action === tr("Select Project Language / Type")) {
      await vscode.commands.executeCommand('hosteday.selectProjectType');
    }
  }

  private buildWebFirebaseJsonFromConfig(config: IdeEnvironmentConfig): string | null {
    const fb = this.extractWebFirebaseObject(config, null);
    if (!fb) {
      return null;
    }
    return `${JSON.stringify(fb, null, 2)}\n`;
  }

  private extractWebFirebaseObject(
    config: IdeEnvironmentConfig,
    firebaseFiles: IdeFirebaseFiles | null
  ): Record<string, string> | null {
    const rawWeb =
      firebaseFiles?.firebase_config ??
      firebaseFiles?.web_firebase_config_json ??
      firebaseFiles?.firebase_config_json ??
      null;

    let parsed: Record<string, unknown> = {};
    if (rawWeb && typeof rawWeb === 'object') {
      parsed = rawWeb;
    } else if (typeof rawWeb === 'string' && rawWeb.trim().length > 0) {
      try {
        const obj = JSON.parse(rawWeb) as unknown;
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          parsed = obj as Record<string, unknown>;
        }
      } catch {
        // Fallback to flat config keys
      }
    }

    const pick = (camel: string, flat?: string | null): string => {
      const fromObj = parsed[camel];
      if (typeof fromObj === 'string' && fromObj.trim().length > 0) {
        return fromObj.trim();
      }
      return (flat ?? '').trim();
    };

    const apiKey = pick('apiKey', config.firebase_api_key);
    const authDomain = pick('authDomain', config.firebase_auth_domain);
    const projectId = pick('projectId', config.firebase_project_id);
    const storageBucket = pick('storageBucket', config.firebase_storage_bucket);
    const messagingSenderId = pick(
      'messagingSenderId',
      config.firebase_messaging_sender_id
    );
    const appId = pick('appId', config.firebase_app_id);
    const measurementId = pick('measurementId', config.firebase_measurement_id);

    if (!apiKey && !projectId && !appId) {
      return null;
    }

    const result: Record<string, string> = {
      apiKey,
      authDomain,
      projectId,
      storageBucket,
      messagingSenderId,
      appId,
    };
    if (measurementId) {
      result.measurementId = measurementId;
    }
    return result;
  }

  /**
   * Builds the official Hosteday `firebase-messaging-sw.js` with real project
   * `firebaseConfig` values injected synchronously.
   */
  private buildFirebaseMessagingSw(
    config: IdeEnvironmentConfig,
    firebaseFiles: IdeFirebaseFiles | null
  ): string | null {
    const fb = this.extractWebFirebaseObject(config, firebaseFiles);
    if (!fb) {
      return null;
    }
    const configLiteral = JSON.stringify(fb, null, 2);

    return [
      "importScripts('https://www.gstatic.com/firebasejs/10.13.2/firebase-app-compat.js');",
      "importScripts('https://www.gstatic.com/firebasejs/10.13.2/firebase-messaging-compat.js');",
      '',
      '// 1. Force immediate update and takeover',
      "self.addEventListener('install', function () {",
      '  self.skipWaiting();',
      '});',
      '',
      "self.addEventListener('activate', function (event) {",
      '  event.waitUntil(self.clients.claim());',
      '});',
      '',
      '// 2. Synchronous Firebase initialization (Prevents push event drop race condition)',
      `const firebaseConfig = ${configLiteral};`,
      '',
      'let messaging = null;',
      'try {',
      '  if (!firebase.apps.length) {',
      '    firebase.initializeApp(firebaseConfig);',
      '  }',
      '  messaging = firebase.messaging();',
      '} catch (e) {',
      "  console.error('[firebase-messaging-sw.js] Firebase sync init error:', e);",
      '}',
      '',
      '// 3. Central notification display function',
      'function showNotificationFromPayload(payload) {',
      '  if (!payload) return Promise.resolve();',
      '',
      '  const notif = payload.notification || {};',
      '  const data = payload.data || {};',
      '',
      "  const title = notif.title || data.title || 'Hosteday Notification';",
      "  const body = notif.body || data.body || data.message || '';",
      '',
      "  const notifId = data.id || data.tag || payload.fcmMessageId || payload.message_id || ('hosteday_' + Date.now());",
      '',
      '  const notificationOptions = {',
      '    body: body,',
      "    icon: notif.icon || data.icon || '/icons/Icon-192.png',",
      "    badge: '/favicon.png',",
      '    tag: String(notifId),',
      '    data: data,',
      '    requireInteraction: true,',
      '  };',
      '',
      "  self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clientList) {",
      '    clientList.forEach(function (client) {',
      '      client.postMessage({',
      "        type: 'HOSTEDAY_PUSH_NOTIFICATION',",
      '        title: title,',
      '        body: body,',
      '        payload: payload,',
      '      });',
      '    });',
      '  });',
      '',
      '  return self.registration.showNotification(title, notificationOptions);',
      '}',
      '',
      '// 4. Firebase Background message handler',
      'if (messaging) {',
      '  messaging.onBackgroundMessage(function (payload) {',
      '    return showNotificationFromPayload(payload);',
      '  });',
      '}',
      '',
      '// 5. Fallback push listener for raw Web Push frames',
      "self.addEventListener('push', function (event) {",
      '  let payload = {};',
      '  if (event.data) {',
      '    try {',
      '      payload = event.data.json();',
      '    } catch (e) {',
      '      try {',
      '        payload = {',
      '          notification: {',
      "            title: 'Hosteday Notification',",
      '            body: event.data.text(),',
      '          },',
      '        };',
      '      } catch (_) {}',
      '    }',
      '  }',
      '  event.waitUntil(showNotificationFromPayload(payload));',
      '});',
      '',
      '// 6. Handle notification click',
      "self.addEventListener('notificationclick', function (event) {",
      '  event.notification.close();',
      '  event.waitUntil(',
      "    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clientList) {",
      '      for (let i = 0; i < clientList.length; i++) {',
      '        const client = clientList[i];',
      "        if (client.url && 'focus' in client) {",
      '          return client.focus();',
      '        }',
      '      }',
      '      if (clients.openWindow) {',
      "        return clients.openWindow('/');",
      '      }',
      '    })',
      '  );',
      '});',
      '',
    ].join('\n');
  }

  /**
   * Detects the primary SDK/framework type of the given workspace folder.
   */
  public detectProjectType(workspaceRoot: string): DetectedProjectType {
    if (this.fileExists(path.join(workspaceRoot, 'pubspec.yaml'))) {
      return 'flutter';
    }

    if (
      this.fileExists(path.join(workspaceRoot, 'build.gradle')) ||
      this.fileExists(path.join(workspaceRoot, 'build.gradle.kts')) ||
      this.fileExists(path.join(workspaceRoot, 'app', 'build.gradle')) ||
      this.fileExists(path.join(workspaceRoot, 'app', 'build.gradle.kts'))
    ) {
      return 'kotlin';
    }

    if (
      this.fileExists(path.join(workspaceRoot, 'pyproject.toml')) ||
      this.fileExists(path.join(workspaceRoot, 'requirements.txt')) ||
      this.hasRootPythonFile(workspaceRoot)
    ) {
      return 'python';
    }

    return 'general';
  }

  /**
   * Maps a `DetectedProjectType` to a `ConfigTargetPlatform`.
   */
  public toConfigPlatform(projectType: DetectedProjectType): ConfigTargetPlatform {
    return projectType === 'general' ? 'web' : projectType;
  }

  /**
   * Inspects whether the workspace meets the required marker files and existing
   * target folders for a given platform before running config placement.
   */
  public inspectPlatformPrerequisites(
    workspaceRoot: string,
    platform: ConfigTargetPlatform
  ): PlatformPrerequisiteCheck {
    const missingReasons: string[] = [];
    const existingFolders: string[] = [];
    const missingFolders: string[] = [];

    if (!this.dirExists(workspaceRoot)) {
      return {
        platform,
        ready: false,
        missingReasons: [tr("Workspace folder does not exist")],
        existingFolders: [],
        missingFolders: [workspaceRoot],
      };
    }

    switch (platform) {
      case 'flutter': {
        if (!this.fileExists(path.join(workspaceRoot, 'pubspec.yaml'))) {
          missingReasons.push('pubspec.yaml');
        }
        const candidates = ['lib', 'assets', 'android/app', 'ios/Runner', 'web'];
        for (const relDir of candidates) {
          if (this.dirExists(path.join(workspaceRoot, relDir))) {
            existingFolders.push(`${relDir}/`);
          } else {
            missingFolders.push(`${relDir}/`);
          }
        }
        if (existingFolders.length === 0) {
          missingReasons.push('lib/, assets/, android/app/, ios/Runner/, or web/');
        }
        break;
      }

      case 'kotlin': {
        const hasGradle =
          this.fileExists(path.join(workspaceRoot, 'build.gradle')) ||
          this.fileExists(path.join(workspaceRoot, 'build.gradle.kts')) ||
          this.fileExists(path.join(workspaceRoot, 'app', 'build.gradle')) ||
          this.fileExists(path.join(workspaceRoot, 'app', 'build.gradle.kts'));
        if (!hasGradle) {
          missingReasons.push('build.gradle or build.gradle.kts');
        }
        const candidates = ['app/src/main/assets', 'app'];
        for (const relDir of candidates) {
          if (this.dirExists(path.join(workspaceRoot, relDir))) {
            existingFolders.push(`${relDir}/`);
          } else {
            missingFolders.push(`${relDir}/`);
          }
        }
        if (existingFolders.length === 0) {
          missingReasons.push('app/ or app/src/main/assets/');
        }
        break;
      }

      case 'python': {
        const hasPyMarker =
          this.fileExists(path.join(workspaceRoot, 'pyproject.toml')) ||
          this.fileExists(path.join(workspaceRoot, 'requirements.txt')) ||
          this.hasRootPythonFile(workspaceRoot);
        if (!hasPyMarker) {
          missingReasons.push('pyproject.toml, requirements.txt, or a .py file');
        }
        existingFolders.push('./');
        break;
      }

      case 'web':
      default: {
        if (this.dirExists(path.join(workspaceRoot, 'public'))) {
          existingFolders.push('public/');
        } else {
          existingFolders.push('./');
          missingFolders.push('public/');
        }
        break;
      }
    }

    return {
      platform,
      ready: missingReasons.length === 0,
      missingReasons,
      existingFolders,
      missingFolders,
    };
  }

  /**
   * Fetches and places Hosteday & Firebase config files strictly inside existing
   * directories of the workspace (NEVER creates missing project directories).
   */
  public async fetchAndPlacePlatformConfigs(
    workspaceFolder: vscode.WorkspaceFolder,
    environment: IdeEnvironment,
    config: IdeEnvironmentConfig,
    explicitPlatform?: ConfigTargetPlatform
  ): Promise<PlatformConfigSyncResult | null> {
    const workspaceRoot = workspaceFolder.uri.fsPath;
    const platform =
      explicitPlatform ?? this.toConfigPlatform(this.detectProjectType(workspaceRoot));

    const prereq = this.inspectPlatformPrerequisites(workspaceRoot, platform);
    if (!prereq.ready) {
      return {
        platform,
        environmentId: environment.id,
        placedFiles: [],
        skippedFiles: prereq.missingReasons.map((reason) => ({
          path: platform,
          reason: tr("Missing required prerequisite: {0}", reason),
        })),
      };
    }

    const placedFiles: string[] = [];
    const skippedFiles: SkippedConfigEntry[] = [];
    const changes: PlannedFileChange[] = [];
    const canonicalJson = this.buildCanonicalConfigJson(environment, config);
    const formattedJson = `${JSON.stringify(canonicalJson, null, 2)}\n`;
    const firebaseFiles = config.firebase_files ?? null;

    switch (platform) {
      case 'flutter': {
        const assetsDir = path.join(workspaceRoot, 'assets');
        changes.push({
          path: path.join(assetsDir, 'hosteday_config.json'),
          content: formattedJson,
        });
        placedFiles.push('assets/hosteday_config.json');

        const androidJson = this.resolveAndroidGoogleServices(firebaseFiles);
        if (androidJson) {
          this.writeIntoExistingDir(
            workspaceRoot,
            'android/app',
            'google-services.json',
            androidJson,
            changes,
            placedFiles,
            skippedFiles
          );
        }

        const iosPlist =
          firebaseFiles?.ios_google_service_info_plist ??
          firebaseFiles?.google_service_info_plist ??
          null;
        if (typeof iosPlist === 'string' && iosPlist.trim().length > 0) {
          this.writeIntoExistingDir(
            workspaceRoot,
            'ios/Runner',
            'GoogleService-Info.plist',
            iosPlist,
            changes,
            placedFiles,
            skippedFiles
          );
        }

        const webJson = this.resolveWebFirebaseConfig(firebaseFiles);
        if (webJson) {
          this.writeIntoExistingDir(
            workspaceRoot,
            'web',
            'firebase-config.json',
            webJson,
            changes,
            placedFiles,
            skippedFiles
          );
        }
        break;
      }

      case 'kotlin': {
        const mainDir = path.join(workspaceRoot, 'app', 'src', 'main');
        if (this.dirExists(mainDir)) {
          const assetsDir = path.join(mainDir, 'assets');
          changes.push({
            path: path.join(assetsDir, 'hosteday_config.json'),
            content: formattedJson,
          });
          placedFiles.push('app/src/main/assets/hosteday_config.json');
        } else {
          skippedFiles.push({
            path: 'app/src/main/assets/hosteday_config.json',
            reason: tr("directory \"app/src/main/\" does not exist"),
          });
        }

        const androidJson = this.resolveAndroidGoogleServices(firebaseFiles);
        if (androidJson) {
          this.writeIntoExistingDir(
            workspaceRoot,
            'app',
            'google-services.json',
            androidJson,
            changes,
            placedFiles,
            skippedFiles
          );
        }
        break;
      }

      case 'python': {
        this.writeIntoExistingDir(
          workspaceRoot,
          '',
          'hosteday_config.json',
          formattedJson,
          changes,
          placedFiles,
          skippedFiles
        );

        const envPath = path.join(workspaceRoot, '.env');
        if (this.fileExists(envPath)) {
          changes.push({
            path: envPath,
            content: this.getUpdatedPythonEnvFile(envPath, environment, config),
          });
          placedFiles.push('.env');
        } else {
          const choice = await vscode.window.showInformationMessage(
            tr("No .env file found in workspace root. Create .env with HOSTEDAY_* variables?"),
            tr("Create .env"),
            tr("Skip .env")
          );
          if (choice === tr("Create .env")) {
            changes.push({
              path: envPath,
              content: this.getUpdatedPythonEnvFile(envPath, environment, config),
            });
            placedFiles.push('.env');
          } else {
            skippedFiles.push({
              path: '.env',
              reason: tr("Skipped (.env does not exist in workspace root)"),
            });
          }
        }

        const webJson = this.resolveWebFirebaseConfig(firebaseFiles);
        if (webJson) {
          this.writeIntoExistingDir(
            workspaceRoot,
            '',
            'firebase-config.json',
            webJson,
            changes,
            placedFiles,
            skippedFiles
          );
        }
        break;
      }

      case 'web':
      default: {
        const targetRelDir = this.dirExists(path.join(workspaceRoot, 'public'))
          ? 'public'
          : '';
        this.writeIntoExistingDir(
          workspaceRoot,
          targetRelDir,
          'hosteday_config.json',
          formattedJson,
          changes,
          placedFiles,
          skippedFiles
        );

        const webJson = this.resolveWebFirebaseConfig(firebaseFiles);
        if (webJson) {
          this.writeIntoExistingDir(
            workspaceRoot,
            targetRelDir,
            'firebase-config.json',
            webJson,
            changes,
            placedFiles,
            skippedFiles
          );
        }
        break;
      }
    }

    const applied = await fileChangePreview.previewAndApply(workspaceRoot, changes);
    if (!applied) {
      return null;
    }

    return {
      platform,
      environmentId: environment.id,
      placedFiles,
      skippedFiles,
    };
  }

  /**
   * Links the workspace to the selected environment (`hosteday.linkedEnvironmentId`)
   * and writes ONLY the canonical `hosteday_config.json` into its platform location
   * (auto-creating `assets/` for Flutter and `app/src/main/assets/` for Kotlin).
   */
  public async linkWorkspaceEnvironment(
    workspaceFolder: vscode.WorkspaceFolder,
    environment: IdeEnvironment,
    config: IdeEnvironmentConfig,
    saveLinkedIdInSettings = true
  ): Promise<WorkspaceConfigResult | null> {
    const workspaceRoot = workspaceFolder.uri.fsPath;
    const projectType = this.resolveProjectType(workspaceFolder);
    const platform = this.toConfigPlatform(projectType);

    const placedFiles: string[] = [];
    const skippedFiles: SkippedConfigEntry[] = [];
    const changes: PlannedFileChange[] = [];
    const canonicalJson = this.buildCanonicalConfigJson(environment, config);
    const formattedJson = `${JSON.stringify(canonicalJson, null, 2)}\n`;

    if (platform === 'flutter') {
      const assetsDir = path.join(workspaceRoot, 'assets');
      changes.push({
        path: path.join(assetsDir, 'hosteday_config.json'),
        content: formattedJson,
      });
      placedFiles.push('assets/hosteday_config.json');
    } else if (platform === 'kotlin') {
      const mainDir = path.join(workspaceRoot, 'app', 'src', 'main');
      if (this.dirExists(mainDir)) {
        const assetsDir = path.join(mainDir, 'assets');
        changes.push({
          path: path.join(assetsDir, 'hosteday_config.json'),
          content: formattedJson,
        });
        placedFiles.push('app/src/main/assets/hosteday_config.json');
      } else {
        skippedFiles.push({
          path: 'app/src/main/assets/hosteday_config.json',
          reason: tr("directory \"app/src/main/\" does not exist"),
        });
      }
    } else {
      this.writeIntoExistingDir(
        workspaceRoot,
        '',
        'hosteday_config.json',
        formattedJson,
        changes,
        placedFiles,
        skippedFiles
      );
    }

    const applied = await fileChangePreview.previewAndApply(workspaceRoot, changes);
    if (!applied) {
      return null;
    }

    let linkedInSettings = false;
    if (saveLinkedIdInSettings) {
      await vscode.workspace
        .getConfiguration('hosteday', workspaceFolder.uri)
        .update('linkedEnvironmentId', environment.id, vscode.ConfigurationTarget.Workspace);
      linkedInSettings = true;
    }

    return {
      projectType,
      environmentId: environment.id,
      createdFiles: placedFiles,
      skippedFiles,
      linkedInSettings,
    };
  }

  /**
   * Builds the canonical `hosteday_config.json` object strictly following
   * `HostedayOptionKeys` across `hosteday_flutter`, `hosteday_kotlin`, and `hosteday_python`.
   */
  public buildCanonicalConfigJson(
    environment: IdeEnvironment,
    config: IdeEnvironmentConfig
  ): Record<string, unknown> {
    const projectDomain =
      config.project_domain || environment.project_domain || environment.domain || '';
    const apiBaseUrl =
      config.api_base_url ||
      config.base_url ||
      environment.api_base_url ||
      (projectDomain ? `https://${projectDomain}` : '');

    const realtimeScheme = (config.realtime_scheme || 'wss').toLowerCase();
    const realtimePort =
      typeof config.realtime_port === 'number'
        ? config.realtime_port
        : realtimeScheme === 'wss'
          ? 443
          : 80;

    const features = {
      push_notifications:
        config.features?.push_notifications ??
        environment.features?.push_notifications ??
        config.notifications_enabled ??
        true,
      realtime_websockets:
        config.features?.realtime_websockets ??
        environment.features?.realtime_websockets ??
        Boolean(config.realtime_host && config.realtime_app_key),
      ...(environment.features ?? {}),
      ...(config.features ?? {}),
    };

    const output: Record<string, unknown> = {
      app_name: config.app_name || environment.name,
      slug: config.slug || environment.slug || this.slugify(environment.name),
      environment_id: config.environment_id || environment.id,
      project_domain: projectDomain,
      api_base_url: apiBaseUrl,
      project_api_key: config.project_api_key ?? '',
      realtime_app_key: config.realtime_app_key ?? '',
      realtime_host: config.realtime_host ?? '',
      realtime_scheme: realtimeScheme,
      realtime_port: realtimePort,
      realtime_channel:
        config.realtime_channel ||
        config.ws_channel ||
        `environment.${config.environment_id || environment.id}`,
      notifications_enabled: config.notifications_enabled ?? features.push_notifications,
      jobs_enabled: config.jobs_enabled ?? true,
      features,
    };

    if (config.api_token_header) {
      output.api_token_header = config.api_token_header;
    }
    if (config.default_notification_topic) {
      output.default_notification_topic = config.default_notification_topic;
    }
    if (config.jobs_path) {
      output.jobs_path = config.jobs_path;
    }

    const firebaseEntries: Array<[string, string | null | undefined]> = [
      ['firebase_api_key', config.firebase_api_key],
      ['firebase_app_id', config.firebase_app_id],
      ['firebase_messaging_sender_id', config.firebase_messaging_sender_id],
      ['firebase_project_id', config.firebase_project_id],
      ['firebase_vapid_key', config.firebase_vapid_key],
      ['firebase_auth_domain', config.firebase_auth_domain],
      ['firebase_storage_bucket', config.firebase_storage_bucket],
      ['firebase_measurement_id', config.firebase_measurement_id],
    ];

    for (const [key, value] of firebaseEntries) {
      if (value && value.trim().length > 0) {
        output[key] = value.trim();
      }
    }

    return output;
  }

  /**
   * Formats a concise report of placed and skipped configuration files.
   */
  public formatSyncSummary(result: PlatformConfigSyncResult): string {
    const parts: string[] = [];
    if (result.placedFiles.length > 0) {
      parts.push(tr("Placed ({0}): {1}", result.placedFiles.length, result.placedFiles.join(', ')));
    } else {
      parts.push(tr("No files were written"));
    }
    if (result.skippedFiles.length > 0) {
      const skippedText = result.skippedFiles
        .map((s) => `${s.path} (${s.reason})`)
        .join('; ');
      parts.push(tr("Skipped: {0}", skippedText));
    }
    return parts.join(' | ');
  }

  private writeIntoExistingDir(
    workspaceRoot: string,
    relDir: string,
    fileName: string,
    content: string,
    changes: PlannedFileChange[],
    placedFiles: string[],
    skippedFiles: SkippedConfigEntry[]
  ): void {
    const targetDir = relDir ? path.join(workspaceRoot, relDir) : workspaceRoot;
    const displayRel = relDir ? `${relDir}/${fileName}` : fileName;

    if (!this.dirExists(targetDir)) {
      skippedFiles.push({
        path: displayRel,
        reason: tr("directory \"{0}/\" does not exist", relDir),
      });
      return;
    }

    changes.push({ path: path.join(targetDir, fileName), content });
    placedFiles.push(displayRel);
  }

  private resolveAndroidGoogleServices(
    firebaseFiles: IdeFirebaseFiles | null
  ): string | null {
    const raw =
      firebaseFiles?.android_google_services_json ??
      firebaseFiles?.google_services_json ??
      null;
    return this.stringifyJsonContent(raw);
  }

  private resolveWebFirebaseConfig(
    firebaseFiles: IdeFirebaseFiles | null
  ): string | null {
    const raw =
      firebaseFiles?.firebase_config ??
      firebaseFiles?.web_firebase_config_json ??
      firebaseFiles?.firebase_config_json ??
      null;
    return this.stringifyJsonContent(raw);
  }

  private stringifyJsonContent(
    raw: string | Record<string, unknown> | null | undefined
  ): string | null {
    if (!raw) {
      return null;
    }
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      return trimmed.length > 0 ? `${trimmed}\n` : null;
    }
    return `${JSON.stringify(raw, null, 2)}\n`;
  }

  private getUpdatedPythonEnvFile(
    envPath: string,
    environment: IdeEnvironment,
    config: IdeEnvironmentConfig
  ): string {
    const canonical = this.buildCanonicalConfigJson(environment, config);
    const envEntries: Array<[string, string]> = [
      ['HOSTEDAY_APP_NAME', String(canonical.app_name ?? '')],
      ['HOSTEDAY_SLUG', String(canonical.slug ?? '')],
      ['HOSTEDAY_ENVIRONMENT_ID', String(canonical.environment_id ?? '')],
      ['HOSTEDAY_PROJECT_DOMAIN', String(canonical.project_domain ?? '')],
      ['HOSTEDAY_API_BASE_URL', String(canonical.api_base_url ?? '')],
      ['HOSTEDAY_PROJECT_API_KEY', String(canonical.project_api_key ?? '')],
      ['HOSTEDAY_REALTIME_APP_KEY', String(canonical.realtime_app_key ?? '')],
      ['HOSTEDAY_REALTIME_HOST', String(canonical.realtime_host ?? '')],
      ['HOSTEDAY_REALTIME_SCHEME', String(canonical.realtime_scheme ?? 'wss')],
      ['HOSTEDAY_REALTIME_PORT', String(canonical.realtime_port ?? 443)],
      ['HOSTEDAY_REALTIME_CHANNEL', String(canonical.realtime_channel ?? '')],
      ['HOSTEDAY_NOTIFICATIONS_ENABLED', String(Boolean(canonical.notifications_enabled))],
      ['HOSTEDAY_JOBS_ENABLED', String(Boolean(canonical.jobs_enabled))],
      ['HOSTEDAY_FEATURES', JSON.stringify(canonical.features ?? {})],
    ];

    const existingLines = this.fileExists(envPath)
      ? fs.readFileSync(envPath, 'utf8').split(/\r?\n/)
      : [];

    const updatedKeys = new Set<string>();
    const resultLines = existingLines.map((line) => {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=/);
      if (!match) {
        return line;
      }
      const key = match[1];
      const replacement = envEntries.find(([k]) => k === key);
      if (!replacement) {
        return line;
      }
      updatedKeys.add(key);
      return `${key}=${this.formatEnvValue(replacement[1])}`;
    });

    const missingEntries = envEntries.filter(([key]) => !updatedKeys.has(key));
    if (missingEntries.length > 0) {
      if (resultLines.length > 0 && resultLines[resultLines.length - 1].trim() !== '') {
        resultLines.push('');
      }
      resultLines.push('# Hosteday Cloud Configuration');
      for (const [key, value] of missingEntries) {
        resultLines.push(`${key}=${this.formatEnvValue(value)}`);
      }
    }

    const content = `${resultLines.join('\n').replace(/\n+$/, '')}\n`;
    return content;
  }

  private formatEnvValue(value: string): string {
    if (value === '') {
      return '';
    }
    if (/[\s"'#={}]/.test(value)) {
      return `'${value.replace(/'/g, "\\'")}'`;
    }
    return value;
  }

  private hasRootPythonFile(workspaceRoot: string): boolean {
    try {
      const entries = fs.readdirSync(workspaceRoot);
      return entries.some((name) => name.endsWith('.py'));
    } catch {
      return false;
    }
  }

  private dirExists(dirPath: string): boolean {
    try {
      return fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory();
    } catch {
      return false;
    }
  }

  private fileExists(filePath: string): boolean {
    try {
      return fs.existsSync(filePath) && fs.statSync(filePath).isFile();
    } catch {
      return false;
    }
  }

  private slugify(input: string): string {
    return input
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }
}
