import Database from 'better-sqlite3';
import {describe, expect, it} from 'vitest';
import type {FoodItem} from '../../schemas/foods.ts';
import type {CatalogFood, CatalogStore} from '../contracts/catalog.ts';
import {writeCatalog} from '../db/catalog_writer.ts';
import {migrate} from '../db/migrate.ts';
import {normalizeText} from '../text/normalize.ts';
import {similarity} from '../text/match.ts';
import {fixtureCatalog} from '../../../tests/fixtures/catalog.ts';
import {nutrients} from '../../../tests/fixtures/core.ts';
import {CatalogProvider} from './catalog_provider.ts';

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

function search(
  provider: CatalogProvider,
  text: string,
  wordGroups: readonly (readonly string[])[],
  mode: 'words' | 'prefix' | 'typo' = 'words',
  limit = 10,
) {
  return provider.find({text, wordGroups, mode, limit});
}

describe('CatalogProvider', () => {
  it('reads one food with its names, nutrients and weights', () => {
    const provider = new CatalogProvider(fixtureCatalog());
    expect(provider.get('demo:1')).toEqual({
      food_key: 'demo:1',
      kind: 'catalog',
      name: 'Dal',
      aliases: ['Cooked Tur Dal'],
      brand: null,
      basis: 'per_100g',
      serving_grams: null,
      nutrients: {
        kcal: 110,
        protein_g: 6.8,
        carbs_g: 15,
        fat_g: 3,
        fibre_g: null,
        sugar_g: null,
        sodium_mg: null,
        micros: {},
      },
      serving_weights: [
        {unit: 'katori', grams: 150},
        {unit: 'bowl', grams: 250},
      ],
      estimate: false,
      flags: [],
      source_note: null,
    });
    expect(provider.get('usda:105')?.kind).toBe('catalog');
  });

  it('returns a blocked food with the blocked flag, and null for missing handles or keys', () => {
    const provider = new CatalogProvider(fixtureCatalog());
    expect(provider.get('demo:41')?.flags).toContain('blocked');
    expect(provider.get('demo:999')).toBeNull();
    expect(provider.get('own:abc')).toBeNull();

    const missing = new CatalogProvider({
      current: () => null,
      reload: () => {},
      close: () => {},
    });
    expect(missing.get('demo:1')).toBeNull();
    expect(search(missing, 'dal', [['dal']])).toEqual([]);
  });

  it('matches one row per food, with OR inside a group and AND between groups', () => {
    const provider = new CatalogProvider(fixtureCatalog());
    const dahi = search(provider, 'dahi', [['dahi', 'curd', 'yogurt']]);
    expect(dahi[0]?.food_key).toBe('demo:9');
    expect(new Set(dahi.map(food => food.food_key)).size).toBe(dahi.length);

    const dalTadka = search(provider, 'dal tadka', [['dal'], ['tadka']]);
    expect(dalTadka.map(food => food.food_key)).toEqual(['demo:2']);
  });

  it('matches multiword synonyms as phrases and simple plurals with singular', () => {
    const store = fixtureCatalog([
      catalogFood('demo:1', 'Green Gram Salad'),
      catalogFood('demo:2', 'Green Salad Gram'),
      catalogFood('demo:3', 'Moong Dal'),
      catalogFood('demo:4', 'Boiled Egg'),
      catalogFood('demo:5', 'Chickpeas, dry'),
    ]);
    const provider = new CatalogProvider(store);
    const phrases = search(provider, 'moong', [['moong', 'green gram']]);
    expect(phrases.map(food => food.food_key)).toContain('demo:1');
    expect(phrases.map(food => food.food_key)).not.toContain('demo:2');
    expect(
      search(provider, 'green gram', [['green gram']]).map(
        food => food.food_key,
      ),
    ).toEqual(['demo:1']);

    expect(
      search(provider, 'eggs', [['eggs']]).map(food => food.food_key),
    ).toContain('demo:4');
    expect(
      search(provider, 'chickpea', [['chickpea']]).map(food => food.food_key),
    ).toContain('demo:5');
  });

  it('ranks exact, fewer extra words, bm25, then rank as a small help only', () => {
    const store = fixtureCatalog([
      catalogFood('demo:1', 'Alpha Beta', {rank: 1}),
      catalogFood('demo:2', 'Alpha Beta Alpha', {rank: 100}),
      catalogFood('demo:3', 'Alpha Beta Gamma', {rank: 1}),
      catalogFood('demo:4', 'Alpha Beta Delta', {rank: 100}),
      catalogFood('demo:5', 'Alpha', {rank: 9}),
    ]);
    const provider = new CatalogProvider(store);
    const found = search(provider, 'alpha', [['alpha']], 'words', 10);
    expect(found.map(food => food.food_key)).toEqual([
      'demo:5',
      'demo:2',
      'demo:1',
      'demo:3',
      'demo:4',
    ]);
  });

  it('finds a food whose brand is in the brand field, not the name', () => {
    const provider = new CatalogProvider(fixtureCatalog());
    const found = search(provider, 'nibblewell granola', [
      ['nibblewell'],
      ['granola'],
    ]);
    expect(found.map(food => food.food_key)).toEqual(['demo:38']);
  });

  it('finds typos with name_trigrams candidates and ranks by similarity', () => {
    const store = fixtureCatalog([
      catalogFood('demo:1', 'Omelette'),
      catalogFood('demo:2', 'Omlette'),
      catalogFood('demo:3', 'Zzzzz'),
      catalogFood('demo:4', 'Omelette', {blocked: true}),
    ]);
    const provider = new CatalogProvider(store);
    const found = search(provider, 'omlete', [['omlete']], 'typo', 5);
    expect(found[0]?.name).toBe('Omlette');
    expect(found.map(food => food.name)).not.toContain('Zzzzz');
    expect(found.every(food => !food.flags.includes('blocked'))).toBe(true);
    for (const food of found) {
      expect(
        similarity('omlete', normalizeText(food.name)),
      ).toBeGreaterThanOrEqual(0.45);
    }
  });

  it('honours the limit and keeps one row per food', () => {
    const store = fixtureCatalog([
      catalogFood('demo:1', 'Dal'),
      catalogFood('demo:2', 'Dal', {aliases: ['Dal', 'Daal']}),
      catalogFood('demo:3', 'Dal Tadka'),
    ]);
    const found = search(
      new CatalogProvider(store),
      'dal',
      [['dal']],
      'words',
      2,
    );
    expect(found).toHaveLength(2);
    expect(new Set(found.map(food => food.food_key)).size).toBe(2);
  });

  it('never lets hostile text break FTS syntax', () => {
    const provider = new CatalogProvider(fixtureCatalog());
    const hostile = ['"* OR (', '"', 'NEAR(', '🍕', 'a', 'a'.repeat(200), '%'];
    for (const text of hostile) {
      expect(() => search(provider, text, [[text]])).not.toThrow();
      expect(() => search(provider, text, [[text]], 'typo')).not.toThrow();
      expect(() => search(provider, text, [], 'words')).not.toThrow();
    }
    expect(search(provider, '"* OR (', [['"* OR (']])).toEqual([]);
    expect(search(provider, 'a', [['a']])).toEqual([]);
    expect(search(provider, '🍕', [['🍕']])).toEqual([]);
  });

  it('does not keep a prepared statement across a changed handle', () => {
    const first = new Database(':memory:');
    migrate(first, 'catalog');
    writeCatalog(first, [catalogFood('demo:1', 'Alpha')]);
    const second = new Database(':memory:');
    migrate(second, 'catalog');
    writeCatalog(second, [catalogFood('demo:2', 'Beta')]);
    let current: Database.Database | null = first;
    const store: CatalogStore = {
      current: () => current,
      reload: () => {},
      close: () => {},
    };
    const provider = new CatalogProvider(store);
    expect(search(provider, 'alpha', [['alpha']])[0]?.food_key).toBe('demo:1');
    first.close();
    current = second;
    expect(search(provider, 'beta', [['beta']])[0]?.food_key).toBe('demo:2');
    expect(provider.get('demo:1')).toBeNull();
    expect(provider.get('demo:2')?.name).toBe('Beta');
  });

  it('finds the present food through an old key', () => {
    const store = fixtureCatalog(
      [catalogFood('demo:1', 'Dal'), catalogFood('demo:2', 'Rice')],
      new Map([['demo:old', 'demo:1']]),
    );
    const provider = new CatalogProvider(store);

    expect(provider.get('demo:old')).toMatchObject({
      food_key: 'demo:1',
      name: 'Dal',
    });
    expect(provider.get('demo:missing')).toBeNull();
  });

  it('puts an earlier source before a later source for equal matches', () => {
    const store = fixtureCatalog([
      catalogFood('zsa:1', 'Millet', {rank: 100}),
      catalogFood('aaa:1', 'Millet', {rank: 1}),
    ]);
    const provider = new CatalogProvider(store);

    expect(
      search(provider, 'millet', [['millet']]).map(food => food.food_key),
    ).toEqual(['zsa:1', 'aaa:1']);
  });

  it('uses source priority for typo results too', () => {
    const store = fixtureCatalog([
      catalogFood('zsa:1', 'Omelette'),
      catalogFood('aaa:1', 'Omelette'),
    ]);
    const provider = new CatalogProvider(store);
    const found = search(provider, 'omlete', [['omlete']], 'typo', 5);
    expect(found.map(food => food.food_key)).toEqual(['zsa:1', 'aaa:1']);
  });

  it('keeps brand and known kcal before source priority', () => {
    const branded = fixtureCatalog([
      catalogFood('hme:1', 'Millet', {brand: 'Acme', rank: 1}),
      catalogFood('usda:1', 'Millet', {rank: 100}),
    ]);
    expect(
      search(new CatalogProvider(branded), 'millet', [['millet']]).map(
        food => food.food_key,
      ),
    ).toEqual(['usda:1', 'hme:1']);

    const blankKcal = fixtureCatalog([
      catalogFood('hme:1', 'Millet', {nutrients: nutrients({kcal: null})}),
      catalogFood('usda:1', 'Millet', {rank: 100}),
    ]);
    expect(
      search(new CatalogProvider(blankKcal), 'millet', [['millet']]).map(
        food => food.food_key,
      ),
    ).toEqual(['usda:1', 'hme:1']);
  });

  it('compares rank only inside one source', () => {
    const store = fixtureCatalog([
      catalogFood('hme:1', 'Millet', {rank: 50}),
      catalogFood('hme:2', 'Millet', {rank: 1}),
      catalogFood('usda:1', 'Millet', {rank: 1}),
    ]);
    const provider = new CatalogProvider(store);

    expect(
      search(provider, 'millet', [['millet']]).map(food => food.food_key),
    ).toEqual(['hme:2', 'hme:1', 'usda:1']);
  });

  it('puts the food with more names first when exact foods are equal', () => {
    const foods = (rank: number | null): CatalogFood[] => [
      catalogFood('demo:1', 'Amber Drink', {rank}),
      catalogFood('demo:2', 'Usual Amber', {
        aliases: ['Amber Drink', 'Amber Water', 'Amber Juice'],
        rank: 4,
      }),
    ];
    const order = (rank: number | null): string[] =>
      search(new CatalogProvider(fixtureCatalog(foods(rank))), 'amber drink', [
        ['amber'],
        ['drink'],
      ]).map(food => food.food_key);

    expect(order(4)).toEqual(['demo:2', 'demo:1']);
    expect(order(1)).toEqual(['demo:1', 'demo:2']);
  });

  it('answers over 20,000 generated foods in under 100 ms', () => {
    const db = new Database(':memory:');
    migrate(db, 'catalog');
    const foods: CatalogFood[] = [];
    for (let index = 0; index < 20_000; index++) {
      foods.push(
        catalogFood(`demo:${index + 1}`, `Generated Food ${index + 1}`, {
          aliases: [`Maker ${index % 100} Item ${index + 1}`],
          rank: index % 50,
          nutrients: nutrients({kcal: 100 + (index % 300)}),
        }),
      );
    }
    writeCatalog(db, foods);
    const provider = new CatalogProvider({
      current: () => db,
      reload: () => {},
      close: () => {},
    });
    const exactQuery = {
      text: 'generated food 12345',
      wordGroups: [['generated'], ['food'], ['12345']],
      mode: 'words' as const,
      limit: 5,
    };
    const broadQuery = {
      text: 'generated',
      wordGroups: [['generated']],
      mode: 'words' as const,
      limit: 5,
    };
    provider.find(exactQuery);
    provider.find(broadQuery);
    // CPU milliseconds of this thread, the least of three tries, so that
    // other work on the machine does not count.
    const timed = (search: () => FoodItem[]) => {
      let found: FoodItem[] = [];
      const times = [1, 2, 3].map(() => {
        const started = process.threadCpuUsage();
        found = search();
        const used = process.threadCpuUsage(started);
        return (used.user + used.system) / 1000;
      });
      expect(Math.min(...times)).toBeLessThan(100);
      return found;
    };
    const exact = timed(() => provider.find(exactQuery));
    const broad = timed(() => provider.find(broadQuery));
    expect(exact[0]?.name).toBe('Generated Food 12345');
    expect(broad).toHaveLength(5);
  }, 20_000);
});

