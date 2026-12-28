import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import {afterEach, describe, expect, it} from 'vitest';
import {FIXTURE_FOODS} from '../../tests/fixtures/catalog.ts';
import type {
  CatalogFood,
  CatalogImporter,
  CatalogSource,
  ImportCounts,
} from '../core/contracts/catalog.ts';
import {buildCatalog} from './build_catalog.ts';

const TEST_ROOT = path.join(os.tmpdir(), 'crumb-test-tmp');
const tempDirs: string[] = [];

function tempDir(): string {
  fs.mkdirSync(TEST_ROOT, {recursive: true});
  const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'catalog-build-'));
  tempDirs.push(dir);
  return dir;
}

function sourceOf(importer: CatalogImporter): CatalogSource {
  return {
    importer,
    info: {
      type: 'food_file',
      name: `Invented ${importer.source}`,
      version: null,
      license: null,
      attribution: null,
      url: null,
    },
  };
}

function fakeSource(
  source: string,
  foods: readonly CatalogFood[],
  reported: ImportCounts,
): CatalogSource {
  let counts: ImportCounts = {};
  return sourceOf({
    source,
    inputFiles: () => [],
    *foods() {
      yield* foods;
      counts = reported;
    },
    counts: () => counts,
  });
}

function failingSource(): CatalogSource {
  return sourceOf({
    source: 'demo',
    inputFiles: () => [],
    *foods() {
      yield FIXTURE_FOODS[0] as CatalogFood;
      throw new Error('broken source');
    },
    counts: () => ({foods_seen: 1}),
  });
}

const DEMO_FOODS = FIXTURE_FOODS.filter(food =>
  food.food_key.startsWith('demo:'),
);
const USDA_FOODS = FIXTURE_FOODS.filter(food =>
  food.food_key.startsWith('usda:'),
);

