/** @fileoverview Tests for the SQLite restaurant menu service. */
import type Database from 'better-sqlite3';
import {describe, expect, it} from 'vitest';
import type {
  MenuFile,
  MenuItem,
  SaveMenuItemInput,
} from '../../schemas/restaurants.ts';
import type {FoodItem} from '../../schemas/foods.ts';
import {memoryRestaurants} from '../../../tests/fixtures/core.ts';
import {CrumbError} from '../contracts/errors.ts';
import {normalizeText, wordsOf} from '../text/normalize.ts';
import {SqliteRestaurantService} from './restaurant_service.ts';

const TODAY = '2026-12-27';

function setup(): {db: Database.Database; service: SqliteRestaurantService} {
  const db = memoryRestaurants();
  return {db, service: new SqliteRestaurantService(db)};
}

function rowCount(db: Database.Database, table: string): number {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as {
    n: number;
  };
  return row.n;
}

function getFood(service: SqliteRestaurantService, key: string): FoodItem {
  const food = service.get(key);
  if (food === null) throw new Error(`Missing food ${key}`);
  return food;
}

function sizeBySlug(item: MenuItem, slug: string): MenuItem['sizes'][number] {
  const size = item.sizes.find(entry =>
    entry.food.food_key.endsWith(`/${slug}`),
  );
  if (size === undefined) throw new Error(`Missing size ${slug}`);
  return size;
}

function saveLatte(
  service: SqliteRestaurantService,
  sizes: SaveMenuItemInput['sizes'] = [{label: 'Regular'}],
  extra: Partial<SaveMenuItemInput> = {},
): MenuItem {
  return service.saveMenuItem(
    {
      restaurant: {name: 'Blue Tokai'},
      name: 'Oat Latte',
      sizes,
      ...extra,
    },
    TODAY,
  );
}

