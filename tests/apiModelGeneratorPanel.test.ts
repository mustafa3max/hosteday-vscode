import { afterEach, describe, expect, it } from 'vitest';
import { resetVscodeMock, webviewPanels } from 'vscode';
import { ApiModelGeneratorPanel } from '../src/generators/apiModelGeneratorPanel';

class TestElement {
  public value = '';
  public textContent = '';
  public disabled = false;
  public checked = false;
  public selected = false;
  public selectedIndex = -1;
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: TestElement[] = [];
  public readonly listeners = new Map<string, (event?: unknown) => void>();
  public readonly classList = {
    toggle: (_name: string, _force?: boolean) => undefined,
  };

  public get options(): TestElement[] {
    return this.children;
  }

  public get selectedOptions(): TestElement[] {
    return this.children.filter((child) => child.selected);
  }

  public addEventListener(name: string, listener: (event?: unknown) => void): void {
    this.listeners.set(name, listener);
  }

  public replaceChildren(...children: TestElement[]): void {
    this.children.splice(0, this.children.length, ...children);
  }

  public append(child: TestElement): void {
    this.children.push(child);
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  public emit(name: string): void {
    this.listeners.get(name)?.();
  }
}

afterEach(() => {
  ApiModelGeneratorPanel.disposeActive();
  resetVscodeMock();
});

describe('API Model Generator panel', () => {
  it('renders the environment-scoped extraction modes with Structure as the default', () => {
    ApiModelGeneratorPanel.open(
      {
        uri: { fsPath: '/workspace' },
      } as never,
      { id: 'env-one', name: 'Development', role: 'developer' },
      [
        {
          name: 'users',
          columns: [
            { name: 'id', type: 'integer', nullable: false },
            { name: 'email', type: 'string', nullable: true },
          ],
        },
      ],
      {
        environment: { id: 'env-one', name: 'Development', role: 'developer' },
        source: 'database',
      }
    );

    const html = webviewPanels[0].webview.html;
    expect(html).toContain('value="database"');
    expect(html).toContain('value="json"');
    expect(html).toContain('value="api"');
    expect(html).toContain('id="fieldsJson"');
    expect(html).toContain('id="modeStructure"');
    expect(html).toContain('id="modeIndex"');
    expect(html).toContain('id="modeShow"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('data.data');
    expect(html).toContain('"name":"users"');
    expect(html).toContain('Format JSON');
    expect(html).toContain('Reset');
    expect(html).not.toContain('<table');
    expect(html).toContain('max-width:none');
    expect(html).toContain('padding:12px 8px');
    expect(html).toContain('margin:8px 0');
    expect(html).not.toContain('max-width:1180px');
    expect(html).toContain('--hd-accent: #10B981');
    expect(html).toContain('border-inline-start:3px solid var(--hd-accent)');

    const script = html.match(/<script nonce="[^"]+">([\s\S]*)<\/script>/)?.[1];
    expect(script).toBeDefined();
    const stateJson = script?.match(/let initialState=(.*);\nconst \$=/)?.[1];
    expect(JSON.parse(stateJson ?? '{}').tables[0]).toMatchObject({
      name: 'users',
      fieldsJson: expect.stringContaining('"type": "integer"'),
      indexJson: expect.stringContaining('"current_page"'),
      showJson: expect.stringContaining('"success"'),
    });
    const tableState = JSON.parse(stateJson ?? '{}').tables[0];
    const indexSample = JSON.parse(tableState.indexJson);
    const showSample = JSON.parse(tableState.showJson);
    expect(indexSample.data.data[0]).toEqual({ id: 1, email: null });
    expect(showSample.data).toEqual({ id: 1, email: null });
    expect(() => new Function(script!)).not.toThrow();
  });

  it('initializes the API Response source with the Playground JSON', () => {
    ApiModelGeneratorPanel.open(
      { uri: { fsPath: '/workspace' } } as never,
      { id: 'env-two', name: 'Production', role: 'owner' },
      [],
      {
        environment: { id: 'env-two', name: 'Production', role: 'owner' },
        source: 'api',
        initialJson: '{"id":7}',
      }
    );

    expect(webviewPanels[0].webview.html).toContain('"initialJson":"{\\"id\\":7}"');
    expect(webviewPanels[0].webview.html).toContain('"environmentName":"Production"');
  });

  it('retains independent edits while switching between table extraction modes', () => {
    ApiModelGeneratorPanel.open(
      { uri: { fsPath: '/workspace' } } as never,
      { id: 'env-one', name: 'Development', role: 'developer' },
      [
        {
          name: 'users',
          columns: [{ name: 'id', type: 'integer', nullable: false }],
        },
      ],
      {
        environment: { id: 'env-one', name: 'Development', role: 'developer' },
        source: 'database',
      }
    );
    const html = webviewPanels[0].webview.html;
    const script = html.match(/<script nonce="[^"]+">([\s\S]*)<\/script>/)?.[1];
    const stateJson = script?.match(/let initialState=(.*);\nconst \$=/)?.[1];
    const state = JSON.parse(stateJson ?? '{}');
    const elements = new Map<string, TestElement>();
    const document = {
      getElementById: (id: string) => {
        let element = elements.get(id);
        if (!element) {
          element = new TestElement();
          elements.set(id, element);
        }
        return element;
      },
      createElement: () => new TestElement(),
    };
    const messageListeners: Array<(event: { data: unknown }) => void> = [];
    const window = {
      addEventListener: (
        name: string,
        listener: (event: { data: unknown }) => void
      ) => {
        if (name === 'message') {
          messageListeners.push(listener);
        }
      },
    };
    new Function(
      'acquireVsCodeApi',
      'document',
      'window',
      script!
    )(
      () => ({ postMessage: () => undefined }),
      document,
      window
    );
    messageListeners[0]({
      data: {
        type: 'initialize',
        state,
        languages: [{ name: 'typescript', displayName: 'TypeScript', options: [] }],
      },
    });

    const editor = document.getElementById('fieldsJson');
    editor.value = '{"local":"structure edit"}';
    editor.emit('input');
    document.getElementById('modeIndex').emit('click');
    editor.value = '{"success":true,"message":null,"data":{"records":[]}}';
    editor.emit('input');
    document.getElementById('modeShow').emit('click');
    editor.value = '{"success":true,"message":null,"data":{"local":"show edit"}}';
    editor.emit('input');

    document.getElementById('modeIndex').emit('click');
    expect(editor.value).toBe('{"success":true,"message":null,"data":{"records":[]}}');
    document.getElementById('modeShow').emit('click');
    expect(editor.value).toBe('{"success":true,"message":null,"data":{"local":"show edit"}}');
    document.getElementById('modeStructure').emit('click');
    expect(editor.value).toBe('{"local":"structure edit"}');
  });
});
