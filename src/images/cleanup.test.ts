import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {FixedClock, memoryMain} from '../../tests/fixtures/core.ts';
import type {Crumb} from '../core/contracts/crumb.ts';
import type {ImageFiles} from '../core/contracts/images.ts';
import {setupFlow} from '../core/flow/test_helpers.ts';
import {SqliteImageService} from '../core/images/image_service.ts';
import {logFoodInputSchema, updateEntryInputSchema} from '../schemas/log.ts';
import {cleanUpImages} from './cleanup.ts';
import {SharpImageFiles} from './image_files.ts';

const NOW = new Date('2026-12-28T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const dbs: ReturnType<typeof memoryMain>[] = [];
const dirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, {recursive: true, force: true});
  }
  for (const db of dbs.splice(0)) db.close();
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crumb-cleanup-test-'));
  dirs.push(dir);
  return dir;
}

function imagePath(dir: string, id: string, preview = false): string {
  const suffix = id.slice('image:'.length);
  return path.join(dir, preview ? `${suffix}.preview.webp` : `${suffix}.webp`);
}

function setup() {
  const db = memoryMain();
  dbs.push(db);
  const clock = new FixedClock(NOW.toISOString());
  const service = new SqliteImageService(db, clock);
  const root = tempDir();
  const dir = path.join(root, 'images');
  const files = new SharpImageFiles(dir);
  const crumb = {
    expiredImages: (now: Date) => service.expired(now),
    purgeImages: (ids: readonly string[]) => service.purge(ids),
    imageIds: () => service.ids(),
  } as unknown as Crumb;
  return {clock, service, files, dir, crumb};
}

async function tinyJpeg(color: string): Promise<Buffer> {
  return sharp({
    create: {width: 10, height: 10, channels: 3, background: color},
  })
    .jpeg()
    .toBuffer();
}

interface SeedOptions {
  readonly createdAt: Date;
  readonly linkedTo?: string;
  readonly deletedAt?: Date;
}

async function seedImage(
  context: ReturnType<typeof setup>,
  options: SeedOptions,
): Promise<string> {
  const {clock, service, files} = context;
  const saved = await files.save(await tinyJpeg('#336699'));
  clock.set(options.createdAt.toISOString());
  service.add({
    id: saved.id,
    width: saved.width,
    height: saved.height,
    bytes: saved.bytes,
    caption: null,
  });
  if (options.linkedTo !== undefined) {
    service.setLinks(options.linkedTo, [saved.id]);
  }
  if (options.deletedAt !== undefined) {
    clock.set(options.deletedAt.toISOString());
    service.remove(saved.id);
  }
  return saved.id;
}

function setTimes(dir: string, id: string, date: Date): void {
  fs.utimesSync(imagePath(dir, id), date, date);
  fs.utimesSync(imagePath(dir, id, true), date, date);
}

