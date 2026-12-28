/** @fileoverview Image file storage. */
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp, {type Metadata, type OutputInfo} from 'sharp';
import {CrumbError} from '../core/contracts/errors.ts';
import type {ImageFiles} from '../core/contracts/images.ts';
import {newId} from '../core/db/ids.ts';

const FULL_SIZE = 2048;
const PREVIEW_SIZE = 400;
const MAX_PIXELS = 50_000_000;
const IMAGE_ID = /^image:([a-z0-9]+)$/;
const STORED_FILE = /^([a-z0-9]+)(\.preview)?\.webp$/;
const ALLOWED_FORMATS = new Set(['jpeg', 'png', 'webp']);
const SHARP_OPTIONS = {
  // This finds a cut file. The level `warning` also refuses good phone photos.
  failOn: 'error' as const,
  sequentialRead: true,
};

sharp.concurrency(1);
sharp.cache(false);

let saveQueue: Promise<void> = Promise.resolve();

function enqueueSave<T>(action: () => Promise<T>): Promise<T> {
  const result = saveQueue.then(action);
  saveQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function invalid(message: string): CrumbError {
  return new CrumbError('invalid_input', message);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '';
}

function sharpError(error: unknown): CrumbError {
  const message = errorMessage(error);
  if (/pixel limit/i.test(message)) {
    return invalid(
      'The image has more than 50 megapixels. Send a smaller image.',
    );
  }
  if (/unsupported image format|empty/i.test(message)) {
    return invalid(
      'The bytes are not a JPEG, PNG or WebP image. Send a supported image.',
    );
  }
  return invalid(
    'The image is broken or cut off. Send a complete JPEG, PNG or WebP image.',
  );
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined;
  }
  const code = (error as {readonly code?: unknown}).code;
  return typeof code === 'string' ? code : undefined;
}

function isMissing(error: unknown): boolean {
  return errorCode(error) === 'ENOENT';
}

