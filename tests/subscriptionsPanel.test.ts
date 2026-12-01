import { afterEach, describe, expect, it, vi } from 'vitest';
import { env, resetVscodeMock, webviewPanels } from 'vscode';
import { SubscriptionsPanel } from '../src/subscriptions/subscriptionsPanel';

const plan = {
  id: 'pro-yearly',
  name: 'Pro',
  description: 'For teams',
  yearly_price: '99',
  currency: 'USD',
  features: ['Realtime'],
  level: 2,
  available: true,
};

afterEach(() => resetVscodeMock());

describe('SubscriptionsPanel', () => {
  it('loads available plans and opens the verified checkout URL for a selected plan', async () => {
    const api = {
      listSubscriptionPlans: vi.fn().mockResolvedValue([plan]),
      createSubscriptionCheckout: vi
        .fn()
        .mockResolvedValue('https://dash.hosteday.com/billing/checkout/opaque'),
    };
    const openExternal = vi.spyOn(env, 'openExternal');
    const panel = new SubscriptionsPanel(api as never);

    panel.show();
    const webview = webviewPanels[0].webview;
    expect(webview.html).toContain('@media(max-width:680px){body{padding:16px}main{grid-template-columns:minmax(0,1fr)}');
    expect(webview.html).toContain("item.dir='ltr'");
    expect(webview.html).not.toContain('unicode-bidi:plaintext');
    await webview.listener?.({ type: 'ready' });
    expect(api.listSubscriptionPlans).toHaveBeenCalledOnce();
    expect(webview.postedMessages).toContainEqual({ type: 'plans', plans: [plan] });

    await webview.listener?.({ type: 'subscribe', id: plan.id });
    expect(api.createSubscriptionCheckout).toHaveBeenCalledWith(
      plan.id,
      expect.any(AbortSignal)
    );
    expect(openExternal).toHaveBeenCalledOnce();
    panel.dispose();
  });

  it('ignores a plan identifier not present in the loaded plan list', async () => {
    const api = {
      listSubscriptionPlans: vi.fn().mockResolvedValue([plan]),
      createSubscriptionCheckout: vi.fn(),
    };
    const panel = new SubscriptionsPanel(api as never);
    panel.show();
    const webview = webviewPanels[0].webview;
    await webview.listener?.({ type: 'ready' });
    await webview.listener?.({ type: 'subscribe', id: 'unlisted' });
    expect(api.createSubscriptionCheckout).not.toHaveBeenCalled();
    panel.dispose();
  });

  it('aborts plan loading when the subscription panel is closed', async () => {
    let requestSignal: AbortSignal | undefined;
    const api = {
      listSubscriptionPlans: vi.fn(
        (signal: AbortSignal) =>
          new Promise<never>((_resolve, reject) => {
            requestSignal = signal;
            signal.addEventListener(
              'abort',
              () => reject(new DOMException('Aborted', 'AbortError')),
              { once: true }
            );
          })
      ),
      createSubscriptionCheckout: vi.fn(),
    };
    const panel = new SubscriptionsPanel(api as never);
    panel.show();
    const loading = webviewPanels[0].webview.listener?.({ type: 'ready' });
    await Promise.resolve();

    panel.dispose();
    await loading;

    expect(requestSignal?.aborted).toBe(true);
  });
});
