/** @fileoverview Tests for database migrations, catalog indexes and ids. */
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

describe('migrate', () => {
  it.each([
    ['main', 2],
    ['restaurants', 1],
    ['catalog', 2],
  ] as const)('creates %s once', (name, files) => {
    const db = new Database(':memory:');
    expect(migrate(db, name)).toBe(files);
    expect(migrate(db, name)).toBe(0);
  });

  it('gives the newest version of each database', () => {
    expect(newestVersion('main')).toBe(2);
    expect(newestVersion('restaurants')).toBe(1);
    expect(newestVersion('catalog')).toBe(2);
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
