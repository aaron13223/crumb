import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it, vi} from 'vitest';
import {isGoodBackup, pruneBackups, runBackup} from '../../deploy/backup.ts';
import {
  IMAGE_FOLDER,
  imageFileNames,
  readManifest,
} from '../../deploy/backup_manifest.ts';
import {openDatabase} from '../../src/core/db/open.ts';
import {FIXED_NOW} from '../fixtures/core.ts';
import {
  ROOT,
  fileHash,
  imageNames,
  makeWorkDir,
  seedImage,
  writeImageFiles,
  writeMainFixture,
} from './helpers.ts';

const BACKUP_SCRIPT = path.join(ROOT, 'deploy', 'backup.ts');

function makeImageData(work: string, ids: readonly string[]): string {
  const dataDir = path.join(work, 'data');
  fs.mkdirSync(dataDir);
  writeMainFixture(path.join(dataDir, 'main.db'));
  const db = openDatabase(path.join(dataDir, 'main.db'), 'main');
  try {
    for (const id of ids) seedImage(db, id);
  } finally {
    db.close();
  }
  for (const id of ids) {
    writeImageFiles(
      path.join(dataDir, IMAGE_FOLDER),
      id,
      `full-${id}`,
      `preview-${id}`,
    );
  }
  return dataDir;
}

