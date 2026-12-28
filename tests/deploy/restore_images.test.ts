import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it, vi} from 'vitest';
import {runBackup} from '../../deploy/backup.ts';
import {IMAGE_FOLDER, readManifest} from '../../deploy/backup_manifest.ts';
import {restoreBackup} from '../../deploy/restore.ts';
import {openDatabase} from '../../src/core/db/open.ts';
import {FIXED_NOW} from '../fixtures/core.ts';
import {
  fileHash,
  imageNames,
  makeWorkDir,
  readTable,
  seedImage,
  writeImageFiles,
  writeMainFixture,
} from './helpers.ts';

const HEALTH_URL = 'http://127.0.0.1:1/health';

interface ImageBackup {
  readonly dataDir: string;
  readonly backupDir: string;
  readonly sharedDir: string;
}

async function makeImageBackup(
  work: string,
  ids: readonly string[],
  deletedIds: readonly string[] = [],
): Promise<ImageBackup> {
  const dataDir = path.join(work, 'source-data');
  fs.mkdirSync(dataDir);
  writeMainFixture(path.join(dataDir, 'main.db'));
  const db = openDatabase(path.join(dataDir, 'main.db'), 'main');
  try {
    for (const id of ids) seedImage(db, id);
    for (const id of deletedIds) seedImage(db, id, true);
  } finally {
    db.close();
  }
  for (const id of [...ids, ...deletedIds]) {
    writeImageFiles(
      path.join(dataDir, IMAGE_FOLDER),
      id,
      `full-${id}`,
      `preview-${id}`,
    );
  }
  const outDir = path.join(work, 'backups');
  const backupDir = await runBackup({
    dataDir,
    outDir,
    now: new Date(FIXED_NOW),
  });
  return {dataDir, backupDir, sharedDir: path.join(outDir, IMAGE_FOLDER)};
}

function imageFilesFor(ids: readonly string[]): string[] {
  return ids.flatMap(id => {
    const names = imageNames(id);
    return [names.full, names.preview];
  });
}

