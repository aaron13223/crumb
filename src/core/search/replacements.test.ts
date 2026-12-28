import type Database from 'better-sqlite3';
import {describe, expect, it} from 'vitest';
import type {CatalogFood, CatalogStore} from '../contracts/catalog.ts';
import {memoryMain, nutrients} from '../../../tests/fixtures/core.ts';
import {fixtureCatalog} from '../../../tests/fixtures/catalog.ts';
import {SqliteReplacements} from './replacements.ts';

function catalogFood(key: string, name: string): CatalogFood {
  return {
    food_key: key,
    name,
    aliases: [],
    brand: null,
    rank: null,
    nutrients: nutrients({kcal: 100}),
    serving_weights: [{unit: 'serving', grams: 100}],
    flags: [],
    blocked: false,
  };
}

function addOwn(
  db: Database.Database,
  id: string,
  replaces: string | null,
  updatedAt: string,
  deletedAt: string | null = null,
): void {
  db.prepare(
    `INSERT INTO own_foods
       (id, name, aliases_json, brand, basis, serving_grams, nutrients_json,
        serving_weights_json, estimate, source_url, source_note, created_at,
        updated_at, deleted_at, replaces, flags_json)
     VALUES (?, ?, '[]', NULL, 'per_100g', NULL, '{"kcal":100}', '[]', 0,
       NULL, NULL, ?, ?, ?, ?, '[]')`,
  ).run(
    id,
    `Own ${id}`,
    '2026-12-20T00:00:00.000Z',
    updatedAt,
    deletedAt,
    replaces,
  );
}

function oldKeyCatalog(oldKeys: ReadonlyMap<string, string>): CatalogStore {
  return fixtureCatalog(
    [catalogFood('demo:1', 'Dal'), catalogFood('demo:2', 'Rice')],
    oldKeys,
  );
}

