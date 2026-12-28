/** @fileoverview Restores a verified backup into a stopped data folder. */
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import Database from 'better-sqlite3';
import {
  BACKUP_DATABASES,
  backupTimestamp,
  readManifest,
  sha256File,
} from './backup_manifest.ts';
import type {BackupDatabase, BackupManifest} from './backup_manifest.ts';

const DEFAULT_HEALTH_URL = 'http://127.0.0.1:8484/health';
const HEALTH_TIMEOUT_MS = 1500;
const DB_SUFFIXES = ['', '-wal', '-shm'] as const;
const TARGET_FILES = BACKUP_DATABASES.flatMap(name =>
  DB_SUFFIXES.map(suffix => `${name}${suffix}`),
);
const USAGE =
  'Usage: node deploy/restore.ts <backup folder> <data folder> [--replace]\n' +
  'Stop the Crumb server before restoring. ' +
  'Set CRUMB_HEALTH_URL to check another health URL.';

/** Settings for one restore. */
export interface RestoreOptions {
  readonly backupDir: string;
  readonly dataDir: string;
  readonly replace?: boolean;
  readonly healthUrl?: string;
  readonly now?: Date;
}

/** What a restore copied and where the old database files went. */
export interface RestoreResult {
  readonly restored: readonly BackupDatabase[];
  readonly movedTo: string | null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function validateBackupFolder(folder: string): BackupManifest {
  const manifest = readManifest(folder);
  for (const [name, info] of Object.entries(manifest.databases)) {
    if (info === undefined) continue;
    const file = path.join(folder, name);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      throw new Error(`Backup is missing ${name}.`);
    }
    if (fs.statSync(file).size !== info.size) {
      throw new Error(`Backup size for ${name} does not match the manifest.`);
    }
    if (sha256File(file) !== info.sha256) {
      throw new Error(`Backup hash for ${name} does not match the manifest.`);
    }
  }
  return manifest;
}

async function serverAnswers(healthUrl: string): Promise<boolean> {
  try {
    const response = await fetch(healthUrl, {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    await response.text();
    return true;
  } catch {
    return false;
  }
}

function existingDatabaseFiles(dataDir: string): string[] {
  return TARGET_FILES.filter(name => fs.existsSync(path.join(dataDir, name)));
}

function moveDatabasesAside(
  dataDir: string,
  files: readonly string[],
  now: Date,
): string {
  const base = `before-restore-${backupTimestamp(now)}`;
  let aside = path.join(dataDir, base);
  let index = 1;
  while (fs.existsSync(aside)) {
    aside = path.join(dataDir, `${base}-${index}`);
    index++;
  }
  fs.mkdirSync(aside, {recursive: true, mode: 0o700});
  fs.chmodSync(aside, 0o700);
  for (const name of files) {
    fs.renameSync(path.join(dataDir, name), path.join(aside, name));
  }
  return aside;
}

function assertIntegrity(file: string): void {
  const db = new Database(file, {readonly: true, fileMustExist: true});
  try {
    const result = db.pragma('integrity_check', {simple: true});
    if (result !== 'ok') {
      throw new Error(
        `Integrity check failed for restored ${file}: ${String(result)}`,
      );
    }
  } finally {
    db.close();
  }
}

/** Examines a backup and copies it into a data folder. */
export async function restoreBackup(
  options: RestoreOptions,
): Promise<RestoreResult> {
  const backupDir = path.resolve(options.backupDir);
  const dataDir = path.resolve(options.dataDir);
  const now = options.now ?? new Date();
  const healthUrl = options.healthUrl ?? DEFAULT_HEALTH_URL;
  if (await serverAnswers(healthUrl)) {
    throw new Error(
      `Crumb answered at ${healthUrl}. Stop the server before restoring.`,
    );
  }

  const manifest = validateBackupFolder(backupDir);
  const existing = existingDatabaseFiles(dataDir);
  if (existing.length > 0 && options.replace !== true) {
    throw new Error(
      `Target ${dataDir} already has ${existing.join(', ')}. ` +
        'Stop the server and pass --replace to move the old files aside first.',
    );
  }

  fs.mkdirSync(dataDir, {recursive: true, mode: 0o700});
  const movedTo =
    existing.length === 0 ? null : moveDatabasesAside(dataDir, existing, now);

  const restored: BackupDatabase[] = [];
  for (const name of BACKUP_DATABASES) {
    if (manifest.databases[name] === undefined) continue;
    const dest = path.join(dataDir, name);
    fs.copyFileSync(
      path.join(backupDir, name),
      dest,
      fs.constants.COPYFILE_EXCL,
    );
    fs.chmodSync(dest, 0o600);
    restored.push(name);
  }
  for (const name of restored) {
    assertIntegrity(path.join(dataDir, name));
  }
  return {restored, movedTo};
}

interface CliArgs {
  readonly backupDir: string;
  readonly dataDir: string;
  readonly replace: boolean;
}

function parseArgs(argv: readonly string[]): CliArgs {
  const positional: string[] = [];
  let replace = false;
  for (const arg of argv) {
    if (arg === '--replace') {
      replace = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}\n${USAGE}`);
    } else {
      positional.push(arg);
    }
  }
  const backupDir = positional[0];
  const dataDir = positional[1];
  if (
    positional.length !== 2 ||
    backupDir === undefined ||
    dataDir === undefined
  ) {
    throw new Error(USAGE);
  }
  return {backupDir, dataDir, replace};
}

function runCli(argv: readonly string[]): void {
  let args: CliArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(errorMessage(error));
    process.exitCode = 2;
    return;
  }
  const healthUrl = process.env['CRUMB_HEALTH_URL'] ?? DEFAULT_HEALTH_URL;
  console.log('The Crumb server must be stopped while restoring.');
  restoreBackup({
    backupDir: args.backupDir,
    dataDir: args.dataDir,
    replace: args.replace,
    healthUrl,
  })
    .then(result => {
      const moved =
        result.movedTo === null ? '' : ` Old files moved to ${result.movedTo}.`;
      console.log(
        `Restored ${result.restored.join(', ')} to ${path.resolve(args.dataDir)}.${moved}`,
      );
    })
    .catch(error => {
      console.error(`error: ${errorMessage(error)}`);
      process.exitCode = 1;
    });
}

const entry = process.argv[1];
if (
  entry !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(entry)).href
) {
  runCli(process.argv.slice(2));
}
