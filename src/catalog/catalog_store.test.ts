/** @fileoverview Tests for the read-only catalog store and its version check. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {FIXTURE_FOODS} from '../../tests/fixtures/catalog.ts';
import type {CatalogFood} from '../core/contracts/catalog.ts';
import {writeCatalog} from '../core/db/catalog_writer.ts';
import {migrate, newestVersion} from '../core/db/migrate.ts';
import {FileCatalogStore} from './catalog_store.ts';

const TEST_ROOT = path.join(os.tmpdir(), 'crumb-test-tmp');
const tempDirs: string[] = [];

function tempDir(): string {
  fs.mkdirSync(TEST_ROOT, {recursive: true});
  const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'catalog-store-'));
  tempDirs.push(dir);
  return dir;
}

function makeCatalogFile(
  dir: string,
  name: string,
  foods: readonly CatalogFood[],
): string {
  const file = path.join(dir, name);
  const db = new Database(file);
  db.pragma('journal_mode = DELETE');
  migrate(db, 'catalog');
  writeCatalog(db, foods);
  db.close();
  return file;
}

function setVersion(file: string, version: number): void {
  const db = new Database(file);
  db.pragma(`user_version = ${version}`);
  db.close();
}

function setCurrent(
  dir: string,
  file: string,
  mtime = new Date('2026-01-01T00:00:00.000Z'),
): void {
  const pointer = path.join(dir, 'current.json');
  fs.writeFileSync(pointer, JSON.stringify({file}));
  fs.utimesSync(pointer, mtime, mtime);
}

function mustDb(db: Database.Database | null): Database.Database {
  if (db === null) throw new Error('Expected an open catalog');
  return db;
}

function foodCount(db: Database.Database): number {
  return Number(db.prepare('SELECT count(*) FROM foods').pluck().get());
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

describe('FileCatalogStore', () => {
  it('returns null before a catalog exists', () => {
    const store = new FileCatalogStore(tempDir());
    expect(store.current()).toBeNull();
  });

  it('opens the current file read only', () => {
    const dir = tempDir();
    const foods = FIXTURE_FOODS.slice(0, 3);
    makeCatalogFile(dir, 'catalog-a.db', foods);
    setCurrent(dir, 'catalog-a.db');
    const store = new FileCatalogStore(dir);
    const db = mustDb(store.current());
    expect(foodCount(db)).toBe(3);
    expect(() => db.prepare('DELETE FROM foods').run()).toThrow();
    store.close();
    expect(db.open).toBe(false);
  });

  it('reload opens and checks the new file before closing the old one', () => {
    const dir = tempDir();
    makeCatalogFile(dir, 'catalog-a.db', FIXTURE_FOODS.slice(0, 3));
    setCurrent(dir, 'catalog-a.db');
    const store = new FileCatalogStore(dir);
    const old = mustDb(store.current());

    makeCatalogFile(dir, 'catalog-b.db', FIXTURE_FOODS.slice(0, 1));
    setCurrent(dir, 'catalog-b.db', new Date('2026-01-02T00:00:00.000Z'));
    store.reload();

    expect(old.open).toBe(false);
    expect(foodCount(mustDb(store.current()))).toBe(1);
  });

  it('keeps the old catalog and throws when the new file is bad', () => {
    const dir = tempDir();
    makeCatalogFile(dir, 'catalog-a.db', FIXTURE_FOODS.slice(0, 3));
    setCurrent(dir, 'catalog-a.db');
    const store = new FileCatalogStore(dir);
    const kept = mustDb(store.current());

    fs.writeFileSync(path.join(dir, 'bad.db'), 'not a database');
    setCurrent(dir, 'bad.db', new Date('2026-01-02T00:00:00.000Z'));
    expect(() => store.reload()).toThrow();
    expect(store.current()).toBe(kept);
    expect(kept.open).toBe(true);
    expect(foodCount(kept)).toBe(3);

    const empty = new Database(path.join(dir, 'empty.db'));
    empty.exec('CREATE TABLE other (id INTEGER PRIMARY KEY)');
    empty.pragma(`user_version = ${newestVersion('catalog')}`);
    empty.close();
    setCurrent(dir, 'empty.db', new Date('2026-01-03T00:00:00.000Z'));
    expect(() => store.reload()).toThrow(/no foods table/);
    expect(store.current()).toBe(kept);
    expect(foodCount(kept)).toBe(3);
  });

  it('keeps the old catalog when current.json or the file it names is bad', () => {
    const dir = tempDir();
    makeCatalogFile(dir, 'catalog-a.db', FIXTURE_FOODS.slice(0, 3));
    setCurrent(dir, 'catalog-a.db');
    const store = new FileCatalogStore(dir);
    const kept = mustDb(store.current());

    fs.writeFileSync(path.join(dir, 'current.json'), '{not json');
    expect(() => store.reload()).toThrow(/not valid JSON/);
    expect(store.current()).toBe(kept);

    setCurrent(dir, 'missing.db', new Date('2026-01-02T00:00:00.000Z'));
    expect(() => store.reload()).toThrow();
    expect(store.current()).toBe(kept);

    const deleted = makeCatalogFile(
      dir,
      'catalog-b.db',
      FIXTURE_FOODS.slice(0, 1),
    );
    setCurrent(dir, 'catalog-b.db', new Date('2026-01-02T12:00:00.000Z'));
    fs.rmSync(deleted);
    expect(() => store.reload()).toThrow();
    expect(store.current()).toBe(kept);

    fs.writeFileSync(
      path.join(dir, 'current.json'),
      JSON.stringify({file: '../outside.db'}),
    );
    expect(() => store.reload()).toThrow(/bad file name/);
    expect(store.current()).toBe(kept);
    expect(foodCount(kept)).toBe(3);
  });

  it('checks current.json mtime at most once a second', () => {
    const dir = tempDir();
    makeCatalogFile(dir, 'catalog-a.db', FIXTURE_FOODS.slice(0, 3));
    makeCatalogFile(dir, 'catalog-b.db', FIXTURE_FOODS.slice(0, 1));
    setCurrent(dir, 'catalog-a.db', new Date('2026-01-01T00:00:00.000Z'));

    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const store = new FileCatalogStore(dir);
    const first = mustDb(store.current());
    expect(foodCount(first)).toBe(3);

    setCurrent(dir, 'catalog-b.db', new Date('2026-01-02T00:00:00.000Z'));
    now += 500;
    expect(foodCount(mustDb(store.current()))).toBe(3);

    now += 500;
    expect(store.current()).not.toBe(first);
    expect(first.open).toBe(false);
    expect(foodCount(mustDb(store.current()))).toBe(1);
  });

  it('closes the old catalog when current.json is removed', () => {
    const dir = tempDir();
    makeCatalogFile(dir, 'catalog-a.db', FIXTURE_FOODS.slice(0, 3));
    setCurrent(dir, 'catalog-a.db');
    const store = new FileCatalogStore(dir);
    const old = mustDb(store.current());
    fs.rmSync(path.join(dir, 'current.json'));
    store.reload();
    expect(old.open).toBe(false);
    expect(store.current()).toBeNull();
  });

  it('logs and returns null for an old catalog when none is open', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const dir = tempDir();
    makeCatalogFile(dir, 'catalog-old.db', FIXTURE_FOODS.slice(0, 1));
    setVersion(path.join(dir, 'catalog-old.db'), 0);
    setCurrent(dir, 'catalog-old.db');
    const store = new FileCatalogStore(dir);

    expect(store.current()).toBeNull();
    expect(errors).toHaveBeenCalledTimes(1);
    const logged = errors.mock.calls.flat().map(String).join(' ');
    expect(logged).toContain('npm run catalog:build');
    expect(logged).toContain('start the server again');
    expect(() => store.reload()).toThrow(/npm run catalog:build/);
  });

  it('permits a catalog with a higher version', () => {
    const dir = tempDir();
    const file = makeCatalogFile(
      dir,
      'catalog-future.db',
      FIXTURE_FOODS.slice(0, 2),
    );
    setVersion(file, newestVersion('catalog') + 1);
    setCurrent(dir, 'catalog-future.db');
    const store = new FileCatalogStore(dir);
    store.reload();
    expect(foodCount(mustDb(store.current()))).toBe(2);
    store.close();
  });

  it('never throws from current() when no catalog is open and current.json is bad', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'current.json'), '{not json');
    const store = new FileCatalogStore(dir);
    expect(store.current()).toBeNull();
    expect(errors).toHaveBeenCalledTimes(1);
  });
});

describe('a bad new catalog while the server runs', () => {
  it('current() keeps the old catalog, logs once and follows the next good one', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    let now = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 5000));
    const dir = tempDir();
    makeCatalogFile(dir, 'catalog-a.db', FIXTURE_FOODS.slice(0, 3));
    setCurrent(dir, 'catalog-a.db');
    const store = new FileCatalogStore(dir);
    const kept = store.current();

    fs.writeFileSync(path.join(dir, 'bad.db'), 'not a database');
    setCurrent(dir, 'bad.db', new Date('2026-01-02T00:00:00.000Z'));
    expect(store.current()).toBe(kept);
    expect(store.current()).toBe(kept);
    expect(errors).toHaveBeenCalledTimes(1);

    makeCatalogFile(dir, 'catalog-c.db', FIXTURE_FOODS.slice(0, 2));
    setCurrent(dir, 'catalog-c.db', new Date('2026-01-03T00:00:00.000Z'));
    expect(foodCount(mustDb(store.current()))).toBe(2);
    store.close();
  });

  it('refuses an older catalog, logs the reason and keeps the open catalog', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 5000));
    const dir = tempDir();
    makeCatalogFile(dir, 'catalog-a.db', FIXTURE_FOODS.slice(0, 3));
    setCurrent(dir, 'catalog-a.db', new Date('2026-01-01T00:00:00.000Z'));
    const store = new FileCatalogStore(dir);
    const kept = mustDb(store.current());

    const oldFile = makeCatalogFile(
      dir,
      'catalog-old.db',
      FIXTURE_FOODS.slice(0, 1),
    );
    setVersion(oldFile, newestVersion('catalog') - 1);
    setCurrent(dir, 'catalog-old.db', new Date('2026-01-02T00:00:00.000Z'));

    expect(store.current()).toBe(kept);
    expect(errors).toHaveBeenCalledTimes(1);
    const logged = errors.mock.calls.flat().map(String).join(' ');
    expect(logged).toContain('npm run catalog:build');
    expect(logged).toContain('start the server again');
    expect(() => store.reload()).toThrow(/npm run catalog:build/);
    expect(() => store.reload()).toThrow(/start the server again/);
    expect(store.current()).toBe(kept);
    expect(foodCount(kept)).toBe(3);
    store.close();
  });
});
