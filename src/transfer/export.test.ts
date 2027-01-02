import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  FIXED_NOW,
  FixedClock,
  memoryMain,
  memoryRestaurants,
} from '../../tests/fixtures/core.ts';
import {database0100} from '../../tests/fixtures/database_0_10_0.ts';
import {DEFAULT_USER_SETTINGS} from '../core/contracts/settings.ts';
import {migrate} from '../core/db/migrate.ts';
import {setupFlow} from '../core/flow/test_helpers.ts';
import {sumNutrients} from '../core/nutrition/nutrients.ts';
import {
  logFoodInputSchema,
  logWaterInputSchema,
  updateEntryInputSchema,
} from '../schemas/log.ts';
import {saveRecipeInputSchema} from '../schemas/recipes.ts';
import type {Nutrients} from '../schemas/common.ts';
import {readCsv} from './csv.ts';
import {exportAll} from './export.ts';
import {importHistory} from './import_history.ts';

const NOW = new Date(FIXED_NOW).toISOString();
const dirs: string[] = [];

function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'export-test-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

interface SeedOptions {
  readonly id: string;
  readonly foodDay: string;
  readonly eatenAt: string | null;
  readonly meal: string;
  readonly name: string;
  readonly amount: number | null;
  readonly unit: string | null;
  readonly grams: number | null;
  readonly kcal: number | null;
  readonly protein: number | null;
  readonly carbs: number | null;
  readonly fat: number | null;
  readonly fibre: number | null;
  readonly sugar: number | null;
  readonly sodium: number | null;
  readonly micros: string;
  readonly foodKey: string | null;
  readonly source: string;
  readonly exactWords: string | null;
  readonly flags: string;
  readonly importKey: string | null;
  readonly deleted: boolean;
}

function insertEntry(db: Database.Database, values: SeedOptions): void {
  db.prepare(
    `INSERT INTO log_entries
       (id, food_day, eaten_at, meal, name, amount, unit, grams, kcal,
        protein_g, carbs_g, fat_g, fibre_g, sugar_g, sodium_mg, micros_json,
        food_key, source, exact_words, flags_json, import_key, created_at,
        updated_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
       ?, ?, ?)`,
  ).run(
    values.id,
    values.foodDay,
    values.eatenAt,
    values.meal,
    values.name,
    values.amount,
    values.unit,
    values.grams,
    values.kcal,
    values.protein,
    values.carbs,
    values.fat,
    values.fibre,
    values.sugar,
    values.sodium,
    values.micros,
    values.foodKey,
    values.source,
    values.exactWords,
    values.flags,
    values.importKey,
    NOW,
    NOW,
    values.deleted ? NOW : null,
  );
}

function nutrientsJson(values: Partial<Nutrients>): string {
  return JSON.stringify({
    kcal: null,
    protein_g: null,
    carbs_g: null,
    fat_g: null,
    fibre_g: null,
    sugar_g: null,
    sodium_mg: null,
    micros: {},
    ...values,
  });
}