describe('SqliteReplacements', () => {
  it('finds the own food for the present key and for each old key', () => {
    const db = memoryMain();
    addOwn(db, 'own:replace001', 'demo:old', '2026-12-27T10:00:00.000Z');
    const catalog = oldKeyCatalog(
      new Map([
        ['demo:old', 'demo:1'],
        ['demo:older', 'demo:1'],
      ]),
    );
    const replacements = new SqliteReplacements(db, catalog);

    expect(replacements.ownKeyFor('demo:1')).toBe('own:replace001');
    expect(replacements.ownKeyFor('demo:old')).toBe('own:replace001');
    expect(replacements.ownKeyFor('demo:older')).toBe('own:replace001');
    expect(replacements.ownKeyFor('demo:2')).toBeNull();
    expect(replacements.ownKeyFor('not-a-catalog-key')).toBeNull();
  });

  it('uses the newest live own food when two replace the same catalog food', () => {
    const db = memoryMain();
    addOwn(db, 'own:older00001', 'demo:old', '2026-12-25T10:00:00.000Z');
    addOwn(db, 'own:newer00001', 'demo:older', '2026-12-27T10:00:00.000Z');
    addOwn(
      db,
      'own:deleted001',
      'demo:1',
      '2026-12-28T10:00:00.000Z',
      '2026-12-28T11:00:00.000Z',
    );
    const replacements = new SqliteReplacements(
      db,
      oldKeyCatalog(
        new Map([
          ['demo:old', 'demo:1'],
          ['demo:older', 'demo:1'],
        ]),
      ),
    );

    expect(replacements.ownKeyFor('demo:1')).toBe('own:newer00001');
    db.prepare(
      "UPDATE own_foods SET deleted_at = '2026-12-28T11:00:00.000Z' WHERE id = ?",
    ).run('own:newer00001');
    expect(replacements.ownKeyFor('demo:1')).toBe('own:older00001');
    db.prepare(
      "UPDATE own_foods SET deleted_at = '2026-12-28T11:00:00.000Z' WHERE id = ?",
    ).run('own:older00001');
    expect(replacements.ownKeyFor('demo:1')).toBeNull();
  });

  it('lists all keys of a catalog food with the given key first', () => {
    const db = memoryMain();
    const replacements = new SqliteReplacements(
      db,
      oldKeyCatalog(
        new Map([
          ['demo:old', 'demo:1'],
          ['demo:older', 'demo:1'],
        ]),
      ),
    );

    expect(replacements.keysOf('demo:1')).toEqual([
      'demo:1',
      'demo:old',
      'demo:older',
    ]);
    expect(replacements.keysOf('demo:old')).toEqual([
      'demo:old',
      'demo:1',
      'demo:older',
    ]);
    expect(replacements.keysOf('demo:2')).toEqual(['demo:2']);
  });

  it('puts the own key before all keys of the catalog food', () => {
    const db = memoryMain();
    addOwn(db, 'own:replace001', 'demo:old', '2026-12-27T10:00:00.000Z');
    const replacements = new SqliteReplacements(
      db,
      oldKeyCatalog(
        new Map([
          ['demo:old', 'demo:1'],
          ['demo:older', 'demo:1'],
        ]),
      ),
    );

    expect(replacements.keysOf('own:replace001')).toEqual([
      'own:replace001',
      'demo:old',
      'demo:1',
      'demo:older',
    ]);
  });

  it('returns only the key for other food kinds and for absent catalog handles', () => {
    const db = memoryMain();
    addOwn(db, 'own:replace001', 'demo:1', '2026-12-27T10:00:00.000Z');
    const catalog = oldKeyCatalog(new Map([['demo:old', 'demo:1']]));
    let current: Database.Database | null = catalog.current();
    const store: CatalogStore = {
      current: () => current,
      reload: () => {},
      close: () => {},
    };
    const replacements = new SqliteReplacements(db, store);

    expect(replacements.keysOf('recipe:abcdefghij')).toEqual([
      'recipe:abcdefghij',
    ]);
    expect(replacements.keysOf('own:missing0000')).toEqual(['own:missing0000']);
    expect(replacements.keysOf('own:replace001')).toEqual([
      'own:replace001',
      'demo:1',
      'demo:old',
    ]);
    expect(replacements.keysOf('demo:1')).toEqual(['demo:1', 'demo:old']);

    current = null;
    expect(replacements.ownKeyFor('demo:1')).toBe('own:replace001');
    expect(replacements.keysOf('demo:1')).toEqual(['demo:1']);
    expect(replacements.keysOf('own:replace001')).toEqual([
      'own:replace001',
      'demo:1',
    ]);
  });

  it('reads the catalog handle again when it changes', () => {
    const db = memoryMain();
    const first = oldKeyCatalog(new Map([['demo:old', 'demo:1']]));
    const second = fixtureCatalog(
      [catalogFood('demo:1', 'Dal'), catalogFood('demo:3', 'Bread')],
      new Map([['demo:old', 'demo:3']]),
    );
    let current: Database.Database | null = first.current();
    const store: CatalogStore = {
      current: () => current,
      reload: () => {},
      close: () => {},
    };
    const replacements = new SqliteReplacements(db, store);

    expect(replacements.keysOf('demo:old')).toEqual(['demo:old', 'demo:1']);
    current = second.current();
    expect(replacements.keysOf('demo:old')).toEqual(['demo:old', 'demo:3']);
  });
});

describe('SqliteReplacements batches', () => {
  it('gives the same answers as the single lookups', () => {
    const db = memoryMain();
    addOwn(db, 'own:replace001', 'demo:old', '2026-12-27T10:00:00.000Z');
    const catalog = oldKeyCatalog(
      new Map([
        ['demo:old', 'demo:1'],
        ['demo:older', 'demo:1'],
      ]),
    );
    const replacements = new SqliteReplacements(db, catalog);
    const catalogKeys = [
      'demo:1',
      'demo:old',
      'demo:older',
      'demo:2',
      'not-a-catalog-key',
    ];
    const own = replacements.ownKeysFor(catalogKeys);
    for (const key of catalogKeys) {
      expect(own.get(key)).toBe(replacements.ownKeyFor(key));
    }
    const foodKeys = [
      'demo:1',
      'demo:old',
      'own:replace001',
      'own:missing001',
      'demo:2',
    ];
    const keys = replacements.keysOfMany(foodKeys);
    for (const key of foodKeys) {
      expect(keys.get(key)).toEqual(replacements.keysOf(key));
    }
  });
});
