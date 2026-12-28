import type Database from 'better-sqlite3';
import {describe, expect, it} from 'vitest';
import type {FoodKind} from '../../schemas/common.ts';
import type {FoodItem} from '../../schemas/foods.ts';
import type {
  FoodProvider,
  PortionService,
  Replacements,
  Synonyms,
} from '../contracts/food_lookup.ts';
import type {CatalogFood} from '../contracts/catalog.ts';
import {
  FIXTURE_FOODS,
  fixtureCatalog,
} from '../../../tests/fixtures/catalog.ts';
import {
  FixedClock,
  fakePortions,
  foodItem,
  memoryMain,
  nutrients,
  noReplacements,
} from '../../../tests/fixtures/core.ts';
import {
  loadPortionRules,
  RulePortionService,
} from '../portions/portion_service.ts';
import {CatalogProvider} from './catalog_provider.ts';
import type {EatenBefore, EatenHistory} from './eaten_before.ts';
import {SqliteEatenBefore} from './eaten_before.ts';
import {SqliteLearnedNames} from './learned_names.ts';
import {FoodSearchService} from './search_service.ts';

const WORD_SYNONYMS: Record<string, string[]> = {
  dahi: ['curd', 'yogurt'],
  curd: ['dahi', 'yogurt'],
  chapati: ['roti', 'phulka'],
  roti: ['chapati', 'phulka'],
  dal: ['daal', 'dhal', 'lentil'],
  chickpeas: ['chickpea', 'chana', 'chole'],
  banana: ['bananas'],
  bananas: ['banana'],
};
const KNOWN_BRANDS = ['nibblewell', 'morningly', 'fizzco', 'cluckers'];

const synonyms: Synonyms = {
  groups(text) {
    return text
      .split(' ')
      .filter(word => word !== '')
      .map(word => [word, ...(WORD_SYNONYMS[word] ?? [])]);
  },
  brand(text) {
    const padded = ` ${text} `;
    return KNOWN_BRANDS.find(brand => padded.includes(` ${brand} `)) ?? null;
  },
};

// The real PortionService chooses a default weight. This fake does that only
// when the request has no unit, and otherwise uses the shared test fake.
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

function fixedProvider(
  kinds: readonly FoodKind[],
  items: readonly FoodItem[],
  lookup: readonly FoodItem[] = items,
): FoodProvider {
  return {
    kinds,
    get(foodKey) {
      return lookup.find(food => food.food_key === foodKey) ?? null;
    },
    find(query) {
      return query.mode === 'words' ? [...items] : [];
    },
  };
}

function testFood(
  foodKey: string,
  name: string,
  kind: FoodKind,
  changes: Partial<FoodItem> = {},
): FoodItem {
  return foodItem({
    food_key: foodKey,
    kind,
    name,
    serving_weights: [{unit: 'serving', grams: 100}],
    ...changes,
  });
}

function eatenFrom(values: Record<string, EatenHistory>): EatenBefore {
  return {
    get(foodKeys) {
      return values[foodKeys[0] ?? ''] ?? null;
    },
  };
}

function fixtureService(
  options: {
    db?: Database.Database;
    portions?: PortionService;
    eatenBefore?: EatenBefore;
  } = {},
): {
  db: Database.Database;
  learned: SqliteLearnedNames;
  eatenBefore: EatenBefore;
  service: FoodSearchService;
} {
  const db = options.db ?? memoryMain();
  const learned = new SqliteLearnedNames(db, new FixedClock());
  const eatenBefore =
    options.eatenBefore ??
    (options.db === undefined ? eatenFrom({}) : new SqliteEatenBefore(db));
  const service = new FoodSearchService({
    replacements: noReplacements,
    providers: [new CatalogProvider(fixtureCatalog())],
    portions: options.portions ?? defaultingPortions,
    synonyms,
    learned,
    eatenBefore,
  });
  return {db, learned, eatenBefore, service};
}

function serviceWithCatalog(foods: readonly CatalogFood[]): FoodSearchService {
  return new FoodSearchService({
    replacements: noReplacements,
    providers: [new CatalogProvider(fixtureCatalog(foods))],
    portions: defaultingPortions,
    synonyms,
    learned: new SqliteLearnedNames(memoryMain(), new FixedClock()),
    eatenBefore: eatenFrom({}),
  });
}

function catalogFoodForTest(
  key: string,
  name: string,
  changes: Partial<CatalogFood> = {},
): CatalogFood {
  return {
    food_key: key,
    name,
    aliases: [],
    brand: null,
    rank: 1,
    nutrients: nutrients({kcal: 100}),
    serving_weights: [{unit: 'serving', grams: 100}],
    flags: [],
    blocked: false,
    ...changes,
  };
}

function namesOf(output: ReturnType<FoodSearchService['search']>): string[] {
  return output.candidates.map(candidate => candidate.food.name);
}

function keysOf(output: ReturnType<FoodSearchService['search']>): string[] {
  return output.candidates.map(candidate => candidate.food.food_key);
}

