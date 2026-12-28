import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';
import type {CatalogImporter, ImportCounts} from '../core/contracts/catalog.ts';
import {CrumbError} from '../core/contracts/errors.ts';
import type {SourceImporterFactories} from './importers.ts';
import {loadSourceList} from './source_list.ts';

const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crumb-source-list-'));
  dirs.push(dir);
  return dir;
}

function fakeImporter(source: string): CatalogImporter {
  return {
    source,
    inputFiles: () => [],
    foods: function* () {
      // The fake importer has no foods.
    },
    counts: (): ImportCounts => ({}),
  };
}

function write(file: string, text = 'test'): string {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, text);
  return file;
}

function writeFoodFile(file: string, prefix = 'demo'): string {
  return write(
    file,
    `${JSON.stringify({food_key: `${prefix}:1`, name: 'Test Food'})}\n`,
  );
}

function errorOf(text: string, setup?: (dir: string) => void): string {
  const dir = tempDir();
  setup?.(dir);
  const file = write(path.join(dir, 'sources.yaml'), text);
  try {
    loadSourceList(file, {
      healthify: () => fakeImporter('hme'),
      indb: () => fakeImporter('indb'),
      usda: () => fakeImporter('usda'),
    });
  } catch (error) {
    expect(error).toBeInstanceOf(CrumbError);
    return (error as Error).message;
  }
  throw new Error('The source list did not fail.');
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

describe('loadSourceList', () => {
  it('reads all source types in priority order with default names', () => {
    const dir = tempDir();
    const sourcesDir = path.join(dir, 'sources');
    const srDir = path.join(sourcesDir, 'usda-sr');
    const foundationDir = path.join(sourcesDir, 'usda-foundation');
    fs.mkdirSync(srDir, {recursive: true});
    fs.mkdirSync(foundationDir, {recursive: true});
    write(path.join(sourcesDir, 'food.sqlite'));
    write(path.join(sourcesDir, 'corrections.yaml'));
    write(path.join(sourcesDir, 'indb.csv'), 'Food Code,Food Name\n');
    writeFoodFile(path.join(sourcesDir, 'my_foods.jsonl'));
    const listFile = write(
      path.join(dir, 'sources.yaml'),
      [
        'sources:',
        '  - type: usda',
        '    version: 2026',
        '    sr_legacy: sources/usda-sr',
        `    foundation: ${foundationDir}`,
        '  - type: healthify',
        '    path: sources/food.sqlite',
        '    corrections: sources/corrections.yaml',
        '    license: CC0',
        '    attribution: Test data',
        '    url: https://example.test/data',
        '  - type: indb',
        '    path: sources/indb.csv',
        '    version: 2026-10',
        '  - type: food_file',
        '    path: sources/my_foods.jsonl',
        '',
      ].join('\n'),
    );
    const calls: Array<{kind: string; value: unknown}> = [];
    const factories: SourceImporterFactories = {
      usda: value => {
        calls.push({kind: 'usda', value});
        return fakeImporter('usda');
      },
      healthify: value => {
        calls.push({kind: 'healthify', value});
        return fakeImporter('hme');
      },
      indb: value => {
        calls.push({kind: 'indb', value});
        return fakeImporter('indb');
      },
    };

    const sources = loadSourceList(listFile, factories);
    expect(sources.map(source => source.info.type)).toEqual([
      'usda',
      'healthify',
      'indb',
      'food_file',
    ]);
    expect(sources.map(source => source.info.name)).toEqual([
      'USDA FoodData Central',
      'Healthify',
      'Indian Nutrient Databank',
      'demo',
    ]);
    expect(sources.map(source => source.info.version)).toEqual([
      '2026',
      null,
      '2026-10',
      null,
    ]);
    expect(sources[0]?.info).toMatchObject({
      license: null,
      attribution: null,
      url: null,
    });
    expect(sources[1]?.info).toMatchObject({
      license: 'CC0',
      attribution: 'Test data',
      url: 'https://example.test/data',
    });
    expect(calls).toEqual([
      {
        kind: 'usda',
        value: {
          srLegacyDir: srDir,
          foundationDir,
        },
      },
      {
        kind: 'healthify',
        value: {
          path: path.join(sourcesDir, 'food.sqlite'),
          corrections: path.join(sourcesDir, 'corrections.yaml'),
        },
      },
      {
        kind: 'indb',
        value: path.join(sourcesDir, 'indb.csv'),
      },
    ]);
  });

  it('keeps a date version as text and turns empty optional fields into null', () => {
    const dir = tempDir();
    writeFoodFile(path.join(dir, 'foods.jsonl'));
    const listFile = write(
      path.join(dir, 'sources.yaml'),
      [
        'sources:',
        '  - type: food_file',
        '    name:',
        '    version: 2026-10-01',
        '    license: ""',
        '    attribution:',
        '    url: null',
        '    path: foods.jsonl',
        '',
      ].join('\n'),
    );
    const [source] = loadSourceList(listFile);
    expect(source?.info).toEqual({
      type: 'food_file',
      name: 'demo',
      version: '2026-10-01',
      license: null,
      attribution: null,
      url: null,
    });
  });

  it('keeps the last zero of a version', () => {
    const dir = tempDir();
    writeFoodFile(path.join(dir, 'foods.jsonl'));
    const listFile = write(
      path.join(dir, 'sources.yaml'),
      'sources: [{type: food_file, version: 1.10, path: foods.jsonl}]\n',
    );
    expect(loadSourceList(listFile)[0]?.info.version).toBe('1.10');
  });

  it('resolves relative paths from the list folder and keeps absolute paths', () => {
    const dir = tempDir();
    const foods = writeFoodFile(path.join(dir, 'foods.jsonl'));
    const listFile = write(
      path.join(dir, 'sources.yaml'),
      ['sources:', '  - type: food_file', '    path: foods.jsonl', ''].join(
        '\n',
      ),
    );
    const [relative] = loadSourceList(listFile);
    expect(relative?.importer.inputFiles()).toEqual([
      {name: 'foods.jsonl', path: foods},
    ]);

    const absoluteFile = write(
      path.join(dir, 'list.yaml'),
      ['sources:', '  - type: food_file', `    path: ${foods}`, ''].join('\n'),
    );
    const [absolute] = loadSourceList(absoluteFile);
    expect(absolute?.importer.inputFiles()).toEqual([
      {name: 'foods.jsonl', path: foods},
    ]);
  });

  it('names the file, source position and field for an unknown type', () => {
    const message = errorOf(['sources:', '  - type: mystery', ''].join('\n'));
    expect(message).toMatch(
      /sources\.yaml: source 1 \(mystery\), field "type": unknown type "mystery"/,
    );
  });

  it('refuses an unknown field', () => {
    const message = errorOf(
      [
        'sources:',
        '  - type: indb',
        '    path: indb.csv',
        '    extra: yes',
        '',
      ].join('\n'),
    );
    expect(message).toMatch(
      /sources\.yaml: source 1 \(indb\), field "extra": unknown field/,
    );
  });

  it('refuses a source without its path', () => {
    const message = errorOf(['sources:', '  - type: indb', ''].join('\n'));
    expect(message).toMatch(
      /sources\.yaml: source 1 \(indb\), field "path": a path is required/,
    );
  });

  it('names the missing file and gives the source that uses it', () => {
    const dir = tempDir();
    write(path.join(dir, 'indb.csv'), 'Food Code,Food Name\n');
    const listFile = write(
      path.join(dir, 'sources.yaml'),
      [
        'sources:',
        '  - type: indb',
        '    path: indb.csv',
        '  - type: healthify',
        '    path: missing.sqlite',
        '',
      ].join('\n'),
    );
    const expected = path.join(dir, 'missing.sqlite');
    expect(() =>
      loadSourceList(listFile, {
        healthify: () => fakeImporter('hme'),
        indb: () => fakeImporter('indb'),
      }),
    ).toThrow(
      `${listFile}: source 2 (healthify), field "path": ` +
        `the file ${expected} does not exist.`,
    );
  });

  it('refuses a folder where a file must be', () => {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, 'indb.csv'));
    const listFile = write(
      path.join(dir, 'sources.yaml'),
      ['sources:', '  - type: indb', '    path: indb.csv', ''].join('\n'),
    );
    expect(() =>
      loadSourceList(listFile, {indb: () => fakeImporter('indb')}),
    ).toThrow(
      `${listFile}: source 1 (indb), field "path": ` +
        `the path ${path.join(dir, 'indb.csv')} is a folder, not a file.`,
    );
  });

  it('refuses a USDA source with no folder', () => {
    const message = errorOf(['sources:', '  - type: usda', ''].join('\n'));
    expect(message).toMatch(
      /sources\.yaml: source 1 \(usda\), field "sr_legacy": give sr_legacy, foundation or both/,
    );
  });

  it('refuses an empty source list', () => {
    const message = errorOf(['sources: []', ''].join('\n'));
    expect(message).toMatch(
      /sources\.yaml: field "sources": the list has no sources/,
    );
  });

  it('refuses bad YAML and names the file', () => {
    const message = errorOf(['sources:', '  - type: [', ''].join('\n'));
    expect(message).toMatch(/sources\.yaml: cannot read YAML/);
  });

  it('refuses an unknown top-level field', () => {
    const message = errorOf(['sources: []', 'other: value', ''].join('\n'));
    expect(message).toMatch(/sources\.yaml: field "other": unknown field/);
  });

  it('refuses two food files with the same prefix', () => {
    const dir = tempDir();
    writeFoodFile(path.join(dir, 'one.jsonl'));
    writeFoodFile(path.join(dir, 'two.jsonl'));
    const listFile = write(
      path.join(dir, 'sources.yaml'),
      [
        'sources:',
        '  - type: food_file',
        '    path: one.jsonl',
        '  - type: food_file',
        '    path: two.jsonl',
        '',
      ].join('\n'),
    );
    expect(() => loadSourceList(listFile)).toThrow(
      `${listFile}: Two food databases have the prefix "demo". ` +
        'Give each database its own prefix.',
    );
  });
});
