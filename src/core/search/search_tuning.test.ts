import {describe, expect, it} from 'vitest';
import type {CatalogFood} from '../contracts/catalog.ts';
import type {FoodProvider, Synonyms} from '../contracts/food_lookup.ts';
import type {FoodItem} from '../../schemas/foods.ts';
import {fixtureCatalog} from '../../../tests/fixtures/catalog.ts';
import {
  FixedClock,
  fakePortions,
  foodItem,
  memoryMain,
  nutrients,
  noReplacements,
} from '../../../tests/fixtures/core.ts';
import type {EatenBefore} from './eaten_before.ts';
import {CatalogProvider} from './catalog_provider.ts';
import {SqliteLearnedNames} from './learned_names.ts';
import {FoodSearchService} from './search_service.ts';
import {
  brandMentionedInText,
  brandsMatch,
  brandWordForms,
  brandWordsOf,
  nameHasBrand,
} from './word_match.ts';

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

function provider(foods: readonly CatalogFood[]): CatalogProvider {
  return new CatalogProvider(fixtureCatalog(foods));
}

function search(
  catalog: CatalogProvider,
  text: string,
  wordGroups: readonly (readonly string[])[],
  mode: 'words' | 'typo' = 'words',
  limit = 10,
): FoodItem[] {
  return catalog.find({text, wordGroups, mode, limit});
}

function keys(items: readonly FoodItem[]): string[] {
  return items.map(item => item.food_key);
}

function fakeSynonyms(brands: readonly string[] = []): Synonyms {
  return {
    groups(text) {
      return text
        .split(' ')
        .filter(word => word !== '')
        .map(word => [word]);
    },
    brand(text) {
      const padded = ` ${text} `;
      return brands.find(brand => padded.includes(` ${brand} `)) ?? null;
    },
  };
}

function serviceOver(
  foods: readonly CatalogFood[],
  brands: readonly string[] = [],
): FoodSearchService {
  const db = memoryMain();
  const eatenBefore: EatenBefore = {get: () => null};
  return new FoodSearchService({
    replacements: noReplacements,
    providers: [new CatalogProvider(fixtureCatalog(foods))],
    portions: fakePortions,
    synonyms: fakeSynonyms(brands),
    learned: new SqliteLearnedNames(db, new FixedClock()),
    eatenBefore,
  });
}

function fixedService(items: readonly FoodItem[]): FoodSearchService {
  const catalog: FoodProvider = {
    kinds: ['catalog'],
    get(foodKey) {
      return items.find(item => item.food_key === foodKey) ?? null;
    },
    find(query) {
      return query.mode === 'words' ? [...items] : [];
    },
  };
  return new FoodSearchService({
    replacements: noReplacements,
    providers: [catalog],
    portions: fakePortions,
    synonyms: fakeSynonyms(),
    learned: new SqliteLearnedNames(memoryMain(), new FixedClock()),
    eatenBefore: {get: () => null},
  });
}

describe('catalog ranking rules', () => {
  it('puts an unbranded food before a branded exact food when no brand is named', () => {
    const catalog = provider([
      catalogFood('demo:1', 'Millet', {brand: 'Acme', rank: 1}),
      catalogFood('demo:2', 'Millet', {rank: 4}),
    ]);
    expect(keys(search(catalog, 'millet', [['millet']]))).toEqual([
      'demo:2',
      'demo:1',
    ]);
  });

  it('puts a food with known kcal before one with unknown kcal', () => {
    const catalog = provider([
      catalogFood('demo:1', 'Millet', {
        rank: null,
        nutrients: nutrients({kcal: null}),
      }),
      catalogFood('demo:2', 'Millet', {rank: null}),
    ]);
    expect(keys(search(catalog, 'millet', [['millet']]))).toEqual([
      'demo:2',
      'demo:1',
    ]);
  });

  it('puts the most common of equal exact names first', () => {
    const catalog = provider([
      catalogFood('demo:1', 'Millet', {rank: 50}),
      catalogFood('demo:2', 'Millet', {rank: 1}),
    ]);
    expect(keys(search(catalog, 'millet', [['millet']]))).toEqual([
      'demo:2',
      'demo:1',
    ]);
  });

  it('keeps an exact name with blank kcal before a longer known-kcal name', () => {
    const catalog = provider([
      catalogFood('demo:1', 'Millet', {
        rank: 1,
        nutrients: nutrients({kcal: null}),
      }),
      catalogFood('demo:2', 'Millet Flour', {rank: 4}),
    ]);
    expect(keys(search(catalog, 'millet', [['millet']]))).toEqual([
      'demo:1',
      'demo:2',
    ]);
  });

  it('puts a matching branded row before unbranded rows when the brand is named', () => {
    const catalog = provider([
      catalogFood('demo:1', 'Millet', {brand: 'Acme', rank: 4}),
      catalogFood('demo:2', 'Acme Millet Flour', {rank: 1}),
    ]);
    const found = search(catalog, 'acme millet', [['acme'], ['millet']]);
    expect(found[0]?.food_key).toBe('demo:1');
  });

  it('handles null brand, rank and kcal without throwing', () => {
    const catalog = provider([
      catalogFood('demo:9', 'Unknown', {
        brand: null,
        rank: null,
        nutrients: nutrients({kcal: null}),
      }),
    ]);
    const found = search(catalog, 'unknown', [['unknown']]);
    expect(found).toHaveLength(1);
    expect(found[0]?.brand).toBeNull();
    expect(found[0]?.nutrients.kcal).toBeNull();
    expect(search(catalog, '', [])).toEqual([]);
    expect(search(catalog, '...', [['...']])).toEqual([]);
  });
});

