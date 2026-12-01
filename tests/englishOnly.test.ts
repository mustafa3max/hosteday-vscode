import { afterEach, describe, expect, it } from 'vitest';
import { env, resetVscodeMock, webviewPanels } from 'vscode';
import manifest from '../package.json';
import { t } from '../src/localization/i18n';
import { buildPlaygroundHtml } from '../src/playground/playgroundHtml';
import { ApiModelGeneratorPanel } from '../src/generators/apiModelGeneratorPanel';
import { SubscriptionsPanel } from '../src/subscriptions/subscriptionsPanel';

afterEach(() => {
  ApiModelGeneratorPanel.disposeActive();
  resetVscodeMock();
});

describe('Extension localization', () => {
  it('keeps English messages and numbered substitutions', () => {
    expect(t('SDK Target: {0}', 'Flutter')).toBe('SDK Target: Flutter');
    expect(t('Resource ID ({id})')).toBe('Resource ID ({id})');
  });

  it('contributes no alternate-language commands or settings', () => {
    const commands = manifest.contributes.commands;
    const properties = manifest.contributes.configuration.properties;
    expect(commands.some((command) => command.command.endsWith('.ar'))).toBe(false);
    expect(commands.some((command) => command.command.includes('toggleLanguage'))).toBe(false);
    expect(properties).not.toHaveProperty('hosteday.language');
    expect(JSON.stringify(manifest.contributes)).not.toContain('hosteday.isArabic');

    const linkCommand = commands.find(
      (command) => command.command === 'hosteday.linkEnvironment'
    );
    expect(linkCommand).toMatchObject({
      title: 'Link Workspace to HosteDay',
      icon: '$(cloud)',
    });
    expect(manifest.contributes.viewsWelcome[1].contents).toContain(
      '$(cloud) Link Workspace to HosteDay'
    );
  });

  it('renders the API Playground in English and left-to-right layout', () => {
    env.language = 'ar-IQ';
    const html = buildPlaygroundHtml({ cspSource: 'test:' } as never);

    expect(html).toContain('<html lang="en" dir="ltr">');
    expect(html).not.toContain('dir="rtl"');
    expect(html).not.toContain("data.type !== 'language'");
  });

  it('renders the model generator in Arabic RTL for Arabic locales', () => {
    env.language = 'ar-IQ';
    const environment = { id: 'env', name: 'Development', role: 'owner' as const };
    ApiModelGeneratorPanel.open(
      { uri: { fsPath: '/workspace' } } as never,
      environment,
      [],
      { environment, source: 'database' }
    );
    expect(webviewPanels[0].webview.html).toContain('<html lang="ar" dir="rtl">');
    expect(webviewPanels[0].webview.html).toContain('مصدر البيانات');
    expect(webviewPanels[0].webview.html).toContain('>Structure <');
    ApiModelGeneratorPanel.disposeActive();

    const subscriptionsPanel = new SubscriptionsPanel({} as never);
    subscriptionsPanel.show();
    expect(webviewPanels[1].webview.html).toContain('<html lang="en" dir="ltr">');
    subscriptionsPanel.dispose();
  });
});
