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
import {hashInputFiles} from './source_hash.ts';

const CURRENT_FILE = 'current.json';
const CATALOG_FILE = /^catalog-.+\.db$/;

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

function writeCurrentAtomic(dir: string, fileName: string): void {
  const target = path.join(dir, CURRENT_FILE);
  const temporary = path.join(dir, `.current-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporary, JSON.stringify({file: fileName}));
    fs.renameSync(temporary, target);
  } finally {
    fs.rmSync(temporary, {force: true});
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
  const builtAt = options.now.toISOString();
  const finalName = nextCatalogName(dir, options.now);
  const finalPath = path.join(dir, finalName);
  const temporary = path.join(dir, `.${finalName}.${randomUUID()}.tmp`);
  const previous = readPreviousFile(dir);
  const sourceCounts: Record<string, ImportCounts> = {};
  let db: Database.Database | null = null;
  let finalCreated = false;
  let swapped = false;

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

    const bytes = fs.statSync(temporary).size;
    db.close();
    db = null;
    options.keyHistory?.save();
    fs.renameSync(temporary, finalPath);
    finalCreated = true;
    writeCurrentAtomic(dir, finalName);
    swapped = true;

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
    if (!swapped && finalCreated) fs.rmSync(finalPath, {force: true});
    throw error;
  } finally {
    fs.rmSync(temporary, {force: true});
  }
}