describe('saveMenuItem', () => {
  it('creates an item with slugified keys and first size as default', () => {
    const {db, service} = setup();
    const item = saveLatte(service, [
      {label: 'Regular', grams: 300, nutrients: {kcal: 120}},
      {label: 'Large', grams: 450},
    ]);
    expect(item.id).toBe('menu:blue-tokai/oat-latte');
    expect(item.restaurant).toBe('Blue Tokai');
    expect(item.name).toBe('Oat Latte');
    expect(item.active).toBe(true);
    expect(item.sizes.map(size => size.label)).toEqual(['Regular', 'Large']);
    expect(item.sizes.map(size => size.is_default)).toEqual([true, false]);
    expect(sizeBySlug(item, 'regular').food.serving_grams).toBe(300);
    expect(sizeBySlug(item, 'regular').food.nutrients.kcal).toBe(120);
    expect(rowCount(db, 'restaurants')).toBe(1);
    expect(rowCount(db, 'menu_items')).toBe(1);
    expect(rowCount(db, 'menu_sizes')).toBe(2);
  });

  it('does not duplicate rows or sources on a repeated save', () => {
    const {db, service} = setup();
    const input: SaveMenuItemInput = {
      restaurant: {name: 'Blue Tokai', aliases: ['BT']},
      name: 'Oat Latte',
      aliases: ['Oat Milk Latte'],
      category: 'Coffee',
      sizes: [
        {
          label: 'Regular',
          grams: 300,
          nutrients: {kcal: 120, protein_g: 4},
          source: {
            kind: 'official',
            url: 'https://example.test/menu',
            note: 'menu board',
            checked_on: '2026-12-20',
          },
        },
        {
          label: 'Large',
          ml: 500,
          source: {
            kind: 'menu_photo',
            url: 'https://example.test/photo',
            checked_on: '2026-12-21',
          },
        },
      ],
    };
    service.saveMenuItem(input, TODAY);
    const tables = [
      'restaurants',
      'restaurant_aliases',
      'menu_items',
      'menu_item_aliases',
      'menu_sizes',
      'sources',
      'menu_search',
    ];
    const before = tables.map(table => [table, rowCount(db, table)] as const);
    service.saveMenuItem(input, TODAY);
    for (const [table, count] of before) {
      expect(rowCount(db, table)).toBe(count);
    }
    expect(rowCount(db, 'sources')).toBe(2);
  });

  it('updates only sent fields, keeps absent fields and clears nulls', () => {
    const {service} = setup();
    const original = saveLatte(
      service,
      [
        {
          label: 'Regular',
          grams: 300,
          ml: 320,
          price_inr: 250,
          nutrients: {kcal: 120, protein_g: 4},
          source: {
            kind: 'official',
            url: 'https://example.test/menu',
            checked_on: '2026-12-20',
          },
        },
        {label: 'Large', grams: 450, nutrients: {kcal: 180}},
      ],
      {
        restaurant: {name: 'Blue Tokai', aliases: ['BT']},
        aliases: ['Oat Milk Latte'],
        category: 'Coffee',
        allergens: 'milk',
      },
    );
    expect(original.sizes).toHaveLength(2);

    const updated = service.saveMenuItem(
      {
        restaurant: {name: 'Blue Tokai', slug: 'blue-tokai'},
        slug: 'oat-latte',
        name: 'Oat Latte New',
        category: null,
        sizes: [{slug: 'regular', label: 'Regular New', grams: null}],
      },
      TODAY,
    );

    expect(updated.name).toBe('Oat Latte New');
    expect(updated.category).toBeNull();
    expect(updated.allergens).toBe('milk');
    expect(updated.aliases).toEqual(['Oat Milk Latte']);
    expect(updated.sizes).toHaveLength(2);
    const regular = sizeBySlug(updated, 'regular');
    expect(regular.label).toBe('Regular New');
    expect(regular.food.serving_grams).toBeNull();
    expect(regular.food.nutrients.kcal).toBe(120);
    expect(regular.food.nutrients.protein_g).toBe(4);
    expect(regular.ml).toBe(320);
    expect(regular.price_inr).toBe(250);
    expect(regular.source_kind).toBe('official');
    expect(regular.checked_on).toBe('2026-12-20');
    const large = sizeBySlug(updated, 'large');
    expect(large.label).toBe('Large');
    expect(large.food.serving_grams).toBe(450);

    const cleared = service.saveMenuItem(
      {
        restaurant: {name: 'Blue Tokai', slug: 'blue-tokai'},
        slug: 'oat-latte',
        name: 'Oat Latte New',
        sizes: [
          {
            slug: 'regular',
            label: 'Regular New',
            ml: null,
            price_inr: null,
            nutrients: {protein_g: null},
          },
        ],
      },
      TODAY,
    );
    const clearedRegular = sizeBySlug(cleared, 'regular');
    expect(clearedRegular.ml).toBeNull();
    expect(clearedRegular.price_inr).toBeNull();
    expect(clearedRegular.food.nutrients.kcal).toBe(120);
    expect(clearedRegular.food.nutrients.protein_g).toBeNull();
  });

  it('keeps an existing source without new nutrients and estimates otherwise', () => {
    const {db, service} = setup();
    saveLatte(service, [
      {
        label: 'Regular',
        grams: 300,
        nutrients: {kcal: 120},
        source: {
          kind: 'official',
          url: 'https://example.test/menu',
          checked_on: '2026-12-20',
        },
      },
    ]);

    const kept = saveLatte(service, [
      {slug: 'regular', label: 'Regular', grams: 320},
    ]);
    expect(sizeBySlug(kept, 'regular').source_kind).toBe('official');
    expect(sizeBySlug(kept, 'regular').checked_on).toBe('2026-12-20');

    const estimated = saveLatte(service, [
      {slug: 'regular', label: 'Regular', nutrients: {kcal: 130}},
    ]);
    expect(sizeBySlug(estimated, 'regular').source_kind).toBe('estimate');
    expect(sizeBySlug(estimated, 'regular').checked_on).toBe(TODAY);
    expect(sizeBySlug(estimated, 'regular').source_url).toBeNull();
    expect(rowCount(db, 'sources')).toBe(2);
  });

  it('gives new sizes estimates and allows different sources per size', () => {
    const {db, service} = setup();
    const item = service.saveMenuItem(
      {
        restaurant: {name: 'Blue Tokai'},
        name: 'Oat Latte',
        sizes: [
          {label: 'Regular', nutrients: {kcal: 120}},
          {
            label: 'Large',
            nutrients: {kcal: 180},
            source: {
              kind: 'delivery_app',
              url: 'https://example.test/app',
              note: 'checked in app',
              checked_on: '2026-12-22',
            },
          },
        ],
      },
      '2030-02-03',
    );
    const regular = sizeBySlug(item, 'regular');
    const large = sizeBySlug(item, 'large');
    expect(regular.source_kind).toBe('estimate');
    expect(regular.checked_on).toBe('2030-02-03');
    expect(large.source_kind).toBe('delivery_app');
    expect(large.source_url).toBe('https://example.test/app');
    expect(large.checked_on).toBe('2026-12-22');
    expect(rowCount(db, 'sources')).toBe(2);
    expect(
      db.prepare('SELECT COUNT(DISTINCT source_id) AS n FROM menu_sizes').get(),
    ).toEqual({
      n: 2,
    });
  });

  it('reuses one source row when sizes share a source', () => {
    const {db, service} = setup();
    const source = {kind: 'official' as const, checked_on: '2026-12-20'};
    const item = saveLatte(service, [
      {label: 'Regular', source},
      {label: 'Large', source},
    ]);
    expect(rowCount(db, 'sources')).toBe(1);
    expect(sizeBySlug(item, 'regular').source_kind).toBe('official');
    expect(sizeBySlug(item, 'large').source_kind).toBe('official');
    const sourceIds = db
      .prepare('SELECT source_id FROM menu_sizes ORDER BY id')
      .all() as Array<{source_id: number}>;
    expect(sourceIds).toEqual([{source_id: 1}, {source_id: 1}]);
  });

  it('marks a new default and clears the old default in one transaction', () => {
    const {db, service} = setup();
    saveLatte(service, [{label: 'Small'}, {label: 'Large'}]);
    const switched = saveLatte(service, [
      {slug: 'large', label: 'Large', is_default: true},
    ]);
    expect(sizeBySlug(switched, 'small').is_default).toBe(false);
    expect(sizeBySlug(switched, 'large').is_default).toBe(true);
    const defaults = db
      .prepare('SELECT COUNT(*) AS n FROM menu_sizes WHERE is_default = 1')
      .get() as {n: number};
    expect(defaults.n).toBe(1);

    const created = saveLatte(
      service,
      [{label: 'Regular'}, {label: 'Large', is_default: true}],
      {name: 'Cold Brew'},
    );
    expect(sizeBySlug(created, 'regular').is_default).toBe(false);
    expect(sizeBySlug(created, 'large').is_default).toBe(true);
  });

  it('adds aliases instead of replacing them and rejects a conflicting alias', () => {
    const {db, service} = setup();
    const first = saveLatte(service, [{label: 'Regular'}], {
      restaurant: {name: 'Blue Tokai', aliases: ['BT']},
      aliases: ['Oat Milk Latte'],
    });
    const second = service.saveMenuItem(
      {
        restaurant: {
          name: 'Blue Tokai',
          slug: 'blue-tokai',
          aliases: ['Blue Tokai Coffee'],
        },
        slug: 'oat-latte',
        name: 'Oat Latte',
        aliases: ['Latte'],
        sizes: [{slug: 'regular', label: 'Regular'}],
      },
      TODAY,
    );
    expect(second.aliases).toEqual(['Oat Milk Latte', 'Latte']);
    const restaurantAliases = db
      .prepare('SELECT alias FROM restaurant_aliases ORDER BY rowid')
      .all() as Array<{alias: string}>;
    expect(restaurantAliases.map(row => row.alias)).toEqual([
      'BT',
      'Blue Tokai Coffee',
    ]);

    const before = rowCount(db, 'restaurants');
    expect(() =>
      service.saveMenuItem(
        {
          restaurant: {name: 'Other Cafe', aliases: ['bt']},
          name: 'Chai',
          sizes: [{label: 'Cup'}],
        },
        TODAY,
      ),
    ).toThrow(CrumbError);
    try {
      service.saveMenuItem(
        {
          restaurant: {name: 'Other Cafe', aliases: ['BT']},
          name: 'Chai',
          sizes: [{label: 'Cup'}],
        },
        TODAY,
      );
    } catch (error) {
      expect(error).toBeInstanceOf(CrumbError);
      if (error instanceof CrumbError) {
        expect(error.code).toBe('slug_conflict');
        expect(error.message).toContain('BT');
        expect(error.message).toContain('Blue Tokai');
      }
    }
    expect(rowCount(db, 'restaurants')).toBe(before);
    expect(rowCount(db, 'menu_items')).toBe(1);
  });

  it('rejects an empty slug and never changes an existing slug', () => {
    const {db, service} = setup();
    for (const input of [
      {
        restaurant: {name: '!!!'},
        name: 'Tea',
        sizes: [{label: 'Cup'}],
      },
      {
        restaurant: {name: 'Cafe'},
        name: '!!!',
        sizes: [{label: 'Cup'}],
      },
      {
        restaurant: {name: 'Cafe'},
        name: 'Tea',
        sizes: [{label: '!!!'}],
      },
      {
        restaurant: {name: 'Cafe'},
        slug: '',
        name: 'Tea',
        sizes: [{label: 'Cup'}],
      },
    ] satisfies SaveMenuItemInput[]) {
      expect(() => service.saveMenuItem(input, TODAY)).toThrow(CrumbError);
      try {
        service.saveMenuItem(input, TODAY);
      } catch (error) {
        expect(error).toBeInstanceOf(CrumbError);
        if (error instanceof CrumbError) {
          expect(error.code).toBe('invalid_input');
        }
      }
    }
    expect(rowCount(db, 'restaurants')).toBe(0);

    const original = saveLatte(service, [{label: 'Regular', grams: 300}]);
    const renamed = service.saveMenuItem(
      {
        restaurant: {slug: 'blue-tokai', name: 'Blue Tokai Roasters'},
        slug: 'oat-latte',
        name: 'Oat Latte Renamed',
        sizes: [{slug: 'regular', label: 'Regular Renamed', grams: 350}],
      },
      TODAY,
    );
    expect(renamed.id).toBe(original.id);
    expect(renamed.restaurant).toBe('Blue Tokai Roasters');
    expect(renamed.name).toBe('Oat Latte Renamed');
    const slugs = db
      .prepare(
        `SELECT r.slug AS restaurant_slug, i.slug AS item_slug,
           z.slug AS size_slug
         FROM menu_items i
         JOIN restaurants r ON r.id = i.restaurant_id
         JOIN menu_sizes z ON z.item_id = i.id`,
      )
      .get() as {
      restaurant_slug: string;
      item_slug: string;
      size_slug: string;
    };
    expect(slugs).toEqual({
      restaurant_slug: 'blue-tokai',
      item_slug: 'oat-latte',
      size_slug: 'regular',
    });
  });

  it('rolls back every write when a later size is invalid', () => {
    const {db, service} = setup();
    expect(() =>
      saveLatte(service, [
        {label: 'Regular', grams: 300},
        {label: '!!!', grams: 450},
      ]),
    ).toThrow(CrumbError);
    for (const table of [
      'restaurants',
      'menu_items',
      'menu_sizes',
      'sources',
      'menu_search',
    ]) {
      expect(rowCount(db, table)).toBe(0);
    }
  });

  it('keeps blank kcal null', () => {
    const {service} = setup();
    const item = saveLatte(service, [
      {label: 'Regular', nutrients: {protein_g: 4}},
      {label: 'Large', nutrients: {kcal: null, protein_g: 6}},
    ]);
    expect(sizeBySlug(item, 'regular').food.nutrients.kcal).toBeNull();
    expect(sizeBySlug(item, 'large').food.nutrients.kcal).toBeNull();
    expect(sizeBySlug(item, 'regular').food.nutrients.protein_g).toBe(4);
  });
});