describe('FoodSearchService with the fixture catalog', () => {
  it('marks the plan sure examples as sure', () => {
    const {service} = fixtureService();

    const dal = service.search({query: 'dal', limit: 5});
    expect(dal.sure).toBe(true);
    expect(dal.candidates[0]).toMatchObject({
      match: 'exact',
      food: {food_key: 'demo:1', name: 'Dal'},
      portion: {known: true, grams: 150},
      nutrients: {kcal: 165},
    });

    const dalTadka = service.search({query: 'dal tadka', limit: 5});
    expect(dalTadka.sure).toBe(true);
    expect(
      dalTadka.candidates.map(candidate => candidate.food.food_key),
    ).toEqual(['demo:2']);

    const dahi = service.search({
      query: 'dahi',
      amount: 1,
      unit: 'katori',
      limit: 5,
    });
    expect(dahi.sure).toBe(true);
    expect(dahi.candidates[0]?.food.food_key).toBe('demo:9');
    expect(dahi.candidates[0]?.nutrients.kcal).toBe(93);

    const chapati = service.search({
      query: 'chapati',
      amount: 2,
      unit: 'piece',
      limit: 5,
    });
    expect(chapati.sure).toBe(true);
    expect(chapati.candidates[0]).toMatchObject({
      food: {food_key: 'demo:5'},
      portion: {known: true, grams: 70},
      nutrients: {kcal: 203},
    });

    const banana = service.search({query: 'banana', limit: 5});
    expect(banana.sure).toBe(true);
    expect(banana.candidates[0]).toMatchObject({
      food: {food_key: 'demo:16'},
      portion: {known: true, grams: 118},
    });
  });

  it('keeps the exact blank-kcal Diet Cola first, with warnings', () => {
    const {service} = fixtureService();
    const output = service.search({query: 'diet cola', limit: 5});
    expect(output.sure).toBe(false);
    expect(namesOf(output)).toEqual(['Diet Cola', 'Rum with Diet Cola']);
    expect(output.candidates[0]).toMatchObject({
      match: 'exact',
      food: {food_key: 'demo:25', name: 'Diet Cola'},
      nutrients: {kcal: null},
    });
    expect(output.candidates[0]?.warnings).toContain('kcal is not known');
    expect(output.not_sure_because.some(reason => /kcal/i.test(reason))).toBe(
      true,
    );
    expect(output.not_sure_because.some(reason => /brand/i.test(reason))).toBe(
      true,
    );
  });

  it('does not make Rum with Diet Cola sure for diet cola', () => {
    const onlyRum = FIXTURE_FOODS.filter(food => food.food_key === 'demo:26');
    const db = memoryMain();
    const service = new FoodSearchService({
      replacements: noReplacements,
      providers: [new CatalogProvider(fixtureCatalog(onlyRum))],
      portions: defaultingPortions,
      synonyms,
      learned: new SqliteLearnedNames(db, new FixedClock()),
      eatenBefore: eatenFrom({}),
    });
    const output = service.search({query: 'diet cola', limit: 5});
    expect(output.sure).toBe(false);
    expect(output.candidates[0]?.food.food_key).toBe('demo:26');
    expect(
      output.not_sure_because.some(reason => /extra words/i.test(reason)),
    ).toBe(true);
  });

  it('marks the plan ambiguous examples as not sure', () => {
    const {service} = fixtureService();

    const cluckers = service.search({query: 'cluckers zapper', limit: 5});
    expect(cluckers.sure).toBe(false);
    expect(cluckers.candidates.length).toBeGreaterThan(1);
    expect(
      cluckers.not_sure_because.some(reason => /extra words/i.test(reason)),
    ).toBe(true);

    const granola = service.search({query: 'granola', limit: 5});
    expect(granola.sure).toBe(false);
    expect(namesOf(granola)).toEqual(['Granola', 'Granola']);
    expect(
      granola.not_sure_because.some(reason => /clear winner/i.test(reason)),
    ).toBe(true);
    expect(granola.not_sure_because.some(reason => /brand/i.test(reason))).toBe(
      true,
    );

    const mystery = service.search({query: 'mystery laddu', limit: 5});
    expect(mystery.sure).toBe(false);
    expect(mystery.candidates[0]?.food.food_key).toBe('demo:40');
    expect(
      mystery.not_sure_because.some(reason =>
        reason.includes('kcal_macros_disagree'),
      ),
    ).toBe(true);

    const chickpeas = service.search({query: 'chickpeas', limit: 5});
    expect(chickpeas.sure).toBe(false);
    expect(keysOf(chickpeas)).toEqual(['usda:103', 'usda:104']);
    expect(
      chickpeas.not_sure_because.some(reason => /extra words/i.test(reason)),
    ).toBe(true);
  });

  it('marks a typo fallback as not sure', () => {
    const {service} = fixtureService();
    const output = service.search({query: 'bananna', limit: 5});
    expect(output.sure).toBe(false);
    expect(output.candidates[0]?.match).toBe('typo');
    expect(output.candidates[0]?.food.name).toBe('Banana');
    expect(output.not_sure_because.some(reason => /typo/i.test(reason))).toBe(
      true,
    );
  });

  it('uses a named brand to find and accept its food', () => {
    const {service} = fixtureService();
    const output = service.search({query: 'nibblewell granola', limit: 5});
    expect(keysOf(output)).toEqual(['demo:38']);
    expect(output.candidates[0]?.match).toBe('words');
    expect(output.sure).toBe(true);
  });

  it('keeps a brand the request did not name out of sure matches', () => {
    const provider = fixedProvider(
      ['catalog'],
      [
        testFood('demo:99', 'Granola', 'catalog', {
          brand: 'Acme',
          serving_weights: [{unit: 'serving', grams: 100}],
        }),
      ],
    );
    const db = memoryMain();
    const service = new FoodSearchService({
      replacements: noReplacements,
      providers: [provider],
      portions: defaultingPortions,
      synonyms,
      learned: new SqliteLearnedNames(db, new FixedClock()),
      eatenBefore: eatenFrom({}),
    });
    const output = service.search({query: 'granola', limit: 5});
    expect(output.sure).toBe(false);
    expect(
      output.not_sure_because.some(reason => /brand.+Acme/i.test(reason)),
    ).toBe(true);
  });

  it('exempts own foods, recipes and meals from an unrequested brand', () => {
    for (const kind of ['own', 'recipe', 'meal'] as const) {
      const foodKey =
        kind === 'own'
          ? 'own:aaaaaaaaaa'
          : kind === 'recipe'
            ? 'recipe:bbbbbbbbbb'
            : 'meal:cccccccccc';
      const provider = fixedProvider(
        [kind],
        [testFood(foodKey, 'Granola', kind, {brand: 'Homemade'})],
      );
      const db = memoryMain();
      const service = new FoodSearchService({
        replacements: noReplacements,
        providers: [provider],
        portions: defaultingPortions,
        synonyms,
        learned: new SqliteLearnedNames(db, new FixedClock()),
        eatenBefore: eatenFrom({}),
      });
      expect(service.search({query: 'granola', limit: 5}).sure).toBe(true);
    }
  });

  it('returns an unknown portion as not sure', () => {
    const {service} = fixtureService({portions: fakePortions});
    const output = service.search({query: 'banana', limit: 5});
    expect(output.sure).toBe(false);
    expect(output.candidates[0]?.portion.known).toBe(false);
    expect(
      output.not_sure_because.some(reason => /portion/i.test(reason)),
    ).toBe(true);
  });

  it('filters by kind and keeps the original query text', () => {
    const {service} = fixtureService();
    const catalog = service.search({
      query: 'Chickpeas',
      kinds: ['catalog'],
      limit: 5,
    });
    expect(catalog.query).toBe('Chickpeas');
    expect(
      catalog.candidates.every(candidate => candidate.food.kind === 'catalog'),
    ).toBe(true);
    const none = service.search({
      query: 'banana',
      kinds: ['own'],
      limit: 5,
    });
    expect(none.candidates).toEqual([]);
    expect(none.sure).toBe(false);
  });

  it('handles hostile input without throwing', () => {
    const {service} = fixtureService();
    for (const query of ['"* OR (', '🍕', 'a', 'x'.repeat(200), '...', '%']) {
      const output = service.search({query, limit: 5});
      expect(output.sure).toBe(false);
      expect(Array.isArray(output.candidates)).toBe(true);
      expect(output.not_sure_because.length).toBeGreaterThan(0);
    }
  });
});