describe('brand matching rules', () => {
  it('drops market tags and accepts a longer brand name', () => {
    expect(brandWordsOf('KFC [IND]')).toEqual(['kfc']);
    expect(brandWordsOf('KFC India')).toEqual(['kfc']);
    expect(brandMentionedInText('KFC India', 'kfc zinger')).toBe(true);
    expect(brandMentionedInText('Pizza Hut', 'paneer pizza')).toBe(false);
    expect(brandWordForms('Pizza Hut')).toContain('pizzahut');
  });

  it('matches alternate spellings of a brand', () => {
    expect(brandsMatch('mcdonalds', "McDonald's")).toBe(true);
    expect(brandsMatch('pizzahut', 'Pizza Hut')).toBe(true);
    expect(brandsMatch('kfc', 'KFC [IND]')).toBe(true);
    expect(brandsMatch('kfc', 'KFC India')).toBe(true);
  });

  it('handles missing brands safely', () => {
    expect(brandWordsOf('')).toEqual([]);
    expect(brandsMatch('kfc', null)).toBe(false);
    expect(brandMentionedInText('', 'kfc')).toBe(false);
    expect(nameHasBrand(foodItem({brand: 'Acme'}), '')).toBe(false);
  });

  it('finds foods by a longer or differently spelled brand field', () => {
    const catalog = provider([
      catalogFood('demo:1', 'Zinger', {brand: 'KFC India'}),
      catalogFood('demo:2', 'Fries', {brand: "McDonald's"}),
      catalogFood('demo:3', 'Fries', {brand: 'Pizza Hut'}),
    ]);
    expect(keys(search(catalog, 'kfc zinger', [['kfc'], ['zinger']]))).toEqual([
      'demo:1',
    ]);
    expect(
      keys(search(catalog, 'mcdonalds fries', [['mcdonalds'], ['fries']])),
    ).toEqual(['demo:2']);
    expect(
      keys(search(catalog, 'pizzahut fries', [['pizzahut'], ['fries']])),
    ).toEqual(['demo:3']);
  });

  it('accepts a longer or alternate brand name in a sure match', () => {
    const brands = ['kfc', 'mcdonalds', 'pizzahut'];
    const service = serviceOver(
      [
        catalogFood('demo:1', 'Zinger', {brand: 'KFC India'}),
        catalogFood('demo:2', 'Fries', {brand: "McDonald's"}),
        catalogFood('demo:3', 'Pizza', {brand: 'Pizza Hut'}),
      ],
      brands,
    );
    expect(service.search({query: 'kfc zinger', limit: 5}).sure).toBe(true);
    expect(service.search({query: 'mcdonalds fries', limit: 5}).sure).toBe(
      true,
    );
    expect(service.search({query: 'pizzahut pizza', limit: 5}).sure).toBe(true);
  });
});

