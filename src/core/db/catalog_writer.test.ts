/** @fileoverview Tests for the catalog table writer. */
import Database from 'better-sqlite3';
import {afterEach, describe, expect, it} from 'vitest';
import {nutrients} from '../../../tests/fixtures/core.ts';
import type {CatalogFood} from '../contracts/catalog.ts';
import {writeCatalog, writeOldKeys, writeSources} from './catalog_writer.ts';
import {migrate} from './migrate.ts';

const openDatabases: Database.Database[] = [];

function memoryCatalog(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db, 'catalog');
  openDatabases.push(db);
  return db;
}

function food(
  foodKey: string,
  name: string,
  changes: Partial<CatalogFood> = {},
): CatalogFood {
  return {
    food_key: foodKey,
    name,
    aliases: [],
    brand: null,
    rank: null,
    nutrients: nutrients({kcal: 100}),
    serving_weights: [{unit: 'piece', grams: 50}],
    flags: [],
    blocked: false,
    ...changes,
  };
}

function sourceRow(prefix: string) {
  return {
    prefix,
    type: 'food_file' as const,
    name: `Invented ${prefix}`,
    version: null,
    license: null,
    attribution: null,
    url: null,
    sha256: 'a'.repeat(64),
  };
}

afterEach(() => {
  for (const db of openDatabases.splice(0)) {
    if (db.open) db.close();
  }
});

describe('writeCatalog', () => {
  it('writes name_order rows only for foods that are not blocked', () => {
    const db = memoryCatalog();
    const count = writeCatalog(
      db,
      [
        food('demo:1', 'Dal', {
          aliases: ['Cooked Dal', 'cooked dal'],
          rank: 2,
        }),
        food('demo:2', 'Blocked Dish', {
          aliases: ['Hidden'],
          blocked: true,
        }),
        food('usda:1', 'Broccoli, raw'),
      ],
      ['usda', 'demo'],
    );

    expect(count).toBe(3);
    const nameRows = db
      .prepare(
        `SELECT f.food_key, count(n.id) AS names
         FROM foods f JOIN food_names n ON n.food_id = f.id
         GROUP BY f.food_key ORDER BY f.food_key`,
      )
      .all();
    expect(nameRows).toEqual([
      {food_key: 'demo:1', names: 2},
      {food_key: 'demo:2', names: 2},
      {food_key: 'usda:1', names: 1},
    ]);

    const orderRows = db
      .prepare(
        `SELECT word_count, source_position, rank, food_key
         FROM name_order ORDER BY name_id`,
      )
      .all();
    expect(orderRows).toEqual([
      {word_count: 1, source_position: 1, rank: 2, food_key: 'demo:1'},
      {word_count: 2, source_position: 1, rank: 2, food_key: 'demo:1'},
      {word_count: 2, source_position: 0, rank: null, food_key: 'usda:1'},
    ]);
    expect(
      db
        .prepare("SELECT count(*) FROM name_order WHERE food_key = 'demo:2'")
        .pluck()
        .get(),
    ).toBe(0);
    expect(
      db
        .prepare('SELECT count(*) FROM name_words WHERE name_words MATCH ?')
        .pluck()
        .get('hidden'),
    ).toBe(0);
    expect(
      db
        .prepare('SELECT count(*) FROM name_words WHERE name_words MATCH ?')
        .pluck()
        .get('dal'),
    ).toBe(2);
  });

  it('appends an unknown prefix after the priority list in food order', () => {
    const db = memoryCatalog();
    writeCatalog(
      db,
      [
        food('other:1', 'One'),
        food('demo:1', 'Two'),
        food('usda:1', 'Three'),
        food('other:2', 'Four'),
        food('next:1', 'Five'),
      ],
      ['usda', 'demo'],
    );

    const rows = db
      .prepare(
        `SELECT DISTINCT food_key, source_position
         FROM name_order ORDER BY food_key`,
      )
      .all();
    expect(rows).toEqual([
      {food_key: 'demo:1', source_position: 1},
      {food_key: 'next:1', source_position: 3},
      {food_key: 'other:1', source_position: 2},
      {food_key: 'other:2', source_position: 2},
      {food_key: 'usda:1', source_position: 0},
    ]);
  });
});

describe('writeSources', () => {
  it('writes priority positions and counts only foods that are not blocked', () => {
    const db = memoryCatalog();
    writeCatalog(
      db,
      [
        food('demo:1', 'Alpha'),
        food('demo:2', 'Beta'),
        food('demo:3', 'Blocked', {blocked: true}),
        food('usda:9', 'Gamma'),
      ],
      ['usda', 'demo'],
    );
    writeSources(db, [sourceRow('usda'), sourceRow('demo')]);

    const rows = db
      .prepare(
        'SELECT position, prefix, food_count FROM sources ORDER BY position',
      )
      .all();
    expect(rows).toEqual([
      {position: 0, prefix: 'usda', food_count: 1},
      {position: 1, prefix: 'demo', food_count: 2},
    ]);
  });

  it('matches the source prefix as literal text', () => {
    const db = memoryCatalog();
    writeCatalog(db, [food('de*mo:1', 'Star'), food('demo:1', 'Plain')]);
    writeSources(db, [sourceRow('de*mo'), sourceRow('demo')]);

    const rows = db
      .prepare('SELECT prefix, food_count FROM sources ORDER BY position')
      .all();
    expect(rows).toEqual([
      {prefix: 'de*mo', food_count: 1},
      {prefix: 'demo', food_count: 1},
    ]);
  });
});

describe('writeOldKeys', () => {
  it('writes old keys and rejects a missing present key', () => {
    const db = memoryCatalog();
    writeCatalog(db, [food('usda:2', 'Updated')], ['usda']);
    writeOldKeys(
      db,
      new Map([
        ['usda:1', 'usda:2'],
        ['usda:0', 'usda:2'],
      ]),
    );

    const rows = db
      .prepare('SELECT old_key, food_key FROM old_keys ORDER BY old_key')
      .all();
    expect(rows).toEqual([
      {old_key: 'usda:0', food_key: 'usda:2'},
      {old_key: 'usda:1', food_key: 'usda:2'},
    ]);
    expect(() => writeOldKeys(db, new Map([['usda:9', 'usda:404']]))).toThrow(
      /FOREIGN KEY/,
    );
  });
});
