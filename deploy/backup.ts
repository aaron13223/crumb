/** @fileoverview Online backup of the databases and data files with retention. */
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import Database from 'better-sqlite3';
import {
  BACKUP_DATABASES,
  BACKUP_FILES,
  MANIFEST_FILE,
  backupTimestamp,
  isBackupName,
  readManifest,
  sha256File,
} from './backup_manifest.ts';
import type {
  BackupDatabase,
  BackupFile,
  BackupFileInfo,
  BackupManifest,
  BackupPlainFileInfo,
} from './backup_manifest.ts';

const DAILY_KEEP = 14;
const WEEKLY_KEEP = 8;
const USAGE =
  'Usage: node deploy/backup.ts [out folder]\n' +
  'Reads CRUMB_DATA_DIR (default /data). The default output is <data folder>/backups.';

/** Settings for one backup run. */
export interface BackupOptions {
  readonly dataDir: string;
  readonly outDir: string;
  readonly now?: Date;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function countRows(db: Database.Database): Record<string, number> {
  const names = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' " +
        "AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .pluck()
    .all();
  const tables: Record<string, number> = {};
  for (const name of names) {
    if (typeof name !== 'string') {
      throw new Error('Unexpected table name in sqlite_master.');
    }
    const quoted = name.replaceAll('"', '""');
    const count = db.prepare(`SELECT count(*) FROM "${quoted}"`).pluck().get();
    if (typeof count !== 'number') {
      throw new Error(`Cannot count rows in table ${name}.`);
    }
    tables[name] = count;
  }
  return tables;
}

function checkCopy(file: string): {
  user_version: number;
  tables: Record<string, number>;
} {
  const db = new Database(file, {fileMustExist: true});
  try {
    const journal = String(
      db.pragma('journal_mode = DELETE', {simple: true}),
    ).toLowerCase();
    if (journal !== 'delete') {
      throw new Error(`Could not set rollback journal on backup ${file}.`);
    }
    const integrity = db.pragma('integrity_check', {simple: true});
    if (integrity !== 'ok') {
      throw new Error(
        `Integrity check failed for ${file}: ${String(integrity)}`,
      );
    }
    const userVersion = db.pragma('user_version', {simple: true});
    if (
      typeof userVersion !== 'number' ||
      !Number.isInteger(userVersion) ||
      userVersion < 0
    ) {
      throw new Error(`Unexpected user_version in backup ${file}.`);
    }
    return {user_version: userVersion, tables: countRows(db)};
  } finally {
    db.close();
  }
}

function backupPlainFile(
  sourcePath: string,
  destPath: string,
): BackupPlainFileInfo {
  if (!fs.statSync(sourcePath).isFile()) {
    throw new Error(`Cannot back up: ${sourcePath} is not a file.`);
  }
  fs.copyFileSync(sourcePath, destPath);
  fs.chmodSync(destPath, 0o600);
  return {
    size: fs.statSync(destPath).size,
    sha256: sha256File(destPath),
  };
}

async function backupDatabase(
  sourcePath: string,
  destPath: string,
): Promise<BackupFileInfo> {
  const source = new Database(sourcePath, {
    fileMustExist: true,
    timeout: 5000,
  });
  try {
    await source.backup(destPath);
  } finally {
    source.close();
  }
  const checked = checkCopy(destPath);
  fs.chmodSync(destPath, 0o600);
  return {
    size: fs.statSync(destPath).size,
    sha256: sha256File(destPath),
    user_version: checked.user_version,
    tables: checked.tables,
  };
}

function isGoodBackup(folder: string): boolean {
  try {
    const manifest = readManifest(folder);
    for (const [name, info] of Object.entries(manifest.databases)) {
      if (info === undefined) continue;
      const file = path.join(folder, name);
      if (!fs.existsSync(file) || fs.statSync(file).size !== info.size) {
        return false;
      }
    }
    for (const [name, info] of Object.entries(manifest.files ?? {})) {
      if (info === undefined) continue;
      const file = path.join(folder, name);
      if (
        !fs.existsSync(file) ||
        !fs.statSync(file).isFile() ||
        fs.statSync(file).size !== info.size ||
        sha256File(file) !== info.sha256
      ) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function weekKey(backupName: string): string {
  const date = new Date(`${backupName.slice(0, 10)}T00:00:00.000Z`);
  const weekday = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() - weekday + 1);
  return date.toISOString().slice(0, 10);
}

function chooseKept(names: readonly string[]): Set<string> {
  const keep = new Set<string>();
  const days = new Set<string>();
  for (const name of names) {
    const day = name.slice(0, 10);
    if (days.has(day)) continue;
    days.add(day);
    if (days.size <= DAILY_KEEP) keep.add(name);
  }
  const weeks = new Set<string>();
  for (const name of names) {
    const week = weekKey(name);
    if (weeks.has(week)) continue;
    weeks.add(week);
    if (weeks.size <= WEEKLY_KEEP) keep.add(name);
  }
  return keep;
}

/** Deletes backups outside the 14 daily and 8 weekly retention, never the last good one. */
export function pruneBackups(outDir: string): void {
  const good = fs
    .readdirSync(outDir, {withFileTypes: true})
    .filter(entry => entry.isDirectory() && isBackupName(entry.name))
    .map(entry => entry.name)
    .filter(name => isGoodBackup(path.join(outDir, name)))
    .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  if (good.length <= 1) return;
  const keep = chooseKept(good);
  let remaining = good.length;
  for (const name of good) {
    if (keep.has(name)) continue;
    if (remaining <= 1) break;
    fs.rmSync(path.join(outDir, name), {recursive: true, force: true});
    remaining--;
  }
}

/** Copies the databases to a new timestamped folder and prunes old backups. */
export async function runBackup(options: BackupOptions): Promise<string> {
  const dataDir = path.resolve(options.dataDir);
  const outDir = path.resolve(options.outDir);
  const now = options.now ?? new Date();
  const sources: Array<{name: BackupDatabase; file: string}> = [];
  for (const name of BACKUP_DATABASES) {
    const file = path.join(dataDir, name);
    if (fs.existsSync(file)) {
      sources.push({name, file});
    } else if (name === 'main.db') {
      throw new Error(`Cannot back up: ${file} does not exist.`);
    }
  }

  fs.mkdirSync(outDir, {recursive: true, mode: 0o700});
  const stamp = backupTimestamp(now);
  const finalDir = path.join(outDir, stamp);
  if (fs.existsSync(finalDir)) {
    throw new Error(`Backup folder already exists: ${finalDir}.`);
  }
  const tempDir = path.join(outDir, `.tmp-${stamp}-${process.pid}`);
  fs.rmSync(tempDir, {recursive: true, force: true});
  fs.mkdirSync(tempDir, {recursive: true, mode: 0o700});
  fs.chmodSync(tempDir, 0o700);

  try {
    const databases: Partial<Record<BackupDatabase, BackupFileInfo>> = {};
    for (const source of sources) {
      databases[source.name] = await backupDatabase(
        source.file,
        path.join(tempDir, source.name),
      );
    }
    const files: Partial<Record<BackupFile, BackupPlainFileInfo>> = {};
    for (const name of BACKUP_FILES) {
      const source = path.join(dataDir, name);
      if (!fs.existsSync(source)) continue;
      files[name] = backupPlainFile(source, path.join(tempDir, name));
    }
    const manifest: BackupManifest = {
      created_at: now.toISOString(),
      databases,
      files,
    };
    const manifestPath = path.join(tempDir, MANIFEST_FILE);
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, {
      mode: 0o600,
    });
    fs.chmodSync(manifestPath, 0o600);
    fs.renameSync(tempDir, finalDir);
    pruneBackups(outDir);
    return finalDir;
  } catch (error) {
    fs.rmSync(tempDir, {recursive: true, force: true});
    throw error;
  }
}

function parseOutDir(argv: readonly string[], dataDir: string): string {
  if (argv.length > 1) throw new Error(USAGE);
  const first = argv[0];
  if (first !== undefined && first.startsWith('-')) {
    throw new Error(`Unknown option: ${first}\n${USAGE}`);
  }
  return first ?? path.join(dataDir, 'backups');
}

function runCli(argv: readonly string[]): void {
  const dataDir = process.env['CRUMB_DATA_DIR'] ?? '/data';
  let outDir: string;
  try {
    outDir = parseOutDir(argv, dataDir);
  } catch (error) {
    console.error(errorMessage(error));
    process.exitCode = 2;
    return;
  }
  runBackup({dataDir, outDir})
    .then(dir => {
      console.log(`Backup written to ${dir}.`);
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