describe('FoodSearchService ordering and providers', () => {
  it('uses provider order for equal non-exact matches', () => {
    const providers = [
      fixedProvider(['own'], [testFood('own:aaaaaaaaaa', 'Dal Own', 'own')]),
      fixedProvider(
        ['recipe'],
        [testFood('recipe:bbbbbbbbbb', 'Dal Recipe', 'recipe')],
      ),
      fixedProvider(
        ['meal'],
        [testFood('meal:cccccccccc', 'Dal Meal', 'meal')],
      ),
      fixedProvider(
        ['menu'],
        [testFood('menu:cafe/dal/small', 'Dal Menu', 'menu')],
      ),
      fixedProvider(
        ['catalog'],
        [testFood('demo:100', 'Dal Catalog', 'catalog')],
      ),
    ];
    const db = memoryMain();
    const service = new FoodSearchService({
      replacements: noReplacements,
      providers,
      portions: defaultingPortions,
      synonyms,
      learned: new SqliteLearnedNames(db, new FixedClock()),
      eatenBefore: eatenFrom({}),
    });
    expect(keysOf(service.search({query: 'dal', limit: 5}))).toEqual([
      'own:aaaaaaaaaa',
      'recipe:bbbbbbbbbb',
      'meal:cccccccccc',
      'menu:cafe/dal/small',
      'demo:100',
    ]);
  });

  it('puts an exact catalog name before a poor match from an earlier source', () => {
    const providers = [
      fixedProvider(['own'], [testFood('own:aaaaaaaaaa', 'Dal Tadka', 'own')]),
      fixedProvider(['catalog'], [testFood('demo:100', 'Dal', 'catalog')]),
    ];
    const db = memoryMain();
    const service = new FoodSearchService({
      replacements: noReplacements,
      providers,
      portions: defaultingPortions,
      synonyms,
      learned: new SqliteLearnedNames(db, new FixedClock()),
      eatenBefore: eatenFrom({}),
    });
    const output = service.search({query: 'dal', limit: 5});
    expect(output.candidates[0]).toMatchObject({
      match: 'exact',
      food: {food_key: 'demo:100'},
    });
    expect(output.candidates[1]?.food.food_key).toBe('own:aaaaaaaaaa');
    expect(output.sure).toBe(true);
  });

  it('keeps a clearly more common alias first and does not make it sure', () => {
    const output = serviceWithCatalog([
      catalogFoodForTest('aaa:1', 'Plant Fry', {
        aliases: ['Amber Grain'],
        rank: 4,
        nutrients: nutrients({kcal: 100}),
      }),
      catalogFoodForTest('zzz:1', 'Amber Grain', {
        rank: null,
        nutrients: nutrients({kcal: 200}),
      }),
    ]).search({query: 'amber grain', limit: 5});

    expect(keysOf(output).slice(0, 2)).toEqual(['aaa:1', 'zzz:1']);
    expect(output.sure).toBe(false);
  });

  it('keeps an exact own food before an exact catalog food', () => {
    const providers = [
      fixedProvider(['own'], [testFood('own:aaaaaaaaaa', 'Dal', 'own')]),
      fixedProvider(['catalog'], [testFood('demo:100', 'Dal', 'catalog')]),
    ];
    const db = memoryMain();
    const service = new FoodSearchService({
      replacements: noReplacements,
      providers,
      portions: defaultingPortions,
      synonyms,
      learned: new SqliteLearnedNames(db, new FixedClock()),
      eatenBefore: eatenFrom({}),
    });
    expect(keysOf(service.search({query: 'dal', limit: 5}))).toEqual([
      'own:aaaaaaaaaa',
      'demo:100',
    ]);
  });

  it('puts a learned name first, but an uncorrected one has to pass the checks', () => {
    const db = memoryMain();
    const learned = new SqliteLearnedNames(db, new FixedClock());
    learned.learn({
      words: 'dal',
      food_key: 'own:aaaaaaaaaa',
      amount: null,
      unit: null,
      corrected: false,
    });
    const providers = [
      fixedProvider(['own'], [testFood('own:aaaaaaaaaa', 'Dal Own', 'own')]),
      fixedProvider(['catalog'], [testFood('demo:100', 'Dal', 'catalog')]),
    ];
    const service = new FoodSearchService({
      replacements: noReplacements,
      providers,
      portions: defaultingPortions,
      synonyms,
      learned,
      eatenBefore: eatenFrom({}),
    });
    const output = service.search({query: 'dal', limit: 5});
    expect(output.candidates[0]).toMatchObject({
      match: 'learned',
      food: {food_key: 'own:aaaaaaaaaa'},
    });
    expect(output.sure).toBe(false);
    expect(output.not_sure_because.join()).toMatch(/extra words/);
  });

  it('promotes a food eaten before, and uses frequency and time to order', () => {
    const catalogProvider = fixedProvider(
      ['catalog'],
      [
        testFood('demo:201', 'Dal One', 'catalog'),
        testFood('demo:202', 'Dal Two', 'catalog'),
      ],
    );
    const providers = [
      fixedProvider(['own'], [testFood('own:aaaaaaaaaa', 'Dal Own', 'own')]),
      catalogProvider,
    ];
    const db = memoryMain();
    const service = new FoodSearchService({
      replacements: noReplacements,
      providers,
      portions: defaultingPortions,
      synonyms,
      learned: new SqliteLearnedNames(db, new FixedClock()),
      eatenBefore: eatenFrom({
        'demo:201': {uses: 1, last_eaten_at: '2026-12-27T10:00:00+05:30'},
        'demo:202': {uses: 3, last_eaten_at: '2026-12-26T10:00:00+05:30'},
      }),
    });
    expect(keysOf(service.search({query: 'dal', limit: 5}))).toEqual([
      'demo:202',
      'demo:201',
      'own:aaaaaaaaaa',
    ]);

    const recent = new FoodSearchService({
      replacements: noReplacements,
      providers: [catalogProvider],
      portions: defaultingPortions,
      synonyms,
      learned: new SqliteLearnedNames(db, new FixedClock()),
      eatenBefore: eatenFrom({
        'demo:201': {uses: 1, last_eaten_at: '2026-12-20T10:00:00+05:30'},
        'demo:202': {uses: 1, last_eaten_at: '2026-12-27T10:00:00+05:30'},
      }),
    });
    expect(keysOf(recent.search({query: 'dal', limit: 5}))).toEqual([
      'demo:202',
      'demo:201',
    ]);
  });

  it('reads eaten-before history from main.db but never makes a match sure', () => {
    const db = memoryMain();
    db.prepare(
      `INSERT INTO log_entries
         (id, food_day, eaten_at, meal, name, source, food_key,
          created_at, updated_at)
       VALUES ('entry:test0001', '2026-12-27', '2026-12-27T12:00:00+05:30',
         'lunch', 'Granola', 'search', 'demo:39',
         '2026-12-27T00:00:00.000Z', '2026-12-27T00:00:00.000Z')`,
    ).run();
    const {service} = fixtureService({db});
    const output = service.search({query: 'granola', limit: 5});
    expect(output.candidates[0]?.food.food_key).toBe('demo:39');
    expect(output.sure).toBe(false);
  });

  it('runs typo search only when word search finds nothing', () => {
    const banana = testFood('demo:16', 'Banana', 'catalog');
    const modes: string[] = [];
    const provider: FoodProvider = {
      kinds: ['catalog'],
      get: key => (key === 'demo:16' ? banana : null),
      find(query) {
        modes.push(query.mode);
        return query.mode === 'typo' ? [banana] : [];
      },
    };
    const db = memoryMain();
    const service = new FoodSearchService({
      replacements: noReplacements,
      providers: [provider],
      portions: defaultingPortions,
      synonyms,
      learned: new SqliteLearnedNames(db, new FixedClock()),
      eatenBefore: eatenFrom({}),
    });
    const typoOutput = service.search({query: 'bananna', limit: 5});
    expect(modes).toEqual(['words', 'typo']);
    expect(typoOutput.candidates[0]?.match).toBe('typo');

    const wordModes: string[] = [];
    const wordProvider: FoodProvider = {
      kinds: ['catalog'],
      get: key => (key === 'demo:16' ? banana : null),
      find(query) {
        wordModes.push(query.mode);
        return [banana];
      },
    };
    const wordService = new FoodSearchService({
      replacements: noReplacements,
      providers: [wordProvider],
      portions: defaultingPortions,
      synonyms,
      learned: new SqliteLearnedNames(db, new FixedClock()),
      eatenBefore: eatenFrom({}),
    });
    expect(
      wordService.search({query: 'banana', limit: 5}).candidates[0]?.match,
    ).toBe('exact');
    expect(wordModes).toEqual(['words']);
  });

  it('ignores a deleted or unknown learned key', () => {
    const db = memoryMain();
    const learned = new SqliteLearnedNames(db, new FixedClock());
    learned.learn({
      words: 'my usual',
      food_key: 'own:deleted000',
      amount: 1,
      unit: 'serving',
      corrected: true,
    });
    const deleted = testFood('own:deleted000', 'Banana', 'own', {
      flags: ['deleted'],
    });
    const provider = fixedProvider(['own'], [], [deleted]);
    const service = new FoodSearchService({
      replacements: noReplacements,
      providers: [provider],
      portions: defaultingPortions,
      synonyms,
      learned,
      eatenBefore: eatenFrom({}),
    });
    const output = service.search({query: 'my usual', limit: 5});
    expect(output.candidates).toEqual([]);
    expect(output.sure).toBe(false);

    const unknownDb = memoryMain();
    const unknownLearned = new SqliteLearnedNames(unknownDb, new FixedClock());
    unknownLearned.learn({
      words: 'dal',
      food_key: 'demo:999',
      amount: null,
      unit: null,
      corrected: true,
    });
    const catalog = new CatalogProvider(fixtureCatalog());
    const catalogService = new FoodSearchService({
      replacements: noReplacements,
      providers: [catalog],
      portions: defaultingPortions,
      synonyms,
      learned: unknownLearned,
      eatenBefore: eatenFrom({}),
    });
    const dal = catalogService.search({query: 'dal', limit: 5});
    expect(dal.candidates[0]).toMatchObject({
      match: 'exact',
      food: {food_key: 'demo:1'},
    });
    expect(dal.sure).toBe(true);
  });

  it('uses learned amount and unit only when the request has none', () => {
    const db = memoryMain();
    const learned = new SqliteLearnedNames(db, new FixedClock());
    learned.learn({
      words: 'my usual',
      food_key: 'demo:16',
      amount: 1,
      unit: 'medium',
      corrected: true,
    });
    const service = new FoodSearchService({
      replacements: noReplacements,
      providers: [new CatalogProvider(fixtureCatalog())],
      portions: defaultingPortions,
      synonyms,
      learned,
      eatenBefore: eatenFrom({}),
    });
    const fallback = service.search({query: 'my usual', limit: 5});
    expect(fallback.candidates[0]).toMatchObject({
      match: 'learned',
      portion: {known: true, grams: 118},
    });
    expect(fallback.sure).toBe(true);

    const override = service.search({
      query: 'my usual',
      amount: 2,
      unit: 'medium',
      limit: 5,
    });
    expect(override.candidates[0]?.portion.grams).toBe(236);
    expect(override.sure).toBe(true);
  });

  it('a corrected learned name still needs known kcal and good data', () => {
    const db = memoryMain();
    const learned = new SqliteLearnedNames(db, new FixedClock());
    learned.learn({
      words: 'my cola',
      food_key: 'demo:25',
      amount: 1,
      unit: 'can',
      corrected: true,
    });
    const service = new FoodSearchService({
      replacements: noReplacements,
      providers: [new CatalogProvider(fixtureCatalog())],
      portions: defaultingPortions,
      synonyms,
      learned,
      eatenBefore: eatenFrom({}),
    });
    const output = service.search({query: 'my cola', limit: 5});
    expect(output.candidates[0]).toMatchObject({
      match: 'learned',
      food: {food_key: 'demo:25'},
    });
    expect(output.sure).toBe(false);
    expect(output.not_sure_because.some(reason => /kcal/i.test(reason))).toBe(
      true,
    );
  });

  it('skips providers outside the requested kinds', () => {
    const called: string[] = [];
    const provider = (
      kind: FoodKind,
      foodKey: string,
      name: string,
    ): FoodProvider => ({
      kinds: [kind],
      get: () => null,
      find(query) {
        called.push(query.text);
        return [testFood(foodKey, name, kind)];
      },
    });
    const db = memoryMain();
    const service = new FoodSearchService({
      replacements: noReplacements,
      providers: [
        provider('own', 'own:aaaaaaaaaa', 'Dal Own'),
        provider('catalog', 'demo:100', 'Dal Catalog'),
      ],
      portions: defaultingPortions,
      synonyms,
      learned: new SqliteLearnedNames(db, new FixedClock()),
      eatenBefore: eatenFrom({}),
    });
    const output = service.search({query: 'dal', kinds: ['catalog'], limit: 5});
    expect(called).toEqual(['dal']);
    expect(keysOf(output)).toEqual(['demo:100']);
  });
});

