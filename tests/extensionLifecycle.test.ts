import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  commandHandlers,
  outputChannels,
  quickPickResponses,
  resetVscodeMock,
  workspace,
} from 'vscode';

afterEach(() => {
  resetVscodeMock();
  vi.unstubAllGlobals();
});

describe('extension lifecycle', () => {
  it('activates with a saved token without making a startup API request and disposes resources', async () => {
    const stored = new Map([['hosteday.ide.accessToken', 'saved-token']]);
    const context = {
      secrets: {
        get: async (key: string) => stored.get(key),
        store: async (key: string, value: string) => void stored.set(key, value),
        delete: async (key: string) => void stored.delete(key),
      },
      subscriptions: [] as Array<{ dispose?: () => void }>,
    };
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const extension = await import('../src/extension');

    await extension.activate(context as never);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(outputChannels).toHaveLength(2);

    extension.deactivate();
    for (const subscription of context.subscriptions) {
      subscription.dispose?.();
    }
    expect(outputChannels.every((channel) => channel.disposed)).toBe(true);
  });

  it('lets users select a default SDK Target without a workspace', async () => {
    const context = {
      secrets: {
        get: async () => undefined,
        store: async () => undefined,
        delete: async () => undefined,
      },
      subscriptions: [] as Array<{ dispose?: () => void }>,
    };
    const extension = await import('../src/extension');
    await extension.activate(context as never);
    quickPickResponses.push({ label: 'Python', value: 'python' });

    await commandHandlers.get('hosteday.selectProjectType')?.();

    expect(
      workspace.getConfiguration('hosteday').get('defaultProjectType', '')
    ).toBe('python');
    extension.deactivate();
    for (const subscription of context.subscriptions) {
      subscription.dispose?.();
    }
  });
});
