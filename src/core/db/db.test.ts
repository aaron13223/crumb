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
    ['main', 3],
    ['restaurants', 1],
    ['catalog', 2],
  ] as const)('creates %s once', (name, files) => {
    const db = new Database(':memory:');
    expect(migrate(db, name)).toBe(files);
    expect(migrate(db, name)).toBe(0);
  });

  it('gives the newest version of each database', () => {
    expect(newestVersion('main')).toBe(3);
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
      expect(migrate(db, 'main')).toBe(1);
      expect(db.pragma('user_version', {simple: true})).toBe(3);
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