describe('FoodSearchService speed', () => {
  it('answers over 20,000 generated foods in under 100 ms', () => {
    const foods: CatalogFood[] = [];
    for (let index = 0; index < 20_000; index++) {
      foods.push({
        food_key: `demo:${index + 1}`,
        name: `Generated Food ${index + 1}`,
        aliases: [`Maker ${index % 100} Item ${index + 1}`],
        brand: null,
        rank: index % 50,
        nutrients: nutrients({kcal: 100 + (index % 300)}),
        serving_weights: [{unit: 'serving', grams: 100}],
        flags: [],
        blocked: false,
      });
    }
    const service = new FoodSearchService({
      replacements: noReplacements,
      providers: [new CatalogProvider(fixtureCatalog(foods))],
      portions: defaultingPortions,
      synonyms,
      learned: new SqliteLearnedNames(memoryMain(), new FixedClock()),
      eatenBefore: eatenFrom({}),
    });
    // CPU milliseconds of this thread, the least of three tries, so that
    // other work on the machine does not count.
    const timed = (query: string) => {
      const times = [1, 2, 3].map(() => {
        const started = process.threadCpuUsage();
        service.search({query, limit: 5});
        const used = process.threadCpuUsage(started);
        return (used.user + used.system) / 1000;
      });
      return Math.min(...times);
    };
    expect(timed('generated food 12345')).toBeLessThan(100);
    expect(timed('generated')).toBeLessThan(100);
    const [first] = service.search({
      query: 'generated food 12345',
      limit: 5,
    }).candidates;
    expect(first?.food.name).toBe('Generated Food 12345');
  }, 20_000);
});

