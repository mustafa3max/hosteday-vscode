# Hosteday for VS Code (`hosteday-vscode`)

The official Visual Studio Code extension for **Hosteday** (`https://hosteday.com` | Control Plane: `https://dash.hosteday.com`). Connect your IDE directly to your Hosteday environments to scaffold full starter projects, inspect live database schemas & dynamic routes, test REST APIs in-editor, get live IntelliSense & Hover Docs, and stream realtime WebSocket channels.

---

## Features

### First-Run Setup
- Sign in from the sidebar, choose an environment, and link it to the workspace.
- Linking verifies access by loading the environment schema and reports the number of tables available.
- The sidebar guides you to select an SDK Target and points out the schema, code generation, and API Playground actions.

### 1. Secure Authentication & Origin Lock
- **One-Click Browser Sign-In (`Hosteday: Sign In`):** Opens `https://dash.hosteday.com/ide/connect` with a cryptographic CSRF `state` token and automatically detects your editor URI scheme (`vscode`, `vscode-insiders`, `cursor`, `windsurf`).
- **Remote / SSH / Codespaces (`Hosteday: Sign In with Access Token`):** Paste an IDE access token verified via `GET /api/ide/me`.
- **Encrypted SecretStorage & Origin Lock:** All credentials live exclusively in VS Code `SecretStorage` and are only transmitted over HTTPS to `dash.hosteday.com` or `*.hosteday.com`.

### 2. Environments, Schema & Dynamic Routes Explorer
Open the **Hosteday** sidebar to:
- Select your workspace **SDK Target** (`Flutter`, `Kotlin (Android)`, `Python`, `Web`).
- Browse all owned and team environments with role badges (`owner`, `admin`, `developer`), status, and `(Linked)` indicator.
- Expand an environment, then expand **Tables & Schema** to inspect table names, columns, SQL types, primary keys, nullability, and **Dynamic Routes** (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`). This browses schema metadata; it does not display database row contents.
- Environment schemas can be browsed while signed in even without an open workspace. Linking an environment or creating a starter project requires a workspace folder.

### 3. Create Full Starter Project from Official GitHub Examples
After selecting your **SDK Target**, click **Create Full Starter Project** (`$(rocket)`) in the sidebar:
- Fetches official starter examples live from `mustafa3max/hosteday-flutter`, `mustafa3max/hosteday-kotlin`, and `mustafa3max/hosteday-python`.
- Automatically resolves the latest published SDK version from **pub.dev**, **JitPack / Maven Central**, and **PyPI** and updates `pubspec.yaml`, `build.gradle.kts`, `requirements.txt`, or `pyproject.toml`.
- Previews new and modified files in VS Code Diff editors and requires explicit approval before applying them.
- Existing workspace files are never wiped; optional backups and a guarded Undo action are available for generated changes.
- Automatically injects live `hosteday_config.json` and Firebase files when linked to an environment.

### 4. Unified `Hosteday >` Context Submenus & Config / Firebase Sync
- **Explorer (`Right-click > Hosteday`):**
  - `Download Config (hosteday_config.json)` — writes canonical `HostedayOptionKeys` JSON into `assets/hosteday_config.json` (Flutter, auto-creating `assets/` if missing), `app/src/main/assets/hosteday_config.json` (Kotlin), or workspace root (Python/Web).
  - `Setup Firebase Files (Android / iOS / Web)` — places `google-services.json`, `GoogleService-Info.plist`, `firebase-config.json`, and `firebase-messaging-sw.js` (with real project `firebaseConfig` injected) strictly inside existing platform directories.
  - `New Component / Feature...` — scaffolds official Bootstrap/Initializer services, `BaseHostedayController`, Auth Services, Realtime Managers, and full Table Feature Modules with One-Time Creation protection.
- **Editor (`Right-click > Hosteday` or `Ctrl+Alt+H` / `Cmd+Alt+H`):**
  - Strictly scoped to the active `.dart`, `.kt`, or `.py` file role (`editor_entrypoint` vs `editor_code_file`), including SDK initialization, full table module scaffolding, Auth/Realtime snippets, and **Schema Drift Detector**.

### 5. In-Editor REST API Playground
Launch **Hosteday: Open API Playground** from the sidebar or right-click any Environment, Table, or Route:
- Executes live requests in the Extension Host (no CORS limits, Origin Lock enforced, `X-Api-Token` kept off the Webview).
- Schema-aware JSON payload auto-fill with smart `user_id` ownership handling, Laravel bracket-syntax filter builder (`filters[column]=value`), and quick tenant login (`POST /api/auth/login`).
- Syntax-highlighted JSON response viewer with status, latency (`ms`), size, `Copy Response JSON`, and `Copy as SDK Code`.

### 6. API Model Generator
Open **Generate Models** from an Environment or transfer a response from API Playground:
- Paste JSON or transfer the current Playground response, then set the model name, target language, and output directory.
- Database tables support **Structure** (default), **Index** (the paginated `data.data` record list), and **Show** (the record inside `data`). Each mode has an editable JSON document per table; the response examples are local generation inputs, not live API data.
- Generates model classes and serialization code with the bundled `quicktype-core` engine. The available language list comes from the bundled engine and includes Dart, PHP, TypeScript, JavaScript, Python, Java, Kotlin, C#, Go, Swift, Rust, and other supported targets.
- Generation runs in a worker so large inputs do not block the Extension Host. JSON input is validated and bounded before generation.
- Preview every generated file in VS Code Diff editors before applying changes. Existing files are never overwritten without approval; optional backups and guarded Undo use the same safe-generation workflow as other generators.
- The generator follows the VS Code Arabic or English locale and switches to RTL for Arabic.
- JSON is processed locally by the extension and is not sent to Hosteday or another service.

### 7. Smart IntelliSense & Hover Docs
Across **Dart, Kotlin, Python, TypeScript, and JavaScript**:
- Autocompletes table and route names inside `Hosteday.client.index / show / create / update / delete` and `Hosteday.http.*`.
- Autocompletes column names and SQL types inside `filters` and `body` blocks.
- Shows formatted Markdown schema & dynamic route cards on hover over any table name string.

### 8. Realtime WebSocket Channel Monitor
Run **Hosteday: Listen to Realtime Channel** to connect directly to Laravel Reverb / Pusher v7 (`wss://{realtime_host}:{realtime_port}/app/{realtime_app_key}`), maintain 120s heartbeats, and stream formatted JSON events into **Output → Hosteday Realtime**.
- Interrupted connections are retried with exponential backoff and stop after five attempts.

### Safe Generation & Diagnostics
- Generated code and configuration changes open in native VS Code Diff editors before application. Existing files are changed only after explicit approval.
- Optional backups preserve replaced files; Undo refuses to revert files that changed after generation.
- API, schema, generation, and Realtime failures include actionable messages, with sanitized technical details in `Output > HosteDay`.

---

## Extension Settings

| Setting | Default | Scope | Description |
| :--- | :--- | :--- | :--- |
| `hosteday.dashboardUrl` | `"https://dash.hosteday.com"` | Window | Base URL of the Hosteday Control Plane dashboard. |
| `hosteday.linkedEnvironmentId` | `""` | Resource | ID of the Hosteday environment linked to the current workspace. |
| `hosteday.projectType` | `""` | Resource | Explicitly selected project language/type (`flutter`, `kotlin`, `python`, `web`). |

---

## Development & Packaging

```bash
npm ci
npm run compile
npx tsc --noEmit
npm test
npm run test:watch
npx @vscode/vsce package
```

## License

MIT © Hosteday
