import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {runBackup} from '../../deploy/backup.ts';
import type {BackupManifest} from '../../deploy/backup_manifest.ts';
import {restoreBackup} from '../../deploy/restore.ts';
import {FIXED_NOW} from '../fixtures/core.ts';
import {
  ROOT,
  fileHash,
  makeWorkDir,
  readTable,
  writeMainFixture,
  writeRestaurantsFixture,
} from './helpers.ts';

const RESTORE_SCRIPT = path.join(ROOT, 'deploy', 'restore.ts');

interface SourceBackup {
  readonly dataDir: string;
  readonly backupDir: string;
}

async function closedHealthUrl(): Promise<string> {
  const server = net.createServer();
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('No port was assigned.'));
        return;
      }
      resolve(address.port);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.close(error => (error === undefined ? resolve() : reject(error)));
  });
  return `http://127.0.0.1:${port}/health`;
}

async function makeBackup(work: string): Promise<SourceBackup> {
  const dataDir = path.join(work, 'source-data');
  fs.mkdirSync(dataDir);
  writeMainFixture(path.join(dataDir, 'main.db'));
  writeRestaurantsFixture(path.join(dataDir, 'restaurants.db'));
  const backupDir = await runBackup({
    dataDir,
    outDir: path.join(work, 'backups'),
    now: new Date(FIXED_NOW),
  });
  return {dataDir, backupDir};
}

function readManifestFile(backupDir: string): BackupManifest {
  return JSON.parse(
    fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8'),
  ) as BackupManifest;
}

