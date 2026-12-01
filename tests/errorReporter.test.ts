import { afterEach, describe, expect, it } from 'vitest';
import { outputChannels, resetVscodeMock, windowMessages } from 'vscode';
import { HostedayApiError } from '../src/api/hostedayApiClient';
import { ExtensionErrorReporter } from '../src/errors/errorReporter';

afterEach(() => resetVscodeMock());

describe('ExtensionErrorReporter', () => {
  it('maps expired sessions to a useful action', () => {
    const reporter = new ExtensionErrorReporter();
    expect(reporter.getUserMessage(new HostedayApiError('Unauthenticated', 401), 'load schema')).toMatch(
      /session has expired.*sign in again/i
    );
    reporter.dispose();
  });

  it('redacts bearer tokens and credential fields in technical logs', () => {
    const reporter = new ExtensionErrorReporter();
    reporter.log(
      new Error('Request failed: Bearer abc123?access_token=secret {"password":"pw","api_key":"key"}'),
      'API request'
    );

    expect(outputChannels[0].lines.join('\n')).toContain('Bearer [redacted]');
    expect(outputChannels[0].lines.join('\n')).not.toContain('abc123');
    expect(outputChannels[0].lines.join('\n')).not.toContain('secret');
    expect(outputChannels[0].lines.join('\n')).not.toContain('"pw"');
    expect(outputChannels[0].lines.join('\n')).not.toContain('"key"');
    expect(windowMessages).toHaveLength(0);
    reporter.dispose();
  });
});
