# Changelog

All notable changes to **Hosteday for VS Code** (`hosteday-vscode`) are documented in this file.

## [1.1.3] - 2026-12-16

- Add automated Visual Studio Marketplace publishing through GitHub Actions.
- Enable secure publishing authentication using Trusted Publishing and OpenID Connect (OIDC).

## [1.1.2] - 2026-12-16

- Add a dedicated Developer section to each environment in the workspace explorer.
- Add remote log explorer with directory navigation, file names, sizes, and modification information.
- Open remote log files directly in VS Code using read-only virtual documents.
- Add log severity highlighting for Emergency, Alert, Critical, Error, Warning, Notice, Info, and Debug levels.
- Add log filtering by severity level and text search, preserving multiline entries and stack traces.
- Add a remote log refresh command that reloads the existing editor tab.
- Add remote log file deletion with explicit confirmation and automatic editor tab closure.
- Add dedicated Refresh and Filter actions to the remote log editor toolbar.
- Update the HosteDay activity bar icon resource.

## [1.1.1] - 2026-12-01

- Add behavior tests for authentication/session restore, API and schema responses, generators, Realtime reconnects, subscriptions, onboarding, and extension lifecycle.
- Defer extension activation until a supported view or language is used; avoid API requests during activation.
- Add first-run guidance, environment connection verification, expired-session cleanup, and Arabic/English actionable diagnostics.
- Preview generated and synchronized files in VS Code Diff editors, require explicit approval, support optional backups and guarded undo, and never wipe existing workspace contents.
- Bundle Quicktype as an offline API Model Generator with Structure, Index, and Show modes, worker-based generation for the engine's supported languages, and safe VS Code Diff previews for Playground responses or pasted JSON.
- Keep language switching available when VS Code has not reloaded updated settings, with a persistent-storage fallback; include the bilingual interface, language toolbar icon, and simplified project/configuration actions.

## [1.1.0] - 2026-11-29

- Add subscription plan cards in a dedicated Webview, with annual pricing and secure browser checkout through the existing authenticated API client.
- Add Arabic and English translations, RTL support, loading and error states, and duplicate checkout request protection.
- Apply HosteDay light and dark palettes with automatic VS Code theme updates.

## [1.0.0] - 2026-11-28

### Production Release
- **Secure Control Plane Authentication:** Browser OAuth via `dash.hosteday.com/ide/connect` with CSRF `state` verification and automatic URI scheme detection (`vscode`, `vscode-insiders`, `cursor`, `windsurf`), plus manual Access Token sign-in for SSH/Codespaces. All tokens are stored exclusively in VS Code `SecretStorage` with strict **Origin Lock** enforcement (`https://dash.hosteday.com` & `*.hosteday.com`).
- **Environments, Schema & Dynamic Routes Explorer:** Browse owned and team environments, roles, tables, SQL column types, and per-table dynamic routes (`GET/POST/PUT/PATCH/DELETE`).
- **Create Full Starter Project from Official GitHub Examples:** Clone official Flutter (`mustafa3max/hosteday-flutter`), Kotlin (`mustafa3max/hosteday-kotlin`), and Python/Web (`mustafa3max/hosteday-python`) starter projects into an empty workspace with live registry version resolution (`pub.dev`, `JitPack`/`Maven Central`, `PyPI`), strict empty-workspace protection, and automatic config/Firebase injection.
- **Explicit Project SDK Lock & Config/Firebase Sync:** Dedicated `Download Config (hosteday_config.json)` (with automatic `assets/` folder creation) and `Setup Firebase Files (Android / iOS / Web)` (including official `firebase-messaging-sw.js` with injected `firebaseConfig`).
- **Unified `Hosteday` Submenus & Strict Menu Scope Separation:** Clean `Hosteday >` submenus in Explorer and Editor context menus with strict scope isolation (`sidebar_toolbar`, `explorer_files`, `editor_entrypoint`, `editor_code_file`).
- **In-Editor REST API Playground (Webview):** Extension-Host HTTP execution with Origin Lock, schema-aware JSON payload auto-fill (smart `user_id` ownership handling), Laravel bracket-syntax filter builder, quick tenant login (`POST /api/auth/login`), syntax-highlighted JSON viewer, and `Copy as SDK Code`.
- **Smart IntelliSense & Hover Docs:** Live table/route autocompletion, `filters`/`body` column completion, and Markdown schema/routes hover cards across Dart, Kotlin, Python, TypeScript, and JavaScript.
- **Contextual Code Actions & Schema Drift Detector (`Ctrl+Alt+H` / `Cmd+Alt+H`):** Zero-friction language detection, SDK initialization, full table module scaffolding, and live schema drift reporting.
- **Realtime WebSocket Channel Monitor:** Live Laravel Reverb / Pusher v7 event streaming into `Output > Hosteday Realtime` with 120s heartbeats.