describe('FoodSearchService safety of a sure match', () => {
  function serviceOver(providers: FoodProvider[]): FoodSearchService {
    return new FoodSearchService({
      replacements: noReplacements,
      providers,
      portions: defaultingPortions,
      synonyms,
      learned: new SqliteLearnedNames(memoryMain(), new FixedClock()),
      eatenBefore: eatenFrom({}),
    });
  }

  it('is not surer when fewer results are asked for', () => {
    const {service} = fixtureService();
    const few = service.search({query: 'granola nibblewell', limit: 1});
    const many = service.search({query: 'granola nibblewell', limit: 9});
    expect(few.candidates).toHaveLength(1);
    expect(few.sure).toBe(many.sure);
    expect(service.search({query: 'granola', limit: 1}).sure).toBe(false);
  });

  it('does not mix a stated amount with a learned unit', () => {
    const {service, learned} = fixtureService();
    learned.learn({
      words: 'my bar',
      food_key: 'demo:31',
      amount: 45,
      unit: 'g',
      corrected: true,
    });
    const output = service.search({query: 'my bar', amount: 2, limit: 5});
    expect(output.candidates[0]?.portion.grams).not.toBe(2);
  });

  it.each(['own', 'menu'] as const)(
    'lets a checked %s food win over a catalog row of the same name',
    kind => {
      const key = kind === 'own' ? 'own:kheer' : 'menu:cafe/kheer/regular';
      const checked = testFood(key, 'Kheer', kind);
      const old = testFood('demo:900', 'Kheer', 'catalog', {
        nutrients: {...checked.nutrients, kcal: 300},
      });
      const output = serviceOver([
        fixedProvider([kind], [checked]),
        fixedProvider(['catalog'], [old]),
      ]).search({query: 'kheer', limit: 5});
      expect(output.candidates[0]?.food.food_key).toBe(key);
      expect(output.sure).toBe(true);
    },
  );
});

