import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {CrumbError} from '../core/contracts/errors.ts';
import {SharpImageFiles} from './image_files.ts';

const dirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crumb-image-test-'));
  dirs.push(dir);
  return dir;
}

function imageDir(): {root: string; dir: string; files: SharpImageFiles} {
  const root = tempDir();
  const dir = path.join(root, 'images');
  return {root, dir, files: new SharpImageFiles(dir)};
}

async function solid(
  format: 'jpeg' | 'png' | 'webp',
  width = 120,
  height = 80,
  color: {r: number; g: number; b: number} = {r: 20, g: 120, b: 210},
): Promise<Buffer> {
  const image = sharp({
    create: {width, height, channels: 3, background: color},
  });
  if (format === 'jpeg') return image.jpeg({quality: 90}).toBuffer();
  if (format === 'png') return image.png().toBuffer();
  return image.webp({quality: 90}).toBuffer();
}

async function rejection(action: () => Promise<unknown>): Promise<CrumbError> {
  try {
    await action();
  } catch (error) {
    if (error instanceof CrumbError) return error;
    throw error;
  }
  throw new Error('The action did not fail.');
}

function withExtension(dir: string, id: string, preview = false): string {
  const suffix = id.slice('image:'.length);
  return path.join(dir, preview ? `${suffix}.preview.webp` : `${suffix}.webp`);
}

