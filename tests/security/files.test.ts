/** @fileoverview Security tests for catalog pointers, backup/restore names, file modes and menu YAML import. */
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {afterEach, describe, expect, it} from 'vitest';
import {runBackup} from '../../deploy/backup.ts';
import {isBackupName, readManifest} from '../../deploy/backup_manifest.ts';
import {restoreBackup} from '../../deploy/restore.ts';
import {FileCatalogStore} from '../../src/catalog/catalog_store.ts';
import {writeCatalog} from '../../src/core/db/catalog_writer.ts';
import {migrate} from '../../src/core/db/migrate.ts';
import {openDatabase} from '../../src/core/db/open.ts';
import {exportAll} from '../../src/transfer/export.ts';
import {FIXTURE_FOODS} from '../fixtures/catalog.ts';
import {FIXED_NOW} from '../fixtures/core.ts';
import {makeTempDir, removeTempDirs} from './helpers.ts';

const ROOT = path.resolve(import.meta.dirname, '../..');
const MENU_COMMAND = path.join(ROOT, 'src/core/restaurants/import_command.ts');
const tempDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = makeTempDir(prefix);
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  removeTempDirs(tempDirs);
});

function modeOf(file: string): string {
  return (fs.statSync(file).mode & 0o777).toString(8);
}

function makeCatalogFile(
  file: string,
  foods: readonly (typeof FIXTURE_FOODS)[number][] = FIXTURE_FOODS,
): void {
  const db = new Database(file);
  try {
    db.pragma('journal_mode = DELETE');
    migrate(db, 'catalog');
    writeCatalog(db, foods);
  } finally {
    db.close();
  }
}

function foodCount(db: Database.Database | null): number {
  if (db === null) return -1;
  return Number(db.prepare('SELECT count(*) FROM foods').pluck().get());
}

function makeFileDatabases(dataDir: string): void {
  fs.mkdirSync(dataDir, {recursive: true, mode: 0o755});
  const main = openDatabase(path.join(dataDir, 'main.db'), 'main');
  const restaurants = openDatabase(
    path.join(dataDir, 'restaurants.db'),
    'restaurants',
  );
  main.close();
  restaurants.close();
}

