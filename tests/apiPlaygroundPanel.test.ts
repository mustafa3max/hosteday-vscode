import { afterEach, describe, expect, it, vi } from 'vitest';
import { commandCalls, resetVscodeMock, webviewPanels } from 'vscode';
import { ApiPlaygroundPanel } from '../src/playground/apiPlaygroundPanel';
import { WorkspaceConfigurator } from '../src/generators/workspaceConfigurator';

afterEach(() => {
  ApiPlaygroundPanel.disposeActive();
  resetVscodeMock();
  vi.unstubAllGlobals();
});

describe('API Playground panel lifecycle', () => {
  it('passes a JSON API response to the integrated model generator command', async () => {
    const apiClient = {
      getEnvironmentConfig: vi.fn().mockResolvedValue({
        api_base_url: 'https://tenant.example',
      }),
      getEnvironmentSchema: vi.fn().mockResolvedValue([]),
      getEnvironmentRoutes: vi.fn().mockResolvedValue([]),
    };
    await ApiPlaygroundPanel.openOrShow(
      apiClient as never,
      new WorkspaceConfigurator(),
      { environment: { id: 'env-test', name: 'Test' } } as never
    );

    webviewPanels[0].webview.listener?.({
      type: 'generateModels',
      json: '{"id":1}',
    });
    await vi.waitFor(() =>
      expect(commandCalls).toContainEqual({
        command: 'hosteday.openModelGenerator',
        args: [
          {
            environment: { id: 'env-test', name: 'Test' },
            source: 'api',
            initialJson: '{"id":1}',
          },
        ],
      })
    );
  });

  it('aborts in-flight API requests when the panel is closed', async () => {
    const apiClient = {
      getEnvironmentConfig: vi.fn().mockResolvedValue({
        api_base_url: 'https://tenant.example',
      }),
      getEnvironmentSchema: vi.fn().mockResolvedValue([]),
      getEnvironmentRoutes: vi.fn().mockResolvedValue([]),
    };
    const environment = { id: 'env-test', name: 'Test' };
    await ApiPlaygroundPanel.openOrShow(
      apiClient as never,
      new WorkspaceConfigurator(),
      { environment } as never
    );

    let requestSignal: AbortSignal | null | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init: RequestInit) => {
        requestSignal = init.signal;
        return new Promise<Response>((_resolve, reject) => {
          const abort = () => reject(new DOMException('Aborted', 'AbortError'));
          if (init.signal?.aborted) {
            abort();
          } else {
            init.signal?.addEventListener('abort', abort, { once: true });
          }
        });
      })
    );

    webviewPanels[0].webview.listener?.({
      type: 'sendRequest',
      request: { method: 'GET', path: 'posts' },
    });
    await vi.waitFor(() => expect(requestSignal).toBeDefined());

    ApiPlaygroundPanel.disposeActive();

    expect(requestSignal?.aborted).toBe(true);
  });
});
