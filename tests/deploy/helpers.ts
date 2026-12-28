/** @fileoverview Shared fixtures and file helpers for the deploy tests. */
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import {openDatabase} from '../../src/core/db/open.ts';

/** Root of the repository worktree. */
export const ROOT = path.resolve(import.meta.dirname, '../..');

/** Makes a fresh work folder in the system temp folder. */
export function makeWorkDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Inserts invented active, blank and deleted rows into a main database. */
export function seedMain(db: Database.Database): void {
  const insertLog = db.prepare(`
    INSERT INTO log_entries (
      id, food_day, eaten_at, meal, name, amount, unit, grams, kcal,
      protein_g, carbs_g, fat_g, fibre_g, sugar_g, sodium_mg, micros_json,
      food_key, source, exact_words, flags_json, import_key, created_at,
      updated_at, deleted_at
    ) VALUES (
      @id, @food_day, @eaten_at, @meal, @name, @amount, @unit, @grams, @kcal,
      @protein_g, @carbs_g, @fat_g, @fibre_g, @sugar_g, @sodium_mg, @micros_json,
      @food_key, @source, @exact_words, @flags_json, @import_key, @created_at,
      @updated_at, @deleted_at
    )
  `);
  insertLog.run({
    id: 'entry:active0001',
    food_day: '2026-12-27',
    eaten_at: null,
    meal: 'breakfast',
    name: 'Test oats',
    amount: null,
    unit: null,
    grams: null,
    kcal: null,
    protein_g: null,
    carbs_g: null,
    fat_g: null,
    fibre_g: null,
    sugar_g: null,
    sodium_mg: null,
    micros_json: '{}',
    food_key: null,
    source: 'manual',
    exact_words: null,
    flags_json: '[]',
    import_key: null,
    created_at: '2026-12-27T08:00:00+05:30',
    updated_at: '2026-12-27T08:00:00+05:30',
    deleted_at: null,
  });
  insertLog.run({
    id: 'entry:deleted001',
    food_day: '2026-12-26',
    eaten_at: '2026-12-26T13:00:00+05:30',
    meal: 'lunch',
    name: 'Old dal',
    amount: 1,
    unit: 'katori',
    grams: null,
    kcal: 120,
    protein_g: null,
    carbs_g: null,
    fat_g: null,
    fibre_g: null,
    sugar_g: null,
    sodium_mg: null,
    micros_json: '{"iron_mg":2}',
    food_key: 'own:testfood01',
    source: 'manual',
    exact_words: 'old dal',
    flags_json: '[]',
    import_key: 'old-1',
    created_at: '2026-12-26T13:00:00+05:30',
    updated_at: '2026-12-27T09:00:00+05:30',
    deleted_at: '2026-12-27T09:00:00+05:30',
  });
  db.prepare(
    `
    INSERT INTO own_foods (
      id, name, aliases_json, brand, basis, serving_grams, nutrients_json,
      serving_weights_json, estimate, source_url, source_note, created_at,
      updated_at, deleted_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `,
  ).run(
    'own:deleted001',
    'Deleted Food',
    '[]',
    null,
    'per_100g',
    null,
    '{"kcal":null,"protein_g":null,"carbs_g":null,"fat_g":null,' +
      '"fibre_g":null,"sugar_g":null,"sodium_mg":null,"micros":{}}',
    '[]',
    0,
    null,
    null,
    '2026-12-27T09:00:00+05:30',
    '2026-12-27T09:00:00+05:30',
    '2026-12-27T09:10:00+05:30',
  );
}

/** Creates a migrated main.db file with invented rows. */
export function writeMainFixture(file: string): void {
  const db = openDatabase(file, 'main');
  try {
    seedMain(db);
  } finally {
    db.close();
  }
}

/** Inserts invented restaurant rows, including blank and inactive values. */
export function seedRestaurants(db: Database.Database): void {
  db.prepare(
    "INSERT INTO sources (kind, url, note, checked_on) VALUES ('estimate', NULL, NULL, '2026-12-27')",
  ).run();
  db.prepare(
    "INSERT INTO restaurants (slug, name) VALUES ('test-cafe', 'Test Cafe')",
  ).run();
  db.prepare(
    "INSERT INTO restaurant_aliases (alias, restaurant_id) VALUES ('TC', 1)",
  ).run();
  db.prepare(
    "INSERT INTO menu_items (restaurant_id, slug, name, category, allergens, active) VALUES (1, 'test-item', 'Test Item', NULL, NULL, 1)",
  ).run();
  db.prepare(
    "INSERT INTO menu_items (restaurant_id, slug, name, category, allergens, active) VALUES (1, 'gone-item', 'Gone Item', NULL, NULL, 0)",
  ).run();
  db.prepare(
    `
    INSERT INTO menu_sizes (
      item_id, slug, label, is_default, grams, ml, kcal, protein_g, carbs_g,
      fat_g, fibre_g, sugar_g, sodium_mg, price_inr, source_id
    ) VALUES (1, 'regular', 'Regular', 1, NULL, NULL, NULL, NULL, NULL,
      NULL, NULL, NULL, NULL, NULL, 1)
  `,
  ).run();
}

/** Creates a migrated restaurants.db file with invented rows. */
export function writeRestaurantsFixture(file: string): void {
  const db = openDatabase(file, 'restaurants');
  try {
    seedRestaurants(db);
  } finally {
    db.close();
  }
}

/** Reads every row of a table, in a stable order. */
export function readTable(file: string, table: string): unknown[] {
  const db = new Database(file, {readonly: true});
  try {
    return db.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all();
  } finally {
    db.close();
  }
}

/** Counts rows in every user table of a database file. */
export function expectedTableCounts(file: string): Record<string, number> {
  const db = new Database(file, {readonly: true});
  try {
    const names = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' " +
          "AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .pluck()
      .all();
    const counts: Record<string, number> = {};
    for (const name of names) {
      if (typeof name !== 'string') throw new Error('Bad table name.');
      const quoted = name.replaceAll('"', '""');
      const count = db
        .prepare(`SELECT count(*) FROM "${quoted}"`)
        .pluck()
        .get();
      if (typeof count !== 'number') throw new Error('Bad row count.');
      counts[name] = count;
    }
    return counts;
  } finally {
    db.close();
  }
}

/** SHA-256 of a file, computed independently of the backup code. */
export function fileHash(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** File names of the large and preview files of one image ID. */
export function imageNames(id: string): {full: string; preview: string} {
  const stem = id.slice('image:'.length);
  return {full: `${stem}.webp`, preview: `${stem}.preview.webp`};
}

/** Writes both files of one image into an image folder. */
export function writeImageFiles(
  imagesDir: string,
  id: string,
  full: string,
  preview: string,
): void {
  fs.mkdirSync(imagesDir, {recursive: true, mode: 0o700});
  fs.chmodSync(imagesDir, 0o700);
  const names = imageNames(id);
  fs.writeFileSync(path.join(imagesDir, names.full), full);
  fs.writeFileSync(path.join(imagesDir, names.preview), preview);
}

/** Inserts one image row into a main database. */
export function seedImage(
  db: Database.Database,
  id: string,
  deleted = false,
): void {
  const now = '2026-12-27T07:35:00.000Z';
  db.prepare(
    `INSERT INTO images
       (id, width, height, bytes, caption, created_at, updated_at, deleted_at)
     VALUES (?, 640, 480, 1024, 'Test image', ?, ?, ?)`,
  ).run(id, now, now, deleted ? now : null);
}
