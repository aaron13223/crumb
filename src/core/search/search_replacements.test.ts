import type Database from 'better-sqlite3';
import {describe, expect, it} from 'vitest';
import type {PortionService, Synonyms} from '../contracts/food_lookup.ts';
import type {CatalogFood, CatalogStore} from '../contracts/catalog.ts';
import {fixtureCatalog} from '../../../tests/fixtures/catalog.ts';
import {
  FixedClock,
  fakePortions,
  memoryMain,
  nutrients,
} from '../../../tests/fixtures/core.ts';
import {SqliteFoodService} from '../foods/food_service.ts';
import {CatalogProvider} from './catalog_provider.ts';
import {SqliteEatenBefore} from './eaten_before.ts';
import {SqliteLearnedNames} from './learned_names.ts';
import {SqliteReplacements} from './replacements.ts';
import {FoodSearchService} from './search_service.ts';

const synonyms: Synonyms = {
  groups(text) {
    return text
      .split(' ')
      .filter(word => word !== '')
      .map(word => [word]);
  },
  brand() {
    return null;
  },
};

const defaultingPortions: PortionService = {
  readQuery(text) {
    return fakePortions.readQuery(text);
  },
  resolve(request) {
    if (request.unit === undefined) {
      const first = request.food.serving_weights[0];
      if (first !== undefined) {
        return fakePortions.resolve({
          ...request,
          amount: request.amount ?? 1,
          unit: first.unit,
        });
      }
    }
    return fakePortions.resolve(request);
  },
};

function catalogFood(
  key: string,
  name: string,
  options: Partial<CatalogFood> = {},
): CatalogFood {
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
    ...options,
  };
}

function addOwn(
  db: Database.Database,
  id: string,
  name: string,
  replaces: string | null,
  kcal = 200,
): void {
  db.prepare(
    `INSERT INTO own_foods
       (id, name, aliases_json, brand, basis, serving_grams, nutrients_json,
        serving_weights_json, estimate, source_url, source_note, created_at,
        updated_at, deleted_at, replaces, flags_json)
     VALUES (?, ?, '[]', NULL, 'per_100g', NULL, ?, '[{"unit":"serving","grams":100}]',
       0, NULL, NULL, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z',
       NULL, ?, '[]')`,
  ).run(id, name, JSON.stringify(nutrients({kcal})), replaces);
}

function addLog(
  db: Database.Database,
  id: string,
  foodKey: string,
  day: string,
  eatenAt: string,
): void {
  db.prepare(
    `INSERT INTO log_entries
       (id, food_day, eaten_at, meal, name, source, food_key,
        created_at, updated_at)
     VALUES (?, ?, ?, 'lunch', 'Test', 'search', ?, ?, ?)`,
  ).run(
    id,
    day,
    eatenAt,
    foodKey,
    '2026-12-20T00:00:00.000Z',
    '2026-12-20T00:00:00.000Z',
  );
}

interface Fixture {
  readonly db: Database.Database;
  readonly catalog: CatalogStore;
  readonly replacements: SqliteReplacements;
  readonly learned: SqliteLearnedNames;
  readonly service: FoodSearchService;
}

function fixture(
  foods: readonly CatalogFood[] = [
    catalogFood('demo:1', 'Dal'),
    catalogFood('demo:2', 'Dal Tadka'),
  ],
  oldKeys: ReadonlyMap<string, string> = new Map(),
): Fixture {
  const db = memoryMain();
  const catalog = fixtureCatalog(foods, oldKeys);
  const replacements = new SqliteReplacements(db, catalog);
  const catalogProvider = new CatalogProvider(catalog);
  const ownFoods = new SqliteFoodService(db, new FixedClock(), {
    foods: catalogProvider,
    replacements,
  });
  const learned = new SqliteLearnedNames(db, new FixedClock());
  const service = new FoodSearchService({
    replacements,
    providers: [ownFoods, catalogProvider],
    portions: defaultingPortions,
    synonyms,
    learned,
    eatenBefore: new SqliteEatenBefore(db),
  });
  return {db, catalog, replacements, learned, service};
}

