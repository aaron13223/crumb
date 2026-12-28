/** @fileoverview Builds, checks and atomically swaps the read-only catalog. */
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type {
  CatalogFood,
  CatalogSource,
  ImportCounts,
  KeyHistory,
  NameChange,
} from '../core/contracts/catalog.ts';
import {
  writeCatalog,
  writeOldKeys,
  writeSources,
} from '../core/db/catalog_writer.ts';
import {migrate} from '../core/db/migrate.ts';
import {takeBuildLock} from './build_lock.ts';
import {hashInputFiles} from './source_hash.ts';

const CURRENT_FILE = 'current.json';
const LOCK_FILE = '.build.lock';
const CATALOG_FILE = /^catalog-.+\.db$/;
const CRASHED_TEMP_FILE = /^\.catalog-.*\.tmp(?:-(?:journal|wal|shm))?$/;

/** Result of one catalog build. */
export interface BuildReport {
  /** Final catalog file name inside `dir`. */
  readonly file: string;
  /** Absolute path to the final catalog file. */
  readonly path: string;
  /** Build time written to `catalog_info.built_at`, in ISO 8601. */
  readonly builtAt: string;
  /** Number of foods written, including blocked foods. */
  readonly foods: number;
  /** Importer counts, keyed by source. */
  readonly counts: Readonly<Record<string, ImportCounts>>;
  /** Size of the final catalog file in bytes. */
  readonly bytes: number;
  /** Time spent building and swapping, in milliseconds. */
  readonly durationMs: number;
  /** Previous catalog kept after the swap, if there was one. */
  readonly previous: string | null;
  /** Older catalog files removed after the swap. */
  readonly removed: readonly string[];
  /** Old keys that are not connected, because the name changed too. */
  readonly nameChanged: readonly NameChange[];
}

function timestampOf(now: Date): string {
  return now.toISOString().replace(/[-:.]/g, '');
}

function nextCatalogName(dir: string, now: Date): string {
  const base = `catalog-${timestampOf(now)}`;
  let name = `${base}.db`;
  let suffix = 1;
  while (fs.existsSync(path.join(dir, name))) {
    name = `${base}-${suffix}.db`;
    suffix++;
  }
  return name;
}

function readPreviousFile(dir: string): string | null {
  const pointer = path.join(dir, CURRENT_FILE);
  let text: string;
  try {
    text = fs.readFileSync(pointer, 'utf8');
  } catch {
    return null;
  }
  try {
    const data: unknown = JSON.parse(text);
    if (
      typeof data === 'object' &&
      data !== null &&
      'file' in data &&
      typeof data.file === 'string' &&
      path.basename(data.file) === data.file
    ) {
      return data.file;
    }
  } catch {
    return null;
  }
  return null;
}

