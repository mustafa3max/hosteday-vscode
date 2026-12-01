import * as vscode from 'vscode';
import { HostedayApiError } from '../api/hostedayApiClient';

export class ExtensionErrorReporter implements vscode.Disposable {
  private outputChannel: vscode.OutputChannel | null = null;

  public initialize(context: vscode.ExtensionContext): void {
    this.getOutputChannel();
    context.subscriptions.push(this);
  }

  public getUserMessage(error: unknown, operation: string): string {
    if (error instanceof HostedayApiError) {
      if (error.statusCode === 0) {
        return 'Could not connect to HosteDay. Check your internet connection and dashboard URL, then retry.';
      }
      if (error.statusCode === 401) {
        return 'Your HosteDay session has expired. Sign in again, then retry.';
      }
      if (error.statusCode === 403) {
        return 'You do not have permission to access this environment. Choose an environment you can access or ask its owner to grant permission.';
      }
      if (error.statusCode === 429) {
        return error.retryAfterSeconds
          ? `HosteDay is receiving too many requests. Wait ${error.retryAfterSeconds} seconds, then retry.`
          : 'HosteDay is receiving too many requests. Wait briefly, then retry.';
      }
    }

    const normalizedOperation = operation.toLowerCase();
    if (normalizedOperation.includes('schema')) {
      return 'Could not load the environment schema. Refresh the environment and check that your account has access.';
    }
    if (normalizedOperation.includes('realtime')) {
      return 'Realtime was interrupted. Check the environment Realtime settings and your network, then start the listener again.';
    }
    if (normalizedOperation.includes('checkout') || normalizedOperation.includes('subscription')) {
      return 'Could not open subscription checkout. Refresh the plans and try again.';
    }
    if (
      normalizedOperation.includes('generat') ||
      normalizedOperation.includes('scaffold') ||
      normalizedOperation.includes('config') ||
      normalizedOperation.includes('workspace')
    ) {
      return `Could not ${operation}. Check that the target workspace is writable, then retry.`;
    }
    if (normalizedOperation.includes('sign')) {
      return 'HosteDay sign-in failed. Restart sign-in and verify the access token if you are using one.';
    }
    return `Could not ${operation}. Retry the action. Open Output > HosteDay for technical details.`;
  }

  public async report(
    error: unknown,
    operation: string,
    notifyUser = true
  ): Promise<void> {
    this.log(error, operation);
    if (notifyUser) {
      await vscode.window.showErrorMessage(this.getUserMessage(error, operation));
    }
  }

  public log(error: unknown, operation: string): void {
    const details =
      error instanceof Error
        ? `${error.name}: ${error.message}`
        : String(error);
    const safeDetails = this.sanitizeForLogging(details);
    this.getOutputChannel().appendLine(
      `[${new Date().toISOString()}] ${operation}: ${safeDetails}`
    );
  }

  public sanitizeForLogging(value: string): string {
    return this.redact(value);
  }

  public dispose(): void {
    this.outputChannel?.dispose();
    this.outputChannel = null;
  }

  private getOutputChannel(): vscode.OutputChannel {
    this.outputChannel ??= vscode.window.createOutputChannel('HosteDay');
    return this.outputChannel;
  }

  private redact(value: string): string {
    return value
      .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
      .replace(
          /([?&](?:access[_-]?token|api[_-]?token|token|password|secret|api[_-]?key)=)[^&\s]*/gi,
        '$1[redacted]'
      )
      .replace(
          /(["']?(?:access[_-]?token|api[_-]?token|authorization|token|refresh[_-]?token|id[_-]?token|password|secret|client[_-]?secret|api[_-]?key|private[_-]?key)["']?\s*[:=]\s*["']?)[^"',}\s&]+/gi,
        '$1[redacted]'
      );
  }
}

export const extensionErrorReporter = new ExtensionErrorReporter();