describe('menu_search', () => {
  it('indexes normalized restaurant, item, alias, category and size words', () => {
    const {db, service} = setup();
    saveLatte(service, [{label: 'Regular'}, {label: 'Large'}], {
      restaurant: {name: 'Café Blue', aliases: ['Blue Coffee']},
      aliases: ['Oat Milk Latte'],
      category: 'Hot Drinks',
    });
    const row = db.prepare('SELECT words FROM menu_search').get() as {
      words: string;
    };
    for (const expected of [
      'cafe blue',
      'blue coffee',
      'oat latte',
      'oat milk latte',
      'hot drinks',
      'regular',
      'large',
    ]) {
      expect(row.words).toContain(expected);
    }
    expect(rowCount(db, 'menu_search')).toBe(1);
  });

  it('updates every item when a restaurant name or alias changes', () => {
    const {db, service} = setup();
    saveLatte(service, [{label: 'Regular'}]);
    saveLatte(service, [{label: 'Bottle'}], {name: 'Cold Brew'});

    saveLatte(service, [{slug: 'regular', label: 'Regular'}], {
      restaurant: {
        slug: 'blue-tokai',
        name: 'Blue Tokai Roasters',
        aliases: ['Blue Tokai'],
      },
    });
    const words = db
      .prepare(
        `SELECT item_id, words FROM menu_search
         WHERE item_id = 'menu:blue-tokai/cold-brew'`,
      )
      .get() as {item_id: string; words: string};
    expect(words.words).toContain('blue tokai roasters');
    expect(words.words).toContain('blue tokai');

    const byName = service.find({
      text: 'blue tokai roasters',
      wordGroups: [['blue'], ['tokai'], ['roasters']],
      mode: 'words',
      limit: 10,
    });
    expect(byName.some(food => food.food_key.includes('/cold-brew/'))).toBe(
      true,
    );
    const byAlias = service.find({
      text: 'blue tokai',
      wordGroups: [['blue'], ['tokai']],
      mode: 'words',
      limit: 10,
    });
    expect(byAlias.some(food => food.food_key.includes('/cold-brew/'))).toBe(
      true,
    );
  });

  it('reindexes an item when its own words change', () => {
    const {service} = setup();
    saveLatte(service, [{label: 'Regular'}]);
    expect(
      service.find({
        text: 'oat latte large',
        wordGroups: wordsOf('oat latte large').map(word => [word]),
        mode: 'words',
        limit: 10,
      }),
    ).toEqual([]);
    saveLatte(service, [{label: 'Regular'}, {label: 'Large'}]);
    const found = service.find({
      text: 'oat latte large',
      wordGroups: wordsOf('oat latte large').map(word => [word]),
      mode: 'words',
      limit: 10,
    });
    expect(found).toHaveLength(1);
    expect(found[0]?.name).toBe('Oat Latte (Large)');
  });
});

