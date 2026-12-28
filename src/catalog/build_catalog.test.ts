/** @fileoverview Tests for the catalog build, swap and file clean-up. */
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {FIXTURE_FOODS} from '../../tests/fixtures/catalog.ts';
import type {
  CatalogFood,
  CatalogImporter,
  CatalogSource,
  ImportCounts,
  InputFile,
  KeyHistory,
  NameChange,
} from '../core/contracts/catalog.ts';
import {buildCatalog} from './build_catalog.ts';
import {takeBuildLock} from './build_lock.ts';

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
  inputFiles: readonly InputFile[] = [],
): CatalogSource {
  let counts: ImportCounts = {};
  return sourceOf({
    source,
    inputFiles: () => inputFiles,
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

function tempFiles(dir: string): string[] {
  return fs
    .readdirSync(dir)
    .filter(
      name => name.endsWith('.tmp') || /\.tmp-(journal|wal|shm)$/.test(name),
    );
}

function catalogNames(dir: string): string[] {
  return fs
    .readdirSync(dir)
    .filter(name => name.startsWith('catalog-'))
    .sort();
}

function expectedHash(files: readonly InputFile[]): string {
  const hash = createHash('sha256');
  const sorted = [...files].sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  );
  for (const file of sorted) {
    const bytes = fs.readFileSync(file.path);
    hash.update(`${JSON.stringify(file.name)} ${bytes.length}\n`);
    hash.update(bytes);
  }
  return hash.digest('hex');
}

afterEach(() => {
  vi.restoreAllMocks();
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
    expect(tempFiles(dir)).toEqual([]);
    expect(fs.existsSync(path.join(dir, '.build.lock'))).toBe(true);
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

  it('writes priority positions, SHA-256 values and counts without blocked foods', () => {
    const dir = tempDir();
    const inputDir = tempDir();
    const second = path.join(inputDir, 'second.jsonl');
    const first = path.join(inputDir, 'first.jsonl');
    fs.writeFileSync(second, 'beta\n');
    fs.writeFileSync(first, 'alpha\n');
    const inputFiles: InputFile[] = [
      {name: 'second.jsonl', path: second},
      {name: 'first.jsonl', path: first},
    ];
    const report = buildCatalog({
      sources: [
        fakeSource('usda', USDA_FOODS, {foods_seen: USDA_FOODS.length}),
        fakeSource(
          'demo',
          DEMO_FOODS,
          {foods_seen: DEMO_FOODS.length},
          inputFiles,
        ),
      ],
      dir,
      now: new Date('2026-01-02T00:00:00.000Z'),
    });

    const db = new Database(report.path, {readonly: true});
    const sourceRows = db
      .prepare(
        'SELECT position, prefix, food_count, sha256 FROM sources ORDER BY position',
      )
      .all() as Array<{
      position: number;
      prefix: string;
      food_count: number;
      sha256: string;
    }>;
    const emptyHash = createHash('sha256').digest('hex');
    expect(sourceRows).toEqual([
      {
        position: 0,
        prefix: 'usda',
        food_count: USDA_FOODS.length,
        sha256: emptyHash,
      },
      {
        position: 1,
        prefix: 'demo',
        food_count: DEMO_FOODS.length - 1,
        sha256: expectedHash(inputFiles),
      },
    ]);
    expect(sourceRows[1]?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(
      db
        .prepare(
          "SELECT DISTINCT source_position FROM name_order WHERE food_key = 'usda:101'",
        )
        .pluck()
        .get(),
    ).toBe(0);
    expect(
      db
        .prepare(
          "SELECT DISTINCT source_position FROM name_order WHERE food_key = 'demo:1'",
        )
        .pluck()
        .get(),
    ).toBe(1);
    expect(
      db
        .prepare("SELECT count(*) FROM name_order WHERE food_key = 'demo:41'")
        .pluck()
        .get(),
    ).toBe(0);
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
    expect(tempFiles(dir)).toEqual([]);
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
    expect(tempFiles(dir)).toEqual([]);
    expect(catalogNames(dir)).toEqual([first.file]);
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
    expect(catalogNames(dir)).toEqual([first.file]);
    expect(tempFiles(dir)).toEqual([]);
  });

  it('writes old keys and runs keyHistory.save before the swap', () => {
    const dir = tempDir();
    const first = buildCatalog({
      sources: [fakeSource('demo', DEMO_FOODS, {foods_seen: 1})],
      dir,
      now: new Date('2026-01-02T00:00:00.000Z'),
    });
    let added = 0;
    let saved = false;
    let currentAtSave = '';
    let catalogsAtSave: string[] = [];
    const nameChange: NameChange = {
      stable_id: 'demo-stable-1',
      old_key: 'demo:old',
      old_name: 'Old Dal',
      new_key: 'demo:1',
      new_name: 'Dal',
    };
    const keyHistory: KeyHistory = {
      add() {
        added++;
      },
      result: () => ({
        old_keys: new Map([['demo:old', 'demo:1']]),
        name_changed: [nameChange],
      }),
      save() {
        saved = true;
        currentAtSave = fs.readFileSync(path.join(dir, 'current.json'), 'utf8');
        catalogsAtSave = catalogNames(dir);
      },
    };
    const second = buildCatalog({
      sources: [fakeSource('demo', DEMO_FOODS, {foods_seen: 2})],
      keyHistory,
      dir,
      now: new Date('2026-01-03T00:00:00.000Z'),
    });

    expect(added).toBe(DEMO_FOODS.length);
    expect(saved).toBe(true);
    expect(JSON.parse(currentAtSave)).toEqual({file: first.file});
    expect(catalogsAtSave).toEqual([first.file]);
    expect(second.nameChanged).toEqual([nameChange]);
    const db = new Database(second.path, {readonly: true});
    expect(db.prepare('SELECT old_key, food_key FROM old_keys').all()).toEqual([
      {old_key: 'demo:old', food_key: 'demo:1'},
    ]);
    db.close();
    expect(
      JSON.parse(fs.readFileSync(path.join(dir, 'current.json'), 'utf8')),
    ).toEqual({file: second.file});
  });

  it('does not call keyHistory.save when the build fails first', () => {
    const dir = tempDir();
    const first = buildCatalog({
      sources: [fakeSource('demo', DEMO_FOODS, {foods_seen: 1})],
      dir,
      now: new Date('2026-01-02T00:00:00.000Z'),
    });
    const before = fs.readFileSync(path.join(dir, 'current.json'), 'utf8');
    let saved = false;
    const keyHistory: KeyHistory = {
      add() {},
      result: () => ({old_keys: new Map(), name_changed: []}),
      save() {
        saved = true;
      },
    };
    expect(() =>
      buildCatalog({
        sources: [failingSource()],
        keyHistory,
        dir,
        now: new Date('2026-01-03T00:00:00.000Z'),
      }),
    ).toThrow(/broken source/);
    expect(saved).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'current.json'), 'utf8')).toBe(
      before,
    );
    expect(fs.existsSync(path.join(dir, first.file))).toBe(true);
  });

  it('removes crashed temporary files but keeps protected and unrelated files', () => {
    const dir = tempDir();
    const first = buildCatalog({
      sources: [fakeSource('demo', DEMO_FOODS, {foods_seen: 1})],
      dir,
      now: new Date('2026-01-02T00:00:00.000Z'),
    });
    const leftovers = [
      '.catalog-crashed.tmp',
      '.catalog-crashed.tmp-journal',
      '.catalog-crashed.tmp-wal',
      '.catalog-crashed.tmp-shm',
      '.catalog-orphan.tmp-journal',
    ];
    for (const name of leftovers) {
      fs.writeFileSync(path.join(dir, name), 'leftover');
    }
    const unrelated = path.join(dir, '.catalog-notes.txt');
    fs.writeFileSync(unrelated, 'keep');

    const second = buildCatalog({
      sources: [fakeSource('demo', DEMO_FOODS, {foods_seen: 2})],
      dir,
      now: new Date('2026-01-03T00:00:00.000Z'),
    });

    for (const name of leftovers) {
      expect(fs.existsSync(path.join(dir, name)), name).toBe(false);
    }
    expect(fs.readFileSync(unrelated, 'utf8')).toBe('keep');
    expect(fs.existsSync(path.join(dir, '.build.lock'))).toBe(true);
    expect(fs.existsSync(path.join(dir, first.file))).toBe(true);
    expect(second.previous).toBe(first.file);
  });

  it('takes the lock before it reads current.json or removes files', () => {
    const dir = tempDir();
    const lock = takeBuildLock(dir);
    try {
      fs.writeFileSync(path.join(dir, 'current.json'), '{bad');
      const leftover = path.join(dir, '.catalog-left.tmp');
      fs.writeFileSync(leftover, 'left');
      expect(() =>
        buildCatalog({
          sources: [fakeSource('demo', DEMO_FOODS, {foods_seen: 1})],
          dir,
          now: new Date('2026-01-02T00:00:00.000Z'),
        }),
      ).toThrow(/build is running/i);
      expect(fs.readFileSync(path.join(dir, 'current.json'), 'utf8')).toBe(
        '{bad',
      );
      expect(fs.existsSync(leftover)).toBe(true);
      expect(catalogNames(dir)).toEqual([]);
    } finally {
      lock.release();
    }
  });

  it('releases the lock after a failed build', () => {
    const dir = tempDir();
    expect(() =>
      buildCatalog({
        sources: [failingSource()],
        dir,
        now: new Date('2026-01-02T00:00:00.000Z'),
      }),
    ).toThrow(/broken source/);
    const report = buildCatalog({
      sources: [fakeSource('demo', DEMO_FOODS, {foods_seen: 1})],
      dir,
      now: new Date('2026-01-03T00:00:00.000Z'),
    });
    expect(fs.existsSync(report.path)).toBe(true);
    const lock = takeBuildLock(dir);
    lock.release();
  });

  it('syncs the catalog file and current.json in the required order', () => {
    const dir = tempDir();
    const events: string[] = [];
    const originalFsync = fs.fsyncSync;
    const originalRename = fs.renameSync;
    vi.spyOn(fs, 'fsyncSync').mockImplementation(fd => {
      events.push('fsync');
      originalFsync(fd);
    });
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      const target = path.basename(String(to));
      events.push(
        target === 'current.json' ? 'rename-current' : 'rename-catalog',
      );
      originalRename(from, to);
    });

    buildCatalog({
      sources: [fakeSource('demo', DEMO_FOODS, {foods_seen: 1})],
      dir,
      now: new Date('2026-01-02T00:00:00.000Z'),
    });

    expect(events).toEqual([
      'fsync',
      'rename-catalog',
      'fsync',
      'fsync',
      'rename-current',
      'fsync',
    ]);
  });
});