function syncFile(file: string): void {
  const fd = fs.openSync(file, 'r+');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function syncDirectory(dir: string): void {
  const fd = fs.openSync(dir, 'r');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function writeCurrentTempFile(file: string, fileName: string): void {
  const fd = fs.openSync(file, 'w');
  try {
    fs.writeFileSync(fd, JSON.stringify({file: fileName}));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function removeDatabaseFiles(file: string): void {
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    fs.rmSync(`${file}${suffix}`, {force: true});
  }
}

function removeCrashedTemps(dir: string, previous: string | null): void {
  const keep = new Set([CURRENT_FILE, LOCK_FILE]);
  if (previous !== null) keep.add(previous);
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    if (!entry.isFile() || keep.has(entry.name)) continue;
    if (CRASHED_TEMP_FILE.test(entry.name)) {
      fs.rmSync(path.join(dir, entry.name), {force: true});
    }
  }
}

function catalogFiles(dir: string): string[] {
  return fs
    .readdirSync(dir, {withFileTypes: true})
    .filter(entry => entry.isFile() && CATALOG_FILE.test(entry.name))
    .map(entry => entry.name)
    .sort();
}

function removeOlderCatalogs(
  dir: string,
  current: string,
  previous: string | null,
): string[] {
  const removed: string[] = [];
  for (const name of catalogFiles(dir)) {
    if (name === current || name === previous) continue;
    try {
      fs.rmSync(path.join(dir, name), {force: true});
      removed.push(name);
    } catch {
      continue;
    }
  }
  return removed;
}

function buildWithLock(
  options: {
    readonly sources: readonly CatalogSource[];
    readonly keyHistory?: KeyHistory;
    readonly now: Date;
  },
  dir: string,
  started: number,
): BuildReport {
  const builtAt = options.now.toISOString();
  const previous = readPreviousFile(dir);
  removeCrashedTemps(dir, previous);
  const finalName = nextCatalogName(dir, options.now);
  const finalPath = path.join(dir, finalName);
  const temporary = path.join(dir, `.catalog-build-${randomUUID()}.tmp`);
  const sourceCounts: Record<string, ImportCounts> = {};
  let db: Database.Database | null = null;
  let finalCreated = false;
  let swapped = false;
  let currentTemp: string | null = null;

  try {
    db = new Database(temporary);
    db.pragma('journal_mode = DELETE');
    db.pragma('foreign_keys = ON');
    migrate(db, 'catalog');

    function* allFoods(): Iterable<CatalogFood> {
      for (const {importer} of options.sources) {
        for (const food of importer.foods()) {
          options.keyHistory?.add(food);
          yield food;
        }
        sourceCounts[importer.source] = importer.counts();
      }
    }

    const foods = writeCatalog(
      db,
      allFoods(),
      options.sources.map(({importer}) => importer.source),
    );
    if (foods === 0) {
      throw new Error('Catalog build refused: no foods were imported.');
    }

    writeSources(
      db,
      options.sources.map(({info, importer}) => ({
        ...info,
        prefix: importer.source,
        sha256: hashInputFiles(importer.inputFiles()),
      })),
    );
    const history = options.keyHistory?.result();
    if (history !== undefined) writeOldKeys(db, history.old_keys);

    const insertInfo = db.prepare(
      'INSERT INTO catalog_info (key, value) VALUES (?, ?)',
    );
    db.transaction(() => {
      insertInfo.run('built_at', builtAt);
      for (const [source, counts] of Object.entries(sourceCounts)) {
        insertInfo.run(`counts:${source}`, JSON.stringify(counts));
      }
    })();

    db.exec("INSERT INTO name_words(name_words) VALUES ('optimize')");
    db.exec("INSERT INTO name_trigrams(name_trigrams) VALUES ('optimize')");

    const integrity = db.pragma('integrity_check', {simple: true});
    if (integrity !== 'ok') {
      throw new Error(`Catalog integrity_check failed: ${String(integrity)}`);
    }

    db.close();
    db = null;
    const bytes = fs.statSync(temporary).size;
    options.keyHistory?.save();

    syncFile(temporary);
    fs.renameSync(temporary, finalPath);
    finalCreated = true;
    syncDirectory(dir);

    currentTemp = path.join(dir, `.catalog-current-${randomUUID()}.tmp`);
    writeCurrentTempFile(currentTemp, finalName);
    fs.renameSync(currentTemp, path.join(dir, CURRENT_FILE));
    currentTemp = null;
    swapped = true;
    syncDirectory(dir);

    let removed: string[] = [];
    try {
      removed = removeOlderCatalogs(dir, finalName, previous);
    } catch {
      removed = [];
    }
    return {
      file: finalName,
      path: finalPath,
      builtAt,
      foods,
      counts: sourceCounts,
      bytes,
      durationMs: Math.round(performance.now() - started),
      previous,
      removed,
      nameChanged: history?.name_changed ?? [],
    };
  } catch (error) {
    if (db !== null && db.open) db.close();
    if (!swapped && finalCreated) removeDatabaseFiles(finalPath);
    throw error;
  } finally {
    removeDatabaseFiles(temporary);
    if (currentTemp !== null) fs.rmSync(currentTemp, {force: true});
  }
}

/**
 * Builds a catalog in `dir`, examines it and gives it its final name. Then it
 * changes `current.json` to the new file in one step. After a failure, the
 * old catalog and `current.json` stay, and the temporary file is removed.
 */
export function buildCatalog(options: {
  /** The order is the priority. */
  readonly sources: readonly CatalogSource[];
  /** Gives the old keys. Without it, the catalog has none. */
  readonly keyHistory?: KeyHistory;
  readonly dir: string;
  readonly now: Date;
}): BuildReport {
  const started = performance.now();
  const dir = path.resolve(options.dir);
  fs.mkdirSync(dir, {recursive: true});
  const lock = takeBuildLock(dir);
  try {
    return buildWithLock(options, dir, started);
  } finally {
    lock.release();
  }
}
