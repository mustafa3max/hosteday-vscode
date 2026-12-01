import { afterEach, describe, expect, it, vi } from 'vitest';
import { HostedayApiClient, HostedayApiError } from '../src/api/hostedayApiClient';

function createClient(sessionOverrides: Record<string, unknown> = {}): HostedayApiClient {
  return new HostedayApiClient({
    getToken: async () => 'test-token',
    getDashboardUrl: () => 'https://dash.hosteday.com',
    clearSession: vi.fn().mockResolvedValue(undefined),
    ...sessionOverrides,
  } as never);
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('HostedayApiClient', () => {
  it('sends authenticated requests and loads environments granted to the account', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ data: { environments: [{ id: 'env-a', name: 'Alpha', role: 'developer' }] } })
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(createClient().listEnvironments()).resolves.toEqual([
      { id: 'env-a', name: 'Alpha', role: 'developer' },
    ]);
    expect(fetchMock.mock.calls[0][0]).toBe('https://dash.hosteday.com/api/ide/environments');
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer test-token');
  });

  it('normalizes schema tables and routes from the API payload', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          data: {
            tables: [
              {
                name: 'posts',
                columns: [{ name: 'id', type: 'integer', primary: true }],
                routes: [{ method: 'GET', path: '/posts' }],
              },
            ],
          },
        })
      )
    );

    const schema = await createClient().getEnvironmentSchema('env/one');
    expect(schema[0].name).toBe('posts');
    expect(schema[0].columns[0].name).toBe('id');
    expect(schema[0].routes?.[0].table).toBe('posts');
  });

  it('reports expired credentials and access denial with their HTTP statuses', async () => {
    const clearSession = vi.fn().mockResolvedValue(undefined);
    const client = createClient({ clearSession });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ message: 'Expired' }, 401)));
    await expect(client.listEnvironments()).rejects.toMatchObject<Partial<HostedayApiError>>({
      statusCode: 401,
      message: 'Expired',
    });
    expect(clearSession).toHaveBeenCalledOnce();

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ message: 'Forbidden' }, 403)));
    await expect(client.getEnvironmentSchema('restricted')).rejects.toMatchObject({
      statusCode: 403,
      message: 'Forbidden',
    });
  });

  it('turns connection failures into actionable API errors without leaking the token', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    await expect(createClient().listEnvironments()).rejects.toMatchObject({
      statusCode: 0,
      message: expect.stringContaining('Network error'),
    });
    try {
      await createClient().listEnvironments();
    } catch (error) {
      expect((error as Error).message).not.toContain('test-token');
    }
  });

  it('passes cancellation signals through to API fetches without reclassifying cancellation as a network error', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn((_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const abort = () => reject(new DOMException('Aborted', 'AbortError'));
        if (init.signal?.aborted) {
          abort();
        } else {
          init.signal?.addEventListener('abort', abort, { once: true });
        }
      })
    );
    vi.stubGlobal('fetch', fetchMock);
    const request = createClient().getEnvironmentSchema('env', controller.signal);
    controller.abort();

    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock.mock.calls[0][1].signal).toBe(controller.signal);
  });

  it('creates a checkout URL only from the trusted HosteDay control plane', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ data: { checkout_url: 'https://dash.hosteday.com/billing/checkout/123' } })
    );
    vi.stubGlobal('fetch', fetchMock);
    await expect(createClient().createSubscriptionCheckout('plan/annual')).resolves.toBe(
      'https://dash.hosteday.com/billing/checkout/123'
    );
    expect(fetchMock.mock.calls[0][0]).toContain('/plans/plan%2Fannual/checkout');

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({ data: { checkout_url: 'https://attacker.example/checkout' } })
      )
    );
    await expect(createClient().createSubscriptionCheckout('plan')).rejects.toThrow(
      'Invalid checkout URL'
    );
  });
});