describe('CatalogProvider word counts and spelling repair', () => {
  it('counts words and repairs rare words one by one', () => {
    const provider = new CatalogProvider(
      fixtureCatalog([
        catalogFood('demo:1', 'Frobnicator'),
        catalogFood('demo:2', 'Frobnicator Deluxe'),
        catalogFood('demo:3', 'Mushroom Frobnicator Stuffed Capsicum'),
      ]),
    );
    expect(provider.wordCount('frobnicator')).toBe(3);
    expect(provider.wordCount('frobnicater')).toBe(0);
    expect(provider.isRareWord('frobnicator')).toBe(false);
    expect(provider.repairQuery('frobnicater')).toBe('frobnicator');
    expect(provider.repairQuery('frobnicater deluxe')).toBe(
      'frobnicator deluxe',
    );
  });

  it('keeps a short prefix and repairs a longer misspelling', () => {
    const provider = new CatalogProvider(
      fixtureCatalog([
        catalogFood('demo:1', 'Glimmerberry'),
        catalogFood('demo:2', 'Glimmerberry Tart'),
      ]),
    );
    expect(provider.repairQuery('glim')).toBeNull();
    expect(provider.repairQuery('glimmerbery')).toBe('glimmerberry');
  });

  it('does not repair a word that is common in the catalog', () => {
    const foods = [1, 2, 3, 4].map(index =>
      catalogFood(
        `demo:${index}`,
        index === 1 ? 'Frobnicator' : `Frobnicator ${index}`,
      ),
    );
    const provider = new CatalogProvider(fixtureCatalog(foods));
    expect(provider.isRareWord('frobnicator')).toBe(false);
    expect(provider.repairQuery('frobnicator')).toBeNull();
  });

  it('counts many words in one call and keeps one cache', () => {
    const provider = new CatalogProvider(
      fixtureCatalog([
        catalogFood('demo:1', 'Frobnicator'),
        catalogFood('demo:2', 'Frobnicator Deluxe'),
        catalogFood('demo:3', 'Quuxberry Pie'),
      ]),
    );
    expect(
      provider.wordCounts(['frobnicator', 'quuxberry', 'missing']),
    ).toEqual([2, 1, 0]);
    expect(provider.wordCount('frobnicator')).toBe(2);
  });
});