describe('restore images', () => {
  it('restores every image file and its row with private modes', async () => {
    const work = makeWorkDir('restore-images-full-');
    try {
      const ids = ['image:active0001'];
      const deletedIds = ['image:deleted001'];
      const source = await makeImageBackup(work, ids, deletedIds);
      const target = path.join(work, 'target-data');
      const result = await restoreBackup({
        backupDir: source.backupDir,
        dataDir: target,
        healthUrl: HEALTH_URL,
        now: new Date('2026-12-28T00:00:00.000Z'),
      });
      expect(result.restored).toEqual(['main.db']);
      expect(result.movedTo).toBeNull();
      expect(fs.readdirSync(target).sort()).toEqual(['images', 'main.db']);
      expect(readTable(path.join(target, 'main.db'), 'images')).toEqual(
        readTable(path.join(source.dataDir, 'main.db'), 'images'),
      );
      const targetImages = path.join(target, IMAGE_FOLDER);
      expect(fs.statSync(targetImages).mode & 0o777).toBe(0o700);
      const expectedFiles = imageFilesFor([...ids, ...deletedIds]).sort();
      expect(fs.readdirSync(targetImages).sort()).toEqual(expectedFiles);
      for (const id of [...ids, ...deletedIds]) {
        const names = imageNames(id);
        for (const name of [names.full, names.preview]) {
          const file = path.join(targetImages, name);
          expect(fs.readFileSync(file, 'utf8')).toBe(
            name === names.full ? `full-${id}` : `preview-${id}`,
          );
          expect(fs.statSync(file).mode & 0o777).toBe(0o600);
        }
      }
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('stops before any change when a shared image is missing', async () => {
    const work = makeWorkDir('restore-images-missing-');
    try {
      const source = await makeImageBackup(work, ['image:missing001']);
      const names = imageNames('image:missing001');
      fs.rmSync(path.join(source.sharedDir, names.preview));
      const target = path.join(work, 'target-data');
      fs.mkdirSync(target);
      fs.writeFileSync(path.join(target, 'main.db'), 'old-main');
      fs.mkdirSync(path.join(target, IMAGE_FOLDER));
      fs.writeFileSync(
        path.join(target, IMAGE_FOLDER, 'old.webp'),
        'old-image',
      );

      await expect(
        restoreBackup({
          backupDir: source.backupDir,
          dataDir: target,
          replace: true,
          healthUrl: HEALTH_URL,
        }),
      ).rejects.toThrow(/missing image/i);
      expect(fs.readdirSync(target).sort()).toEqual(['images', 'main.db']);
      expect(fs.readFileSync(path.join(target, 'main.db'), 'utf8')).toBe(
        'old-main',
      );
      expect(
        fs.readFileSync(path.join(target, IMAGE_FOLDER, 'old.webp'), 'utf8'),
      ).toBe('old-image');
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('stops before any change when a shared image has a bad hash or size', async () => {
    const work = makeWorkDir('restore-images-damaged-');
    try {
      const source = await makeImageBackup(work, ['image:damage0001']);
      const names = imageNames('image:damage0001');
      const full = path.join(source.sharedDir, names.full);
      const original = fs.readFileSync(full);
      const changed = Buffer.from(original);
      changed.writeUInt8(changed.readUInt8(0) ^ 0xff, 0);
      fs.writeFileSync(full, changed);
      const target = path.join(work, 'target-data');
      await expect(
        restoreBackup({
          backupDir: source.backupDir,
          dataDir: target,
          healthUrl: HEALTH_URL,
        }),
      ).rejects.toThrow(/image hash.*manifest/i);
      expect(fs.existsSync(target)).toBe(false);

      fs.writeFileSync(full, Buffer.concat([original, Buffer.from('x')]));
      await expect(
        restoreBackup({
          backupDir: source.backupDir,
          dataDir: target,
          healthUrl: HEALTH_URL,
        }),
      ).rejects.toThrow(/image size.*manifest/i);
      expect(fs.existsSync(target)).toBe(false);
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('moves the old images folder aside when replacing', async () => {
    const work = makeWorkDir('restore-images-replace-');
    try {
      const source = await makeImageBackup(work, ['image:new0000001']);
      const target = path.join(work, 'target-data');
      fs.mkdirSync(target);
      writeMainFixture(path.join(target, 'main.db'));
      fs.mkdirSync(path.join(target, IMAGE_FOLDER));
      fs.writeFileSync(
        path.join(target, IMAGE_FOLDER, 'old.webp'),
        'old-image',
      );
      const oldMain = fs.readFileSync(path.join(target, 'main.db'));

      await expect(
        restoreBackup({
          backupDir: source.backupDir,
          dataDir: target,
          healthUrl: HEALTH_URL,
        }),
      ).rejects.toThrow(/already has.*--replace/i);
      expect(
        fs.readFileSync(path.join(target, IMAGE_FOLDER, 'old.webp'), 'utf8'),
      ).toBe('old-image');

      const result = await restoreBackup({
        backupDir: source.backupDir,
        dataDir: target,
        replace: true,
        healthUrl: HEALTH_URL,
        now: new Date('2026-12-28T01:02:03.004Z'),
      });
      const aside = path.join(
        target,
        'before-restore-2026-12-28T01-02-03-004Z',
      );
      expect(result.movedTo).toBe(aside);
      expect(fs.readdirSync(aside).sort()).toEqual(['images', 'main.db']);
      expect(
        fs.readFileSync(path.join(aside, IMAGE_FOLDER, 'old.webp'), 'utf8'),
      ).toBe('old-image');
      expect(fs.readFileSync(path.join(aside, 'main.db')).equals(oldMain)).toBe(
        true,
      );
      expect(fs.statSync(aside).mode & 0o777).toBe(0o700);
      expect(fs.readdirSync(path.join(target, IMAGE_FOLDER)).sort()).toEqual(
        imageFilesFor(['image:new0000001']).sort(),
      );
      expect(fs.existsSync(path.join(target, IMAGE_FOLDER, 'old.webp'))).toBe(
        false,
      );
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('moves the old images folder aside for an old backup without images', async () => {
    const work = makeWorkDir('restore-images-old-manifest-');
    try {
      const source = await makeImageBackup(work, ['image:old0000001']);
      const manifestFile = path.join(source.backupDir, 'manifest.json');
      const raw = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as Record<
        string,
        unknown
      >;
      delete raw['images'];
      delete raw['missing_images'];
      fs.writeFileSync(manifestFile, JSON.stringify(raw));

      const target = path.join(work, 'target-data');
      fs.mkdirSync(target);
      writeMainFixture(path.join(target, 'main.db'));
      fs.mkdirSync(path.join(target, IMAGE_FOLDER));
      fs.writeFileSync(
        path.join(target, IMAGE_FOLDER, 'old.webp'),
        'old-image',
      );
      await expect(
        restoreBackup({
          backupDir: source.backupDir,
          dataDir: target,
          healthUrl: HEALTH_URL,
        }),
      ).rejects.toThrow(/already has.*--replace/i);

      const result = await restoreBackup({
        backupDir: source.backupDir,
        dataDir: target,
        replace: true,
        healthUrl: HEALTH_URL,
        now: new Date('2026-12-28T02:00:00.000Z'),
      });
      const aside = path.join(
        target,
        'before-restore-2026-12-28T02-00-00-000Z',
      );
      expect(result.movedTo).toBe(aside);
      expect(fs.existsSync(path.join(aside, IMAGE_FOLDER, 'old.webp'))).toBe(
        true,
      );
      expect(fs.existsSync(path.join(target, IMAGE_FOLDER))).toBe(false);
      expect(fs.readdirSync(target).sort()).toEqual([
        path.basename(aside),
        'main.db',
      ]);
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('rolls back copied images and old files after a copy failure', async () => {
    const work = makeWorkDir('restore-images-rollback-copy-');
    try {
      const ids = ['image:first00001', 'image:second0001'];
      const source = await makeImageBackup(work, ids);
      const target = path.join(work, 'target-data');
      fs.mkdirSync(target);
      fs.writeFileSync(path.join(target, 'main.db'), 'old-main');
      fs.mkdirSync(path.join(target, IMAGE_FOLDER));
      fs.writeFileSync(
        path.join(target, IMAGE_FOLDER, 'old.webp'),
        'old-image',
      );
      const originalCopy = fs.copyFileSync;
      const spy = vi
        .spyOn(fs, 'copyFileSync')
        .mockImplementation((from, to, mode) => {
          if (String(to).endsWith('second0001.webp')) {
            throw new Error('Test image copy failure.');
          }
          originalCopy(from, to, mode);
        });
      try {
        await expect(
          restoreBackup({
            backupDir: source.backupDir,
            dataDir: target,
            replace: true,
            healthUrl: HEALTH_URL,
          }),
        ).rejects.toThrow('Test image copy failure.');
      } finally {
        spy.mockRestore();
      }

      expect(fs.readdirSync(target).sort()).toEqual(['images', 'main.db']);
      expect(fs.readFileSync(path.join(target, 'main.db'), 'utf8')).toBe(
        'old-main',
      );
      expect(fs.readdirSync(path.join(target, IMAGE_FOLDER))).toEqual([
        'old.webp',
      ]);
      expect(
        fs.readFileSync(path.join(target, IMAGE_FOLDER, 'old.webp'), 'utf8'),
      ).toBe('old-image');
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('rolls back images when the database integrity check fails late', async () => {
    const work = makeWorkDir('restore-images-rollback-late-');
    try {
      const source = await makeImageBackup(work, ['image:late0000001']);
      const dbFile = path.join(source.backupDir, 'main.db');
      const bytes = Buffer.from(fs.readFileSync(dbFile));
      bytes.writeUInt8(bytes.readUInt8(20) ^ 0xff, 20);
      fs.writeFileSync(dbFile, bytes);
      const manifestFile = path.join(source.backupDir, 'manifest.json');
      const manifest = JSON.parse(
        fs.readFileSync(manifestFile, 'utf8'),
      ) as Record<string, unknown>;
      const databases = manifest['databases'] as Record<
        string,
        Record<string, unknown>
      >;
      databases['main.db'] = {
        ...databases['main.db'],
        size: fs.statSync(dbFile).size,
        sha256: fileHash(dbFile),
      };
      fs.writeFileSync(manifestFile, JSON.stringify(manifest));

      const target = path.join(work, 'target-data');
      fs.mkdirSync(target);
      fs.writeFileSync(path.join(target, 'main.db'), 'old-main');
      fs.mkdirSync(path.join(target, IMAGE_FOLDER));
      fs.writeFileSync(
        path.join(target, IMAGE_FOLDER, 'old.webp'),
        'old-image',
      );

      await expect(
        restoreBackup({
          backupDir: source.backupDir,
          dataDir: target,
          replace: true,
          healthUrl: HEALTH_URL,
        }),
      ).rejects.toThrow(/integrity|malformed|not a database/i);
      expect(fs.readdirSync(target).sort()).toEqual(['images', 'main.db']);
      expect(fs.readFileSync(path.join(target, 'main.db'), 'utf8')).toBe(
        'old-main',
      );
      expect(fs.readdirSync(path.join(target, IMAGE_FOLDER))).toEqual([
        'old.webp',
      ]);
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('restores an old database without the images table', async () => {
    const work = makeWorkDir('restore-images-old-db-');
    try {
      const dataDir = path.join(work, 'source-data');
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
      const backupDir = await runBackup({
        dataDir,
        outDir: path.join(work, 'backups'),
        now: new Date(FIXED_NOW),
      });
      const target = path.join(work, 'target-data');
      const result = await restoreBackup({
        backupDir,
        dataDir: target,
        healthUrl: HEALTH_URL,
      });
      expect(result.restored).toEqual(['main.db']);
      expect(fs.readdirSync(target)).toEqual(['main.db']);
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('restores a backup that recorded a missing image', async () => {
    const work = makeWorkDir('restore-images-missing-entry-');
    try {
      const dataDir = path.join(work, 'source-data');
      fs.mkdirSync(dataDir);
      writeMainFixture(path.join(dataDir, 'main.db'));
      const db = openDatabase(path.join(dataDir, 'main.db'), 'main');
      try {
        seedImage(db, 'image:absent0001');
      } finally {
        db.close();
      }
      const backupDir = await runBackup({
        dataDir,
        outDir: path.join(work, 'backups'),
        now: new Date(FIXED_NOW),
      });
      const manifest = readManifest(backupDir);
      expect(manifest.missing_images?.length).toBe(2);
      const target = path.join(work, 'target-data');
      const result = await restoreBackup({
        backupDir,
        dataDir: target,
        healthUrl: HEALTH_URL,
      });
      expect(result.restored).toEqual(['main.db']);
      expect(fs.readdirSync(target)).toEqual(['main.db']);
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });
});
