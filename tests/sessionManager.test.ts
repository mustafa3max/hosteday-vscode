import { beforeEach, describe, expect, it, vi } from 'vitest';
import { commandCalls, resetVscodeMock, Uri } from 'vscode';
import { SessionManager } from '../src/auth/sessionManager';
import { IdeUser } from '../src/types/hosteday';

class MemorySecretStorage {
  private readonly values = new Map<string, string>();

  public get(key: string): Promise<string | undefined> {
    return Promise.resolve(this.values.get(key));
  }

  public store(key: string, value: string): Promise<void> {
    this.values.set(key, value);
    return Promise.resolve();
  }

  public delete(key: string): Promise<void> {
    this.values.delete(key);
    return Promise.resolve();
  }
}

const user: IdeUser = { id: 7, name: 'Developer', email: 'dev@example.test' };

describe('SessionManager', () => {
  beforeEach(() => resetVscodeMock());

  it('verifies and stores a token, then restores the session after a new manager is created', async () => {
    const secrets = new MemorySecretStorage();
    const first = new SessionManager(secrets as never);
    const verify = vi.fn().mockResolvedValue(user);

    await expect(first.storeVerifiedToken('  access-token  ', verify)).resolves.toEqual(user);
    expect(await first.getToken()).toBe('access-token');
    expect(verify).toHaveBeenCalledWith('access-token');

    const restarted = new SessionManager(secrets as never);
    await expect(restarted.initialize()).resolves.toBe(true);
    expect(commandCalls).toContainEqual({
      command: 'setContext',
      args: ['hosteday.isSignedIn', true],
    });
  });

  it('does not store a token rejected by the API', async () => {
    const secrets = new MemorySecretStorage();
    const manager = new SessionManager(secrets as never);

    await expect(
      manager.storeVerifiedToken('invalid', async () => {
        throw new Error('Unauthorized');
      })
    ).rejects.toThrow('Unauthorized');
    await expect(manager.getToken()).resolves.toBeUndefined();
  });

  it('consumes the browser sign-in state once and rejects replayed callbacks', async () => {
    const manager = new SessionManager(new MemorySecretStorage() as never);
    const opened: Uri[] = [];
    const vscodeMock = await import('vscode');
    vi.spyOn(vscodeMock.env, 'openExternal').mockImplementation(async (uri: Uri) => {
      opened.push(uri);
      return true;
    });

    await manager.beginBrowserSignIn();
    const connect = new URL(opened[0].value);
    const callback = Uri.parse(
      `vscode://hosteday.hosteday_vscode/auth-callback?token=verified&state=${connect.searchParams.get('state')}`
    );
    const verify = vi.fn().mockResolvedValue(user);

    await expect(manager.handleAuthCallback(callback, verify)).resolves.toEqual(user);
    await expect(manager.handleAuthCallback(callback, verify)).rejects.toThrow(/missing or expired/i);
    expect(verify).toHaveBeenCalledTimes(1);
  });
});