describe('FoodSearchService amounts, spelling and batches', () => {
  function shopFood(
    key: string,
    name: string,
    options: Partial<FoodItem> = {},
  ): FoodItem {
    return foodItem({
      food_key: key,
      kind: 'catalog',
      name,
      nutrients: nutrients({kcal: 100}),
      serving_weights: [{unit: 'serving', grams: 100}],
      ...options,
    });
  }

  function shopCatalog(foods: readonly FoodItem[]): CatalogProvider {
    return new CatalogProvider(
      fixtureCatalog(
        foods.map(food => ({
          food_key: food.food_key,
          name: food.name,
          aliases: food.aliases,
          brand: food.brand,
          rank: null,
          nutrients: food.nutrients,
          serving_weights: food.serving_weights,
          flags: food.flags,
          blocked: false,
        })),
      ),
    );
  }

  function serviceOver(
    foods: readonly FoodItem[],
    options: {
      readonly replacements?: Replacements;
      readonly eatenBefore?: EatenBefore;
      readonly learned?: SqliteLearnedNames;
    } = {},
  ): FoodSearchService {
    return new FoodSearchService({
      replacements: options.replacements ?? noReplacements,
      providers: [shopCatalog(foods)],
      portions: new RulePortionService(loadPortionRules()),
      synonyms,
      learned:
        options.learned ??
        new SqliteLearnedNames(memoryMain(), new FixedClock()),
      eatenBefore: options.eatenBefore ?? eatenFrom({}),
    });
  }

  it('reads an amount and uses it for the portion', () => {
    const service = serviceOver([shopFood('demo:1', 'Zorblax')]);
    const output = service.search({query: '3 zorblax', limit: 5});
    expect(output.candidates[0]).toMatchObject({
      food: {food_key: 'demo:1'},
      match: 'exact',
      portion: {known: true, grams: 300},
    });
  });

  it('lets an explicit client amount and unit win', () => {
    const service = serviceOver([shopFood('demo:1', 'Zorblax')]);
    const output = service.search({
      query: '3 zorblax',
      amount: 2,
      unit: 'katori',
      limit: 5,
    });
    expect(output.candidates[0]?.portion.grams).toBe(300);
  });

  it('does not mix a client amount with the unit of the text', () => {
    const service = serviceOver([shopFood('demo:1', 'Zorblax')]);
    const output = service.search({
      query: '200 ml zorblax',
      amount: 2,
      limit: 5,
    });
    expect(output.candidates[0]?.portion.grams).toBe(200);
  });

  it('gives one order for word matches, eaten foods and repaired names', () => {
    const wide = shopFood('demo:wide', 'Zorblex Mild Oat Bake');
    const near = shopFood('demo:near', 'Zorblex Bake');
    const fixed = shopFood('demo:fixed', 'Zorblax');
    const orders = [
      [wide, near],
      [near, wide],
    ].map(words => {
      const service = new FoodSearchService({
        replacements: noReplacements,
        providers: [
          {
            kinds: ['catalog'],
            get: () => null,
            find: query => (query.text === 'zorblax' ? [fixed] : words),
            repairQuery: () => 'zorblax',
          },
        ],
        portions: defaultingPortions,
        synonyms,
        learned: new SqliteLearnedNames(memoryMain(), new FixedClock()),
        eatenBefore: eatenFrom({
          'demo:wide': {uses: 3, last_eaten_at: '2026-01-01T00:00:00Z'},
        }),
      });
      return keysOf(service.search({query: 'zorblex', limit: 5}));
    });
    expect(orders).toEqual([
      ['demo:fixed', 'demo:wide', 'demo:near'],
      ['demo:fixed', 'demo:wide', 'demo:near'],
    ]);
  });

  it('reads half amounts and units', () => {
    const service = serviceOver([shopFood('demo:1', 'Zorblax')]);
    expect(
      service.search({query: 'half katori zorblax', limit: 5}).candidates[0]
        ?.portion.grams,
    ).toBe(75);
    expect(
      service.search({query: 'a handful of zorblax', limit: 5}).candidates[0]
        ?.portion.grams,
    ).toBe(30);
  });

  it('keeps a food name that explains the full query', () => {
    const service = serviceOver([
      shopFood('demo:1', 'Zorblax'),
      shopFood('demo:2', '7 Zorblax'),
    ]);
    expect(
      service.search({query: '7 zorblax', limit: 5}).candidates[0]?.food
        .food_key,
    ).toBe('demo:2');
  });

  it('uses the query without the amount when no name explains it', () => {
    const service = serviceOver([shopFood('demo:1', 'Zorblax')]);
    expect(
      service.search({query: '7 zorblax', limit: 5}).candidates[0]?.food
        .food_key,
    ).toBe('demo:1');
  });

  it('never lets a size word make a different food win', () => {
    const service = serviceOver([
      shopFood('demo:1', 'Large Zorblax'),
      shopFood('demo:2', 'Zorblax'),
    ]);
    expect(
      service.search({query: '1 large zorblax', limit: 5}).candidates[0]?.food
        .food_key,
    ).toBe('demo:2');
  });

  it('keeps the learned lookup for the full text', () => {
    const db = memoryMain();
    const learned = new SqliteLearnedNames(db, new FixedClock());
    learned.learn({
      words: '3 zorblax',
      food_key: 'demo:1',
      amount: 2,
      unit: 'serving',
      corrected: true,
    });
    const service = serviceOver([shopFood('demo:1', 'Zorblax')], {learned});
    const output = service.search({query: '3 zorblax', limit: 5});
    expect(output.candidates[0]).toMatchObject({
      food: {food_key: 'demo:1'},
      match: 'learned',
    });
  });

  it('repairs a rare word and never marks the repair sure', () => {
    const service = serviceOver([
      shopFood('demo:1', 'Frobnicator'),
      shopFood('demo:2', 'Frobnicator Deluxe'),
      shopFood('demo:3', 'Mushroom Frobnicator Stuffed Capsicum'),
    ]);
    const output = service.search({query: 'frobnicater', limit: 5});
    expect(output.candidates[0]?.food.food_key).toBe('demo:1');
    expect(output.candidates[0]?.match).toBe('typo');
    expect(output.sure).toBe(false);
  });

  it('corrects one word and keeps the correct words next to it', () => {
    const service = serviceOver([
      shopFood('demo:1', 'Quuxberry Omelette'),
      shopFood('demo:2', 'Omelette'),
      shopFood('demo:3', 'Mushroom Quuxberry'),
    ]);
    const output = service.search({query: 'quuxbery omelette', limit: 5});
    expect(output.candidates[0]?.food.food_key).toBe('demo:1');
    expect(output.candidates[0]?.match).toBe('typo');
    expect(output.sure).toBe(false);
  });

  it('keeps a good word match before a repaired match', () => {
    const service = serviceOver([
      shopFood('demo:1', 'Zorblax'),
      shopFood('demo:2', 'Zorblox'),
      shopFood('demo:3', 'Zorblox Deluxe'),
    ]);
    const output = service.search({query: 'zorblax', limit: 5});
    expect(output.candidates[0]).toMatchObject({
      food: {food_key: 'demo:1'},
      match: 'exact',
    });
  });

  it('calls the batched lookups once for one search', () => {
    const foods = [
      shopFood('demo:1', 'Alpha One'),
      shopFood('demo:2', 'Alpha Two'),
    ];
    const provider: FoodProvider = {
      kinds: ['catalog'],
      get: () => null,
      find: query => (query.mode === 'words' ? foods : []),
    };
    let ownBatches = 0;
    let keyBatches = 0;
    let eatenBatches = 0;
    let ownSingles = 0;
    let keySingles = 0;
    let eatenSingles = 0;
    const replacements: Replacements = {
      ownKeyFor: key => {
        ownSingles++;
        return key === 'demo:1' ? 'own:one' : null;
      },
      keysOf: key => {
        keySingles++;
        return [key];
      },
      ownKeysFor: keys => {
        ownBatches++;
        return new Map(keys.map(key => [key, null]));
      },
      keysOfMany: keys => {
        keyBatches++;
        return new Map(keys.map(key => [key, [key]]));
      },
    };
    const eatenBefore: EatenBefore = {
      get: () => {
        eatenSingles++;
        return null;
      },
      getMany: keys => {
        eatenBatches++;
        return keys.map(() => null);
      },
    };
    const service = new FoodSearchService({
      replacements,
      providers: [provider],
      portions: fakePortions,
      synonyms,
      learned: new SqliteLearnedNames(memoryMain(), new FixedClock()),
      eatenBefore,
    });
    service.search({query: 'alpha', limit: 5});
    expect([ownBatches, keyBatches, eatenBatches]).toEqual([1, 1, 1]);
    expect([ownSingles, keySingles, eatenSingles]).toEqual([0, 0, 0]);
  });
});

