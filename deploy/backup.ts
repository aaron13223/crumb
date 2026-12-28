/** @fileoverview Online backup of the databases and data files with retention. */
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import Database from 'better-sqlite3';
import {
  BACKUP_DATABASES,
  BACKUP_FILES,
  IMAGE_FOLDER,
  MANIFEST_FILE,
  backupTimestamp,
  imageFileNames,
  isBackupName,
  readManifest,
  sha256File,
} from './backup_manifest.ts';
import type {
  BackupDatabase,
  BackupFile,
  BackupFileInfo,
  BackupImageFileInfo,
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

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function fileInfo(file: string): BackupPlainFileInfo {
  return {size: fs.statSync(file).size, sha256: sha256File(file)};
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
  return fileInfo(destPath);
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

function imageFileNamesFromDatabase(file: string): string[] {
  const db = new Database(file, {readonly: true, fileMustExist: true});
  try {
    const hasTable = db
      .prepare(
        "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'images'",
      )
      .pluck()
      .get();
    if (hasTable !== 1) return [];
    const ids = db.prepare('SELECT id FROM images ORDER BY id').pluck().all();
    const names = new Set<string>();
    for (const id of ids) {
      if (typeof id !== 'string') {
        throw new Error('Unexpected image ID in the copied database.');
      }
      for (const name of imageFileNames(id)) names.add(name);
    }
    return [...names].sort();
  } finally {
    db.close();
  }
}

/** The image hashes that the readable manifests in `outDir` list, by file name. */
function listedImageHashes(outDir: string): Map<string, Set<string>> {
  const hashes = new Map<string, Set<string>>();
  for (const entry of fs.readdirSync(outDir, {withFileTypes: true})) {
    if (!entry.isDirectory() || !isBackupName(entry.name)) continue;
    let manifest: BackupManifest;
    try {
      manifest = readManifest(path.join(outDir, entry.name));
    } catch {
      continue;
    }
    for (const [name, info] of Object.entries(manifest.images ?? {})) {
      const known = hashes.get(name) ?? new Set<string>();
      known.add(info.sha256);
      hashes.set(name, known);
    }
  }
  return hashes;
}

/**
 * Copies one image file to the shared folder. An image file never changes, so
 * a shared file with a hash in `listed` is good. Then a different source file
 * is damaged, and it must not replace the shared file.
 */
function copySharedImageFile(
  source: string,
  dest: string,
  listed: ReadonlySet<string>,
): BackupImageFileInfo | null {
  const destInfo = isFile(dest) ? fileInfo(dest) : null;
  if (destInfo !== null && listed.has(destInfo.sha256)) {
    fs.chmodSync(dest, 0o600);
    return destInfo;
  }
  if (!isFile(source)) return listed.size === 0 ? destInfo : null;

  const sourceInfo = fileInfo(source);
  if (destInfo !== null && destInfo.sha256 === sourceInfo.sha256) {
    fs.chmodSync(dest, 0o600);
    return destInfo;
  }

  const temp = path.join(
    path.dirname(dest),
    `.${path.basename(dest)}.${process.pid}.tmp`,
  );
  try {
    fs.rmSync(temp, {recursive: true, force: true});
    fs.copyFileSync(source, temp);
    fs.chmodSync(temp, 0o600);
    const copiedInfo = fileInfo(temp);
    if (
      copiedInfo.size !== sourceInfo.size ||
      copiedInfo.sha256 !== sourceInfo.sha256
    ) {
      throw new Error(`Copied image file ${temp} does not match ${source}.`);
    }
    if (fs.existsSync(dest) && !isFile(dest)) {
      fs.rmSync(dest, {recursive: true, force: true});
    }
    fs.renameSync(temp, dest);
    return copiedInfo;
  } finally {
    if (fs.existsSync(temp)) fs.rmSync(temp, {recursive: true, force: true});
  }
}

function backupImages(
  dataDir: string,
  outDir: string,
  names: readonly string[],
): {images: Record<string, BackupImageFileInfo>; missing: string[]} {
  const sharedDir = path.join(outDir, IMAGE_FOLDER);
  const images: Record<string, BackupImageFileInfo> = {};
  const missing: string[] = [];
  if (names.length > 0) {
    fs.mkdirSync(sharedDir, {recursive: true, mode: 0o700});
    fs.chmodSync(sharedDir, 0o700);
  }
  const listed = listedImageHashes(outDir);
  for (const name of names) {
    const info = copySharedImageFile(
      path.join(dataDir, IMAGE_FOLDER, name),
      path.join(sharedDir, name),
      listed.get(name) ?? new Set(),
    );
    if (info === null) missing.push(name);
    else images[name] = info;
  }
  return {images, missing};
}

/** True when a backup folder is complete and its shared images have the listed sizes. */
export function isGoodBackup(folder: string): boolean {
  try {
    const backupFolder = path.resolve(folder);
    const manifest = readManifest(backupFolder);
    for (const [name, info] of Object.entries(manifest.databases)) {
      if (info === undefined) continue;
      const file = path.join(backupFolder, name);
      if (!fs.existsSync(file) || fs.statSync(file).size !== info.size) {
        return false;
      }
    }
    for (const [name, info] of Object.entries(manifest.files ?? {})) {
      if (info === undefined) continue;
      const file = path.join(backupFolder, name);
      if (
        !fs.existsSync(file) ||
        !fs.statSync(file).isFile() ||
        fs.statSync(file).size !== info.size ||
        sha256File(file) !== info.sha256
      ) {
        return false;
      }
    }
    const sharedDir = path.join(path.dirname(backupFolder), IMAGE_FOLDER);
    for (const [name, info] of Object.entries(manifest.images ?? {})) {
      const file = path.join(sharedDir, name);
      if (!isFile(file) || fs.statSync(file).size !== info.size) {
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

function sharedImageReferences(outDir: string): Set<string> | null {
  const references = new Set<string>();
  const entries = fs.readdirSync(outDir, {withFileTypes: true});
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name === IMAGE_FOLDER) continue;
    let manifest: BackupManifest;
    try {
      manifest = readManifest(path.join(outDir, entry.name));
    } catch {
      return null;
    }
    for (const name of Object.keys(manifest.images ?? {})) {
      references.add(name);
    }
  }
  return references;
}

/** Deletes backups outside the 14 daily and 8 weekly retention, never the last good one. */
export function pruneBackups(outDir: string): void {
  const resolved = path.resolve(outDir);
  if (!fs.existsSync(resolved)) return;
  const good = fs
    .readdirSync(resolved, {withFileTypes: true})
    .filter(entry => entry.isDirectory() && isBackupName(entry.name))
    .map(entry => entry.name)
    .filter(name => isGoodBackup(path.join(resolved, name)))
    .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  if (good.length > 1) {
    const keep = chooseKept(good);
    let remaining = good.length;
    for (const name of good) {
      if (keep.has(name)) continue;
      if (remaining <= 1) break;
      fs.rmSync(path.join(resolved, name), {recursive: true, force: true});
      remaining--;
    }
  }

  const references = sharedImageReferences(resolved);
  if (references === null) return;
  const sharedDir = path.join(resolved, IMAGE_FOLDER);
  if (!fs.existsSync(sharedDir) || !fs.statSync(sharedDir).isDirectory()) {
    return;
  }
  for (const entry of fs.readdirSync(sharedDir, {withFileTypes: true})) {
    if (!entry.isFile() || entry.name.startsWith('.')) continue;
    if (references.has(entry.name)) continue;
    fs.rmSync(path.join(sharedDir, entry.name), {force: true});
  }
}

/** Copies the databases, data files and images to a new timestamped folder and prunes old backups. */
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

    const copiedMain = path.join(tempDir, 'main.db');
    const imageNames = imageFileNamesFromDatabase(copiedMain);
    const imageResult = backupImages(dataDir, outDir, imageNames);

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
      images: imageResult.images,
      ...(imageResult.missing.length === 0
        ? {}
        : {missing_images: imageResult.missing}),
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
      const missing = readManifest(dir).missing_images ?? [];
      if (missing.length > 0) {
        console.log(`Missing image files: ${missing.join(', ')}.`);
      }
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