describe('view and list', () => {
  function seed(service: SqliteRestaurantService): MenuItem {
    const first = saveLatte(service, [{label: 'Regular'}, {label: 'Large'}], {
      restaurant: {name: 'Blue Tokai', aliases: ['BT']},
      aliases: ['Oat Milk Latte'],
      category: 'Coffee',
    });
    service.saveMenuItem(
      {
        restaurant: {name: 'Chai Point'},
        name: 'Masala Chai',
        aliases: ['Spiced Chai'],
        category: 'Tea',
        sizes: [{label: 'Cup'}],
      },
      TODAY,
    );
    return first;
  }

  it('views an item by item id and by full food key', () => {
    const {service} = setup();
    const item = seed(service);
    expect(service.view(item.id).id).toBe('menu:blue-tokai/oat-latte');
    const foodKey = sizeBySlug(item, 'regular').food.food_key;
    expect(service.view(foodKey).id).toBe(item.id);
    expect(() => service.view('menu:missing/item')).toThrow(CrumbError);
    expect(() => service.view('not-a-menu-id')).toThrow(CrumbError);
    expect(() => service.view('menu:blue-tokai/oat-latte/missing')).toThrow(
      CrumbError,
    );
  });

  it('lists by restaurant, item, alias and category with pagination', () => {
    const {service} = setup();
    seed(service);
    const all = service.list({
      include_deleted: false,
      limit: 25,
      offset: 0,
    });
    expect(all.total).toBe(2);
    expect(all.items).toHaveLength(2);

    const firstPage = service.list({
      include_deleted: false,
      limit: 1,
      offset: 0,
    });
    const secondPage = service.list({
      include_deleted: false,
      limit: 1,
      offset: 1,
    });
    expect(firstPage.total).toBe(2);
    expect(firstPage.items).toHaveLength(1);
    expect(secondPage.items).toHaveLength(1);
    expect(firstPage.items[0]?.id).not.toBe(secondPage.items[0]?.id);

    for (const text of ['blue', 'masala', 'spiced', 'bt', 'coffee']) {
      const page = service.list({
        text,
        include_deleted: false,
        limit: 25,
        offset: 0,
      });
      expect(page.total).toBe(1);
    }
    const none = service.list({
      text: 'no-such-word',
      include_deleted: false,
      limit: 25,
      offset: 0,
    });
    expect(none.total).toBe(0);
  });
});

