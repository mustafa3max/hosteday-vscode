import { describe, expect, it } from 'vitest';
import * as path from 'node:path';
import {
  generateQuicktypeFiles,
  getQuicktypeLanguages,
} from '../src/generators/quicktypeEngine';
import { QuicktypeWorkerClient } from '../src/generators/quicktypeWorkerClient';

const samples = [
  {
    id: 1,
    title: 'Simple object',
    profile: { active: true, nickname: null },
    tags: ['api', 'models'],
    items: [{ code: 'a', count: 2 }],
    optionalValue: 'present',
  },
  {
    id: 2,
    title: 'Nested variation',
    profile: null,
    tags: [],
    items: [{ code: 'b' }],
  },
];
const sampleJson = JSON.stringify(samples);

describe('Quicktype model generation', () => {
  it.each(getQuicktypeLanguages())(
    'generates valid non-empty output for $displayName from nested, array, nullable, and optional JSON',
    async (language) => {
      const files = await generateQuicktypeFiles(sampleJson, 'ApiModel', language.name);

      expect(files.length).toBeGreaterThan(0);
      for (const file of files) {
        expect(file.name).not.toMatch(/[\\/]/);
        expect(file.content.trim().length).toBeGreaterThan(0);
      }
      if (language.name === 'schema') {
        expect(() => JSON.parse(files[0].content)).not.toThrow();
        expect(files[0].name).toBe('ApiModel.schema.json');
      }
    }
  );

  it('rejects invalid JSON and unsupported roots with clear messages', async () => {
    await expect(generateQuicktypeFiles('{broken', 'ApiModel', 'typescript')).rejects.toThrow(
      /^Invalid JSON:/
    );
    await expect(generateQuicktypeFiles('"primitive"', 'ApiModel', 'typescript')).rejects.toThrow(
      /root must be an object or an array/i
    );
    await expect(generateQuicktypeFiles('{}', 'ApiModel', 'not-a-language')).rejects.toThrow(
      /unsupported Quicktype language/i
    );
  });

  it('enforces input size and a safe model name', async () => {
    await expect(
      generateQuicktypeFiles(' '.repeat(1024 * 1024 + 1), 'ApiModel', 'typescript')
    ).rejects.toThrow(/1 MiB limit/i);
    await expect(generateQuicktypeFiles('{}', '../Model', 'typescript')).rejects.toThrow(
      /Model Name/
    );
  });

  it('runs the same generation through the packaged worker thread', async () => {
    const worker = new QuicktypeWorkerClient(
      path.join(process.cwd(), 'out/quicktypeWorker.js')
    );
    try {
      const languages = await worker.getLanguages();
      expect(languages.map((item) => item.name)).toEqual(
        getQuicktypeLanguages().map((item) => item.name)
      );
      expect(languages.slice(0, 3).map((item) => item.name)).toEqual([
        'dart',
        'php',
        'typescript',
      ]);
      const files = await worker.generate(sampleJson, 'WorkerModel', 'typescript');
      expect(files[0].name).toBe('WorkerModel.ts');
      expect(files[0].content).toContain('WorkerModel');
    } finally {
      worker.dispose();
    }
  });

});