function seedMain(): Database.Database {
  const db = memoryMain();
  insertEntry(db, {
    id: 'entry:a000000001',
    foodDay: '2026-12-27',
    eatenAt: '2026-12-27T08:00:00+05:30',
    meal: 'breakfast',
    name: 'Dal Tadka',
    amount: 1,
    unit: 'katori',
    grams: 150,
    kcal: 250,
    protein: 12,
    carbs: 30,
    fat: 8,
    fibre: 4,
    sugar: 3,
    sodium: 500,
    micros: '{"iron_mg":2}',
    foodKey: 'demo:29',
    source: 'import',
    exactWords: 'dal',
    flags: '["macro_mismatch","from:demo"]',
    importKey: 'history:rec-1',
    deleted: false,
  });
  insertEntry(db, {
    id: 'entry:a000000002',
    foodDay: '2026-12-27',
    eatenAt: null,
    meal: 'lunch',
    name: 'Roti',
    amount: 2,
    unit: 'piece',
    grams: 70,
    kcal: null,
    protein: null,
    carbs: 30,
    fat: null,
    fibre: null,
    sugar: null,
    sodium: null,
    micros: '{}',
    foodKey: 'own:abcdefghij',
    source: 'own',
    exactWords: null,
    flags: '[]',
    importKey: 'history:rec-2',
    deleted: false,
  });
  insertEntry(db, {
    id: 'entry:a000000003',
    foodDay: '2026-12-27',
    eatenAt: null,
    meal: 'snack',
    name: 'Deleted Snack',
    amount: 1,
    unit: 'serving',
    grams: null,
    kcal: 999,
    protein: null,
    carbs: null,
    fat: null,
    fibre: null,
    sugar: null,
    sodium: null,
    micros: '{}',
    foodKey: null,
    source: 'stated',
    exactWords: null,
    flags: '[]',
    importKey: 'history:rec-deleted',
    deleted: true,
  });
  insertEntry(db, {
    id: 'entry:a000000004',
    foodDay: '2026-12-29',
    eatenAt: null,
    meal: 'dinner',
    name: 'Comma, Name',
    amount: null,
    unit: null,
    grams: null,
    kcal: 100,
    protein: 5,
    carbs: null,
    fat: null,
    fibre: null,
    sugar: null,
    sodium: null,
    micros: '{"zinc_mg":1}',
    foodKey: null,
    source: 'stated',
    exactWords: 'dinner',
    flags: '[]',
    importKey: null,
    deleted: false,
  });

  const insertWater = db.prepare(
    `INSERT INTO water_entries
       (id, food_day, eaten_at, ml, exact_words, created_at, updated_at,
        deleted_at)
     VALUES (?, ?, NULL, ?, 'water', ?, ?, ?)`,
  );
  insertWater.run('water:w000000001', '2026-12-27', 500, NOW, NOW, null);
  insertWater.run('water:w000000002', '2026-12-27', 200, NOW, NOW, NOW);
  insertWater.run('water:w000000003', '2026-12-28', 250, NOW, NOW, null);

  db.prepare(
    `INSERT INTO own_foods
       (id, name, aliases_json, brand, basis, serving_grams, nutrients_json,
        serving_weights_json, estimate, source_url, source_note, replaces,
        flags_json, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    'own:food000001',
    'Homemade Chutney',
    '["chutney","sauce"]',
    'Home',
    'per_100g',
    null,
    nutrientsJson({
      kcal: 95,
      protein_g: 2,
      carbs_g: 9,
      fat_g: 5,
      fibre_g: 1,
      sugar_g: 2,
      sodium_mg: 300,
    }),
    '[{"unit":"tbsp","grams":15}]',
    0,
    'https://example.test/chutney',
    'invented',
    'demo:1',
    '["dry_values","from:home"]',
    NOW,
    NOW,
    null,
  );
  db.prepare(
    `INSERT INTO own_foods
       (id, name, aliases_json, brand, basis, serving_grams, nutrients_json,
        serving_weights_json, estimate, source_url, source_note, replaces,
        flags_json, created_at, updated_at, deleted_at)
     VALUES (?, ?, '[]', NULL, 'per_100g', NULL, ?, '[]', 0, NULL, NULL, ?, ?,
       ?, ?, ?)`,
  ).run(
    'own:food000002',
    'Deleted Food',
    nutrientsJson({}),
    'demo:2',
    '["manual"]',
    NOW,
    NOW,
    NOW,
  );

  const insertRecipe = db.prepare(
    `INSERT INTO recipes
       (id, version, name, aliases_json, steps_json, prep_min, cook_min,
        servings, cooked_grams, tags_json, notes, source_url, created_at,
        updated_at, deleted_at)
     VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
  );
  insertRecipe.run(
    'recipe:r000000001',
    'Dal Bowl',
    '["dal bowl"]',
    '["Cook dal","Serve"]',
    5,
    10,
    2,
    400,
    '["quick"]',
    NOW,
    NOW,
    null,
  );
  insertRecipe.run(
    'recipe:r000000002',
    'Old Recipe',
    '[]',
    '[]',
    null,
    null,
    null,
    null,
    '[]',
    NOW,
    NOW,
    NOW,
  );

  const insertLine = db.prepare(
    `INSERT INTO ingredient_lines
       (id, recipe_id, meal_id, position, food_key, name, amount, unit, grams,
        state, note, nutrients_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  insertLine.run(
    'line:l000000001',
    'recipe:r000000001',
    null,
    0,
    'demo:29',
    'Dal Tadka',
    1,
    'katori',
    150,
    'cooked',
    null,
    nutrientsJson({
      kcal: 250,
      protein_g: 12,
      carbs_g: 30,
      fat_g: 8,
      fibre_g: 4,
      sugar_g: 3,
      sodium_mg: 500,
    }),
  );
  insertLine.run(
    'line:l000000002',
    'recipe:r000000001',
    null,
    1,
    'own:abcdefghij',
    'Roti',
    2,
    'piece',
    70,
    null,
    null,
    nutrientsJson({kcal: 200, protein_g: 6, carbs_g: 40, fat_g: 2}),
  );
  insertLine.run(
    'line:l000000003',
    'recipe:r000000002',
    null,
    0,
    null,
    'Deleted Line',
    1,
    null,
    null,
    null,
    null,
    nutrientsJson({}),
  );

  const insertMeal = db.prepare(
    `INSERT INTO saved_meals
       (id, version, name, aliases_json, notes, created_at, updated_at,
        deleted_at)
     VALUES (?, 1, ?, ?, ?, ?, ?, ?)`,
  );
  insertMeal.run(
    'meal:m000000001',
    'Usual Breakfast',
    '["breakfast"]',
    'quick',
    NOW,
    NOW,
    null,
  );
  insertMeal.run('meal:m000000002', 'Deleted Meal', '[]', null, NOW, NOW, NOW);
  insertLine.run(
    'line:l000000004',
    null,
    'meal:m000000001',
    0,
    'demo:29',
    'Dal Tadka',
    1,
    'katori',
    150,
    null,
    'warm',
    nutrientsJson({kcal: 250, protein_g: 12, carbs_g: 30, fat_g: 8}),
  );
  insertLine.run(
    'line:l000000005',
    null,
    'meal:m000000002',
    0,
    null,
    'Deleted Meal Line',
    1,
    null,
    null,
    null,
    null,
    nutrientsJson({}),
  );

  const insertLearned = db.prepare(
    `INSERT INTO learned_names
       (words, food_key, amount, unit, corrected, uses, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  insertLearned.run('dal tadka', 'demo:29', 1, 'katori', 1, 3, NOW);
  insertLearned.run('roti', 'demo:5', null, null, 0, 1, NOW);

  const insertGoal = db.prepare(
    `INSERT INTO goals (metric, kind, amount, start_date) VALUES (?, ?, ?, ?)`,
  );
  insertGoal.run('kcal', 'target', 2000, '2026-12-01');
  insertGoal.run('water_ml', 'minimum', 2000, '2026-12-01');
  insertGoal.run('protein_g', 'target', null, '2026-12-20');

  db.prepare(
    `INSERT INTO tokens (id, name, scope, hash, created_at)
     VALUES ('token:one', 'phone', 'write', 'TOKEN_SECRET_HASH_VALUE', ?)`,
  ).run(NOW);
  db.prepare(
    `INSERT INTO repeat_keys (key, call, request_hash, answer_json, created_at)
     VALUES ('REPEAT_KEY_SECRET', 'log_food', 'hash', '{}', ?)`,
  ).run(NOW);
  return db;
}

function addStatus(
  db: Database.Database,
  foodDay: string,
  status: string,
): void {
  db.prepare(
    'INSERT INTO day_status (food_day, status, updated_at) VALUES (?, ?, ?)',
  ).run(foodDay, status, NOW);
}

function seedRestaurants(): Database.Database {
  const db = memoryRestaurants();
  db.prepare(
    `INSERT INTO sources (id, kind, url, note, checked_on)
     VALUES (1, 'official', 'https://example.test/menu', 'menu', '2026-12-01')`,
  ).run();
  db.prepare(
    `INSERT INTO restaurants (id, slug, name)
     VALUES (1, 'blue-tokai', 'Blue Tokai')`,
  ).run();
  db.prepare(
    `INSERT INTO restaurant_aliases (alias, restaurant_id) VALUES ('BT', 1)`,
  ).run();
  db.prepare(
    `INSERT INTO menu_items (id, restaurant_id, slug, name, category, allergens,
       active)
     VALUES (1, 1, 'latte', 'Latte', 'coffee', NULL, 1)`,
  ).run();
  db.prepare(
    `INSERT INTO menu_item_aliases (item_id, alias) VALUES (1, 'cafe latte')`,
  ).run();
  db.prepare(
    `INSERT INTO menu_sizes
       (id, item_id, slug, label, is_default, grams, ml, kcal, protein_g,
        carbs_g, fat_g, fibre_g, sugar_g, sodium_mg, price_inr, source_id)
     VALUES (1, 1, 'regular', 'Regular', 1, 300, 250, 120, 6, 12, 5, NULL,
       10, NULL, 250, 1)`,
  ).run();
  return db;
}

function tableRows(text: string): {
  header: string[];
  rows: Record<string, string>[];
} {
  const [header = [], ...data] = readCsv(text);
  return {
    header,
    rows: data.map(row => {
      const item: Record<string, string> = {};
      header.forEach((name, index) => {
        item[name] = row[index] ?? '';
      });
      return item;
    }),
  };
}

function liveDayTotals(db: Database.Database): Map<
  string,
  {
    kcal: number | null;
    protein: number | null;
    carbs: number | null;
    fat: number | null;
  }
> {
  const rows = db
    .prepare(
      `SELECT food_day, name, kcal, protein_g, carbs_g, fat_g
       FROM log_entries WHERE deleted_at IS NULL ORDER BY rowid`,
    )
    .all() as {
    food_day: string;
    name: string;
    kcal: number | null;
    protein_g: number | null;
    carbs_g: number | null;
    fat_g: number | null;
  }[];
  const byDay = new Map<string, {name: string; nutrients: Nutrients}[]>();
  for (const row of rows) {
    const list = byDay.get(row.food_day) ?? [];
    list.push({
      name: row.name,
      nutrients: {
        kcal: row.kcal,
        protein_g: row.protein_g,
        carbs_g: row.carbs_g,
        fat_g: row.fat_g,
        fibre_g: null,
        sugar_g: null,
        sodium_mg: null,
        micros: {},
      },
    });
    byDay.set(row.food_day, list);
  }
  const result = new Map<
    string,
    {
      kcal: number | null;
      protein: number | null;
      carbs: number | null;
      fat: number | null;
    }
  >();
  for (const [day, lines] of byDay) {
    const total = sumNutrients(lines).nutrients;
    result.set(day, {
      kcal: total.kcal,
      protein: total.protein_g,
      carbs: total.carbs_g,
      fat: total.fat_g,
    });
  }
  return result;
}

describe('exportAll', () => {
  it('writes live food rows, daily totals and a complete marked JSON export', () => {
    const db = seedMain();
    const restaurants = seedRestaurants();
    const dir = makeDir();
    exportAll({main: db, restaurants, dir});

    expect(fs.readdirSync(dir).sort()).toEqual([
      'crumb.json',
      'daily.csv',
      'food.csv',
    ]);

    const food = tableRows(fs.readFileSync(path.join(dir, 'food.csv'), 'utf8'));
    expect(food.header).toEqual([
      'date',
      'meal',
      'name',
      'quantity',
      'unit',
      'grams',
      'kcal',
      'protein',
      'carbs',
      'fat',
      'fibre',
      'sugar',
      'sodium',
      'source',
      'food_ref',
      'flags',
      'record_id',
      'micros',
      'words',
      'id',
      'eaten_at',
      'partial',
      'time_assumed',
    ]);
    expect(food.rows.map(row => row['name'])).toEqual([
      'Dal Tadka',
      'Roti',
      'Comma, Name',
    ]);
    const dal = food.rows.find(row => row['record_id'] === 'rec-1');
    if (dal === undefined) throw new Error('missing exported dal row');
    expect(dal['date']).toBe('2026-12-27');
    expect(dal['meal']).toBe('breakfast');
    expect(dal['quantity']).toBe('1');
    expect(dal['unit']).toBe('katori');
    expect(dal['grams']).toBe('150');
    expect(dal['kcal']).toBe('250');
    expect(dal['protein']).toBe('12');
    expect(dal['carbs']).toBe('30');
    expect(dal['fat']).toBe('8');
    expect(dal['fibre']).toBe('4');
    expect(dal['sugar']).toBe('3');
    expect(dal['sodium']).toBe('500');
    expect(dal['source']).toBe('import');
    expect(dal['food_ref']).toBe('demo:29');
    expect(JSON.parse(dal['flags'] ?? '')).toEqual([
      'macro_mismatch',
      'from:demo',
    ]);
    expect(JSON.parse(dal['micros'] ?? '')).toEqual({iron_mg: 2});
    expect(dal['words']).toBe('dal');
    expect(dal['id']).toBe('entry:a000000001');
    expect(dal['eaten_at']).toBe('2026-12-27T08:00:00+05:30');

    const roti = food.rows.find(row => row['record_id'] === 'rec-2');
    expect(roti?.['kcal']).toBe('');
    expect(roti?.['protein']).toBe('');
    expect(roti?.['food_ref']).toBe('own:abcdefghij');
    const manual = food.rows.find(
      row => row['record_id'] === 'entry:a000000004',
    );
    expect(manual?.['name']).toBe('Comma, Name');
    expect(manual?.['kcal']).toBe('100');
    expect(manual?.['carbs']).toBe('');

    const daily = tableRows(
      fs.readFileSync(path.join(dir, 'daily.csv'), 'utf8'),
    );
    expect(daily.header).toEqual([
      'food_day',
      'entry_count',
      'kcal',
      'protein_g',
      'carbs_g',
      'fat_g',
      'fibre_g',
      'sugar_g',
      'sodium_mg',
      'water_ml',
      'missing',
      'status',
    ]);
    const day27 = daily.rows.find(row => row['food_day'] === '2026-12-27');
    expect(day27).toMatchObject({
      entry_count: '2',
      kcal: '250',
      protein_g: '12',
      carbs_g: '60',
      fat_g: '8',
      fibre_g: '4',
      sugar_g: '3',
      sodium_mg: '500',
      water_ml: '500',
      missing: 'kcal,protein_g,fat_g,fibre_g,sugar_g,sodium_mg',
    });
    const day28 = daily.rows.find(row => row['food_day'] === '2026-12-28');
    expect(day28).toMatchObject({
      entry_count: '0',
      kcal: '',
      water_ml: '250',
      missing: '',
    });
    const day29 = daily.rows.find(row => row['food_day'] === '2026-12-29');
    expect(day29).toMatchObject({
      entry_count: '1',
      kcal: '100',
      protein_g: '5',
      carbs_g: '',
      missing: 'carbs_g,fat_g,fibre_g,sugar_g,sodium_mg',
    });

    const crumb = JSON.parse(
      fs.readFileSync(path.join(dir, 'crumb.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(Object.keys(crumb).sort()).toEqual([
      'day_status',
      'entries',
      'entry_versions',
      'goals',
      'image_links',
      'images',
      'import_ids',
      'learned_names',
      'own_foods',
      'recipes',
      'restaurants',
      'saved_meals',
      'settings',
      'water',
    ]);
    expect(crumb).not.toHaveProperty('tokens');
    expect(crumb).not.toHaveProperty('repeat_keys');
    const crumbText = JSON.stringify(crumb);
    expect(crumbText).not.toContain('TOKEN_SECRET_HASH_VALUE');
    expect(crumbText).not.toContain('REPEAT_KEY_SECRET');

    const entries = crumb['entries'] as Record<string, unknown>[];
    expect(entries).toHaveLength(4);
    const deletedEntry = entries.find(
      entry => entry['name'] === 'Deleted Snack',
    );
    expect(deletedEntry?.['deleted']).toBe(true);
    expect(deletedEntry?.['deleted_at']).toBe(NOW);
    expect(deletedEntry?.['import_key']).toBe('history:rec-deleted');
    expect(
      entries.find(entry => entry['id'] === 'entry:a000000001')?.['deleted'],
    ).toBe(false);

    const water = crumb['water'] as Record<string, unknown>[];
    expect(water).toHaveLength(3);
    expect(
      water.find(row => row['id'] === 'water:w000000002')?.['deleted'],
    ).toBe(true);

    const ownFoods = crumb['own_foods'] as Record<string, unknown>[];
    const chutney = ownFoods.find(row => row['id'] === 'own:food000001');
    expect(chutney?.['aliases']).toEqual(['chutney', 'sauce']);
    expect(chutney?.['deleted']).toBe(false);
    expect(chutney?.['replaces']).toBe('demo:1');
    expect(chutney?.['flags']).toEqual(['dry_values', 'from:home']);
    expect((chutney?.['nutrients'] as Record<string, unknown>)['kcal']).toBe(
      95,
    );
    expect(chutney?.['serving_weights']).toEqual([{unit: 'tbsp', grams: 15}]);
    const deletedOwn = ownFoods.find(row => row['id'] === 'own:food000002');
    expect(deletedOwn?.['deleted']).toBe(true);
    expect(deletedOwn?.['replaces']).toBe('demo:2');
    expect(deletedOwn?.['flags']).toEqual(['manual']);

    const recipes = crumb['recipes'] as Record<string, unknown>[];
    const dalBowl = recipes.find(row => row['id'] === 'recipe:r000000001');
    expect(dalBowl?.['deleted']).toBe(false);
    expect((dalBowl?.['ingredients'] as unknown[]).length).toBe(2);
    expect(
      (dalBowl?.['total'] as Record<string, unknown>)['nutrients'],
    ).toMatchObject({kcal: 450, protein_g: 18, carbs_g: 70, fat_g: 10});
    expect((dalBowl?.['per_serving'] as Record<string, unknown>)['kcal']).toBe(
      225,
    );
    expect(dalBowl?.['total_min']).toBe(15);
    const oldRecipe = recipes.find(row => row['id'] === 'recipe:r000000002');
    expect(oldRecipe?.['deleted']).toBe(true);
    expect((oldRecipe?.['ingredients'] as unknown[]).length).toBe(1);

    const meals = crumb['saved_meals'] as Record<string, unknown>[];
    const usual = meals.find(row => row['id'] === 'meal:m000000001');
    expect(usual?.['deleted']).toBe(false);
    expect((usual?.['items'] as unknown[]).length).toBe(1);
    expect(
      (usual?.['total'] as Record<string, unknown>)['nutrients'],
    ).toMatchObject({kcal: 250});
    expect(
      meals.find(row => row['id'] === 'meal:m000000002')?.['deleted'],
    ).toBe(true);

    const learned = crumb['learned_names'] as Record<string, unknown>[];
    expect(learned).toEqual([
      {
        words: 'dal tadka',
        food_key: 'demo:29',
        amount: 1,
        unit: 'katori',
        corrected: true,
        uses: 3,
        updated_at: NOW,
      },
      {
        words: 'roti',
        food_key: 'demo:5',
        amount: null,
        unit: null,
        corrected: false,
        uses: 1,
        updated_at: NOW,
      },
    ]);
    const goals = crumb['goals'] as Record<string, unknown>[];
    expect(goals).toHaveLength(3);
    expect(
      goals.find(goal => goal['metric'] === 'protein_g')?.['amount'],
    ).toBeNull();

    const restaurantData = crumb['restaurants'] as Record<string, unknown>;
    const restaurantRows = restaurantData['restaurants'] as Record<
      string,
      unknown
    >[];
    expect(restaurantRows[0]).toMatchObject({
      slug: 'blue-tokai',
      name: 'Blue Tokai',
      aliases: ['BT'],
    });
    const menuItems = restaurantData['menu_items'] as Record<string, unknown>[];
    expect(menuItems[0]).toMatchObject({
      slug: 'latte',
      active: true,
      aliases: ['cafe latte'],
    });
    const menuSizes = restaurantData['menu_sizes'] as Record<string, unknown>[];
    expect(menuSizes[0]).toMatchObject({label: 'Regular', is_default: true});
  });

  it('writes headers and empty arrays for an empty database', () => {
    const db = memoryMain();
    const dir = makeDir();
    exportAll({main: db, dir});
    const food = tableRows(fs.readFileSync(path.join(dir, 'food.csv'), 'utf8'));
    const daily = tableRows(
      fs.readFileSync(path.join(dir, 'daily.csv'), 'utf8'),
    );
    const crumb = JSON.parse(
      fs.readFileSync(path.join(dir, 'crumb.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(food.header[0]).toBe('date');
    expect(food.rows).toEqual([]);
    expect(daily.header[0]).toBe('food_day');
    expect(daily.rows).toEqual([]);
    expect(crumb['entries']).toEqual([]);
    expect(crumb['water']).toEqual([]);
    expect(crumb['own_foods']).toEqual([]);
    expect(crumb['recipes']).toEqual([]);
    expect(crumb['saved_meals']).toEqual([]);
    expect(crumb['learned_names']).toEqual([]);
    expect(crumb['goals']).toEqual([]);
    expect(crumb['day_status']).toEqual([]);
    expect(crumb['settings']).toEqual(DEFAULT_USER_SETTINGS);
    expect(crumb['import_ids']).toEqual([]);
  });

  it('exports import IDs with their rows in position order', () => {
    const db = memoryMain();
    db.prepare(
      'INSERT INTO import_ids (client_id, entry_hash, created_at) VALUES (?, ?, ?)',
    ).run('client-2', 'hash-2', NOW);
    db.prepare(
      'INSERT INTO import_ids (client_id, entry_hash, created_at) VALUES (?, ?, ?)',
    ).run('client-1', 'hash-1', NOW);
    const addRow = db.prepare(
      'INSERT INTO import_rows (client_id, row_id, position) VALUES (?, ?, ?)',
    );
    addRow.run('client-1', 'entry:b', 1);
    addRow.run('client-1', 'entry:a', 0);
    addRow.run('client-2', 'water:c', 0);
    const dir = makeDir();
    exportAll({main: db, dir});
    const crumb = JSON.parse(
      fs.readFileSync(path.join(dir, 'crumb.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(crumb['import_ids']).toEqual([
      {
        client_id: 'client-1',
        entry_hash: 'hash-1',
        created_at: NOW,
        row_ids: ['entry:a', 'entry:b'],
      },
      {
        client_id: 'client-2',
        entry_hash: 'hash-2',
        created_at: NOW,
        row_ids: ['water:c'],
      },
    ]);
  });

  it('exports the settings row and the source fields of a log entry', () => {
    const db = seedMain();
    const mealTimes = [
      {time: '06:00', meal: 'breakfast'},
      {time: '00:00', meal: 'snack'},
    ];
    db.prepare(
      'INSERT INTO settings (id, meal_times_json, day_start, updated_at) VALUES (1, ?, ?, ?)',
    ).run(JSON.stringify(mealTimes), '04:30', NOW);
    db.prepare(
      'UPDATE log_entries SET logged_from = ?, log_group = ? WHERE id = ?',
    ).run('meal:testmeal01', 'group12345', 'entry:a000000001');
    const dir = makeDir();
    exportAll({main: db, dir});
    const crumb = JSON.parse(
      fs.readFileSync(path.join(dir, 'crumb.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(crumb['settings']).toEqual({
      meal_times: mealTimes,
      day_start: '04:30',
    });
    const entries = crumb['entries'] as Record<string, unknown>[];
    expect(
      entries.find(entry => entry['id'] === 'entry:a000000001'),
    ).toMatchObject({
      logged_from: 'meal:testmeal01',
      log_group: 'group12345',
    });
    expect(
      entries.find(entry => entry['id'] === 'entry:a000000002'),
    ).toMatchObject({logged_from: null, log_group: null});
  });

  it('exports every image row and its links', () => {
    const db = seedMain();
    const addImage = db.prepare(
      `INSERT INTO images
         (id, width, height, bytes, caption, created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    addImage.run('image:img0000001', 100, 200, 3000, 'Cover', NOW, NOW, null);
    addImage.run('image:img0000002', 50, 60, 700, null, NOW, NOW, NOW);
    db.prepare(
      'INSERT INTO image_links (target_id, image_id, position) VALUES (?, ?, ?)',
    ).run('entry:a000000001', 'image:img0000001', 0);
    const dir = makeDir();
    exportAll({main: db, dir, imagesDir: path.join(dir, 'images')});
    const crumb = JSON.parse(
      fs.readFileSync(path.join(dir, 'crumb.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(crumb['images']).toEqual([
      {
        id: 'image:img0000001',
        width: 100,
        height: 200,
        bytes: 3000,
        caption: 'Cover',
        deleted: false,
        deleted_at: null,
        created_at: NOW,
        updated_at: NOW,
      },
      {
        id: 'image:img0000002',
        width: 50,
        height: 60,
        bytes: 700,
        caption: null,
        deleted: true,
        deleted_at: NOW,
        created_at: NOW,
        updated_at: NOW,
      },
    ]);
    expect(crumb['image_links']).toEqual([
      {
        target_id: 'entry:a000000001',
        image_id: 'image:img0000001',
        position: 0,
      },
    ]);
  });

  it('omits restaurant data when no restaurant database is passed', () => {
    const db = seedMain();
    const dir = path.join(makeDir(), 'nested', 'out');
    exportAll({main: db, dir});
    const crumb = JSON.parse(
      fs.readFileSync(path.join(dir, 'crumb.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(crumb).not.toHaveProperty('restaurants');
    expect(fs.readdirSync(dir).sort()).toEqual([
      'crumb.json',
      'daily.csv',
      'food.csv',
    ]);
  });

  it('writes the status that applies and a row for each fast day', () => {
    const db = seedMain();
    // Food on 27 and 29. Water on 27 and 28. Only deleted food on 26.
    insertEntry(db, {
      id: 'entry:a000000005',
      foodDay: '2026-12-26',
      eatenAt: null,
      meal: 'lunch',
      name: 'Removed Lunch',
      amount: 1,
      unit: 'serving',
      grams: null,
      kcal: 400,
      protein: 10,
      carbs: 50,
      fat: 15,
      fibre: 5,
      sugar: 4,
      sodium: 600,
      micros: '{}',
      foodKey: null,
      source: 'stated',
      exactWords: null,
      flags: '[]',
      importKey: null,
      deleted: true,
    });
    addStatus(db, '2026-12-23', 'complete');
    addStatus(db, '2026-12-24', 'incomplete');
    addStatus(db, '2026-12-25', 'fast');
    addStatus(db, '2026-12-26', 'fast');
    addStatus(db, '2026-12-27', 'fast');
    addStatus(db, '2026-12-28', 'fast');
    addStatus(db, '2026-12-29', 'complete');
    const dir = makeDir();
    exportAll({main: db, dir});

    const daily = tableRows(
      fs.readFileSync(path.join(dir, 'daily.csv'), 'utf8'),
    );
    expect(daily.header.at(-1)).toBe('status');
    // 23 has `complete` without food, so it has no status and no row.
    expect(daily.rows.map(row => [row['food_day'], row['status']])).toEqual([
      ['2026-12-24', 'incomplete'],
      ['2026-12-25', 'fast'],
      ['2026-12-26', 'fast'],
      ['2026-12-27', ''],
      ['2026-12-28', 'fast'],
      ['2026-12-29', 'complete'],
    ]);
    const zeros = {
      entry_count: '0',
      kcal: '0',
      protein_g: '0',
      carbs_g: '0',
      fat_g: '0',
      fibre_g: '0',
      sugar_g: '0',
      sodium_mg: '0',
      missing: '',
    };
    expect(daily.rows[0]).toMatchObject({
      entry_count: '0',
      kcal: '',
      sodium_mg: '',
      water_ml: '',
      missing: '',
    });
    expect(daily.rows[1]).toMatchObject({...zeros, water_ml: ''});
    expect(daily.rows[2]).toMatchObject({...zeros, water_ml: ''});
    expect(daily.rows[3]).toMatchObject({entry_count: '2', kcal: '250'});
    expect(daily.rows[4]).toMatchObject({...zeros, water_ml: '250'});
  });

  it('writes each stored day status and the maximum of a range goal', () => {
    const db = seedMain();
    // Food is logged on 27, so `fast` does not apply. The row stays.
    addStatus(db, '2026-12-27', 'fast');
    addStatus(db, '2026-12-23', 'complete');
    db.prepare(
      `INSERT INTO goals (metric, kind, amount, amount_max, start_date)
       VALUES ('fat_g', 'range', 40, 70, '2026-12-05')`,
    ).run();
    const dir = makeDir();
    exportAll({main: db, dir});

    const crumb = JSON.parse(
      fs.readFileSync(path.join(dir, 'crumb.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(crumb['day_status']).toEqual([
      {food_day: '2026-12-23', status: 'complete', version: 1, updated_at: NOW},
      {food_day: '2026-12-27', status: 'fast', version: 1, updated_at: NOW},
    ]);
    const goals = crumb['goals'] as Record<string, unknown>[];
    expect(goals.find(goal => goal['metric'] === 'fat_g')).toEqual({
      metric: 'fat_g',
      kind: 'range',
      amount: 40,
      amount_max: 70,
      start_date: '2026-12-05',
    });
    expect(goals.find(goal => goal['metric'] === 'kcal')?.['amount_max']).toBe(
      null,
    );
  });

  it('writes temporary files and renames all three files', () => {
    const db = seedMain();
    const dir = makeDir();
    const rename = vi.spyOn(fs, 'renameSync');
    try {
      exportAll({main: db, dir});
      expect(rename.mock.calls).toHaveLength(3);
      for (const [from, to] of rename.mock.calls) {
        const source = String(from);
        const target = String(to);
        expect(source).not.toBe(target);
        expect(path.dirname(source)).toBe(dir);
        expect(path.dirname(target)).toBe(dir);
        expect(path.basename(source)).toContain('.tmp');
      }
    } finally {
      rename.mockRestore();
    }
    expect(fs.readdirSync(dir).filter(name => name.includes('.tmp'))).toEqual(
      [],
    );
  });

  it('exports groups, links, the import key and partial values', () => {
    const {app, main} = setupFlow();
    const {recipe} = app.saveRecipe(
      saveRecipeInputSchema.parse({
        name: 'Test Pie',
        servings: 1,
        import_key: 'note-1',
        links: [{url: 'https://example.com/video'}],
        ingredients: [
          {name: 'Beans', group: 'Filling', nutrients: {kcal: 300}},
          {name: 'Yogurt'},
        ],
      }),
    );
    app.logFood(
      logFoodInputSchema.parse({
        items: [{food_key: recipe.id}],
        food_day: '2026-12-26',
        meal: 'lunch',
      }),
    );
    const dir = makeDir();
    exportAll({main, dir});
    const read = (name: string) =>
      fs.readFileSync(path.join(dir, name), 'utf8');
    const kcal = {kcal: 300, partial: ['kcal']};
    expect(JSON.parse(read('crumb.json'))).toMatchObject({
      recipes: [
        {
          import_key: 'note-1',
          links: [{url: 'https://example.com/video', title: null}],
          per_serving: kcal,
        },
      ],
    });
    expect(read('crumb.json')).toContain('"group": "Filling"');
    const [header = [], row = []] = readCsv(read('daily.csv'));
    expect(row[header.indexOf('missing')]).toContain('kcal');

    const empty = memoryMain();
    const report = importHistory({
      db: empty,
      csv: read('food.csv'),
      clock: new FixedClock(),
    });
    expect(report.added).toBe(1);
    expect(
      empty.prepare('SELECT partial_json FROM log_entries').pluck().get(),
    ).toBe('["kcal"]');
  });

  it('exports the call that made an entry and the mark of each line', () => {
    const {app, main} = setupFlow();
    const {recipe} = app.saveRecipe(
      saveRecipeInputSchema.parse({
        name: 'Test Pie',
        servings: 1,
        ingredients: [
          {name: 'Beans', estimate: true, nutrients: {kcal: 300}},
          {name: 'Yogurt'},
        ],
      }),
    );
    app.logFood(
      logFoodInputSchema.parse({
        items: [{food_key: recipe.id}],
        repeat_key: 'food-1',
      }),
    );
    const {entry} = app.logWater(
      logWaterInputSchema.parse({
        amount: 1,
        unit: 'glass',
        repeat_key: 'water-1',
      }),
    );
    app.updateEntry(
      updateEntryInputSchema.parse({id: entry.id, amount: 2, unit: 'glass'}),
    );
    const dir = makeDir();
    exportAll({main, dir});
    const crumb: unknown = JSON.parse(
      fs.readFileSync(path.join(dir, 'crumb.json'), 'utf8'),
    );
    const food = {repeat_key: 'food-1', item: 0};
    const water = {repeat_key: 'water-1', item: 0};
    expect(crumb).toMatchObject({
      entries: [{made_by: food}],
      water: [{made_by: water}],
      entry_versions: [{entry_id: entry.id, entry: {made_by: water}}],
      recipes: [{ingredients: [{estimate: true}, {estimate: false}]}],
    });
  });

  it('exports null and false for the rows of an old database', () => {
    const db = database0100();
    migrate(db, 'main');
    const dir = makeDir();
    exportAll({main: db, dir});
    const crumb = JSON.parse(
      fs.readFileSync(path.join(dir, 'crumb.json'), 'utf8'),
    ) as {
      entries: {made_by: unknown}[];
      water: {made_by: unknown}[];
      entry_versions: {entry: {made_by: unknown}}[];
      recipes: {ingredients: {estimate: unknown}[]}[];
      saved_meals: {items: {estimate: unknown}[]}[];
    };
    const entries = [
      ...crumb.entries,
      ...crumb.water,
      ...crumb.entry_versions.map(version => version.entry),
    ];
    // The old versions have no made_by columns in their rows.
    expect(crumb.entry_versions.length).toBeGreaterThan(0);
    expect(new Set(entries.map(entry => entry.made_by))).toEqual(
      new Set([null]),
    );
    const lines = [
      ...crumb.recipes.flatMap(recipe => recipe.ingredients),
      ...crumb.saved_meals.flatMap(meal => meal.items),
    ];
    expect(new Set(lines.map(line => line.estimate))).toEqual(new Set([false]));
    db.close();
  });

  it('round-trips food.csv into an empty database with the same day totals', () => {
    const original = seedMain();
    const dir = makeDir();
    exportAll({main: original, dir});
    const csv = fs.readFileSync(path.join(dir, 'food.csv'), 'utf8');
    const empty = memoryMain();
    const report = importHistory({
      db: empty,
      csv,
      clock: new FixedClock(),
    });

    expect(report.bad_rows).toEqual([]);
    expect(report.added).toBe(3);
    expect(report.day_totals).toEqual([]);
    expect(liveDayTotals(empty)).toEqual(liveDayTotals(original));

    const imported = empty
      .prepare(
        `SELECT name, kcal, protein_g, carbs_g, fat_g, food_key, flags_json,
           micros_json
         FROM log_entries ORDER BY food_day, rowid`,
      )
      .all() as {
      name: string;
      kcal: number | null;
      protein_g: number | null;
      carbs_g: number | null;
      fat_g: number | null;
      food_key: string | null;
      flags_json: string;
      micros_json: string;
    }[];
    expect(imported.map(row => row.name)).toEqual([
      'Dal Tadka',
      'Roti',
      'Comma, Name',
    ]);
    expect(imported.find(row => row.name === 'Roti')?.kcal).toBeNull();
    expect(
      imported.find(row => row.name === 'Comma, Name')?.carbs_g,
    ).toBeNull();
    expect(imported.find(row => row.name === 'Dal Tadka')?.food_key).toBe(
      'demo:29',
    );
    expect(imported.find(row => row.name === 'Roti')?.food_key).toBe(
      'own:abcdefghij',
    );
    expect(
      JSON.parse(
        imported.find(row => row.name === 'Dal Tadka')?.micros_json ?? '',
      ),
    ).toEqual({iron_mg: 2});
  });
});

describe('exportAll file modes', () => {
  it('writes files that only the owner can read', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crumb-export-'));
    try {
      const dir = path.join(root, 'out');
      exportAll({main: memoryMain(), dir});
      expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
      const files = fs.readdirSync(dir);
      expect(files).toHaveLength(3);
      for (const file of files) {
        expect(fs.statSync(path.join(dir, file)).mode & 0o777).toBe(0o600);
      }
    } finally {
      fs.rmSync(root, {recursive: true, force: true});
    }
  });
});

describe('exportAll images', () => {
  it('writes only the large WebP file of each live image and returns counts', () => {
    const db = memoryMain();
    const addImage = db.prepare(
      `INSERT INTO images
         (id, width, height, bytes, caption, created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    addImage.run('image:live000001', 100, 200, 3000, 'Live', NOW, NOW, null);
    addImage.run('image:deleted001', 50, 60, 700, null, NOW, NOW, NOW);
    addImage.run('image:live000002', 20, 30, 400, null, NOW, NOW, null);

    const root = makeDir();
    const source = path.join(root, 'source-images');
    const out = path.join(root, 'out');
    fs.mkdirSync(source, {recursive: true});
    fs.writeFileSync(path.join(source, 'live000001.webp'), 'large-live');
    fs.writeFileSync(
      path.join(source, 'live000001.preview.webp'),
      'preview-live',
    );
    fs.writeFileSync(path.join(source, 'deleted001.webp'), 'large-deleted');

    const result = exportAll({main: db, dir: out, imagesDir: source});
    expect(result).toEqual({imagesWritten: 1, imagesMissing: 1});
    const imagesDir = path.join(out, 'images');
    expect(fs.readdirSync(imagesDir)).toEqual(['live000001.webp']);
    expect(
      fs.readFileSync(path.join(imagesDir, 'live000001.webp'), 'utf8'),
    ).toBe('large-live');
    expect(fs.statSync(imagesDir).mode & 0o777).toBe(0o700);
    expect(
      fs.statSync(path.join(imagesDir, 'live000001.webp')).mode & 0o777,
    ).toBe(0o600);
  });

  it('copies an image to a temporary name and then renames it', () => {
    const db = memoryMain();
    db.prepare(
      `INSERT INTO images
         (id, width, height, bytes, caption, created_at, updated_at, deleted_at)
       VALUES (?, 10, 20, 30, NULL, ?, ?, NULL)`,
    ).run('image:temp000001', NOW, NOW);
    const root = makeDir();
    const source = path.join(root, 'source');
    const out = path.join(root, 'out');
    fs.mkdirSync(source, {recursive: true});
    fs.writeFileSync(path.join(source, 'temp000001.webp'), 'temp-image');
    const rename = vi.spyOn(fs, 'renameSync');
    try {
      const result = exportAll({main: db, dir: out, imagesDir: source});
      expect(result.imagesWritten).toBe(1);
      const calls = rename.mock.calls.filter(
        ([, to]) => path.dirname(String(to)) === path.join(out, 'images'),
      );
      expect(calls).toHaveLength(1);
      const call = calls[0];
      if (call === undefined) throw new Error('No image rename call.');
      expect(String(call[0])).toContain('.tmp');
      expect(path.dirname(String(call[0]))).toBe(path.join(out, 'images'));
      expect(path.basename(String(call[1]))).toBe('temp000001.webp');
    } finally {
      rename.mockRestore();
    }
    expect(
      fs
        .readdirSync(path.join(out, 'images'))
        .filter(name => name.includes('.tmp')),
    ).toEqual([]);
  });

  it('does not remove files in an existing export folder', () => {
    const db = memoryMain();
    db.prepare(
      `INSERT INTO images
         (id, width, height, bytes, caption, created_at, updated_at, deleted_at)
       VALUES (?, 10, 20, 30, NULL, ?, ?, NULL)`,
    ).run('image:new0000001', NOW, NOW);
    const root = makeDir();
    const source = path.join(root, 'source');
    const out = path.join(root, 'out');
    fs.mkdirSync(source, {recursive: true});
    fs.writeFileSync(path.join(source, 'new0000001.webp'), 'new-image');
    fs.mkdirSync(path.join(out, 'images'), {recursive: true});
    fs.writeFileSync(path.join(out, 'keep.txt'), 'keep');
    fs.writeFileSync(path.join(out, 'images', 'keep.webp'), 'keep-image');
    fs.writeFileSync(path.join(out, 'images', 'old.webp'), 'old-image');

    exportAll({main: db, dir: out, imagesDir: source});
    expect(fs.readFileSync(path.join(out, 'keep.txt'), 'utf8')).toBe('keep');
    expect(fs.readFileSync(path.join(out, 'images', 'keep.webp'), 'utf8')).toBe(
      'keep-image',
    );
    expect(fs.readFileSync(path.join(out, 'images', 'old.webp'), 'utf8')).toBe(
      'old-image',
    );
    expect(
      fs.readFileSync(path.join(out, 'images', 'new0000001.webp'), 'utf8'),
    ).toBe('new-image');
  });

  it('writes no images folder when imagesDir is absent', () => {
    const db = memoryMain();
    const out = path.join(makeDir(), 'out');
    const result = exportAll({main: db, dir: out});
    expect(result).toEqual({imagesWritten: 0, imagesMissing: 0});
    expect(fs.existsSync(path.join(out, 'images'))).toBe(false);
  });
});

describe('exportAll with versions', () => {
  /** A day with one changed entry, one changed water entry and two statuses. */
  function changed() {
    const context = setupFlow();
    const {app} = context;
    app.addImage({
      id: 'image:testimage1',
      width: 10,
      height: 20,
      bytes: 30,
      caption: null,
    });
    const food = app.saveFood({
      name: 'Test Laddoo',
      basis: 'per_serving',
      nutrients: {kcal: 95},
    });
    const logged = app.logFood(
      logFoodInputSchema.parse({
        items: [{food_key: food.food_key, image_ids: ['image:testimage1']}],
      }),
    );
    const entry = logged.entries[0];
    if (entry === undefined) throw new Error('No entry.');
    app.updateEntry({id: entry.id, amount: 2, image_ids: []});
    const water = app.logWater({amount: 250, unit: 'ml'}).entry;
    app.updateEntry({id: water.id, amount: 300, unit: 'ml'});
    app.setDay({food_day: '2026-12-26', status: 'incomplete'});
    app.setDay({food_day: '2026-12-25', status: 'incomplete'});
    app.setDay({food_day: '2026-12-25', status: null});
    return {...context, food, entry, water};
  }

  it('writes versions, old versions and cleared statuses', () => {
    const {main, food, entry, water} = changed();
    const dir = makeDir();
    exportAll({main, dir});
    const data = JSON.parse(
      fs.readFileSync(path.join(dir, 'crumb.json'), 'utf8'),
    ) as Record<string, Record<string, unknown>[]>;

    expect(data['entries']?.[0]).toMatchObject({
      version: 2,
      time_assumed: false,
    });
    expect(data['water']?.[0]).toMatchObject({
      version: 2,
      time_assumed: false,
    });
    expect(data['own_foods']?.[0]).toMatchObject({
      id: food.food_key,
      version: 1,
    });
    expect(data['day_status']).toEqual([
      expect.objectContaining({
        food_day: '2026-12-25',
        status: null,
        version: 2,
      }),
      expect.objectContaining({
        food_day: '2026-12-26',
        status: 'incomplete',
        version: 1,
      }),
    ]);
    const versions = data['entry_versions'] ?? [];
    expect(versions.map(item => item['entry_id'])).toEqual([
      entry.id,
      water.id,
    ]);
    expect(versions[0]).toMatchObject({
      version: 1,
      image_ids: ['image:testimage1'],
      entry: {id: entry.id, amount: entry.amount, version: 1, deleted: false},
    });
    expect(versions[1]).toMatchObject({
      version: 1,
      image_ids: [],
      entry: {id: water.id, ml: 250, version: 1, time_assumed: false},
    });
    // An old version has the same fields as a present entry.
    for (const [index, list] of [data['entries'], data['water']].entries()) {
      expect(Object.keys(versions[index]?.['entry'] as object)).toEqual(
        Object.keys(list?.[0] ?? {}),
      );
    }
    // The settings of the server are not data of the user.
    expect(Object.keys(data['settings'] as object)).toEqual([
      'meal_times',
      'day_start',
    ]);
  });

  it('does not show a cleared status in daily.csv', () => {
    const {main} = changed();
    const dir = makeDir();
    exportAll({main, dir});
    const rows = readCsv(fs.readFileSync(path.join(dir, 'daily.csv'), 'utf8'));
    expect(rows.map(row => [row[0], row.at(-1)])).toEqual([
      ['food_day', 'status'],
      ['2026-12-26', 'incomplete'],
      ['2026-12-27', ''],
    ]);
  });

  it('does not turn a usual time into a known time after a new import', () => {
    const {main, clock} = changed();
    const usual = '2026-12-27T11:11:00+05:30';
    main
      .prepare('UPDATE log_entries SET eaten_at = ?, time_assumed = 1')
      .run(usual);
    const dir = makeDir();
    exportAll({main, dir});
    const csv = fs.readFileSync(path.join(dir, 'food.csv'), 'utf8');
    const [header, row] = readCsv(csv);
    expect([header?.at(-1), row?.at(-1)]).toEqual(['time_assumed', 'true']);

    const copy = memoryMain();
    expect(importHistory({db: copy, csv, clock}).added).toBe(1);
    expect(
      copy.prepare('SELECT eaten_at FROM log_entries').pluck().get(),
    ).not.toBe(usual);
    copy.close();
  });
});