describe('remove and restore', () => {
  it('sets active without deleting rows and returns whether it changed', () => {
    const {db, service} = setup();
    const item = saveLatte(service, [{label: 'Regular'}]);
    const before = rowCount(db, 'menu_items');
    expect(service.remove(item.id)).toBe(true);
    expect(service.remove(item.id)).toBe(false);
    expect(rowCount(db, 'menu_items')).toBe(before);
    const activeRow = db
      .prepare('SELECT active FROM menu_items WHERE id = 1')
      .get() as {active: number};
    expect(activeRow.active).toBe(0);
    expect(service.view(item.id).active).toBe(false);
    expect(
      service.find({
        text: 'oat latte',
        wordGroups: [['oat'], ['latte']],
        mode: 'words',
        limit: 10,
      }),
    ).toEqual([]);
    expect(
      getFood(service, sizeBySlug(item, 'regular').food.food_key).flags,
    ).toEqual(['deleted']);
    expect(
      service.list({include_deleted: false, limit: 25, offset: 0}).total,
    ).toBe(0);
    expect(
      service.list({include_deleted: true, limit: 25, offset: 0}).total,
    ).toBe(1);

    expect(service.restore(item.id)).toBe(true);
    expect(service.restore(item.id)).toBe(false);
    expect(service.view(item.id).active).toBe(true);
    expect(
      service.find({
        text: 'oat latte',
        wordGroups: [['oat'], ['latte']],
        mode: 'words',
        limit: 10,
      }),
    ).toHaveLength(1);
  });

  it('throws not_found for an unknown item', () => {
    const {service} = setup();
    for (const action of [
      () => service.remove('menu:no/item'),
      () => service.restore('menu:no/item'),
    ]) {
      expect(action).toThrow(CrumbError);
      try {
        action();
      } catch (error) {
        expect(error).toBeInstanceOf(CrumbError);
        if (error instanceof CrumbError) expect(error.code).toBe('not_found');
      }
    }
  });
});