describe('cleanUpImages', () => {
  it('removes expired rows and their files at the 24 hour and 30 day limits', async () => {
    const context = setup();
    const {service, files, dir, crumb} = context;
    const recent = await seedImage(context, {
      createdAt: new Date(NOW.getTime() - 23 * HOUR),
    });
    const orphan = await seedImage(context, {
      createdAt: new Date(NOW.getTime() - 25 * HOUR),
    });
    const linked = await seedImage(context, {
      createdAt: new Date(NOW.getTime() - 40 * DAY),
      linkedTo: 'recipe:deleted001',
    });
    const deletedRecent = await seedImage(context, {
      createdAt: new Date(NOW.getTime() - 40 * DAY),
      linkedTo: 'recipe:deleted002',
      deletedAt: new Date(NOW.getTime() - 29 * DAY),
    });
    const deletedOld = await seedImage(context, {
      createdAt: new Date(NOW.getTime() - 40 * DAY),
      linkedTo: 'recipe:deleted003',
      deletedAt: new Date(NOW.getTime() - 31 * DAY),
    });

    const removed = await cleanUpImages({crumb, files, now: NOW});
    expect(removed).toBe(2);
    expect(service.ids().sort()).toEqual(
      [recent, linked, deletedRecent].sort(),
    );
    expect(service.ids()).not.toContain(orphan);
    expect(service.ids()).not.toContain(deletedOld);
    expect(fs.existsSync(imagePath(dir, orphan))).toBe(false);
    expect(fs.existsSync(imagePath(dir, orphan, true))).toBe(false);
    expect(fs.existsSync(imagePath(dir, deletedOld))).toBe(false);
    expect(fs.existsSync(imagePath(dir, recent))).toBe(true);
    expect(fs.existsSync(imagePath(dir, linked))).toBe(true);
    expect(fs.existsSync(imagePath(dir, deletedRecent))).toBe(true);
  });

  it('removes old orphan files and old temporary files only', async () => {
    const context = setup();
    const {files, dir, crumb} = context;
    const oldOrphan = await files.save(await tinyJpeg('#111111'));
    const recentOrphan = await files.save(await tinyJpeg('#222222'));
    setTimes(dir, oldOrphan.id, new Date(NOW.getTime() - 25 * HOUR));
    setTimes(dir, recentOrphan.id, new Date(NOW.getTime() - 23 * HOUR));

    const oldTemp = path.join(dir, '.tmp-old-leftover.webp');
    const recentTemp = path.join(dir, '.tmp-new-leftover.webp');
    fs.writeFileSync(oldTemp, 'partial');
    fs.writeFileSync(recentTemp, 'partial');
    const oldTime = new Date(NOW.getTime() - 25 * HOUR);
    const recentTime = new Date(NOW.getTime() - 23 * HOUR);
    fs.utimesSync(oldTemp, oldTime, oldTime);
    fs.utimesSync(recentTemp, recentTime, recentTime);

    const removed = await cleanUpImages({crumb, files, now: NOW});
    expect(removed).toBe(1);
    expect(fs.existsSync(imagePath(dir, oldOrphan.id))).toBe(false);
    expect(fs.existsSync(imagePath(dir, recentOrphan.id))).toBe(true);
    expect(fs.existsSync(oldTemp)).toBe(false);
    expect(fs.existsSync(recentTemp)).toBe(true);
    expect((await files.list()).map(file => file.id)).toEqual([
      recentOrphan.id,
    ]);
  });

  it('continues when one file removal fails and logs the error', async () => {
    const removed: string[] = [];
    const crumb = {
      expiredImages: () => ['image:alpha00001', 'image:beta000002'],
      purgeImages: (ids: readonly string[]) => {
        removed.push(...ids);
      },
      imageIds: () => [],
    } as unknown as Crumb;
    const files: ImageFiles = {
      save: async () => {
        throw new Error('unused');
      },
      read: async () => null,
      remove: async id => {
        removed.push(`remove:${id}`);
        if (id === 'image:alpha00001') throw new Error('Simulated disk error');
      },
      list: async () => [],
      removeTemporaryFiles: async () => undefined,
    };
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const count = await cleanUpImages({crumb, files, now: NOW});
    expect(count).toBe(1);
    expect(removed).toContain('remove:image:alpha00001');
    expect(removed).toContain('remove:image:beta000002');
    expect(errorSpy).toHaveBeenCalled();
  });

  it('tolerates two cleanups at the same time', async () => {
    const context = setup();
    const {files, dir, crumb} = context;
    const expired = await seedImage(context, {
      createdAt: new Date(NOW.getTime() - 25 * HOUR),
    });
    const oldTemp = path.join(dir, '.tmp-race.webp');
    fs.writeFileSync(oldTemp, 'partial');
    const oldTime = new Date(NOW.getTime() - 25 * HOUR);
    fs.utimesSync(oldTemp, oldTime, oldTime);

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const results = await Promise.all([
      cleanUpImages({crumb, files, now: NOW}),
      cleanUpImages({crumb, files, now: NOW}),
    ]);
    expect(results.every(result => typeof result === 'number')).toBe(true);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(fs.existsSync(imagePath(dir, expired))).toBe(false);
    expect(fs.existsSync(oldTemp)).toBe(false);
  });
});

describe('cleanUpImages and old versions', () => {
  it('keeps an image that an edit removed from an entry', async () => {
    const {app, main, restaurants, clock} = setupFlow(NOW.toISOString());
    dbs.push(main, restaurants);
    const dir = path.join(tempDir(), 'images');
    const files = new SharpImageFiles(dir);
    const saved = await files.save(await tinyJpeg('#445566'));
    app.addImage({...saved, caption: null});
    const logged = app.logFood(
      logFoodInputSchema.parse({
        items: [{name: 'Invented soup', nutrients: {kcal: 100}}],
        meal: 'lunch',
        image_ids: [saved.id],
      }),
    );
    const id = logged.entries[0]?.id ?? '';
    app.updateEntry(updateEntryInputSchema.parse({id, image_ids: []}));
    const now = new Date(NOW.getTime() + 2 * DAY);
    clock.set(now.toISOString());

    expect(await cleanUpImages({crumb: app, files, now})).toBe(0);
    expect(app.imageIds()).toEqual([saved.id]);
    expect(fs.existsSync(imagePath(dir, saved.id))).toBe(true);
  });
});
