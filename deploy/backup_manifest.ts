/** @fileoverview The manifest format shared by backup and restore. */
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Name of the manifest file at the root of a backup folder. */
export const MANIFEST_FILE = 'manifest.json';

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

/** Contents of `manifest.json`: when the backup ran and what it contains. */
export interface BackupManifest {
  readonly created_at: string;
  readonly databases: Readonly<Partial<Record<BackupDatabase, BackupFileInfo>>>;
  readonly files?: Readonly<Partial<Record<BackupFile, BackupPlainFileInfo>>>;
}

const BACKUP_NAME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;
const SHA256 = /^[0-9a-f]{64}$/;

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

  const base = {created_at: raw['created_at'], databases};
  if (raw['files'] === undefined) return base;
  if (!isRecord(raw['files'])) {
    throw new Error(`Backup manifest ${file} has an invalid files object.`);
  }
  const files: Partial<Record<BackupFile, BackupPlainFileInfo>> = {};
  for (const [name, info] of Object.entries(raw['files'])) {
    if (!(BACKUP_FILES as readonly string[]).includes(name)) {
      throw new Error(
        `Backup manifest ${file} names an unknown file: ${name}.`,
      );
    }
    files[name as BackupFile] = parsePlainFileInfo(name, info);
  }
  return {...base, files};
}
