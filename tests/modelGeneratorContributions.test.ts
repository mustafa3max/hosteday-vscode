import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

interface ExtensionMenus {
  readonly commandPalette: readonly { readonly command: string; readonly when?: string }[];
  readonly 'view/title': readonly { readonly command: string; readonly when?: string }[];
}

describe('Model generator command placement', () => {
  it('hides the global palette and root view action; the tree item owns its entry point', () => {
    const manifest = JSON.parse(
      readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')
    ) as { contributes: { menus: ExtensionMenus } };
    const generatorCommands = manifest.contributes.menus.commandPalette.filter(
      (item) => item.command === 'hosteday.openModelGenerator'
    );

    expect(generatorCommands).toEqual([
      { command: 'hosteday.openModelGenerator', when: 'false' },
    ]);
    expect(
      manifest.contributes.menus['view/title'].some(
        (item) => item.command === 'hosteday.openModelGenerator'
      )
    ).toBe(false);
  });
});