describe('get as a FoodProvider', () => {
  it('maps one size to a FoodItem with provenance and aliases', () => {
    const {service} = setup();
    const item = saveLatte(
      service,
      [
        {
          label: 'Regular',
          grams: 300,
          nutrients: {kcal: 120, protein_g: 4},
          source: {
            kind: 'official',
            url: 'https://example.test/menu',
            checked_on: '2026-12-20',
          },
        },
      ],
      {
        aliases: ['Oat Milk Latte'],
      },
    );
    const key = sizeBySlug(item, 'regular').food.food_key;
    const food = getFood(service, key);
    expect(food.food_key).toBe(key);
    expect(food.kind).toBe('menu');
    expect(food.name).toBe('Oat Latte');
    expect(food.aliases).toEqual(['Oat Latte', 'Oat Milk Latte']);
    expect(food.brand).toBe('Blue Tokai');
    expect(food.basis).toBe('per_serving');
    expect(food.serving_grams).toBe(300);
    expect(food.nutrients).toMatchObject({
      kcal: 120,
      protein_g: 4,
      carbs_g: null,
      micros: {},
    });
    expect(food.estimate).toBe(false);
    expect(food.flags).toEqual([]);
    expect(food.source_note).toContain('official');
    expect(food.source_note).toContain('https://example.test/menu');
    expect(food.source_note).toContain('2026-12-20');
  });

  it('adds the size label to the name only when there are several sizes', () => {
    const {service} = setup();
    const item = saveLatte(service, [{label: 'Regular'}, {label: 'Large'}]);
    expect(
      getFood(service, sizeBySlug(item, 'regular').food.food_key).name,
    ).toBe('Oat Latte (Regular)');
    expect(getFood(service, sizeBySlug(item, 'large').food.food_key).name).toBe(
      'Oat Latte (Large)',
    );
  });

  it('does not treat ml as grams and marks estimates', () => {
    const {service} = setup();
    const item = saveLatte(service, [
      {label: 'Bottle', ml: 500, nutrients: {kcal: 20}},
    ]);
    const food = getFood(service, sizeBySlug(item, 'bottle').food.food_key);
    expect(food.serving_grams).toBeNull();
    expect(food.serving_weights).toEqual([]);
    expect(food.estimate).toBe(true);
  });

  it('returns null for an unknown or malformed food key', () => {
    const {service} = setup();
    expect(service.get('own:abc')).toBeNull();
    expect(service.get('menu:nope/item/size')).toBeNull();
    expect(service.get('menu:nope/item')).toBeNull();
    expect(service.get('menu:a/b/c/d')).toBeNull();
  });
});