function runMenuImport(args: readonly string[]): {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
} {
  const result = spawnSync(process.execPath, [MENU_COMMAND, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 10_000,
  });
  return {
    status: result.status,
    signal: result.signal,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

describe('catalog pointer path traversal', () => {
  it('keeps the old catalog when current.json names a path outside the catalog folder', () => {
    const work = tempDir('catalog-traversal-');
    const catalogDir = path.join(work, 'catalog');
    fs.mkdirSync(catalogDir);
    const outside = path.join(work, 'outside.db');
    makeCatalogFile(outside, FIXTURE_FOODS.slice(0, 1));
    makeCatalogFile(
      path.join(catalogDir, 'catalog-a.db'),
      FIXTURE_FOODS.slice(0, 3),
    );
    const pointer = path.join(catalogDir, 'current.json');
    fs.writeFileSync(pointer, JSON.stringify({file: 'catalog-a.db'}));

    const store = new FileCatalogStore(catalogDir);
    try {
      expect(foodCount(store.current())).toBe(3);
      const rejected = [
        '../outside.db',
        '../../outside.db',
        outside,
        'sub/../outside.db',
      ];
      for (const file of rejected) {
        fs.writeFileSync(pointer, JSON.stringify({file}));
        expect(() => store.reload(), file).toThrow();
        expect(foodCount(store.current()), file).toBe(3);
      }
      for (const file of ['..', '.']) {
        fs.writeFileSync(pointer, JSON.stringify({file}));
        expect(() => store.reload(), file).toThrow();
        expect(foodCount(store.current()), file).toBe(3);
      }
    } finally {
      store.close();
    }
  });
});

describe('backup and restore names and modes', () => {
  it('rejects traversal-backed names in manifests and backup folder names', async () => {
    const work = tempDir('backup-names-');
    for (const name of [
      '../2026-12-27T00-00-00-000Z',
      '2026-12-27T00-00-00-000Z/../x',
      '2026-12-27T00-00-00-000Z ',
      '',
    ]) {
      expect(isBackupName(name), name).toBe(false);
    }
    expect(isBackupName('2026-12-27T00-00-00-000Z')).toBe(true);

    const folder = path.join(work, 'backup');
    fs.mkdirSync(folder);
    const goodInfo = {
      size: 0,
      sha256: '0'.repeat(64),
      user_version: 1,
      tables: {},
    };
    for (const name of [
      '../evil.db',
      '/tmp/evil.db',
      '__proto__',
      'constructor',
    ]) {
      fs.writeFileSync(
        path.join(folder, 'manifest.json'),
        JSON.stringify({
          created_at: new Date(FIXED_NOW).toISOString(),
          databases: {[name]: goodInfo},
        }),
      );
      expect(() => readManifest(folder), name).toThrow();
    }

    fs.writeFileSync(
      path.join(folder, 'manifest.json'),
      JSON.stringify({
        created_at: new Date(FIXED_NOW).toISOString(),
        databases: {'../evil.db': goodInfo},
      }),
    );
    const target = path.join(work, 'restore-target');
    await expect(
      restoreBackup({
        backupDir: folder,
        dataDir: target,
        healthUrl: 'not-a-url',
      }),
    ).rejects.toThrow(/unknown database/i);
    expect(fs.existsSync(target)).toBe(false);
  });

  it('writes backup, restore and export files with restrictive modes', async () => {
    const work = tempDir('modes-');
    const dataDir = path.join(work, 'data');
    makeFileDatabases(dataDir);
    const backupDir = await runBackup({
      dataDir,
      outDir: path.join(work, 'backups'),
      now: new Date(FIXED_NOW),
    });
    expect(modeOf(backupDir)).toBe('700');
    expect(modeOf(path.join(backupDir, 'main.db'))).toBe('600');
    expect(modeOf(path.join(backupDir, 'restaurants.db'))).toBe('600');
    expect(modeOf(path.join(backupDir, 'manifest.json'))).toBe('600');

    const exportDir = path.join(work, 'export');
    const main = openDatabase(path.join(dataDir, 'main.db'), 'main');
    try {
      exportAll({main, dir: exportDir});
    } finally {
      main.close();
    }
    expect(modeOf(exportDir)).toBe('700');
    for (const file of ['food.csv', 'daily.csv', 'crumb.json']) {
      expect(modeOf(path.join(exportDir, file)), file).toBe('600');
    }

    const target = path.join(work, 'restored');
    const first = await restoreBackup({
      backupDir,
      dataDir: target,
      healthUrl: 'not-a-url',
      now: new Date(FIXED_NOW),
    });
    expect(first.restored).toEqual(['main.db', 'restaurants.db']);
    expect(modeOf(target)).toBe('700');
    expect(modeOf(path.join(target, 'main.db'))).toBe('600');
    expect(modeOf(path.join(target, 'restaurants.db'))).toBe('600');

    const second = await restoreBackup({
      backupDir,
      dataDir: target,
      replace: true,
      healthUrl: 'not-a-url',
      now: new Date('2026-12-28T00:00:00Z'),
    });
    expect(second.movedTo).not.toBeNull();
    if (second.movedTo !== null) {
      expect(modeOf(second.movedTo)).toBe('700');
    }
  });

  it('creates SQLite database and WAL files owner-only', () => {
    // Also in a folder that others can enter.
    const work = tempDir('db-modes-');
    const dataDir = path.join(work, 'data');
    fs.mkdirSync(dataDir, {mode: 0o755});
    const oldUmask = process.umask(0o022);
    let db: Database.Database | undefined;
    try {
      const file = path.join(dataDir, 'main.db');
      db = openDatabase(file, 'main');
      db.prepare(
        `INSERT INTO own_foods
             (id, name, basis, nutrients_json, created_at, updated_at)
           VALUES ('own:modecheck', 'Mode Check', 'per_100g', '{}', 'now', 'now')`,
      ).run();
      const modes = ['main.db', 'main.db-wal', 'main.db-shm'].map(name =>
        modeOf(path.join(dataDir, name)),
      );
      expect(modes).toEqual(['600', '600', '600']);
    } finally {
      db?.close();
      process.umask(oldUmask);
    }
  });
});

describe('menu YAML import', () => {
  it('rejects path-like slugs and never writes outside the data folder', () => {
    const work = tempDir('menu-slugs-');
    const menu = path.join(work, 'menu.yaml');
    fs.writeFileSync(
      menu,
      [
        'restaurant:',
        '  name: Test Cafe',
        '  slug: ../../escape',
        'items:',
        '  - name: Tea',
        '    slug: ../../escape-item',
        '    sizes:',
        '      - label: Cup',
        '',
      ].join('\n'),
    );
    const dataDir = path.join(work, 'data');
    const result = runMenuImport([menu, '--dir', dataDir]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/slug/i);
    expect(fs.existsSync(path.join(work, 'escape'))).toBe(false);
    expect(fs.existsSync(dataDir)).toBe(false);
  });

  it('refuses YAML tags, alias bombs and cyclic aliases without hanging or crashing', () => {
    const work = tempDir('menu-yaml-');
    const cases: Array<{
      readonly name: string;
      readonly text: string;
      readonly pattern: RegExp;
    }> = [
      {
        name: 'js-tag',
        text: 'restaurant: !!js/function >\n  function() { return 1; }\nitems: []\n',
        pattern: /expected object|YAML/i,
      },
      {
        name: 'alias-bomb',
        text: [
          'a: &a [x,x,x,x,x,x,x,x,x,x]',
          'b: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a,*a]',
          'c: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b,*b]',
          'd: [*c,*c,*c,*c,*c,*c,*c,*c,*c,*c]',
          'restaurant:',
          '  name: Bomb',
          'items: []',
          '',
        ].join('\n'),
        pattern: /alias|resource/i,
      },
      {
        name: 'cycle',
        text: 'restaurant: &r\n  name: Cycle\n  aliases: *r\nitems: *r\n',
        pattern: /Cannot read YAML|call stack/i,
      },
    ];
    for (const item of cases) {
      const menu = path.join(work, `${item.name}.yaml`);
      fs.writeFileSync(menu, item.text);
      const dataDir = path.join(work, `data-${item.name}`);
      const result = runMenuImport([menu, '--dir', dataDir]);
      expect(result.signal, item.name).toBeNull();
      expect(result.status, item.name).toBe(1);
      expect(result.stderr, item.name).toMatch(item.pattern);
      expect(
        fs.existsSync(path.join(dataDir, 'restaurants.db')),
        item.name,
      ).toBe(false);
    }
  });

  it('treats prototype-looking YAML keys as inert data', () => {
    const work = tempDir('menu-proto-');
    const menu = path.join(work, 'menu.yaml');
    fs.writeFileSync(
      menu,
      [
        '__proto__:',
        '  polluted: true',
        'constructor:',
        '  prototype:',
        '    polluted: true',
        'restaurant:',
        '  name: Proto Cafe',
        'items:',
        '  - name: Tea',
        '    sizes:',
        '      - label: Cup',
        '',
      ].join('\n'),
    );
    const dataDir = path.join(work, 'data');
    const result = runMenuImport([menu, '--dir', dataDir]);
    expect(result.status).toBe(0);
    const db = openDatabase(
      path.join(dataDir, 'restaurants.db'),
      'restaurants',
    );
    try {
      const items = db.prepare('SELECT name FROM menu_items').all() as Array<{
        readonly name: string;
      }>;
      expect(items.map(item => item.name)).toEqual(['Tea']);
    } finally {
      db.close();
    }
  });
});