async function unlinkIfExists(file: string): Promise<void> {
  try {
    await fs.promises.unlink(file);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
}

async function writePrivate(file: string, data: Uint8Array): Promise<void> {
  await fs.promises.writeFile(file, data, {flag: 'wx', mode: 0o600});
  await fs.promises.chmod(file, 0o600);
}

function requireId(id: string): string {
  const suffix = IMAGE_ID.exec(id)?.[1];
  if (suffix === undefined) {
    throw invalid(
      `Image ID "${id}" is not valid. Use image:<lowercase letters and digits>.`,
    );
  }
  return suffix;
}

/** Stores the full and preview image files in a folder. */
export class SharpImageFiles implements ImageFiles {
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  async save(
    bytes: Uint8Array,
  ): Promise<{id: string; width: number; height: number; bytes: number}> {
    return enqueueSave(() => this.saveOne(bytes));
  }

  async read(id: string, size: 'full' | 'preview'): Promise<Uint8Array | null> {
    const suffix = requireId(id);
    if (size !== 'full' && size !== 'preview') {
      throw invalid('Image size must be full or preview.');
    }
    const name =
      size === 'preview' ? `${suffix}.preview.webp` : `${suffix}.webp`;
    try {
      return await fs.promises.readFile(path.join(this.dir, name));
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async remove(id: string): Promise<void> {
    const suffix = requireId(id);
    const files = [
      path.join(this.dir, `${suffix}.webp`),
      path.join(this.dir, `${suffix}.preview.webp`),
    ];
    const errors: unknown[] = [];
    for (const file of files) {
      try {
        await fs.promises.unlink(file);
      } catch (error) {
        if (!isMissing(error)) errors.push(error);
      }
    }
    const first = errors.at(0);
    if (first !== undefined) {
      if (first instanceof Error) throw first;
      throw new Error(String(first));
    }
  }

  async list(): Promise<{id: string; modified: Date}[]> {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(this.dir, {withFileTypes: true});
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
    const found = new Map<string, {id: string; modified: Date}>();
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const match = STORED_FILE.exec(entry.name);
      if (match === null) continue;
      const [, suffix, preview] = match;
      const id = `image:${suffix}`;
      try {
        const stat = await fs.promises.stat(path.join(this.dir, entry.name));
        if (!found.has(id) || preview === undefined) {
          found.set(id, {id, modified: stat.mtime});
        }
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
    }
    return [...found.values()].sort((left, right) =>
      left.id.localeCompare(right.id),
    );
  }

  async removeTemporaryFiles(cutoff: Date): Promise<void> {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(this.dir, {withFileTypes: true});
    } catch (error) {
      if (isMissing(error)) return;
      throw error;
    }
    for (const entry of entries) {
      if (!entry.isFile() || STORED_FILE.test(entry.name)) continue;
      const file = path.join(this.dir, entry.name);
      try {
        const stat = await fs.promises.stat(file);
        if (stat.mtime.getTime() >= cutoff.getTime()) continue;
        await fs.promises.unlink(file);
      } catch (error) {
        if (!isMissing(error)) {
          const detail = errorMessage(error);
          console.error(`Could not remove temporary image file: ${detail}`);
        }
      }
    }
  }

  private async saveOne(
    bytes: Uint8Array,
  ): Promise<{id: string; width: number; height: number; bytes: number}> {
    if (bytes.byteLength === 0) {
      throw invalid(
        'The image bytes are empty. Send a JPEG, PNG or WebP image.',
      );
    }
    const metadata = await this.inspect(bytes);
    if (!ALLOWED_FORMATS.has(metadata.format)) {
      throw invalid(
        `The image format "${metadata.format}" is not accepted. Send a JPEG, PNG or WebP image.`,
      );
    }
    if (
      (metadata.pages ?? 1) > 1 ||
      (metadata.delay?.length ?? 0) > 1 ||
      (metadata.pageHeight !== undefined &&
        metadata.pageHeight !== metadata.height)
    ) {
      throw invalid('Animated images are not accepted. Send one still image.');
    }
    if (
      !Number.isSafeInteger(metadata.width) ||
      !Number.isSafeInteger(metadata.height) ||
      metadata.width <= 0 ||
      metadata.height <= 0
    ) {
      throw invalid(
        'The image size is not valid. Send a JPEG, PNG or WebP image.',
      );
    }
    if (metadata.width > Math.floor(MAX_PIXELS / metadata.height)) {
      throw invalid(
        'The image has more than 50 megapixels. Send a smaller image.',
      );
    }

    let full: Buffer;
    let fullInfo: OutputInfo;
    try {
      const output = await sharp(bytes, {
        ...SHARP_OPTIONS,
        limitInputPixels: MAX_PIXELS,
      })
        .rotate()
        .resize({
          width: FULL_SIZE,
          height: FULL_SIZE,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .toColourspace('srgb')
        .webp({quality: 85})
        .toBuffer({resolveWithObject: true});
      full = output.data;
      fullInfo = output.info;
    } catch (error) {
      throw sharpError(error);
    }

    let preview: Buffer;
    try {
      preview = await sharp(full, {...SHARP_OPTIONS})
        .resize({
          width: PREVIEW_SIZE,
          height: PREVIEW_SIZE,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .webp({quality: 80})
        .toBuffer();
    } catch (error) {
      throw sharpError(error);
    }

    const id = newId('image');
    const suffix = id.slice('image:'.length);
    const fullPath = path.join(this.dir, `${suffix}.webp`);
    const previewPath = path.join(this.dir, `${suffix}.preview.webp`);
    const tempFull = path.join(this.dir, `.tmp-${randomUUID()}.webp`);
    const tempPreview = path.join(
      this.dir,
      `.tmp-${randomUUID()}.preview.webp`,
    );
    let fullRenamed = false;
    let previewRenamed = false;
    try {
      await fs.promises.mkdir(this.dir, {recursive: true, mode: 0o700});
      await fs.promises.chmod(this.dir, 0o700);
      await writePrivate(tempFull, full);
      await writePrivate(tempPreview, preview);
      await fs.promises.rename(tempFull, fullPath);
      fullRenamed = true;
      await fs.promises.rename(tempPreview, previewPath);
      previewRenamed = true;
    } catch (error) {
      await Promise.all([
        unlinkIfExists(tempFull).catch(() => undefined),
        unlinkIfExists(tempPreview).catch(() => undefined),
        fullRenamed
          ? unlinkIfExists(fullPath).catch(() => undefined)
          : undefined,
        previewRenamed
          ? unlinkIfExists(previewPath).catch(() => undefined)
          : undefined,
      ]);
      throw error;
    }

    return {
      id,
      width: fullInfo.width,
      height: fullInfo.height,
      bytes: full.byteLength,
    };
  }

  private async inspect(bytes: Uint8Array): Promise<Metadata> {
    try {
      return await sharp(bytes, {
        ...SHARP_OPTIONS,
        limitInputPixels: false,
      }).metadata();
    } catch (error) {
      throw sharpError(error);
    }
  }
}
