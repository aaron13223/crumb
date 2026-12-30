/** @fileoverview Tests for database migrations, catalog indexes and ids. */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {describe, expect, it} from 'vitest';
import {
  FIXTURE_FOODS,
  fixtureCatalog,
} from '../../../tests/fixtures/catalog.ts';
import {memoryRestaurants} from '../../../tests/fixtures/core.ts';
import {foodKeySchema} from '../../schemas/common.ts';
import {newId} from './ids.ts';
import {migrate, newestVersion} from './migrate.ts';

const MIGRATIONS = path.resolve(import.meta.dirname, '../../../migrations');

describe('migrate', () => {
  it.each([
    ['main', 6],
    ['restaurants', 1],
    ['catalog', 2],
  ] as const)('creates %s once', (name, files) => {
    const db = new Database(':memory:');
    expect(migrate(db, name)).toBe(files);
    expect(migrate(db, name)).toBe(0);
  });

  it('gives the newest version of each database', () => {
    expect(newestVersion('main')).toBe(6);
    expect(newestVersion('restaurants')).toBe(1);
    expect(newestVersion('catalog')).toBe(2);
  });

  it('migrates a version 2 log entry and keeps the new columns null', () => {
    const db = new Database(':memory:');
    try {
      const dir = path.join(MIGRATIONS, 'main');
      db.exec(fs.readFileSync(path.join(dir, '001_init.sql'), 'utf8'));
      db.pragma('user_version = 1');
      db.exec(fs.readFileSync(path.join(dir, '002_replaces.sql'), 'utf8'));
      db.pragma('user_version = 2');
      const now = '2026-12-27T08:00:00.000Z';
      db.prepare(
        `INSERT INTO log_entries
           (id, food_day, eaten_at, meal, name, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'entry:old0000001',
        '2026-12-26',
        '2026-12-27T01:30:00+05:30',
        'dinner',
        'Old Dal',
        'manual',
        now,
        now,
      );
      expect(migrate(db, 'main')).toBe(4);
      expect(db.pragma('user_version', {simple: true})).toBe(6);
      const row = db
        .prepare('SELECT * FROM log_entries WHERE id = ?')
        .get('entry:old0000001') as Record<string, unknown>;
      expect(row).toMatchObject({
        id: 'entry:old0000001',
        food_day: '2026-12-26',
        eaten_at: '2026-12-27T01:30:00+05:30',
        meal: 'dinner',
        name: 'Old Dal',
        source: 'manual',
        logged_from: null,
        log_group: null,
      });
    } finally {
      db.close();
    }
  });

  it('migrates a version 3 database and keeps an old entry unchanged', () => {
    const db = new Database(':memory:');
    try {
      const dir = path.join(MIGRATIONS, 'main');
      db.exec(fs.readFileSync(path.join(dir, '001_init.sql'), 'utf8'));
      db.pragma('user_version = 1');
      db.exec(fs.readFileSync(path.join(dir, '002_replaces.sql'), 'utf8'));
      db.pragma('user_version = 2');
      db.exec(fs.readFileSync(path.join(dir, '003_time.sql'), 'utf8'));
      db.pragma('user_version = 3');
      const now = '2026-12-27T08:00:00.000Z';
      db.prepare(
        `INSERT INTO log_entries
           (id, food_day, eaten_at, meal, name, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'entry:old0000002',
        '2026-12-26',
        '2026-12-27T01:30:00+05:30',
        'dinner',
        'Old Roti',
        'manual',
        now,
        now,
      );
      const before = db
        .prepare('SELECT * FROM log_entries WHERE id = ?')
        .get('entry:old0000002');
      expect(migrate(db, 'main')).toBe(3);
      expect(db.pragma('user_version', {simple: true})).toBe(6);
      const after = db
        .prepare('SELECT * FROM log_entries WHERE id = ?')
        .get('entry:old0000002');
      expect(after).toEqual(before);
    } finally {
      db.close();
    }
  });

  it('migrates version 5 goals to the new table and keeps all rows', () => {
    const db = new Database(':memory:');
    try {
      db.pragma('foreign_keys = ON');
      const dir = path.join(MIGRATIONS, 'main');
      const old = fs.readdirSync(dir).sort().slice(0, 5);
      for (const file of old) {
        db.exec(fs.readFileSync(path.join(dir, file), 'utf8'));
      }
      db.pragma('user_version = 5');
      const insert = db.prepare(
        'INSERT INTO goals (metric, start_date, kind, amount) VALUES (?, ?, ?, ?)',
      );
      insert.run('kcal', '2026-12-01', 'target', 2000.5);
      insert.run('kcal', '2026-12-20', 'target', null);
      insert.run('protein_g', '2026-12-01', 'minimum', 0);
      insert.run('sodium_mg', '2027-01-05', 'maximum', 2300);
      insert.run('water_ml', '2026-12-01', 'minimum', null);
      const select = db.prepare(
        'SELECT metric, start_date, kind, amount FROM goals ORDER BY metric, start_date',
      );
      const before = select.all();

      expect(migrate(db, 'main')).toBe(1);
      expect(db.pragma('user_version', {simple: true})).toBe(6);
      expect(select.all()).toEqual(before);
      expect(
        db.prepare('SELECT COUNT(amount_max) AS n FROM goals').get(),
      ).toEqual({n: 0});
      expect(
        db
          .prepare("SELECT name FROM sqlite_master WHERE name = 'goals_new'")
          .all(),
      ).toEqual([]);
      expect(() => insert.run('kcal', '2026-12-01', 'target', 1)).toThrow(
        /UNIQUE/,
      );
    } finally {
      db.close();
    }
  });

  it('checks goal ranges, the new metrics and day statuses', () => {
    const db = new Database(':memory:');
    try {
      migrate(db, 'main');
      const goal = db.prepare(
        'INSERT INTO goals (metric, start_date, kind, amount, amount_max) VALUES (?, ?, ?, ?, ?)',
      );
      goal.run('saturated_fat_g', '2026-12-01', 'maximum', 20, null);
      goal.run('potassium_mg', '2026-12-01', 'range', 3000, 4000);
      goal.run('potassium_mg', '2026-12-20', 'range', null, null);
      for (const [kind, amount, max] of [
        ['range', 100, null],
        ['range', 100, 100],
        ['range', null, 100],
        ['target', 100, 200],
      ] as const) {
        expect(() => goal.run('kcal', '2026-12-01', kind, amount, max)).toThrow(
          /CHECK/,
        );
      }
      const day = db.prepare(
        'INSERT INTO day_status (food_day, status, updated_at) VALUES (?, ?, ?)',
      );
      const now = '2026-12-27T08:00:00.000Z';
      day.run('2026-12-26', 'fast', now);
      expect(() => day.run('2026-12-25', 'skipped', now)).toThrow(/CHECK/);
      expect(() => day.run('yesterday', 'fast', now)).toThrow(/CHECK/);
    } finally {
      db.close();
    }
  });

  it('keeps one settings row and checks the day start', () => {
    const db = new Database(':memory:');
    try {
      migrate(db, 'main');
      const insert = db.prepare(
        'INSERT INTO settings (id, meal_times_json, day_start, updated_at) VALUES (?, ?, ?, ?)',
      );
      expect(() =>
        insert.run(2, '[]', '00:00', '2026-12-27T08:00:00.000Z'),
      ).toThrow(/CHECK/);
      expect(() =>
        insert.run(1, '[]', 'not-time', '2026-12-27T08:00:00.000Z'),
      ).toThrow(/CHECK/);
      insert.run(1, '[]', '23:59', '2026-12-27T08:00:00.000Z');
      expect(() =>
        insert.run(1, '[]', '00:00', '2026-12-27T08:00:00.000Z'),
      ).toThrow(/UNIQUE/);
    } finally {
      db.close();
    }
  });

  it('checks import IDs and their rows', () => {
    const db = new Database(':memory:');
    try {
      migrate(db, 'main');
      db.pragma('foreign_keys = ON');
      const addId = db.prepare(
        'INSERT INTO import_ids (client_id, entry_hash, created_at) VALUES (?, ?, ?)',
      );
      expect(() => addId.run('', 'hash', '2026-12-27T08:00:00.000Z')).toThrow(
        /CHECK/,
      );
      addId.run('client-1', 'hash', '2026-12-27T08:00:00.000Z');
      const addRow = db.prepare(
        'INSERT INTO import_rows (client_id, row_id, position) VALUES (?, ?, ?)',
      );
      expect(() => addRow.run('client-1', 'own:testfood01', 0)).toThrow(
        /CHECK/,
      );
      expect(() => addRow.run('missing', 'entry:abc', 0)).toThrow(
        /FOREIGN KEY/,
      );
      addRow.run('client-1', 'entry:abc', 0);
      expect(() => addRow.run('client-1', 'water:def', 0)).toThrow(/UNIQUE/);
    } finally {
      db.close();
    }
  });

  it('migrates a version 4 database and keeps an old entry unchanged', () => {
    const db = new Database(':memory:');
    try {
      const dir = path.join(MIGRATIONS, 'main');
      db.exec(fs.readFileSync(path.join(dir, '001_init.sql'), 'utf8'));
      db.pragma('user_version = 1');
      db.exec(fs.readFileSync(path.join(dir, '002_replaces.sql'), 'utf8'));
      db.pragma('user_version = 2');
      db.exec(fs.readFileSync(path.join(dir, '003_time.sql'), 'utf8'));
      db.pragma('user_version = 3');
      db.exec(fs.readFileSync(path.join(dir, '004_import.sql'), 'utf8'));
      db.pragma('user_version = 4');
      const now = '2026-12-27T08:00:00.000Z';
      db.prepare(
        `INSERT INTO log_entries
           (id, food_day, eaten_at, meal, name, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'entry:old0000003',
        '2026-12-26',
        '2026-12-27T01:30:00+05:30',
        'dinner',
        'Old Rice',
        'manual',
        now,
        now,
      );
      const before = db
        .prepare('SELECT * FROM log_entries WHERE id = ?')
        .get('entry:old0000003');
      expect(migrate(db, 'main')).toBe(2);
      expect(db.pragma('user_version', {simple: true})).toBe(6);
      const after = db
        .prepare('SELECT * FROM log_entries WHERE id = ?')
        .get('entry:old0000003');
      expect(after).toEqual(before);
    } finally {
      db.close();
    }
  });

  it('checks image rows and links', () => {
    const db = new Database(':memory:');
    try {
      migrate(db, 'main');
      db.pragma('foreign_keys = ON');
      const addImage = db.prepare(
        `INSERT INTO images
           (id, width, height, bytes, caption, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
      );
      expect(() =>
        addImage.run('own:abc', 1, 1, 1, null, 'now', 'now'),
      ).toThrow(/CHECK/);
      expect(() =>
        addImage.run('image:abc', 0, 1, 1, null, 'now', 'now'),
      ).toThrow(/CHECK/);
      expect(() =>
        addImage.run('image:abc', 1, 0, 1, null, 'now', 'now'),
      ).toThrow(/CHECK/);
      expect(() =>
        addImage.run('image:abc', 1, 1, 0, null, 'now', 'now'),
      ).toThrow(/CHECK/);
      addImage.run('image:one0000001', 10, 20, 30, 'Test', 'now', 'now');
      const addLink = db.prepare(
        'INSERT INTO image_links (target_id, image_id, position) VALUES (?, ?, ?)',
      );
      expect(() => addLink.run('water:abc', 'image:one0000001', 0)).toThrow(
        /CHECK/,
      );
      expect(() => addLink.run('entry:abc', 'image:missing001', 0)).toThrow(
        /FOREIGN KEY/,
      );
      expect(() => addLink.run('entry:abc', 'image:one0000001', -1)).toThrow(
        /CHECK/,
      );
      addLink.run('entry:abc', 'image:one0000001', 0);
      expect(() => addLink.run('entry:abc', 'image:one0000001', 1)).toThrow(
        /UNIQUE|PRIMARY KEY/,
      );
    } finally {
      db.close();
    }
  });

  it('refuses a database from a newer version', () => {
    const db = new Database(':memory:');
    db.pragma('user_version = 99');
    expect(() => migrate(db, 'main')).toThrow(/version 99/);
  });

  it('rejects a bad slug and a missing source in restaurants', () => {
    const db = memoryRestaurants();
    const addRestaurant = db.prepare(
      'INSERT INTO restaurants (slug, name) VALUES (?, ?)',
    );
    expect(() => addRestaurant.run('Bad Slug', 'x')).toThrow(/CHECK/);
    const restaurantId = Number(
      addRestaurant.run('ok-slug', 'x').lastInsertRowid,
    );
    const itemId = Number(
      db
        .prepare(
          'INSERT INTO menu_items (restaurant_id, slug, name) VALUES (?, ?, ?)',
        )
        .run(restaurantId, 'item', 'Item').lastInsertRowid,
    );
    const addSize = db.prepare(
      `INSERT INTO menu_sizes (item_id, slug, label, source_id)
       VALUES (?, ?, ?, ?)`,
    );
    expect(() => addSize.run(itemId, 'regular', 'Regular', null)).toThrow(
      /NOT NULL/,
    );
    expect(() => addSize.run(itemId, 'regular', 'Regular', 999)).toThrow(
      /FOREIGN KEY/,
    );
  });
});

describe('catalog', () => {
  it('indexes names, but not those of blocked foods', () => {
    const db = fixtureCatalog().current();
    const count = (word: string) =>
      db
        ?.prepare('SELECT count(*) FROM name_words WHERE name_words MATCH ?')
        .pluck()
        .get(word);
    expect(count('dahi')).toBe(1);
    expect(count('impossible')).toBe(0);
    expect(FIXTURE_FOODS.length).toBe(50);
  });
});

describe('newId', () => {
  it('makes valid food keys', () => {
    expect(foodKeySchema.parse(newId('own'))).toMatch(/^own:[a-z0-9]{10}$/);
    expect(newId('entry')).not.toBe(newId('entry'));
  });
});