function wordGroups(text: string): string[][] {
  return wordsOf(normalizeText(text)).map(word => [word]);
}

describe('find', () => {
  it('requires every word group and returns default sizes first', () => {
    const {service} = setup();
    saveLatte(service, [{label: 'Regular'}, {label: 'Large'}], {
      aliases: ['Oat Milk Latte'],
      category: 'Coffee',
    });
    const found = service.find({
      text: 'oat latte',
      wordGroups: wordGroups('oat latte'),
      mode: 'words',
      limit: 10,
    });
    expect(found.map(food => food.name)).toEqual([
      'Oat Latte (Regular)',
      'Oat Latte (Large)',
    ]);
    expect(
      service.find({
        text: 'oat chai',
        wordGroups: wordGroups('oat chai'),
        mode: 'words',
        limit: 10,
      }),
    ).toEqual([]);

    const synonym = service.find({
      text: 'oat latte',
      wordGroups: [['oat', 'barley'], ['latte']],
      mode: 'words',
      limit: 10,
    });
    expect(synonym).toHaveLength(2);
    expect(
      service.find({
        text: 'barley latte',
        wordGroups: [['barley', 'mocha'], ['latte']],
        mode: 'words',
        limit: 10,
      }),
    ).toEqual([]);
  });

  it('matches aliases, category, restaurant and size words', () => {
    const {service} = setup();
    saveLatte(service, [{label: 'Regular'}, {label: 'Large'}], {
      restaurant: {name: 'Blue Tokai', aliases: ['BT']},
      aliases: ['Oat Milk Latte'],
      category: 'Coffee',
    });
    for (const query of ['bt', 'coffee', 'oat milk latte']) {
      const found = service.find({
        text: query,
        wordGroups: wordGroups(query),
        mode: 'words',
        limit: 10,
      });
      expect(found.length).toBeGreaterThan(0);
    }
    const phrase = service.find({
      text: 'oat milk',
      wordGroups: [['oat milk']],
      mode: 'words',
      limit: 10,
    });
    expect(phrase[0]?.food_key).toContain('/oat-latte/');

    const bySize = service.find({
      text: 'oat latte regular',
      wordGroups: wordGroups('oat latte regular'),
      mode: 'words',
      limit: 10,
    });
    expect(bySize[0]?.name).toBe('Oat Latte (Regular)');
  });

  it('never throws for query syntax characters', () => {
    const {service} = setup();
    saveLatte(service, [{label: 'Regular'}]);
    expect(() =>
      service.find({
        text: 'latte* OR (',
        wordGroups: [['latte* OR (']],
        mode: 'words',
        limit: 10,
      }),
    ).not.toThrow();
    expect(
      service.find({
        text: 'latte* OR (',
        wordGroups: [['latte* OR (']],
        mode: 'words',
        limit: 10,
      }),
    ).toEqual([]);
    expect(() =>
      service.find({
        text: 'oat" AND NEAR(',
        wordGroups: [['oat"'], ['NEAR(']],
        mode: 'words',
        limit: 10,
      }),
    ).not.toThrow();
  });

  it('respects the limit and skips deleted items', () => {
    const {service} = setup();
    const item = saveLatte(service, [{label: 'Regular'}, {label: 'Large'}]);
    const limited = service.find({
      text: 'oat latte',
      wordGroups: wordGroups('oat latte'),
      mode: 'words',
      limit: 1,
    });
    expect(limited).toHaveLength(1);
    expect(limited[0]?.name).toBe('Oat Latte (Regular)');
    service.remove(item.id);
    expect(
      service.find({
        text: 'oat latte',
        wordGroups: wordGroups('oat latte'),
        mode: 'words',
        limit: 10,
      }),
    ).toEqual([]);
  });

  it('finds similar item and restaurant names in typo mode', () => {
    const {service} = setup();
    saveLatte(service, [{label: 'Regular'}, {label: 'Large'}]);
    const byItem = service.find({
      text: 'oat lattee',
      wordGroups: wordGroups('oat lattee'),
      mode: 'typo',
      limit: 10,
    });
    expect(byItem.map(food => food.name)).toEqual([
      'Oat Latte (Regular)',
      'Oat Latte (Large)',
    ]);
    const byRestaurant = service.find({
      text: 'blu tokai',
      wordGroups: wordGroups('blu tokai'),
      mode: 'typo',
      limit: 10,
    });
    expect(byRestaurant.length).toBeGreaterThan(0);
    expect(byRestaurant.every(food => food.brand === 'Blue Tokai')).toBe(true);
    expect(
      service.find({
        text: 'zzzzzz qqqqqq',
        wordGroups: wordGroups('zzzzzz qqqqqq'),
        mode: 'typo',
        limit: 10,
      }),
    ).toEqual([]);
  });
});

