import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {pruneBackups, runBackup} from '../../deploy/backup.ts';
import type {
  BackupDatabase,
  BackupManifest,
} from '../../deploy/backup_manifest.ts';
import {newestVersion} from '../../src/core/db/migrate.ts';
import {openDatabase} from '../../src/core/db/open.ts';
import {FIXED_NOW} from '../fixtures/core.ts';
import {
  ROOT,
  expectedTableCounts,
  fileHash,
  makeWorkDir,
  readTable,
  seedMain,
  writeMainFixture,
  writeRestaurantsFixture,
} from './helpers.ts';

const BACKUP_SCRIPT = path.join(ROOT, 'deploy', 'backup.ts');

function readManifestFile(backupDir: string): BackupManifest {
  return JSON.parse(
    fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8'),
  ) as BackupManifest;
}

describe('backup', () => {
  it('backs up while a writer keeps the database open in WAL mode', async () => {
    const work = makeWorkDir('backup-wal-');
    try {
      const dataDir = path.join(work, 'data');
      fs.mkdirSync(dataDir);
      const mainPath = path.join(dataDir, 'main.db');
      const writer = openDatabase(mainPath, 'main');
      try {
        writer.pragma('wal_autocheckpoint = 0');
        seedMain(writer);
        expect(writer.pragma('journal_mode', {simple: true})).toBe('wal');
        expect(fs.existsSync(`${mainPath}-wal`)).toBe(true);

        const outDir = path.join(work, 'backups');
        const backupDir = await runBackup({
          dataDir,
          outDir,
          now: new Date(FIXED_NOW),
        });
        expect(path.basename(backupDir)).toBe('2026-12-27T07-35-00-000Z');
        expect(fs.readdirSync(backupDir).sort()).toEqual([
          'main.db',
          'manifest.json',
        ]);

        const copy = path.join(backupDir, 'main.db');
        expect(readTable(copy, 'log_entries')).toEqual(
          writer.prepare('SELECT * FROM log_entries ORDER BY rowid').all(),
        );
        expect(readTable(copy, 'own_foods')).toEqual(
          writer.prepare('SELECT * FROM own_foods ORDER BY rowid').all(),
        );
        expect(
          writer.prepare('SELECT count(*) FROM log_entries').pluck().get(),
        ).toBe(2);

        const manifest = readManifestFile(backupDir);
        expect(manifest.created_at).toBe(new Date(FIXED_NOW).toISOString());
        expect(manifest.databases['restaurants.db']).toBeUndefined();
        const info = manifest.databases['main.db'];
        if (info === undefined)
          throw new Error('main.db is missing from manifest.');
        expect(info.size).toBe(fs.statSync(copy).size);
        expect(info.sha256).toBe(fileHash(copy));
        expect(info.user_version).toBe(newestVersion('main'));
        expect(info.tables).toEqual(expectedTableCounts(copy));
        expect(info.tables['log_entries']).toBe(2);
        expect(fs.statSync(copy).mode & 0o777).toBe(0o600);
        expect(
          fs.statSync(path.join(backupDir, 'manifest.json')).mode & 0o777,
        ).toBe(0o600);
      } finally {
        writer.close();
      }
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('backs up restaurants.db when present and records every table count', async () => {
    const work = makeWorkDir('backup-both-');
    try {
      const dataDir = path.join(work, 'data');
      fs.mkdirSync(dataDir);
      writeMainFixture(path.join(dataDir, 'main.db'));
      writeRestaurantsFixture(path.join(dataDir, 'restaurants.db'));

      const backupDir = await runBackup({
        dataDir,
        outDir: path.join(work, 'backups'),
        now: new Date('2026-12-27T12:00:00Z'),
      });
      const manifest = readManifestFile(backupDir);
      expect(Object.keys(manifest.databases).sort()).toEqual([
        'main.db',
        'restaurants.db',
      ]);
      for (const name of ['main.db', 'restaurants.db'] as const) {
        const copy = path.join(backupDir, name);
        const info = manifest.databases[name as BackupDatabase];
        if (info === undefined)
          throw new Error(`Missing manifest entry ${name}.`);
        expect(info.size).toBe(fs.statSync(copy).size);
        expect(info.sha256).toBe(fileHash(copy));
        expect(info.user_version).toBe(
          newestVersion(name === 'main.db' ? 'main' : 'restaurants'),
        );
        expect(info.tables).toEqual(expectedTableCounts(copy));
      }
      expect(manifest.databases['restaurants.db']?.tables['menu_items']).toBe(
        2,
      );
      expect(manifest.databases['restaurants.db']?.tables['menu_sizes']).toBe(
        1,
      );
      expect(manifest.databases['main.db']?.tables['own_foods']).toBe(1);
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('keeps the newest 14 daily and 8 weekly backups', async () => {
    const work = makeWorkDir('backup-retention-');
    try {
      const dataDir = path.join(work, 'data');
      fs.mkdirSync(dataDir);
      writeMainFixture(path.join(dataDir, 'main.db'));
      const outDir = path.join(work, 'backups');
      const start = Date.UTC(2026, 9, 19, 12, 0, 0);
      for (let day = 0; day < 70; day++) {
        await runBackup({
          dataDir,
          outDir,
          now: new Date(start + day * 86_400_000),
        });
      }
      await runBackup({
        dataDir,
        outDir,
        now: new Date(Date.UTC(2026, 11, 27, 18, 0, 0)),
      });

      const kept = fs.readdirSync(outDir).sort();
      const expected = [
        '2026-11-08T12-00-00-000Z',
        '2026-11-15T12-00-00-000Z',
        '2026-11-22T12-00-00-000Z',
        '2026-11-29T12-00-00-000Z',
        '2026-12-06T12-00-00-000Z',
        '2026-12-13T12-00-00-000Z',
        '2026-12-14T12-00-00-000Z',
        '2026-12-15T12-00-00-000Z',
        '2026-12-16T12-00-00-000Z',
        '2026-12-17T12-00-00-000Z',
        '2026-12-18T12-00-00-000Z',
        '2026-12-19T12-00-00-000Z',
        '2026-12-20T12-00-00-000Z',
        '2026-12-21T12-00-00-000Z',
        '2026-12-22T12-00-00-000Z',
        '2026-12-23T12-00-00-000Z',
        '2026-12-24T12-00-00-000Z',
        '2026-12-25T12-00-00-000Z',
        '2026-12-26T12-00-00-000Z',
        '2026-12-27T18-00-00-000Z',
      ];
      expect(kept).toEqual(expected);
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('never deletes the only good backup', async () => {
    const work = makeWorkDir('backup-only-');
    try {
      const dataDir = path.join(work, 'data');
      fs.mkdirSync(dataDir);
      writeMainFixture(path.join(dataDir, 'main.db'));
      const outDir = path.join(work, 'backups');
      const backupDir = await runBackup({
        dataDir,
        outDir,
        now: new Date('2026-12-27T12:00:00Z'),
      });
      fs.mkdirSync(path.join(outDir, '2020-01-01T00-00-00-000Z'));
      pruneBackups(outDir);
      expect(fs.existsSync(backupDir)).toBe(true);
      expect(fs.existsSync(path.join(backupDir, 'main.db'))).toBe(true);
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('uses <data folder>/backups by default and allows missing restaurants.db', () => {
    const work = makeWorkDir('backup-default-');
    try {
      const dataDir = path.join(work, 'data');
      fs.mkdirSync(dataDir);
      writeMainFixture(path.join(dataDir, 'main.db'));
      const result = spawnSync(process.execPath, [BACKUP_SCRIPT], {
        cwd: ROOT,
        env: {...process.env, CRUMB_DATA_DIR: dataDir},
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);
      const backupsDir = path.join(dataDir, 'backups');
      const backups = fs.readdirSync(backupsDir);
      expect(backups).toHaveLength(1);
      const backupDir = path.join(backupsDir, backups[0] ?? '');
      expect(fs.readdirSync(backupDir).sort()).toEqual([
        'main.db',
        'manifest.json',
      ]);
      expect(
        readManifestFile(backupDir).databases['restaurants.db'],
      ).toBeUndefined();
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('exits with an error when main.db is missing or damaged', () => {
    const work = makeWorkDir('backup-errors-');
    try {
      const dataDir = path.join(work, 'data');
      fs.mkdirSync(dataDir);
      const outDir = path.join(work, 'backups');
      const env = {...process.env, CRUMB_DATA_DIR: dataDir};

      const missing = spawnSync(process.execPath, [BACKUP_SCRIPT, outDir], {
        cwd: ROOT,
        env,
        encoding: 'utf8',
      });
      expect(missing.status).toBe(1);
      expect(String(missing.stderr)).toMatch(/main\.db.*does not exist/i);
      expect(fs.existsSync(outDir)).toBe(false);

      fs.writeFileSync(path.join(dataDir, 'main.db'), 'not a database');
      const damaged = spawnSync(process.execPath, [BACKUP_SCRIPT, outDir], {
        cwd: ROOT,
        env,
        encoding: 'utf8',
      });
      expect(damaged.status).toBe(1);
      expect(String(damaged.stderr)).toMatch(/error:/i);
      expect(fs.readdirSync(outDir)).toEqual([]);

      const usage = spawnSync(
        process.execPath,
        [BACKUP_SCRIPT, outDir, 'extra'],
        {cwd: ROOT, env, encoding: 'utf8'},
      );
      expect(usage.status).toBe(2);
      expect(String(usage.stderr)).toContain('Usage:');
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('copies sources.yaml and food_keys.json and records their size and hash', async () => {
    const work = makeWorkDir('backup-files-');
    try {
      const dataDir = path.join(work, 'data');
      fs.mkdirSync(dataDir);
      writeMainFixture(path.join(dataDir, 'main.db'));
      const sourcesText =
        'sources:\n  - type: food_file\n    path: foods.jsonl\n';
      const keysText = '{"version":1,"keys":{}}\n';
      fs.writeFileSync(path.join(dataDir, 'sources.yaml'), sourcesText);
      fs.writeFileSync(path.join(dataDir, 'food_keys.json'), keysText);
      const backupDir = await runBackup({
        dataDir,
        outDir: path.join(work, 'backups'),
        now: new Date('2026-12-27T12:00:00Z'),
      });

      expect(fs.readdirSync(backupDir).sort()).toEqual([
        'food_keys.json',
        'main.db',
        'manifest.json',
        'sources.yaml',
      ]);
      const manifest = readManifestFile(backupDir);
      const files = manifest.files ?? {};
      expect(Object.keys(files).sort()).toEqual([
        'food_keys.json',
        'sources.yaml',
      ]);
      for (const [name, expected] of [
        ['sources.yaml', sourcesText],
        ['food_keys.json', keysText],
      ] as const) {
        const copy = path.join(backupDir, name);
        const info = files[name];
        if (info === undefined)
          throw new Error(`Missing manifest entry ${name}.`);
        expect(info.size).toBe(fs.statSync(copy).size);
        expect(info.sha256).toBe(fileHash(copy));
        expect(fs.readFileSync(copy, 'utf8')).toBe(expected);
        expect(fs.statSync(copy).mode & 0o777).toBe(0o600);
      }
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('records only the data files that are present', async () => {
    const work = makeWorkDir('backup-one-file-');
    try {
      const dataDir = path.join(work, 'data');
      fs.mkdirSync(dataDir);
      writeMainFixture(path.join(dataDir, 'main.db'));
      fs.writeFileSync(path.join(dataDir, 'sources.yaml'), 'sources: []\n');
      const backupDir = await runBackup({
        dataDir,
        outDir: path.join(work, 'backups'),
        now: new Date('2026-12-27T12:00:00Z'),
      });
      const manifest = readManifestFile(backupDir);
      expect(Object.keys(manifest.files ?? {})).toEqual(['sources.yaml']);
      expect(fs.existsSync(path.join(backupDir, 'food_keys.json'))).toBe(false);
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('writes an empty files object when there are no data files', async () => {
    const work = makeWorkDir('backup-no-files-');
    try {
      const dataDir = path.join(work, 'data');
      fs.mkdirSync(dataDir);
      writeMainFixture(path.join(dataDir, 'main.db'));
      const backupDir = await runBackup({
        dataDir,
        outDir: path.join(work, 'backups'),
        now: new Date('2026-12-27T12:00:00Z'),
      });
      expect(readManifestFile(backupDir).files).toEqual({});
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });
});
