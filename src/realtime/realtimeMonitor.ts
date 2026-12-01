import { t as tr } from '../localization/i18n';
import * as vscode from 'vscode';
import WebSocket from 'ws';
import { IdeEnvironmentConfig } from '../types/hosteday';
import { extensionErrorReporter } from '../errors/errorReporter';

const HEARTBEAT_INTERVAL_MS = 120_000; // 120 seconds (Pusher protocol v7)
const CLIENT_NAME = 'hosteday_vscode';
const CLIENT_VERSION = '1.0.0';
const MAX_RECONNECT_ATTEMPTS = 5;
const INITIAL_RECONNECT_DELAY_MS = 1_000;
const MAX_RECONNECT_DELAY_MS = 30_000;

interface PusherWireMessage {
  readonly event?: string;
  readonly channel?: string;
  readonly data?: unknown;
}

/**
 * Live WebSocket monitor for Hosteday Laravel Reverb / Pusher v7 realtime channels.
 * Streams formatted JSON events directly into a dedicated VS Code OutputChannel.
 */
export class RealtimeMonitor implements vscode.Disposable {
  private readonly outputChannel: vscode.OutputChannel;
  private socket: WebSocket | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private activeChannel: string | null = null;
  private reconnectConfig: IdeEnvironmentConfig | null = null;
  private reconnectChannel: string | null = null;
  private reconnectAttempts = 0;
  private shouldReconnect = false;

  constructor() {
    this.outputChannel = vscode.window.createOutputChannel('Hosteday Realtime');
  }

  public isConnected(): boolean {
    return this.socket !== null && this.socket.readyState === WebSocket.OPEN;
  }

  public getActiveChannel(): string | null {
    return this.activeChannel;
  }

  /**
   * Connects directly to the Hosteday Reverb WebSocket server and subscribes
   * to the specified channel, printing all live events as formatted JSON.
   */
  public startListening(config: IdeEnvironmentConfig, channel: string): void {
    const realtimeHost = (config.realtime_host || '').trim();
    const realtimeAppKey = (config.realtime_app_key || '').trim();

    if (!realtimeHost || !realtimeAppKey) {
      throw new Error(
        tr("Realtime WebSockets are not configured for this environment (missing realtime_host or realtime_app_key).")
      );
    }

    const scheme = (config.realtime_scheme || 'wss').toLowerCase() === 'ws' ? 'ws' : 'wss';
    const port =
      typeof config.realtime_port === 'number' && config.realtime_port > 0
        ? config.realtime_port
        : scheme === 'wss'
          ? 443
          : 80;

    const cleanChannel = channel.trim();
    if (!cleanChannel) {
      throw new Error(tr("Channel name cannot be empty."));
    }

    // Close any prior connection cleanly before opening a new one
    this.stopListening(false);
    this.reconnectConfig = config;
    this.reconnectChannel = cleanChannel;
    this.shouldReconnect = true;
    this.connect(realtimeHost, realtimeAppKey, scheme, port, cleanChannel);
  }

  private connect(
    realtimeHost: string,
    realtimeAppKey: string,
    scheme: 'ws' | 'wss',
    port: number,
    cleanChannel: string
  ): void {

    const wsUrl = `${scheme}://${realtimeHost}:${port}/app/${encodeURIComponent(
      realtimeAppKey
    )}?protocol=7&client=${CLIENT_NAME}&version=${CLIENT_VERSION}&flash=false`;

    this.activeChannel = cleanChannel;
    this.outputChannel.show(true);
    this.log(`Connecting to ${scheme}://${realtimeHost}:${port}/app/*** ...`);
    this.log(`Target channel: "${cleanChannel}"`);

    const ws = new WebSocket(wsUrl);
    this.socket = ws;

    ws.on('open', () => {
      this.log('WebSocket transport opened. Waiting for pusher:connection_established...');
      this.startHeartbeat(ws);
    });

    ws.on('message', (rawData: WebSocket.RawData) => {
      this.handleMessage(ws, rawData.toString('utf8'), cleanChannel);
    });

    ws.on('error', (error: Error) => {
      this.log(`WebSocket error: ${error.message}`);
      extensionErrorReporter.log(error, 'Realtime WebSocket connection');
    });

    ws.on('close', (code: number, reason: Buffer) => {
      const reasonText = reason.toString('utf8').trim();
      this.log(
        `Connection closed (code=${code}${reasonText ? `, reason=${reasonText}` : ''}).`
      );
      if (this.socket === ws) {
        this.clearHeartbeat();
        this.socket = null;
        if (this.shouldReconnect) {
          this.scheduleReconnect();
        } else {
          this.activeChannel = null;
        }
      }
    });
  }