describe('sure rival rules', () => {
  it('is sure when branded and unranked rows are the only rivals', () => {
    const service = serviceOver([
      catalogFood('demo:1', 'Millet', {rank: 4}),
      catalogFood('demo:2', 'Millet', {
        brand: 'Acme',
        rank: 1,
        nutrients: nutrients({kcal: 400}),
      }),
      catalogFood('demo:3', 'Millet', {
        rank: null,
        nutrients: nutrients({kcal: 400}),
      }),
    ]);
    const output = service.search({query: 'millet', limit: 5});
    expect(output.candidates[0]?.food.food_key).toBe('demo:1');
    expect(output.sure).toBe(true);
  });

  it('is not sure when an equal-ranked unbranded row has different kcal', () => {
    const service = serviceOver([
      catalogFood('demo:1', 'Millet', {rank: 4}),
      catalogFood('demo:2', 'Millet', {
        rank: 4,
        nutrients: nutrients({kcal: 400}),
      }),
    ]);
    const output = service.search({query: 'millet', limit: 5});
    expect(output.sure).toBe(false);
    expect(
      output.not_sure_because.some(reason => /clear winner/i.test(reason)),
    ).toBe(true);
  });

  it('never makes a dry_values food sure, but lets the cooked food win', () => {
    const dryOnly = serviceOver([
      catalogFood('demo:1', 'Dal', {
        rank: 4,
        nutrients: nutrients({kcal: 343}),
        flags: ['dry_values'],
      }),
    ]);
    const dry = dryOnly.search({query: 'dal', limit: 5});
    expect(dry.sure).toBe(false);
    expect(
      dry.not_sure_because.some(reason => reason.includes('dry_values')),
    ).toBe(true);

    const both = serviceOver([
      catalogFood('demo:1', 'Dal', {
        rank: 4,
        nutrients: nutrients({kcal: 343}),
        flags: ['dry_values'],
      }),
      catalogFood('demo:2', 'Plain Dal', {
        rank: 4,
        nutrients: nutrients({kcal: 86}),
      }),
    ]);
    const output = both.search({query: 'dal', limit: 5});
    expect(output.candidates[0]?.food.food_key).toBe('demo:2');
    expect(output.sure).toBe(true);
  });

  it('stays careful when rank metadata is absent', () => {
    const first = foodItem({
      food_key: 'demo:1',
      kind: 'catalog',
      name: 'Millet',
      serving_weights: [{unit: 'serving', grams: 100}],
      nutrients: nutrients({kcal: 100}),
    });
    const second = foodItem({
      food_key: 'demo:2',
      kind: 'catalog',
      name: 'Millet',
      serving_weights: [{unit: 'serving', grams: 100}],
      nutrients: nutrients({kcal: 400}),
    });
    const output = fixedService([first, second]).search({
      query: 'millet',
      limit: 5,
    });
    expect(output.sure).toBe(false);
    expect(
      output.not_sure_because.some(reason => /clear winner/i.test(reason)),
    ).toBe(true);
  });

  it('keeps an unrequested brand out of a sure match', () => {
    const output = serviceOver([
      catalogFood('demo:1', 'Millet', {brand: 'Acme', rank: 4}),
    ]).search({query: 'millet', limit: 5});
    expect(output.sure).toBe(false);
    expect(
      output.not_sure_because.some(reason => /brand.*Acme/i.test(reason)),
    ).toBe(true);
  });

  it('ignores deleted and blocked foods from a provider', () => {
    const active = foodItem({
      food_key: 'own:active0001',
      kind: 'own',
      name: 'Millet',
      serving_weights: [{unit: 'serving', grams: 100}],
    });
    const deleted = foodItem({
      food_key: 'own:deleted001',
      kind: 'own',
      name: 'Millet',
      flags: ['deleted'],
      serving_weights: [{unit: 'serving', grams: 100}],
    });
    const blocked = foodItem({
      food_key: 'own:blocked001',
      kind: 'own',
      name: 'Millet',
      flags: ['blocked'],
      serving_weights: [{unit: 'serving', grams: 100}],
    });
    const catalog: FoodProvider = {
      kinds: ['own'],
      get(foodKey) {
        return (
          [active, deleted, blocked].find(item => item.food_key === foodKey) ??
          null
        );
      },
      find(query) {
        return query.mode === 'words' ? [deleted, blocked, active] : [];
      },
    };
    const service = new FoodSearchService({
      replacements: noReplacements,
      providers: [catalog],
      portions: fakePortions,
      synonyms: fakeSynonyms(),
      learned: new SqliteLearnedNames(memoryMain(), new FixedClock()),
      eatenBefore: {get: () => null},
    });
    const output = service.search({query: 'millet', limit: 5});
    expect(keys(output.candidates.map(candidate => candidate.food))).toEqual([
      'own:active0001',
    ]);
  });
});

describe('typo search rules', () => {
  it('keeps the right food when one word is misspelled', () => {
    const catalog = provider([
      catalogFood('demo:1', 'Paneer Butter Masala', {rank: 4}),
      catalogFood('demo:2', 'Butter Chicken', {rank: 4}),
      catalogFood('demo:3', 'Paneer Tikka', {rank: 4}),
    ]);
    const found = search(
      catalog,
      'panner butter masala',
      [['panner'], ['butter'], ['masala']],
      'typo',
      5,
    );
    expect(keys(found)).toContain('demo:1');
  });

  it('keeps the right food when an extra size word is not in the name', () => {
    const catalog = provider([
      catalogFood('demo:1', 'Tandoori Paneer Pizza', {rank: 4}),
      catalogFood('demo:2', 'Paneer Tikka', {rank: 4}),
      catalogFood('demo:3', 'Tandoori Chicken', {rank: 4}),
    ]);
    const found = search(
      catalog,
      'tandoori paneer medium pizza',
      [['tandoori'], ['paneer'], ['medium'], ['pizza']],
      'typo',
      5,
    );
    expect(keys(found)).toContain('demo:1');
  });

  it('finds a typo over 20,000 foods under 100 ms and keeps the right food', () => {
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
    const catalog = provider(foods);
    const query = {
      text: 'generated foood 12345',
      wordGroups: [['generated'], ['foood'], ['12345']],
      mode: 'typo' as const,
      limit: 5,
    };
    catalog.find(query);
    const timed = (): FoodItem[] => {
      let found: FoodItem[] = [];
      const times = [1, 2, 3].map(() => {
        const started = process.threadCpuUsage();
        found = catalog.find(query);
        const used = process.threadCpuUsage(started);
        return (used.user + used.system) / 1000;
      });
      expect(Math.min(...times)).toBeLessThan(100);
      return found;
    };
    const found = timed();
    expect(found.map(food => food.name)).toContain('Generated Food 12345');
  }, 20_000);
});
