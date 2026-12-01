import { t as tr } from '../localization/i18n';
import * as crypto from 'crypto';
import * as vscode from 'vscode';
import { IdeUser, SupportedUriScheme } from '../types/hosteday';

const TOKEN_SECRET_KEY = 'hosteday.ide.accessToken';
const PENDING_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes

interface PendingAuthState {
  readonly state: string;
  readonly createdAt: number;
}

export interface AuthSessionChange {
  readonly isSignedIn: boolean;
  readonly user: IdeUser | null;
}

/**
 * Manages Hosteday Cloud IDE authentication using VS Code SecretStorage,
 * CSRF-protected browser OAuth URI callbacks, and manual Personal Access Token
 * sign-in for SSH/Codespaces environments.
 */
export class SessionManager implements vscode.Disposable {
  private pendingState: PendingAuthState | null = null;
  private currentUser: IdeUser | null = null;
  private readonly sessionEmitter = new vscode.EventEmitter<AuthSessionChange>();

  public readonly onDidChangeSession: vscode.Event<AuthSessionChange> =
    this.sessionEmitter.event;

  constructor(private readonly secrets: vscode.SecretStorage) {}

  /**
   * Initializes authentication state from SecretStorage on extension activation.
   */
  public async initialize(): Promise<boolean> {
    const token = await this.getToken();
    const isSignedIn = Boolean(token);
    await this.updateSignedInContext(isSignedIn);
    return isSignedIn;
  }

  public async getToken(): Promise<string | undefined> {
    const token = await this.secrets.get(TOKEN_SECRET_KEY);
    const trimmed = token?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : undefined;
  }

  public async isSignedIn(): Promise<boolean> {
    return (await this.getToken()) !== undefined;
  }

  public getCurrentUser(): IdeUser | null {
    return this.currentUser;
  }

  public setCurrentUser(user: IdeUser | null): void {
    this.currentUser = user;
  }

  /**
   * Detects the active editor URI scheme (`vscode`, `vscode-insiders`, `cursor`, `windsurf`).
   */
  public detectUriScheme(): SupportedUriScheme {
    const raw = (vscode.env.uriScheme || 'vscode').trim().toLowerCase();
    if (
      raw === 'vscode' ||
      raw === 'vscode-insiders' ||
      raw === 'cursor' ||
      raw === 'windsurf'
    ) {
      return raw;
    }
    return raw || 'vscode';
  }

  /**
   * Returns a human-readable editor/device label for token tracking in the Hosteday dashboard.
   */
  public detectDeviceName(): string {
    const appName = (vscode.env.appName || 'Visual Studio Code').trim();
    const remoteName = vscode.env.remoteName ? ` (${vscode.env.remoteName})` : '';
    return `${appName}${remoteName}`;
  }

  /**
   * Returns the configured Hosteday Control Plane URL without trailing slash.
   */
  public getDashboardUrl(): string {
    const configured = vscode.workspace
      .getConfiguration('hosteday')
      .get<string>('dashboardUrl', 'https://dash.hosteday.com');
    return (configured || 'https://dash.hosteday.com').trim().replace(/\/+$/, '');
  }

  /**
   * Starts the browser-based IDE sign-in flow by opening `/ide/connect` with a
   * fresh cryptographically random CSRF `state` token.
   */
  public async beginBrowserSignIn(): Promise<void> {
    const state = crypto.randomUUID();
    this.pendingState = {
      state,
      createdAt: Date.now(),
    };

    const dashboardUrl = this.getDashboardUrl();
    const deviceName = this.detectDeviceName();
    const scheme = this.detectUriScheme();

    const connectUrl = new URL(`${dashboardUrl}/ide/connect`);
    connectUrl.searchParams.set('state', state);
    connectUrl.searchParams.set('device_name', deviceName);
    connectUrl.searchParams.set('scheme', scheme);

    const opened = await vscode.env.openExternal(vscode.Uri.parse(connectUrl.toString()));
    if (!opened) {
      this.pendingState = null;
      throw new Error(tr("Could not open the Hosteday sign-in page in your default browser."));
    }
  }

  /**
   * Validates and consumes the `/auth-callback?token=...&state=...` URI callback.
   * Rejects missing, expired, or mismatched `state` values to prevent CSRF attacks.
   */
  public async handleAuthCallback(
    uri: vscode.Uri,
    verifyToken: (token: string) => Promise<IdeUser>
  ): Promise<IdeUser> {
    const normalizedPath = uri.path.replace(/\/+$/, '');
    if (normalizedPath !== '/auth-callback') {
      throw new Error(tr("Unsupported callback path: {0}", uri.path));
    }

    const params = new URLSearchParams(uri.query);
    const token = params.get('token')?.trim();
    const returnedState = params.get('state')?.trim();

    if (!returnedState || !this.pendingState) {
      throw new Error(tr("Authentication state is missing or expired. Please start sign-in again."));
    }

    const isExpired = Date.now() - this.pendingState.createdAt > PENDING_STATE_TTL_MS;
    const expectedState = this.pendingState.state;
    // Consume the state immediately (one-time use)
    this.pendingState = null;

    if (isExpired) {
      throw new Error(tr("Authentication request expired. Please start sign-in again."));
    }

    const expectedBuf = Buffer.from(expectedState, 'utf8');
    const returnedBuf = Buffer.from(returnedState, 'utf8');
    const statesMatch =
      expectedBuf.length === returnedBuf.length &&
      crypto.timingSafeEqual(expectedBuf, returnedBuf);

    if (!statesMatch) {
      throw new Error(tr("Authentication state mismatch detected (possible CSRF). Sign-in aborted."));
    }

    if (!token) {
      throw new Error(tr("Authentication callback did not include an access token."));
    }

    return this.storeVerifiedToken(token, verifyToken);
  }

  /**
   * Stores a manually entered access token (useful for SSH / Codespaces / headless setups)
   * after verifying it against `GET /api/ide/me`.
   */
  public async storeVerifiedToken(
    rawToken: string,
    verifyToken: (token: string) => Promise<IdeUser>
  ): Promise<IdeUser> {
    const token = rawToken.trim();
    if (!token) {
      throw new Error(tr("Access token cannot be empty."));
    }

    const user = await verifyToken(token);
    await this.secrets.store(TOKEN_SECRET_KEY, token);
    this.currentUser = user;
    await this.updateSignedInContext(true);
    this.sessionEmitter.fire({ isSignedIn: true, user });
    return user;
  }

  /**
   * Clears the stored token and updates VS Code context.
   */
  public async clearSession(): Promise<void> {
    this.pendingState = null;
    this.currentUser = null;
    await this.secrets.delete(TOKEN_SECRET_KEY);
    await this.updateSignedInContext(false);
    this.sessionEmitter.fire({ isSignedIn: false, user: null });
  }

  private async updateSignedInContext(isSignedIn: boolean): Promise<void> {
    await vscode.commands.executeCommand('setContext', 'hosteday.isSignedIn', isSignedIn);
  }

  public dispose(): void {
    this.sessionEmitter.dispose();
  }
}