describe('SharpImageFiles storage', () => {
  it('stores full and preview WebP files with private modes', async () => {
    const {dir, files} = imageDir();
    const saved = await files.save(await solid('jpeg'));
    expect(saved.id).toMatch(/^image:[a-z0-9]+$/);
    expect(saved.width).toBe(120);
    expect(saved.height).toBe(80);

    const fullPath = withExtension(dir, saved.id);
    const previewPath = withExtension(dir, saved.id, true);
    expect(fs.existsSync(fullPath)).toBe(true);
    expect(fs.existsSync(previewPath)).toBe(true);
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(fullPath).mode & 0o777).toBe(0o600);
    expect(fs.statSync(previewPath).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(dir).sort()).toEqual(
      [path.basename(fullPath), path.basename(previewPath)].sort(),
    );

    const full = await files.read(saved.id, 'full');
    const preview = await files.read(saved.id, 'preview');
    expect(full).not.toBeNull();
    expect(preview).not.toBeNull();
    if (full === null || preview === null) return;
    expect(saved.bytes).toBe(full.byteLength);
    expect(saved.bytes).toBe(fs.statSync(fullPath).size);
    const fullMeta = await sharp(full).metadata();
    const previewMeta = await sharp(preview).metadata();
    expect(fullMeta.format).toBe('webp');
    expect(previewMeta.format).toBe('webp');
    expect(fullMeta.width).toBe(120);
    expect(fullMeta.height).toBe(80);
    expect(previewMeta.width).toBe(120);
    expect(previewMeta.height).toBe(80);

    expect(await files.list()).toEqual([
      {id: saved.id, modified: expect.any(Date)},
    ]);
    await files.remove(saved.id);
    expect(await files.read(saved.id, 'full')).toBeNull();
    expect(await files.read(saved.id, 'preview')).toBeNull();
    expect(await files.list()).toEqual([]);
  });

  it('accepts PNG and WebP input bytes', async () => {
    const {files} = imageDir();
    const png = await files.save(await solid('png', 60, 40));
    const webp = await files.save(await solid('webp', 70, 50));
    expect(png.width).toBe(60);
    expect(png.height).toBe(40);
    expect(webp.width).toBe(70);
    expect(webp.height).toBe(50);
  });

  it('uses the real image format and rejects GIF, SVG, TIFF, HEIF and AVIF', async () => {
    const {files} = imageDir();
    const gif = await sharp({
      create: {width: 10, height: 10, channels: 3, background: '#000000'},
    })
      .gif()
      .toBuffer();
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
    );
    const tiff = await sharp({
      create: {width: 10, height: 10, channels: 3, background: '#000000'},
    })
      .tiff()
      .toBuffer();
    const heif = await sharp({
      create: {width: 10, height: 10, channels: 3, background: '#000000'},
    })
      .heif({compression: 'av1'})
      .toBuffer();
    const avif = await sharp({
      create: {width: 10, height: 10, channels: 3, background: '#000000'},
    })
      .avif()
      .toBuffer();

    for (const bytes of [gif, svg, tiff, heif, avif]) {
      const error = await rejection(() => files.save(bytes));
      expect(error.code).toBe('invalid_input');
      expect(error.message).toMatch(/JPEG, PNG or WebP/);
    }
  });

  it('refuses animated WebP images', async () => {
    const {files} = imageDir();
    const first = await solid('png', 10, 10, {r: 255, g: 0, b: 0});
    const second = await solid('png', 10, 10, {r: 0, g: 255, b: 0});
    const animated = await sharp([first, second], {join: {animated: true}})
      .webp()
      .toBuffer();
    const error = await rejection(() => files.save(animated));
    expect(error.code).toBe('invalid_input');
    expect(error.message).toMatch(/Animated images/);
  });

  it('refuses a cut JPEG, a text file named like a JPEG and empty bytes', async () => {
    const root = tempDir();
    const dir = path.join(root, 'images');
    const files = new SharpImageFiles(dir);
    const jpeg = await solid('jpeg', 200, 200);
    const cut = jpeg.subarray(0, Math.floor(jpeg.length * 0.6));
    expect((await rejection(() => files.save(cut))).code).toBe('invalid_input');

    const namedJpeg = path.join(root, 'text-photo.jpg');
    fs.writeFileSync(namedJpeg, 'This is not a JPEG image.');
    const textBytes = fs.readFileSync(namedJpeg);
    expect((await rejection(() => files.save(textBytes))).code).toBe(
      'invalid_input',
    );
    expect((await rejection(() => files.save(new Uint8Array(0)))).code).toBe(
      'invalid_input',
    );
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('applies EXIF orientation 6 and swaps the width and height', async () => {
    const {files} = imageDir();
    const source = await sharp({
      create: {width: 40, height: 20, channels: 3, background: '#3377cc'},
    })
      .withMetadata({orientation: 6})
      .jpeg()
      .toBuffer();
    expect((await sharp(source).metadata()).orientation).toBe(6);
    const saved = await files.save(source);
    expect(saved.width).toBe(20);
    expect(saved.height).toBe(40);
    const full = await files.read(saved.id, 'full');
    expect(full).not.toBeNull();
    if (full === null) return;
    const meta = await sharp(full).metadata();
    expect(meta.width).toBe(20);
    expect(meta.height).toBe(40);
    expect(meta.orientation).toBeUndefined();
    expect(meta.space).toBe('srgb');
  });

  it('removes EXIF, GPS and XMP metadata', async () => {
    const {dir, files} = imageDir();
    const source = await sharp({
      create: {width: 40, height: 20, channels: 3, background: '#3377cc'},
    })
      .withExif({
        IFD0: {ImageDescription: 'Private caption'},
        IFD3: {
          GPSLatitudeRef: 'N',
          GPSLatitude: '51/1 30/1 3230/100',
          GPSLongitudeRef: 'W',
          GPSLongitude: '0/1 7/1 4366/100',
        },
      })
      .withXmp(
        '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/></x:xmpmeta>',
      )
      .jpeg()
      .toBuffer();
    const inputMeta = await sharp(source).metadata();
    expect(inputMeta.exif).toBeDefined();
    expect(inputMeta.xmp).toBeDefined();

    const saved = await files.save(source);
    const full = await files.read(saved.id, 'full');
    expect(full).not.toBeNull();
    if (full === null) return;
    const meta = await sharp(full).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.iptc).toBeUndefined();
    expect(meta.hasProfile).toBe(false);
    expect(meta.space).toBe('srgb');
    expect(fs.readdirSync(dir)).toHaveLength(2);
  });

  it('limits the long side and does not enlarge small images', async () => {
    const {files} = imageDir();
    const small = await files.save(await solid('png', 100, 80));
    expect(small.width).toBe(100);
    expect(small.height).toBe(80);
    const smallPreview = await files.read(small.id, 'preview');
    if (smallPreview !== null) {
      const meta = await sharp(smallPreview).metadata();
      expect(meta.width).toBe(100);
      expect(meta.height).toBe(80);
    }

    const wide = await files.save(await solid('jpeg', 3000, 1000));
    expect(wide.width).toBe(2048);
    expect(wide.height).toBeLessThanOrEqual(2048);
    expect(wide.height).toBeGreaterThan(0);
    const widePreview = await files.read(wide.id, 'preview');
    if (widePreview !== null) {
      const meta = await sharp(widePreview).metadata();
      expect(Math.max(meta.width, meta.height)).toBe(400);
    }
  });

  it('handles a very long narrow image', async () => {
    const {files} = imageDir();
    const saved = await files.save(await solid('png', 10000, 1));
    expect(saved.width).toBe(2048);
    expect(saved.height).toBe(1);
    const preview = await files.read(saved.id, 'preview');
    expect(preview).not.toBeNull();
    if (preview === null) return;
    const meta = await sharp(preview).metadata();
    expect(meta.width).toBe(400);
    expect(meta.height).toBe(1);
  });

  it('refuses an image with more than 50 megapixels', async () => {
    const {dir, files} = imageDir();
    const huge = await sharp({
      create: {width: 7100, height: 7043, channels: 3, background: '#112233'},
    })
      .jpeg({quality: 1})
      .toBuffer();
    const error = await rejection(() => files.save(huge));
    expect(error.code).toBe('invalid_input');
    expect(error.message).toContain('50 megapixels');
    expect(fs.existsSync(dir)).toBe(false);
  }, 30000);

  it('processes concurrent saves in a queue and continues after an error', async () => {
    const {files} = imageDir();
    expect(sharp.concurrency()).toBe(1);
    const bad = new TextEncoder().encode('not an image');
    const red = await solid('jpeg', 30, 20, {r: 255, g: 0, b: 0});
    const green = await solid('png', 30, 20, {r: 0, g: 255, b: 0});
    const results = await Promise.allSettled([
      files.save(bad),
      files.save(red),
      files.save(green),
    ]);
    expect(results.map(result => result.status)).toEqual([
      'rejected',
      'fulfilled',
      'fulfilled',
    ]);
    const ids = results.flatMap(result =>
      result.status === 'fulfilled' ? [result.value.id] : [],
    );
    expect(new Set(ids).size).toBe(2);
    expect((await files.list()).length).toBe(2);
  });

  it('removes the other file when a second file fails', async () => {
    const {dir, files} = imageDir();
    const original = fs.promises.rename;
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('.preview.webp')) {
        throw new Error('Simulated disk error');
      }
      return original(from, to);
    });
    await expect(files.save(await solid('jpeg'))).rejects.toThrow(
      'Simulated disk error',
    );
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('refuses path tricks and ignores temporary files in list', async () => {
    const {dir, files} = imageDir();
    expect(
      (await rejection(() => files.read('image:../escape', 'full'))).code,
    ).toBe('invalid_input');
    expect((await rejection(() => files.remove('image:abc/def'))).code).toBe(
      'invalid_input',
    );
    expect(
      (await rejection(() => files.read('image:abc\n', 'full'))).code,
    ).toBe('invalid_input');
    expect(await files.read('image:unknown001', 'full')).toBeNull();
    const saved = await files.save(await solid('webp'));
    fs.writeFileSync(path.join(dir, '.tmp-leftover.webp'), 'partial');
    expect(await files.list()).toEqual([
      {id: saved.id, modified: expect.any(Date)},
    ]);
  });
});
