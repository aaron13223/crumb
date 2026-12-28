/** @fileoverview Restores a verified backup into a stopped data folder. */
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import Database from 'better-sqlite3';
import {
  BACKUP_DATABASES,
  BACKUP_FILES,
  IMAGE_FOLDER,
  backupTimestamp,
  readManifest,
  sha256File,
} from './backup_manifest.ts';
import type {
  BackupDatabase,
  BackupFile,
  BackupImageFileInfo,
  BackupManifest,
} from './backup_manifest.ts';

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

/** What a restore copied and where the old files went. */
export interface RestoreResult {
  readonly restored: readonly BackupDatabase[];
  readonly movedTo: string | null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function checkBackupEntry(
  folder: string,
  name: string,
  info: {readonly size: number; readonly sha256: string},
): void {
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

function checkImageEntry(
  imagesDir: string,
  name: string,
  info: BackupImageFileInfo,
): void {
  const file = path.join(imagesDir, name);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    throw new Error(`Backup is missing image ${name} in ${imagesDir}.`);
  }
  if (fs.statSync(file).size !== info.size) {
    throw new Error(
      `Backup image size for ${name} does not match the manifest.`,
    );
  }
  if (sha256File(file) !== info.sha256) {
    throw new Error(
      `Backup image hash for ${name} does not match the manifest.`,
    );
  }
}

function validateBackupFolder(folder: string): BackupManifest {
  const manifest = readManifest(folder);
  for (const [name, info] of Object.entries(manifest.databases)) {
    if (info === undefined) continue;
    checkBackupEntry(folder, name, info);
  }
  for (const [name, info] of Object.entries(manifest.files ?? {})) {
    if (info === undefined) continue;
    checkBackupEntry(folder, name, info);
  }
  const imagesDir = path.join(path.dirname(folder), IMAGE_FOLDER);
  for (const [name, info] of Object.entries(manifest.images ?? {})) {
    checkImageEntry(imagesDir, name, info);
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

function existingTargetEntries(
  dataDir: string,
  controlFiles: readonly BackupFile[],
): string[] {
  const names = [...TARGET_FILES, ...controlFiles];
  if (fs.existsSync(path.join(dataDir, IMAGE_FOLDER))) {
    names.push(IMAGE_FOLDER);
  }
  return names.filter(name => fs.existsSync(path.join(dataDir, name)));
}

function makeAsideFolder(dataDir: string, now: Date): string {
  const base = `before-restore-${backupTimestamp(now)}`;
  let aside = path.join(dataDir, base);
  let index = 1;
  while (fs.existsSync(aside)) {
    aside = path.join(dataDir, `${base}-${index}`);
    index++;
  }
  fs.mkdirSync(aside, {recursive: true, mode: 0o700});
  fs.chmodSync(aside, 0o700);
  return aside;
}

function rollbackRestore(
  dataDir: string,
  copied: readonly string[],
  moved: readonly string[],
  movedTo: string | null,
  createdDataDir: boolean,
): void {
  for (const name of copied) {
    try {
      fs.rmSync(path.join(dataDir, name), {recursive: true, force: true});
    } catch {
      continue;
    }
  }
  if (movedTo !== null) {
    for (const name of moved) {
      try {
        fs.renameSync(path.join(movedTo, name), path.join(dataDir, name));
      } catch {
        continue;
      }
    }
    try {
      fs.rmdirSync(movedTo);
    } catch {
      // The folder can still hold a file that the restore did not copy.
    }
  }
  if (createdDataDir) {
    try {
      fs.rmdirSync(dataDir);
    } catch {
      // The folder can still hold a file that the restore did not copy.
    }
  }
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
  const manifestFiles = manifest.files ?? {};
  const controlFiles = BACKUP_FILES.filter(
    name => manifestFiles[name] !== undefined,
  );
  const existing = existingTargetEntries(dataDir, controlFiles);
  if (existing.length > 0 && options.replace !== true) {
    throw new Error(
      `Target ${dataDir} already has ${existing.join(', ')}. ` +
        'Stop the server and pass --replace to move the old files aside first.',
    );
  }

  const dataDirExisted = fs.existsSync(dataDir);
  let createdDataDir = false;
  let movedTo: string | null = null;
  const moved: string[] = [];
  const copied: string[] = [];
  const restored: BackupDatabase[] = [];
  const imageEntries = Object.entries(manifest.images ?? {}).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const sharedImagesDir = path.join(path.dirname(backupDir), IMAGE_FOLDER);
  try {
    if (!dataDirExisted) {
      fs.mkdirSync(dataDir, {recursive: true, mode: 0o700});
      createdDataDir = true;
    }
    if (existing.length > 0) {
      movedTo = makeAsideFolder(dataDir, now);
      for (const name of existing) {
        fs.renameSync(path.join(dataDir, name), path.join(movedTo, name));
        moved.push(name);
      }
    }
    for (const name of BACKUP_DATABASES) {
      if (manifest.databases[name] === undefined) continue;
      const dest = path.join(dataDir, name);
      copied.push(name);
      fs.copyFileSync(
        path.join(backupDir, name),
        dest,
        fs.constants.COPYFILE_EXCL,
      );
      fs.chmodSync(dest, 0o600);
      restored.push(name);
    }
    for (const name of controlFiles) {
      const dest = path.join(dataDir, name);
      copied.push(name);
      fs.copyFileSync(
        path.join(backupDir, name),
        dest,
        fs.constants.COPYFILE_EXCL,
      );
      fs.chmodSync(dest, 0o600);
    }
    if (imageEntries.length > 0) {
      const destDir = path.join(dataDir, IMAGE_FOLDER);
      copied.push(IMAGE_FOLDER);
      fs.mkdirSync(destDir, {recursive: true, mode: 0o700});
      fs.chmodSync(destDir, 0o700);
      for (const [name] of imageEntries) {
        const dest = path.join(destDir, name);
        fs.copyFileSync(
          path.join(sharedImagesDir, name),
          dest,
          fs.constants.COPYFILE_EXCL,
        );
        fs.chmodSync(dest, 0o600);
      }
    }
    for (const name of restored) {
      assertIntegrity(path.join(dataDir, name));
    }
    return {restored, movedTo};
  } catch (error) {
    rollbackRestore(dataDir, copied, moved, movedTo, createdDataDir);
    throw error;
  }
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