describe('FoodSearchService joined, split and prefix words', () => {
  it('finds a two-word name for a joined request and ranks it before extra words', () => {
    const service = serviceWithCatalog([
      catalogFoodForTest('demo:1', 'Quuxberry Pie', {rank: 1}),
      catalogFoodForTest('demo:2', 'Quuxberry Pie Deluxe', {rank: 1}),
      catalogFoodForTest('demo:3', 'Quuxberry', {rank: 1}),
      catalogFoodForTest('demo:4', 'Pie', {rank: 1}),
    ]);
    const output = service.search({query: 'quuxberrypie', limit: 5});
    expect(output.candidates[0]?.food).toMatchObject({
      food_key: 'demo:1',
      name: 'Quuxberry Pie',
    });
    expect(
      output.candidates.map(candidate => candidate.food.food_key),
    ).toContain('demo:2');
  });

  it('finds a joined name for a split request', () => {
    const service = serviceWithCatalog([
      catalogFoodForTest('demo:1', 'Zorblaxpudding', {rank: 1}),
      catalogFoodForTest('demo:2', 'Zorblaxpudding Deluxe', {rank: 1}),
    ]);
    const output = service.search({query: 'zorblax pudding', limit: 5});
    expect(output.candidates[0]?.food).toMatchObject({
      food_key: 'demo:1',
      name: 'Zorblaxpudding',
    });
  });

  it('uses a word beginning only when no full word gives a good match', () => {
    const service = serviceWithCatalog([
      catalogFoodForTest('demo:1', 'Glim', {rank: 1}),
      catalogFoodForTest('demo:2', 'Glimmerberry', {rank: 1}),
    ]);
    const full = service.search({query: 'glim', limit: 5});
    expect(full.candidates[0]?.food.food_key).toBe('demo:1');

    const prefix = serviceWithCatalog([
      catalogFoodForTest('demo:1', 'Glimmerberry', {rank: 1}),
      catalogFoodForTest('demo:2', 'Glimmerberry Tart', {rank: 2}),
      catalogFoodForTest('demo:3', 'Glimmerberry', {
        rank: 1,
        brand: 'Fizzco',
      }),
    ]).search({query: 'glimmer', limit: 5});
    expect(prefix.candidates[0]?.food).toMatchObject({
      food_key: 'demo:1',
      name: 'Glimmerberry',
    });
    expect(prefix.sure).toBe(false);
    expect(
      prefix.not_sure_because.some(reason =>
        /beginning of a word/i.test(reason),
      ),
    ).toBe(true);
  });
});
