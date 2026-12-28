import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';
import type {
  CatalogImporter,
  CatalogSource,
  ImportCounts,
} from '../core/contracts/catalog.ts';
import {createSources, requireOwnPrefixes} from './importers.ts';

const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crumb-importers-'));
  dirs.push(dir);
  return dir;
}

function foodFile(dir: string, prefix: string): string {
  const file = path.join(dir, `${prefix}.jsonl`);
  fs.writeFileSync(
    file,
    `${JSON.stringify({food_key: `${prefix}:1`, name: 'Test Food'})}\n`,
  );
  return file;
}

function sourceOf(prefix: string): CatalogSource {
  const importer: CatalogImporter = {
    source: prefix,
    inputFiles: () => [],
    foods: function* () {
      // This fake has no foods.
    },
    counts: (): ImportCounts => ({}),
  };
  return {
    importer,
    info: {
      type: 'food_file',
      name: prefix,
      version: null,
      license: null,
      attribution: null,
      url: null,
    },
  };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

describe('requireOwnPrefixes', () => {
  it('accepts sources with different prefixes', () => {
    expect(() =>
      requireOwnPrefixes([sourceOf('one'), sourceOf('two')]),
    ).not.toThrow();
  });

  it('names the repeated prefix', () => {
    expect(() =>
      requireOwnPrefixes([sourceOf('demo'), sourceOf('demo')]),
    ).toThrow(/prefix "demo"/);
  });

  it('refuses the image prefix', () => {
    expect(() => requireOwnPrefixes([sourceOf('image')])).toThrow(
      /prefix "image" is reserved/,
    );
  });
});

describe('createSources', () => {
  it('keeps the food file order and adds USDA last', () => {
    const dir = tempDir();
    const first = foodFile(dir, 'one');
    const second = foodFile(dir, 'two');
    const sources = createSources({
      foodFiles: [first, second],
      usdaSrLegacy: dir,
      usdaFoundation: null,
    });
    expect(sources.map(source => source.importer.source)).toEqual([
      'one',
      'two',
      'usda',
    ]);
    expect(sources.map(source => source.info.name)).toEqual([
      'one',
      'two',
      'USDA FoodData Central',
    ]);
    expect(sources[0]?.info).toEqual({
      type: 'food_file',
      name: 'one',
      version: null,
      license: null,
      attribution: null,
      url: null,
    });
  });

  it('refuses two food files with the same prefix', () => {
    const dir = tempDir();
    const file = foodFile(dir, 'demo');
    expect(() =>
      createSources({
        foodFiles: [file, file],
        usdaSrLegacy: null,
        usdaFoundation: null,
      }),
    ).toThrow(/prefix "demo"/);
  });
});
