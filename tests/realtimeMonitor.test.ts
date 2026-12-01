import { once } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { outputChannels } from 'vscode';
import { RealtimeMonitor } from '../src/realtime/realtimeMonitor';

const monitors: RealtimeMonitor[] = [];

afterEach(() => {
  for (const monitor of monitors.splice(0)) {
    monitor.dispose();
  }
});

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('Timed out waiting for realtime connection');
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('RealtimeMonitor', () => {
  it('subscribes to the requested channel and reconnects after a dropped connection', async () => {
    const server = new WebSocketServer({ port: 0 });
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('WebSocket test server did not bind to a TCP port');
    }

    let connections = 0;
    let subscriptions = 0;
    server.on('connection', (socket) => {
      connections += 1;
      socket.on('message', (message) => {
        const payload = JSON.parse(message.toString()) as { event?: string };
        if (payload.event === 'pusher:subscribe') {
          subscriptions += 1;
          if (connections === 1) {
            socket.close(1012, 'test disconnect');
          }
        }
      });
      socket.send(
        JSON.stringify({
          event: 'pusher:connection_established',
          data: JSON.stringify({ socket_id: 'test-socket' }),
        })
      );
      socket.send(
        JSON.stringify({
          event: 'private-updates',
          data: JSON.stringify({ access_token: 'event-token', password: 'event-password' }),
        })
      );
    });

    const monitor = new RealtimeMonitor();
    monitors.push(monitor);
    try {
      monitor.startListening(
        {
          environment_id: 'test',
          project_domain: 'example.test',
          api_base_url: 'https://example.test',
          realtime_host: '127.0.0.1',
          realtime_port: address.port,
          realtime_scheme: 'ws',
          realtime_app_key: 'test-key',
        },
        'private-updates'
      );

      await waitFor(() => connections >= 2 && subscriptions >= 2);
      expect(monitor.isConnected()).toBe(true);
      expect(monitor.getActiveChannel()).toBe('private-updates');
      await waitFor(() => outputChannels[0]?.lines.some((line) => line.includes('[redacted]')) ?? false);
      const loggedEvents = outputChannels[0].lines.join('\n');
      expect(loggedEvents).not.toContain('event-token');
      expect(loggedEvents).not.toContain('event-password');

      monitor.stopListening(false);
      await waitFor(() => !monitor.isConnected());
      expect(monitor.getActiveChannel()).toBeNull();
    } finally {
      monitor.dispose();
      const clients = Array.from(server.clients);
      for (const client of clients) {
        client.terminate();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('rejects a missing realtime host instead of opening a connection', () => {
    const monitor = new RealtimeMonitor();
    monitors.push(monitor);
    expect(() =>
      monitor.startListening(
        {
          environment_id: 'test',
          project_domain: 'example.test',
          api_base_url: 'https://example.test',
          realtime_app_key: 'key',
        },
        'updates'
      )
    ).toThrow(/not configured/i);
  });
});