describe('backup images', () => {
  it('keeps one shared copy and lists both files in every manifest', async () => {
    const work = makeWorkDir('backup-images-share-');
    try {
      const dataDir = makeImageData(work, [
        'image:keep000001',
        'image:gone000001',
      ]);
      const db = openDatabase(path.join(dataDir, 'main.db'), 'main');
      try {
        db.prepare('UPDATE images SET deleted_at = ? WHERE id = ?').run(
          '2026-12-27T08:00:00.000Z',
          'image:gone000001',
        );
      } finally {
        db.close();
      }
      const outDir = path.join(work, 'backups');
      const start = Date.UTC(2026, 9, 19, 12);
      const backupDirs: string[] = [];
      for (let day = 0; day < 3; day++) {
        backupDirs.push(
          await runBackup({
            dataDir,
            outDir,
            now: new Date(start + day * 86_400_000),
          }),
        );
      }

      const shared = fs.readdirSync(path.join(outDir, IMAGE_FOLDER)).sort();
      expect(shared).toEqual([
        'gone000001.preview.webp',
        'gone000001.webp',
        'keep000001.preview.webp',
        'keep000001.webp',
      ]);
      expect(fs.statSync(path.join(outDir, IMAGE_FOLDER)).mode & 0o777).toBe(
        0o700,
      );
      for (const name of shared) {
        expect(
          fs.statSync(path.join(outDir, IMAGE_FOLDER, name)).mode & 0o777,
        ).toBe(0o600);
      }
      for (const backupDir of backupDirs) {
        expect(fs.readdirSync(backupDir).sort()).toEqual([
          'main.db',
          'manifest.json',
        ]);
        const manifest = readManifest(backupDir);
        expect(Object.keys(manifest.images ?? {}).sort()).toEqual(shared);
        for (const id of ['image:keep000001', 'image:gone000001']) {
          const names = imageNames(id);
          for (const name of [names.full, names.preview]) {
            const info = manifest.images?.[name];
            if (info === undefined)
              throw new Error(`Missing image entry ${name}.`);
            const file = path.join(outDir, IMAGE_FOLDER, name);
            expect(info.size).toBe(fs.statSync(file).size);
            expect(info.sha256).toBe(fileHash(file));
          }
        }
      }
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('skips missing image files and reports them in the manifest and output', () => {
    const work = makeWorkDir('backup-images-missing-');
    try {
      const dataDir = path.join(work, 'data');
      fs.mkdirSync(dataDir);
      writeMainFixture(path.join(dataDir, 'main.db'));
      const db = openDatabase(path.join(dataDir, 'main.db'), 'main');
      try {
        seedImage(db, 'image:present001');
        seedImage(db, 'image:missing001');
      } finally {
        db.close();
      }
      writeImageFiles(
        path.join(dataDir, IMAGE_FOLDER),
        'image:present001',
        'present-full',
        'present-preview',
      );
      const outDir = path.join(work, 'backups');
      const result = spawnSync(process.execPath, [BACKUP_SCRIPT, outDir], {
        cwd: ROOT,
        env: {...process.env, CRUMB_DATA_DIR: dataDir},
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);
      const backupName = fs
        .readdirSync(outDir)
        .find(name => name !== IMAGE_FOLDER);
      if (backupName === undefined) throw new Error('No backup folder found.');
      const backupDir = path.join(outDir, backupName);
      const manifest = readManifest(backupDir);
      const missingName = imageNames('image:missing001');
      expect([...(manifest.missing_images ?? [])].sort()).toEqual(
        [missingName.full, missingName.preview].sort(),
      );
      expect(Object.keys(manifest.images ?? {}).sort()).toEqual(
        Object.values(imageNames('image:present001')).sort(),
      );
      expect(isGoodBackup(backupDir)).toBe(true);
      expect(String(result.stdout)).toMatch(/missing image files/i);
      expect(String(result.stdout)).toContain(missingName.full);
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('replaces a damaged shared file with a good source file', async () => {
    const work = makeWorkDir('backup-images-damaged-');
    try {
      const dataDir = makeImageData(work, ['image:damage0001']);
      const outDir = path.join(work, 'backups');
      const first = await runBackup({
        dataDir,
        outDir,
        now: new Date(FIXED_NOW),
      });
      const names = imageNames('image:damage0001');
      const full = path.join(outDir, IMAGE_FOLDER, names.full);
      const preview = path.join(outDir, IMAGE_FOLDER, names.preview);
      const originalFull = fs.readFileSync(full);
      expect(originalFull.length).toBe(
        Buffer.from(`full-image:damage0001`).length,
      );
      const sameSize = Buffer.from(originalFull);
      sameSize.writeUInt8(sameSize.readUInt8(0) ^ 0xff, 0);
      fs.writeFileSync(full, sameSize);
      fs.writeFileSync(preview, 'short');

      const second = await runBackup({
        dataDir,
        outDir,
        now: new Date(new Date(FIXED_NOW).getTime() + 86_400_000),
      });
      expect(fs.readFileSync(full).toString()).toBe(`full-image:damage0001`);
      expect(fs.readFileSync(preview).toString()).toBe(
        `preview-image:damage0001`,
      );
      expect(fs.readdirSync(path.join(outDir, IMAGE_FOLDER))).not.toContain(
        expect.stringContaining('.tmp'),
      );
      const manifest = readManifest(second);
      for (const name of [names.full, names.preview]) {
        const info = manifest.images?.[name];
        if (info === undefined) throw new Error(`Missing image entry ${name}.`);
        const file = path.join(outDir, IMAGE_FOLDER, name);
        expect(info.size).toBe(fs.statSync(file).size);
        expect(info.sha256).toBe(fileHash(file));
      }
      expect(isGoodBackup(first)).toBe(true);
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('uses the shared copy when the source file is gone', async () => {
    const work = makeWorkDir('backup-images-shared-');
    try {
      const dataDir = makeImageData(work, ['image:shared0001']);
      const outDir = path.join(work, 'backups');
      await runBackup({dataDir, outDir, now: new Date(FIXED_NOW)});
      const names = imageNames('image:shared0001');
      fs.rmSync(path.join(dataDir, IMAGE_FOLDER), {
        recursive: true,
        force: true,
      });
      const second = await runBackup({
        dataDir,
        outDir,
        now: new Date(new Date(FIXED_NOW).getTime() + 86_400_000),
      });
      const manifest = readManifest(second);
      expect(manifest.missing_images).toBeUndefined();
      for (const name of [names.full, names.preview]) {
        const info = manifest.images?.[name];
        if (info === undefined) throw new Error(`Missing image entry ${name}.`);
        expect(info.sha256).toBe(
          fileHash(path.join(outDir, IMAGE_FOLDER, name)),
        );
      }
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('writes a shared file to a temporary name before the rename', async () => {
    const work = makeWorkDir('backup-images-temp-');
    try {
      const dataDir = makeImageData(work, ['image:temp000001']);
      const outDir = path.join(work, 'backups');
      const rename = vi.spyOn(fs, 'renameSync');
      try {
        await runBackup({dataDir, outDir, now: new Date(FIXED_NOW)});
        const imageCalls = rename.mock.calls.filter(
          ([, to]) =>
            path.dirname(String(to)) === path.join(outDir, IMAGE_FOLDER),
        );
        expect(imageCalls).toHaveLength(2);
        for (const [from, to] of imageCalls) {
          expect(String(from)).toContain('.tmp');
          expect(path.dirname(String(from))).toBe(
            path.join(outDir, IMAGE_FOLDER),
          );
          expect(path.basename(String(to))).toMatch(/\.webp$/);
        }
      } finally {
        rename.mockRestore();
      }
      expect(
        fs
          .readdirSync(path.join(outDir, IMAGE_FOLDER))
          .filter(name => name.includes('.tmp')),
      ).toEqual([]);
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('checks image size only in isGoodBackup', async () => {
    const work = makeWorkDir('backup-images-good-');
    try {
      const dataDir = makeImageData(work, ['image:good000001']);
      const outDir = path.join(work, 'backups');
      const backupDir = await runBackup({
        dataDir,
        outDir,
        now: new Date(FIXED_NOW),
      });
      const names = imageNames('image:good000001');
      const full = path.join(outDir, IMAGE_FOLDER, names.full);
      expect(isGoodBackup(backupDir)).toBe(true);

      const bytes = Buffer.from(fs.readFileSync(full));
      bytes.writeUInt8(bytes.readUInt8(0) ^ 0xff, 0);
      fs.writeFileSync(full, bytes);
      expect(isGoodBackup(backupDir)).toBe(true);

      fs.writeFileSync(full, Buffer.concat([bytes, Buffer.from('x')]));
      expect(isGoodBackup(backupDir)).toBe(false);

      fs.rmSync(full);
      expect(isGoodBackup(backupDir)).toBe(false);
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('prunes a shared image only after the last backup that names it is removed', async () => {
    const work = makeWorkDir('backup-images-prune-');
    try {
      const dataDir = makeImageData(work, [
        'image:oldonly001',
        'image:keep000001',
      ]);
      const outDir = path.join(work, 'backups');
      const start = Date.UTC(2026, 9, 19, 12);
      const first = await runBackup({
        dataDir,
        outDir,
        now: new Date(start),
      });
      const db = openDatabase(path.join(dataDir, 'main.db'), 'main');
      try {
        db.prepare('DELETE FROM images WHERE id = ?').run('image:oldonly001');
      } finally {
        db.close();
      }
      let latest = first;
      for (let day = 1; day < 15; day++) {
        latest = await runBackup({
          dataDir,
          outDir,
          now: new Date(start + day * 86_400_000),
        });
      }

      expect(fs.existsSync(first)).toBe(false);
      expect(fs.existsSync(latest)).toBe(true);
      const shared = fs.readdirSync(path.join(outDir, IMAGE_FOLDER)).sort();
      expect(shared).toEqual(['keep000001.preview.webp', 'keep000001.webp']);
      for (const name of shared) {
        expect(isGoodBackup(latest)).toBe(true);
        expect(fs.existsSync(path.join(outDir, IMAGE_FOLDER, name))).toBe(true);
      }
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('keeps the good shared file when the source file is damaged', async () => {
    const work = makeWorkDir('backup-images-bad-source-');
    try {
      const id = 'image:keep000001';
      const dataDir = makeImageData(work, [id]);
      const outDir = path.join(work, 'backups');
      const [large] = imageFileNames(id);
      const first = await runBackup({
        dataDir,
        outDir,
        now: new Date('2026-12-26T01:00:00Z'),
      });
      const shared = path.join(outDir, IMAGE_FOLDER, large);
      const good = fileHash(shared);
      const source = path.join(dataDir, IMAGE_FOLDER, large);
      fs.writeFileSync(source, 'X'.repeat(fs.statSync(source).size));
      const second = await runBackup({
        dataDir,
        outDir,
        now: new Date('2026-12-27T01:00:00Z'),
      });
      expect(fileHash(shared)).toBe(good);
      expect(readManifest(second).images?.[large]?.sha256).toBe(good);
      expect(isGoodBackup(first)).toBe(true);
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('removes no shared images when one manifest cannot be read', async () => {
    const work = makeWorkDir('backup-images-bad-manifest-');
    try {
      const dataDir = makeImageData(work, ['image:orphan0001']);
      const outDir = path.join(work, 'backups');
      const backupDir = await runBackup({
        dataDir,
        outDir,
        now: new Date(FIXED_NOW),
      });
      const names = imageNames('image:orphan0001');
      const sharedFiles = [names.full, names.preview];
      for (const name of sharedFiles)
        fs.rmSync(path.join(outDir, IMAGE_FOLDER, name));
      const broken = path.join(outDir, '2026-12-28T00-00-00-000Z');
      fs.mkdirSync(broken);
      fs.writeFileSync(path.join(broken, 'manifest.json'), '{bad json');

      pruneBackups(outDir);
      expect(fs.readdirSync(path.join(outDir, IMAGE_FOLDER))).toEqual([]);

      const orphanFile = path.join(outDir, IMAGE_FOLDER, 'orphan.webp');
      fs.writeFileSync(orphanFile, 'orphan');
      pruneBackups(outDir);
      expect(fs.existsSync(orphanFile)).toBe(true);

      fs.rmSync(broken, {recursive: true, force: true});
      pruneBackups(outDir);
      expect(fs.existsSync(orphanFile)).toBe(false);
      expect(fs.existsSync(backupDir)).toBe(true);
      expect(fs.existsSync(path.join(outDir, IMAGE_FOLDER))).toBe(true);
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('keeps images of an incomplete backup and does not count images as a backup', async () => {
    const work = makeWorkDir('backup-images-incomplete-');
    try {
      const dataDir = makeImageData(work, ['image:keep000001']);
      const outDir = path.join(work, 'backups');
      const backupDir = await runBackup({
        dataDir,
        outDir,
        now: new Date(FIXED_NOW),
      });
      const incomplete = path.join(outDir, '.tmp-2026-12-28T00-00-00-000Z-1');
      fs.mkdirSync(incomplete);
      const shared = path.join(outDir, IMAGE_FOLDER, 'extra.webp');
      fs.writeFileSync(shared, 'extra');

      pruneBackups(outDir);
      expect(fs.existsSync(shared)).toBe(true);
      expect(fs.existsSync(backupDir)).toBe(true);
      expect(fs.existsSync(incomplete)).toBe(true);
      expect(fs.existsSync(path.join(outDir, IMAGE_FOLDER))).toBe(true);

      fs.rmSync(incomplete, {recursive: true, force: true});
      pruneBackups(outDir);
      expect(fs.existsSync(shared)).toBe(false);
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('backs up and marks an old database without the images table', async () => {
    const work = makeWorkDir('backup-images-old-db-');
    try {
      const dataDir = path.join(work, 'data');
      fs.mkdirSync(dataDir);
      writeMainFixture(path.join(dataDir, 'main.db'));
      const db = openDatabase(path.join(dataDir, 'main.db'), 'main');
      try {
        db.exec(
          'DROP TABLE image_links; DROP TABLE images; PRAGMA user_version = 4;',
        );
      } finally {
        db.close();
      }
      const outDir = path.join(work, 'backups');
      const backupDir = await runBackup({
        dataDir,
        outDir,
        now: new Date(FIXED_NOW),
      });
      const manifest = readManifest(backupDir);
      expect(manifest.images).toEqual({});
      expect(fs.existsSync(path.join(outDir, IMAGE_FOLDER))).toBe(false);
      expect(isGoodBackup(backupDir)).toBe(true);
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('rejects an invalid image file name in a manifest', async () => {
    const work = makeWorkDir('backup-images-invalid-manifest-');
    try {
      const dataDir = makeImageData(work, ['image:good000001']);
      const backupDir = await runBackup({
        dataDir,
        outDir: path.join(work, 'backups'),
        now: new Date(FIXED_NOW),
      });
      const manifestFile = path.join(backupDir, 'manifest.json');
      const raw = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as Record<
        string,
        unknown
      >;
      raw['images'] = {
        '../escape.webp': {size: 1, sha256: '0'.repeat(64)},
      };
      fs.writeFileSync(manifestFile, JSON.stringify(raw));
      expect(() => readManifest(backupDir)).toThrow(/invalid image file/i);
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });
});