function listTempFiles(dir: string): string[] {
  return fs
    .readdirSync(dir)
    .filter(name => name.endsWith('.tmp') || name.startsWith('.'));
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

describe('buildCatalog', () => {
  it('writes an optimized, checked catalog and atomically points current.json at it', () => {
    const dir = tempDir();
    const now = new Date('2026-01-02T03:04:05.000Z');
    const report = buildCatalog({
      sources: [
        fakeSource('demo', DEMO_FOODS, {foods_seen: DEMO_FOODS.length}),
        fakeSource('usda', USDA_FOODS, {foods_seen: USDA_FOODS.length}),
      ],
      dir,
      now,
    });

    expect(report.file).toMatch(/^catalog-\d{8}T\d{9}Z\.db$/);
    expect(report.path).toBe(path.join(dir, report.file));
    expect(report.foods).toBe(FIXTURE_FOODS.length);
    expect(report.counts).toEqual({
      demo: {foods_seen: DEMO_FOODS.length},
      usda: {foods_seen: USDA_FOODS.length},
    });
    expect(report.bytes).toBeGreaterThan(0);
    expect(report.previous).toBeNull();
    expect(report.removed).toEqual([]);
    expect(listTempFiles(dir)).toEqual([]);
    expect(
      JSON.parse(fs.readFileSync(path.join(dir, 'current.json'), 'utf8')),
    ).toEqual({file: report.file});

    const db = new Database(report.path, {readonly: true});
    expect(db.pragma('journal_mode', {simple: true})).toBe('delete');
    expect(db.pragma('integrity_check', {simple: true})).toBe('ok');
    const foodCount = db.prepare('SELECT count(*) FROM foods').pluck().get();
    expect(foodCount).toBe(FIXTURE_FOODS.length);
    expect(
      db
        .prepare('SELECT count(*) FROM name_words WHERE name_words MATCH ?')
        .pluck()
        .get('dahi'),
    ).toBe(1);
    expect(
      db
        .prepare(
          'SELECT count(*) FROM name_trigrams WHERE name_trigrams MATCH ?',
        )
        .pluck()
        .get('dahi'),
    ).toBe(1);
    expect(
      db
        .prepare('SELECT count(*) FROM name_words WHERE name_words MATCH ?')
        .pluck()
        .get('impossible'),
    ).toBe(0);
    const infoRows = db
      .prepare('SELECT key, value FROM catalog_info')
      .all() as Array<{key: string; value: string}>;
    const info = new Map(infoRows.map(row => [row.key, row.value] as const));
    expect(info.get('built_at')).toBe(now.toISOString());
    expect(JSON.parse(info.get('counts:demo') ?? 'null')).toEqual({
      foods_seen: DEMO_FOODS.length,
    });
    expect(JSON.parse(info.get('counts:usda') ?? 'null')).toEqual({
      foods_seen: USDA_FOODS.length,
    });
    db.close();
  });

  it('keeps the previous file and removes older catalogs', () => {
    const dir = tempDir();
    const first = buildCatalog({
      sources: [fakeSource('demo', DEMO_FOODS, {foods_seen: 1})],
      dir,
      now: new Date('2026-01-02T00:00:00.000Z'),
    });
    const older = path.join(dir, 'catalog-20200101T000000000Z.db');
    const unrelated = path.join(dir, 'notes.txt');
    fs.writeFileSync(older, 'old');
    fs.writeFileSync(unrelated, 'keep me');

    const second = buildCatalog({
      sources: [fakeSource('demo', DEMO_FOODS, {foods_seen: 2})],
      dir,
      now: new Date('2026-01-03T00:00:00.000Z'),
    });

    expect(second.previous).toBe(first.file);
    expect(second.removed).toEqual(['catalog-20200101T000000000Z.db']);
    expect(fs.existsSync(path.join(dir, first.file))).toBe(true);
    expect(fs.existsSync(older)).toBe(false);
    expect(fs.existsSync(unrelated)).toBe(true);
    expect(
      JSON.parse(fs.readFileSync(path.join(dir, 'current.json'), 'utf8')),
    ).toEqual({file: second.file});
    expect(listTempFiles(dir)).toEqual([]);
  });

  it('never overwrites an existing file when the same time is used twice', () => {
    const dir = tempDir();
    const now = new Date('2026-01-02T00:00:00.000Z');
    const first = buildCatalog({
      sources: [fakeSource('demo', DEMO_FOODS, {foods_seen: 1})],
      dir,
      now,
    });
    const second = buildCatalog({
      sources: [fakeSource('demo', DEMO_FOODS, {foods_seen: 2})],
      dir,
      now,
    });
    expect(second.file).not.toBe(first.file);
    expect(second.previous).toBe(first.file);
    expect(fs.existsSync(path.join(dir, first.file))).toBe(true);
    expect(fs.existsSync(path.join(dir, second.file))).toBe(true);
  });

  it('refuses a catalog with no foods and leaves the present catalog alone', () => {
    const dir = tempDir();
    const first = buildCatalog({
      sources: [fakeSource('demo', DEMO_FOODS, {foods_seen: 1})],
      dir,
      now: new Date('2026-01-02T00:00:00.000Z'),
    });
    const before = fs.readFileSync(path.join(dir, 'current.json'), 'utf8');
    expect(() =>
      buildCatalog({
        sources: [fakeSource('catalog', [], {foods_seen: 0})],
        dir,
        now: new Date('2026-01-03T00:00:00.000Z'),
      }),
    ).toThrow(/no foods/);
    expect(fs.readFileSync(path.join(dir, 'current.json'), 'utf8')).toBe(
      before,
    );
    expect(fs.existsSync(path.join(dir, first.file))).toBe(true);
    expect(listTempFiles(dir)).toEqual([]);
    expect(
      fs.readdirSync(dir).filter(name => name.startsWith('catalog-')),
    ).toEqual([first.file]);
  });

  it('removes the temporary file when an importer fails', () => {
    const dir = tempDir();
    const first = buildCatalog({
      sources: [fakeSource('demo', DEMO_FOODS, {foods_seen: 1})],
      dir,
      now: new Date('2026-01-02T00:00:00.000Z'),
    });
    const before = fs.readFileSync(path.join(dir, 'current.json'), 'utf8');
    expect(() =>
      buildCatalog({
        sources: [failingSource()],
        dir,
        now: new Date('2026-01-03T00:00:00.000Z'),
      }),
    ).toThrow(/broken source/);
    expect(fs.readFileSync(path.join(dir, 'current.json'), 'utf8')).toBe(
      before,
    );
    expect(
      fs.readdirSync(dir).filter(name => name.startsWith('catalog-')),
    ).toEqual([first.file]);
    expect(listTempFiles(dir)).toEqual([]);
  });
});