describe('CatalogProvider prefix search', () => {
  it('finds the start of the last word and puts a plain short food first', () => {
    const store = fixtureCatalog([
      catalogFood('demo:1', 'Glimmerberry Deluxe', {rank: 2}),
      catalogFood('demo:2', 'Glimmerberry', {rank: 3}),
      catalogFood('demo:3', 'Glimmerberry', {rank: 1, brand: 'Fizzco'}),
      catalogFood('demo:4', 'Other Food', {rank: 1}),
    ]);
    const provider = new CatalogProvider(store);
    const found = search(provider, 'glimmer', [['glimmer']], 'prefix', 10);
    expect(found[0]).toMatchObject({
      food_key: 'demo:2',
      name: 'Glimmerberry',
      brand: null,
    });
    expect(found.map(food => food.food_key)).not.toContain('demo:4');
  });

  it('matches a phrase before the last word and starts the last word', () => {
    const store = fixtureCatalog([
      catalogFood('demo:1', 'Quuxberry Glimmerberry'),
      catalogFood('demo:2', 'Quuxberry Tart'),
      catalogFood('demo:3', 'Other Quuxberry Glim'),
    ]);
    const provider = new CatalogProvider(store);
    const found = search(
      provider,
      'quuxberry glim',
      [['quuxberry'], ['glim']],
      'prefix',
      10,
    );
    expect(found.map(food => food.food_key)).toEqual(['demo:1', 'demo:3']);
  });
});
