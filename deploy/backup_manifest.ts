/** @fileoverview The manifest format shared by backup and restore. */
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Name of the manifest file at the root of a backup folder. */
export const MANIFEST_FILE = 'manifest.json';

/** Name of the shared image folder next to the backup folders. */
export const IMAGE_FOLDER = 'images';

/** The databases that a backup can contain. */
export const BACKUP_DATABASES = ['main.db', 'restaurants.db'] as const;

/** The data files that a backup can contain next to the databases. */
export const BACKUP_FILES = ['sources.yaml', 'food_keys.json'] as const;

/** Name of one database in a backup. */
export type BackupDatabase = (typeof BACKUP_DATABASES)[number];

/** Name of one data file in a backup. */
export type BackupFile = (typeof BACKUP_FILES)[number];

/** Size, hash, schema version and row counts of one backed-up database. */
export interface BackupFileInfo {
  readonly size: number;
  readonly sha256: string;
  readonly user_version: number;
  readonly tables: Readonly<Record<string, number>>;
}

/** Size and hash of one backed-up data file. */
export interface BackupPlainFileInfo {
  readonly size: number;
  readonly sha256: string;
}

/** Size and hash of one backed-up image file. */
export interface BackupImageFileInfo {
  readonly size: number;
  readonly sha256: string;
}

/** Contents of `manifest.json`: when the backup ran and what it contains. */
export interface BackupManifest {
  readonly created_at: string;
  readonly databases: Readonly<Partial<Record<BackupDatabase, BackupFileInfo>>>;
  readonly files?: Readonly<Partial<Record<BackupFile, BackupPlainFileInfo>>>;
  /** Image files in the shared image folder, by file name. */
  readonly images?: Readonly<Record<string, BackupImageFileInfo>>;
  /** Image file names that were absent when the backup ran. */
  readonly missing_images?: readonly string[];
}

const BACKUP_NAME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;
const SHA256 = /^[0-9a-f]{64}$/;
const IMAGE_NAME = /^[a-z0-9]+(?:\.preview)?\.webp$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/** UTC folder name for a backup, for example `2026-12-27T13-05-00-000Z`. */
export function backupTimestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

/** True when `name` looks like a backup folder made by `backup.ts`. */
export function isBackupName(name: string): boolean {
  return BACKUP_NAME.test(name);
}

/** File names of the large and preview WebP files of one image ID. */
export function imageFileNames(id: string): readonly [string, string] {
  if (!id.startsWith('image:')) {
    throw new Error(`Image ID ${id} must start with "image:".`);
  }
  const stem = id.slice('image:'.length);
  if (!/^[a-z0-9]+$/.test(stem)) {
    throw new Error(`Image ID ${id} has an invalid form.`);
  }
  return [`${stem}.webp`, `${stem}.preview.webp`];
}

/** SHA-256 of a file as lower-case hex. */
export function sha256File(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function parseFileInfo(name: string, value: unknown): BackupFileInfo {
  if (!isRecord(value)) {
    throw new Error(`manifest: ${name} must be an object.`);
  }
  const {size, sha256, user_version: userVersion, tables} = value;
  if (!isNonNegativeInteger(size)) {
    throw new Error(`manifest: ${name}.size must be a whole number.`);
  }
  if (typeof sha256 !== 'string' || !SHA256.test(sha256)) {
    throw new Error(`manifest: ${name}.sha256 must be a SHA-256 hex string.`);
  }
  if (!isNonNegativeInteger(userVersion)) {
    throw new Error(`manifest: ${name}.user_version must be a whole number.`);
  }
  if (!isRecord(tables)) {
    throw new Error(`manifest: ${name}.tables must be an object.`);
  }
  const counts: Record<string, number> = {};
  for (const [table, count] of Object.entries(tables)) {
    if (!isNonNegativeInteger(count)) {
      throw new Error(
        `manifest: ${name}.tables.${table} must be a whole number.`,
      );
    }
    counts[table] = count;
  }
  return {size, sha256, user_version: userVersion, tables: counts};
}

function parsePlainFileInfo(name: string, value: unknown): BackupPlainFileInfo {
  if (!isRecord(value)) {
    throw new Error(`manifest: ${name} must be an object.`);
  }
  const {size, sha256} = value;
  if (!isNonNegativeInteger(size)) {
    throw new Error(`manifest: ${name}.size must be a whole number.`);
  }
  if (typeof sha256 !== 'string' || !SHA256.test(sha256)) {
    throw new Error(`manifest: ${name}.sha256 must be a SHA-256 hex string.`);
  }
  return {size, sha256};
}

function parseImageName(file: string, name: unknown): string {
  if (typeof name !== 'string' || !IMAGE_NAME.test(name)) {
    throw new Error(`Backup manifest ${file} names an invalid image file.`);
  }
  return name;
}

/** Reads and checks the shape of `manifest.json` in a backup folder. */
export function readManifest(folder: string): BackupManifest {
  const file = path.join(folder, MANIFEST_FILE);
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot read backup manifest ${file}: ${message}`);
  }
  if (!isRecord(raw)) {
    throw new Error(`Backup manifest ${file} must be an object.`);
  }
  if (
    typeof raw['created_at'] !== 'string' ||
    Number.isNaN(Date.parse(raw['created_at']))
  ) {
    throw new Error(`Backup manifest ${file} has no valid created_at.`);
  }
  if (!isRecord(raw['databases'])) {
    throw new Error(`Backup manifest ${file} has no databases object.`);
  }
  const databases: Partial<Record<BackupDatabase, BackupFileInfo>> = {};
  for (const [name, info] of Object.entries(raw['databases'])) {
    if (!(BACKUP_DATABASES as readonly string[]).includes(name)) {
      throw new Error(
        `Backup manifest ${file} names an unknown database: ${name}.`,
      );
    }
    databases[name as BackupDatabase] = parseFileInfo(name, info);
  }
  if (databases['main.db'] === undefined) {
    throw new Error(`Backup manifest ${file} does not include main.db.`);
  }

  let files: Partial<Record<BackupFile, BackupPlainFileInfo>> | undefined;
  if (raw['files'] !== undefined) {
    if (!isRecord(raw['files'])) {
      throw new Error(`Backup manifest ${file} has an invalid files object.`);
    }
    files = {};
    for (const [name, info] of Object.entries(raw['files'])) {
      if (!(BACKUP_FILES as readonly string[]).includes(name)) {
        throw new Error(
          `Backup manifest ${file} names an unknown file: ${name}.`,
        );
      }
      files[name as BackupFile] = parsePlainFileInfo(name, info);
    }
  }

  let images: Record<string, BackupImageFileInfo> | undefined;
  if (raw['images'] !== undefined) {
    if (!isRecord(raw['images'])) {
      throw new Error(`Backup manifest ${file} has an invalid images object.`);
    }
    images = {};
    for (const [name, info] of Object.entries(raw['images'])) {
      const imageName = parseImageName(file, name);
      images[imageName] = parsePlainFileInfo(`images.${imageName}`, info);
    }
  }

  let missingImages: string[] | undefined;
  if (raw['missing_images'] !== undefined) {
    if (!Array.isArray(raw['missing_images'])) {
      throw new Error(
        `Backup manifest ${file} has an invalid missing_images list.`,
      );
    }
    missingImages = raw['missing_images'].map(name =>
      parseImageName(file, name),
    );
  }

  return {
    created_at: raw['created_at'],
    databases,
    ...(files === undefined ? {} : {files}),
    ...(images === undefined ? {} : {images}),
    ...(missingImages === undefined ? {} : {missing_images: missingImages}),
  };
}