describe('FoodSearchService replacements', () => {
  it('uses the own food in place of a catalog food and keeps its match kind', () => {
    const {db, service} = fixture();
    addOwn(db, 'own:replace001', 'Lentil Bowl', 'demo:1');

    const output = service.search({query: 'dal', limit: 5});
    expect(output.candidates[0]).toMatchObject({
      match: 'exact',
      food: {food_key: 'own:replace001', kind: 'own', name: 'Lentil Bowl'},
    });
    expect(
      output.candidates.filter(item => item.food.food_key === 'own:replace001'),
    ).toHaveLength(1);
    expect(
      output.candidates.some(item => item.food.food_key === 'demo:1'),
    ).toBe(false);
  });

  it('finds a replacement own food on a typo match', () => {
    const {db, service} = fixture([catalogFood('demo:16', 'Banana')]);
    addOwn(db, 'own:replace002', 'Yellow Fruit', 'demo:16', 89);

    const output = service.search({query: 'bananna', limit: 5});
    expect(output.candidates[0]).toMatchObject({
      match: 'typo',
      food: {food_key: 'own:replace002', kind: 'own'},
    });
  });

  it('uses the own food for a learned name with a catalog key or old key', () => {
    const {db, learned, service} = fixture(
      undefined,
      new Map([['demo:old', 'demo:1']]),
    );
    addOwn(db, 'own:replace003', 'Lentil Bowl', 'demo:1');
    learned.learn({
      words: 'my usual',
      food_key: 'demo:1',
      amount: null,
      unit: null,
      corrected: true,
    });
    learned.learn({
      words: 'my old usual',
      food_key: 'demo:old',
      amount: null,
      unit: null,
      corrected: true,
    });

    for (const query of ['my usual', 'my old usual']) {
      const output = service.search({query, limit: 5});
      expect(output.candidates[0]).toMatchObject({
        match: 'learned',
        food: {food_key: 'own:replace003', kind: 'own'},
      });
      expect(output.sure).toBe(true);
    }
  });

  it('keeps one result when the own food also matches directly', () => {
    const {db, service} = fixture();
    addOwn(db, 'own:replace008', 'Dal Special', 'demo:1');

    const output = service.search({query: 'dal', limit: 5});
    expect(
      output.candidates.filter(item => item.food.food_key === 'own:replace008'),
    ).toHaveLength(1);
    expect(output.candidates[0]?.food.food_key).toBe('own:replace008');
  });

  it('keeps the exact match when the own food has more words', () => {
    const {db, service} = fixture();
    addOwn(db, 'own:mine001', 'My Dal', 'demo:1');
    const result = service.search({query: 'dal', limit: 5});
    expect(result.candidates[0]).toMatchObject({
      food: {food_key: 'own:mine001'},
      match: 'exact',
    });
    expect(result.candidates).toHaveLength(2);
  });

  it('keeps the catalog food and is not sure when kinds excludes own', () => {
    const {db, service} = fixture();
    addOwn(db, 'own:replace004', 'Dal', 'demo:1');

    const output = service.search({
      query: 'dal',
      kinds: ['catalog'],
      limit: 5,
    });
    expect(output.candidates[0]).toMatchObject({
      match: 'exact',
      food: {food_key: 'demo:1', kind: 'catalog'},
    });
    expect(output.sure).toBe(false);
    expect(
      output.not_sure_because.some(reason => /own food replaces/i.test(reason)),
    ).toBe(true);
  });

  it('gives the catalog food back when the own food is deleted', () => {
    const {db, service} = fixture();
    addOwn(db, 'own:replace005', 'Lentil Bowl', 'demo:1');
    expect(
      service.search({query: 'dal', limit: 5}).candidates[0]?.food.food_key,
    ).toBe('own:replace005');
    db.prepare(
      'UPDATE own_foods SET deleted_at = ?, updated_at = ? WHERE id = ?',
    ).run(
      '2026-12-28T10:00:00.000Z',
      '2026-12-28T10:00:00.000Z',
      'own:replace005',
    );
    const output = service.search({query: 'dal', limit: 5});
    expect(output.candidates[0]).toMatchObject({
      match: 'exact',
      food: {food_key: 'demo:1', kind: 'catalog'},
    });
    expect(output.sure).toBe(true);
  });

  it('counts eating history across the own food and all catalog keys', () => {
    const {db, replacements} = fixture(
      undefined,
      new Map([['demo:old', 'demo:1']]),
    );
    addOwn(db, 'own:replace006', 'Lentil Bowl', 'demo:1');
    addLog(
      db,
      'entry:test0001',
      'own:replace006',
      '2026-12-25',
      '2026-12-25T10:00:00+05:30',
    );
    addLog(
      db,
      'entry:test0002',
      'demo:1',
      '2026-12-26',
      '2026-12-26T10:00:00+05:30',
    );
    addLog(
      db,
      'entry:test0003',
      'demo:old',
      '2026-12-27',
      '2026-12-27T10:00:00+05:30',
    );
    const eaten = new SqliteEatenBefore(db);

    expect(replacements.keysOf('own:replace006')).toEqual([
      'own:replace006',
      'demo:1',
      'demo:old',
    ]);
    expect(eaten.get(replacements.keysOf('own:replace006'))).toEqual({
      uses: 3,
      last_eaten_at: '2026-12-27T10:00:00+05:30',
    });
    expect(eaten.get(replacements.keysOf('demo:old'))).toEqual({
      uses: 2,
      last_eaten_at: '2026-12-27T10:00:00+05:30',
    });
  });

  it('passes all keys of the candidate to the eating history', () => {
    const db = memoryMain();
    const catalog = fixtureCatalog(
      [catalogFood('demo:1', 'Dal')],
      new Map([['demo:old', 'demo:1']]),
    );
    const replacements = new SqliteReplacements(db, catalog);
    addOwn(db, 'own:replace007', 'Lentil Bowl', 'demo:1');
    const calls: string[][] = [];
    const catalogProvider = new CatalogProvider(catalog);
    const service = new FoodSearchService({
      replacements,
      providers: [
        new SqliteFoodService(db, new FixedClock(), {
          foods: catalogProvider,
          replacements,
        }),
        catalogProvider,
      ],
      portions: defaultingPortions,
      synonyms,
      learned: new SqliteLearnedNames(db, new FixedClock()),
      eatenBefore: {
        get(keys) {
          calls.push([...keys]);
          return null;
        },
      },
    });

    service.search({query: 'dal', limit: 5});
    expect(calls).toContainEqual(['own:replace007', 'demo:1', 'demo:old']);

    calls.length = 0;
    service.search({query: 'dal', kinds: ['catalog'], limit: 5});
    expect(calls).toContainEqual(['demo:1', 'demo:old']);
  });
});