describe('importMenu', () => {
  it('uses the file source for sizes without one and updates on repeat', () => {
    const {db, service} = setup();
    const file: MenuFile = {
      restaurant: {name: 'Blue Tokai', aliases: ['BT']},
      source: {
        kind: 'official',
        url: 'https://example.test/menu',
        checked_on: '2026-12-20',
      },
      items: [
        {
          name: 'Oat Latte',
          sizes: [
            {label: 'Regular'},
            {
              label: 'Large',
              source: {kind: 'menu_photo', checked_on: '2026-12-21'},
            },
          ],
        },
        {name: 'Cold Brew', sizes: [{label: 'Bottle'}]},
      ],
    };
    const saved = service.importMenu(file, TODAY);
    expect(saved).toHaveLength(2);
    const latte = service.view('menu:blue-tokai/oat-latte');
    expect(sizeBySlug(latte, 'regular').source_kind).toBe('official');
    expect(sizeBySlug(latte, 'regular').checked_on).toBe('2026-12-20');
    expect(sizeBySlug(latte, 'large').source_kind).toBe('menu_photo');
    expect(sizeBySlug(latte, 'large').checked_on).toBe('2026-12-21');
    const coldBrew = service.view('menu:blue-tokai/cold-brew');
    expect(sizeBySlug(coldBrew, 'bottle').source_kind).toBe('official');
    expect(rowCount(db, 'sources')).toBe(2);

    service.importMenu(file, TODAY);
    expect(rowCount(db, 'menu_items')).toBe(2);
    expect(rowCount(db, 'menu_sizes')).toBe(3);
    expect(rowCount(db, 'sources')).toBe(2);
    expect(rowCount(db, 'menu_search')).toBe(2);
  });

  it('writes all items or none when one item is invalid', () => {
    const {db, service} = setup();
    const file: MenuFile = {
      restaurant: {name: 'Blue Tokai'},
      items: [
        {name: 'Oat Latte', sizes: [{label: 'Regular'}]},
        {name: '!!!', sizes: [{label: 'Large'}]},
      ],
    };
    expect(() => service.importMenu(file, TODAY)).toThrow(CrumbError);
    for (const table of [
      'restaurants',
      'menu_items',
      'menu_sizes',
      'sources',
      'menu_search',
    ]) {
      expect(rowCount(db, table)).toBe(0);
    }
  });
});

it('gives the other names of an item in a search result', () => {
  const service = new SqliteRestaurantService(memoryRestaurants());
  service.saveMenuItem(
    {
      restaurant: {name: 'Moon Cafe'},
      name: 'Oat Latte',
      aliases: ['Avena Latte'],
      sizes: [{label: 'Regular'}],
    },
    '2026-12-27',
  );
  const [found] = service.find({
    text: 'avena latte',
    wordGroups: [['avena'], ['latte']],
    mode: 'words',
    limit: 5,
  });
  expect(found?.aliases).toContain('Avena Latte');
});