  public stopListening(logMessage = true): void {
    this.shouldReconnect = false;
    this.reconnectConfig = null;
    this.reconnectChannel = null;
    this.reconnectAttempts = 0;
    this.clearReconnectTimer();
    this.clearHeartbeat();
    if (this.socket) {
      const ws = this.socket;
      this.socket = null;
      this.activeChannel = null;
      try {
        ws.removeAllListeners();
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close(1000, 'Stopped by user');
        }
      } catch {
        // Ignore close errors during teardown
      }
      if (logMessage) {
        this.log('Stopped realtime listener.');
      }
    } else if (logMessage) {
      this.log('Stopped realtime listener.');
    }
  }

  private scheduleReconnect(): void {
    const config = this.reconnectConfig;
    const channel = this.reconnectChannel;
    if (!this.shouldReconnect || !config || !channel || this.reconnectTimer) {
      return;
    }

    if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      this.shouldReconnect = false;
      this.activeChannel = null;
      const error = new Error(
        tr("Realtime reconnection stopped after 5 attempts. Start the listener again to retry.")
      );
      this.log(error.message);
      extensionErrorReporter.log(error, 'Realtime reconnection');
      void vscode.window.showErrorMessage(
        extensionErrorReporter.getUserMessage(error, tr("Realtime listener"))
      );
      return;
    }

    const delay = Math.min(
      INITIAL_RECONNECT_DELAY_MS * 2 ** this.reconnectAttempts,
      MAX_RECONNECT_DELAY_MS
    );
    this.reconnectAttempts += 1;
    this.log(
      `Reconnecting in ${Math.ceil(delay / 1_000)}s (attempt ${this.reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS}).`
    );
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.shouldReconnect || this.socket) {
        return;
      }
      const host = (config.realtime_host || '').trim();
      const key = (config.realtime_app_key || '').trim();
      const scheme = (config.realtime_scheme || 'wss').toLowerCase() === 'ws' ? 'ws' : 'wss';
      const port =
        typeof config.realtime_port === 'number' && config.realtime_port > 0
          ? config.realtime_port
          : scheme === 'wss'
            ? 443
            : 80;
      this.connect(host, key, scheme, port, channel);
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private handleMessage(ws: WebSocket, rawText: string, channel: string): void {
    let parsed: PusherWireMessage;
    try {
      parsed = JSON.parse(rawText) as PusherWireMessage;
    } catch {
      this.log(`Raw message: ${rawText}`);
      return;
    }

    const eventName = parsed.event ?? 'unknown';
    const decodedData = this.decodeNestedData(parsed.data);

    if (eventName === 'pusher:connection_established') {
      this.log('Connection established.');
      this.logJson('pusher:connection_established', decodedData);
      this.subscribeToChannel(ws, channel);
      return;
    }

    if (eventName === 'pusher:pong') {
      this.log('Heartbeat acknowledged (pusher:pong).');
      return;
    }

    if (eventName === 'pusher:ping') {
      this.sendJson(ws, { event: 'pusher:pong', data: {} });
      return;
    }

    if (eventName === 'pusher_internal:subscription_succeeded') {
      this.log(`Subscribed to channel "${parsed.channel ?? channel}".`);
      if (decodedData && typeof decodedData === 'object' && Object.keys(decodedData).length > 0) {
        this.logJson(eventName, decodedData);
      }
      return;
    }

    if (eventName === 'pusher:error') {
      this.log('Server reported a realtime error:');
      this.logJson('pusher:error', decodedData);
      return;
    }

    const label = parsed.channel ? `${eventName} [${parsed.channel}]` : eventName;
    this.logJson(label, decodedData);
  }

  private subscribeToChannel(ws: WebSocket, channel: string): void {
    this.sendJson(ws, {
      event: 'pusher:subscribe',
      data: {
        channel,
      },
    });
    this.log(`Sent pusher:subscribe for "${channel}".`);
  }

  private startHeartbeat(ws: WebSocket): void {
    this.clearHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        this.sendJson(ws, { event: 'pusher:ping', data: {} });
        this.log('Sent heartbeat (pusher:ping).');
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  private decodeNestedData(data: unknown): unknown {
    if (typeof data !== 'string') {
      return data;
    }
    const trimmed = data.trim();
    if (!trimmed) {
      return {};
    }
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return data;
    }
  }

  private log(message: string): void {
    const timestamp = new Date().toISOString();
    this.outputChannel.appendLine(
      `[${timestamp}] ${extensionErrorReporter.sanitizeForLogging(message)}`
    );
  }

  private logJson(title: string, data: unknown): void {
    const timestamp = new Date().toISOString();
    const formatted = extensionErrorReporter.sanitizeForLogging(
      typeof data === 'string' ? data : JSON.stringify(data ?? {}, null, 2)
    );
    this.outputChannel.appendLine(`[${timestamp}] EVENT ${title}`);
    this.outputChannel.appendLine(formatted);
    this.outputChannel.appendLine('─'.repeat(60));
  }

  public dispose(): void {
    this.stopListening(false);
    this.outputChannel.dispose();
  }
}