describe('restore', () => {
  it('restores the same rows, including null values and deleted items', async () => {
    const work = makeWorkDir('restore-roundtrip-');
    try {
      const source = await makeBackup(work);
      const target = path.join(work, 'target-data');
      const healthUrl = await closedHealthUrl();
      const result = await restoreBackup({
        backupDir: source.backupDir,
        dataDir: target,
        healthUrl,
        now: new Date('2026-12-28T00:00:00Z'),
      });
      expect(result.restored).toEqual(['main.db', 'restaurants.db']);
      expect(result.movedTo).toBeNull();
      expect(fs.readdirSync(target).sort()).toEqual([
        'main.db',
        'restaurants.db',
      ]);

      const sourceMain = path.join(source.dataDir, 'main.db');
      const targetMain = path.join(target, 'main.db');
      for (const table of ['log_entries', 'own_foods']) {
        expect(readTable(targetMain, table)).toEqual(
          readTable(sourceMain, table),
        );
      }
      const sourceRest = path.join(source.dataDir, 'restaurants.db');
      const targetRest = path.join(target, 'restaurants.db');
      for (const table of [
        'sources',
        'restaurants',
        'restaurant_aliases',
        'menu_items',
        'menu_sizes',
      ]) {
        expect(readTable(targetRest, table)).toEqual(
          readTable(sourceRest, table),
        );
      }

      const rows = readTable(targetMain, 'log_entries') as Array<
        Record<string, unknown>
      >;
      const active = rows.find(row => row['id'] === 'entry:active0001');
      const deleted = rows.find(row => row['id'] === 'entry:deleted001');
      expect(active?.['amount']).toBeNull();
      expect(active?.['grams']).toBeNull();
      expect(active?.['kcal']).toBeNull();
      expect(deleted?.['deleted_at']).toBe('2026-12-27T09:00:00+05:30');
      expect(fs.statSync(targetMain).mode & 0o777).toBe(0o600);
      expect(fs.statSync(targetRest).mode & 0o777).toBe(0o600);
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('restores when restaurants.db is absent from the backup', async () => {
    const work = makeWorkDir('restore-no-restaurants-');
    try {
      const dataDir = path.join(work, 'source-data');
      fs.mkdirSync(dataDir);
      writeMainFixture(path.join(dataDir, 'main.db'));
      const backupDir = await runBackup({
        dataDir,
        outDir: path.join(work, 'backups'),
        now: new Date(FIXED_NOW),
      });
      const target = path.join(work, 'target-data');
      const result = await restoreBackup({
        backupDir,
        dataDir: target,
        healthUrl: await closedHealthUrl(),
      });
      expect(result.restored).toEqual(['main.db']);
      expect(fs.readdirSync(target)).toEqual(['main.db']);
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('refuses a damaged backup before writing the target', async () => {
    const work = makeWorkDir('restore-damaged-');
    try {
      const source = await makeBackup(work);
      const healthUrl = await closedHealthUrl();

      const dbFile = path.join(source.backupDir, 'main.db');
      const bytes = Buffer.from(fs.readFileSync(dbFile));
      bytes.writeUInt8(bytes.readUInt8(20) ^ 0xff, 20);
      fs.writeFileSync(dbFile, bytes);
      const target = path.join(work, 'target-data');
      await expect(
        restoreBackup({
          backupDir: source.backupDir,
          dataDir: target,
          healthUrl,
        }),
      ).rejects.toThrow(/hash.*manifest/i);
      expect(fs.existsSync(target)).toBe(false);

      const noManifest = path.join(work, 'no-manifest');
      fs.cpSync(source.backupDir, noManifest, {recursive: true});
      fs.rmSync(path.join(noManifest, 'manifest.json'));
      await expect(
        restoreBackup({backupDir: noManifest, dataDir: target, healthUrl}),
      ).rejects.toThrow(/manifest/i);

      const badIntegrity = path.join(work, 'bad-integrity');
      fs.cpSync(source.backupDir, badIntegrity, {recursive: true});
      const badDb = path.join(badIntegrity, 'main.db');
      const full = fs.readFileSync(badDb);
      fs.writeFileSync(badDb, full.subarray(0, 100));
      const manifest = readManifestFile(badIntegrity);
      const info = manifest.databases['main.db'];
      if (info === undefined)
        throw new Error('main.db is missing from manifest.');
      const updated = {
        created_at: manifest.created_at,
        databases: {
          ...manifest.databases,
          'main.db': {
            ...info,
            size: fs.statSync(badDb).size,
            sha256: fileHash(badDb),
          },
        },
      };
      fs.writeFileSync(
        path.join(badIntegrity, 'manifest.json'),
        JSON.stringify(updated),
      );
      const integrityTarget = path.join(work, 'integrity-target');
      await expect(
        restoreBackup({
          backupDir: badIntegrity,
          dataDir: integrityTarget,
          healthUrl,
        }),
      ).rejects.toThrow(/integrity|malformed|not a database/i);
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('moves old databases, -wal and -shm files aside when replacing', async () => {
    const work = makeWorkDir('restore-replace-');
    try {
      const source = await makeBackup(work);
      const target = path.join(work, 'target-data');
      fs.mkdirSync(target);
      writeMainFixture(path.join(target, 'main.db'));
      fs.writeFileSync(path.join(target, 'restaurants.db'), 'old-restaurants');
      const oldMain = fs.readFileSync(path.join(target, 'main.db'));
      const sidecars = [
        'main.db-wal',
        'main.db-shm',
        'restaurants.db-wal',
        'restaurants.db-shm',
      ] as const;
      for (const name of sidecars) {
        fs.writeFileSync(path.join(target, name), `old-${name}`);
      }
      const healthUrl = await closedHealthUrl();

      await expect(
        restoreBackup({
          backupDir: source.backupDir,
          dataDir: target,
          healthUrl,
        }),
      ).rejects.toThrow(/already has.*--replace/is);
      expect(
        fs.readFileSync(path.join(target, 'main.db')).equals(oldMain),
      ).toBe(true);
      expect(fs.existsSync(path.join(target, 'main.db-wal'))).toBe(true);

      const result = await restoreBackup({
        backupDir: source.backupDir,
        dataDir: target,
        replace: true,
        healthUrl,
        now: new Date('2026-12-28T01:02:03.004Z'),
      });
      const expectedAside = path.join(
        target,
        'before-restore-2026-12-28T01-02-03-004Z',
      );
      expect(result.movedTo).toBe(expectedAside);
      expect(fs.readdirSync(expectedAside).sort()).toEqual(
        ['main.db', 'restaurants.db', ...sidecars].sort(),
      );
      expect(
        fs.readFileSync(path.join(expectedAside, 'main.db')).equals(oldMain),
      ).toBe(true);
      expect(
        fs.readFileSync(path.join(expectedAside, 'restaurants.db')).toString(),
      ).toBe('old-restaurants');
      for (const name of sidecars) {
        expect(fs.readFileSync(path.join(expectedAside, name)).toString()).toBe(
          `old-${name}`,
        );
      }

      expect(fs.readdirSync(target).sort()).toEqual([
        'before-restore-2026-12-28T01-02-03-004Z',
        'main.db',
        'restaurants.db',
      ]);
      expect(fileHash(path.join(target, 'main.db'))).toBe(
        fileHash(path.join(source.backupDir, 'main.db')),
      );
      expect(fileHash(path.join(target, 'restaurants.db'))).toBe(
        fileHash(path.join(source.backupDir, 'restaurants.db')),
      );
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('refuses when the server answers on the health URL', async () => {
    const work = makeWorkDir('restore-health-');
    const server = http.createServer((_request, response) => {
      response.writeHead(200, {'content-type': 'application/json'});
      response.end('{"ok":true}');
    });
    try {
      const source = await makeBackup(work);
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('No port was assigned.');
      }
      const target = path.join(work, 'target-data');
      await expect(
        restoreBackup({
          backupDir: source.backupDir,
          dataDir: target,
          healthUrl: `http://127.0.0.1:${address.port}/health`,
        }),
      ).rejects.toThrow(/stop the server/i);
      expect(fs.existsSync(target)).toBe(false);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(error =>
          error === undefined ? resolve() : reject(error),
        );
      });
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('works through the command line and returns an error for a bad backup', async () => {
    const work = makeWorkDir('restore-cli-');
    try {
      const source = await makeBackup(work);
      const healthUrl = await closedHealthUrl();
      const target = path.join(work, 'target-data');
      const env = {...process.env, CRUMB_HEALTH_URL: healthUrl};
      const run = spawnSync(
        process.execPath,
        [RESTORE_SCRIPT, source.backupDir, target],
        {cwd: ROOT, env, encoding: 'utf8'},
      );
      expect(run.status).toBe(0);
      expect(String(run.stdout)).toContain('Restored main.db, restaurants.db');
      expect(fs.existsSync(path.join(target, 'main.db'))).toBe(true);

      const damaged = path.join(work, 'damaged');
      fs.cpSync(source.backupDir, damaged, {recursive: true});
      const dbFile = path.join(damaged, 'main.db');
      const bytes = Buffer.from(fs.readFileSync(dbFile));
      bytes.writeUInt8(bytes.readUInt8(20) ^ 0xff, 20);
      fs.writeFileSync(dbFile, bytes);
      const badTarget = path.join(work, 'bad-target');
      const bad = spawnSync(
        process.execPath,
        [RESTORE_SCRIPT, damaged, badTarget],
        {cwd: ROOT, env, encoding: 'utf8'},
      );
      expect(bad.status).toBe(1);
      expect(String(bad.stderr)).toMatch(/hash.*manifest/i);

      const usage = spawnSync(process.execPath, [RESTORE_SCRIPT], {
        cwd: ROOT,
        env,
        encoding: 'utf8',
      });
      expect(usage.status).toBe(2);
      expect(String(usage.stderr)).toContain('Stop the Crumb server');
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('refuses a backup whose file size does not match the manifest', async () => {
    const work = makeWorkDir('restore-size-');
    try {
      const source = await makeBackup(work);
      const wrongSize = path.join(work, 'wrong-size');
      fs.cpSync(source.backupDir, wrongSize, {recursive: true});
      const manifest = readManifestFile(wrongSize);
      const info = manifest.databases['main.db'];
      if (info === undefined)
        throw new Error('main.db is missing from manifest.');
      const updated = {
        created_at: manifest.created_at,
        databases: {
          ...manifest.databases,
          'main.db': {...info, size: info.size + 1},
        },
      };
      fs.writeFileSync(
        path.join(wrongSize, 'manifest.json'),
        JSON.stringify(updated),
      );
      await expect(
        restoreBackup({
          backupDir: wrongSize,
          dataDir: path.join(work, 'target-data'),
          healthUrl: await closedHealthUrl(),
        }),
      ).rejects.toThrow(/size.*manifest/i);
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });
});
