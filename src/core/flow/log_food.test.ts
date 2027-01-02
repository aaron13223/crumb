import {describe, expect, it} from 'vitest';
import {logFoodInputSchema} from '../../schemas/log.ts';
import {crumbError, errorCode, setupFlow} from './test_helpers.ts';

const DAY = '2026-12-27';

function input(
  items: unknown[],
  extra: Record<string, unknown> = {},
): ReturnType<typeof logFoodInputSchema.parse> {
  return logFoodInputSchema.parse({
    items,
    food_day: DAY,
    meal: 'lunch',
    ...extra,
  });
}

function rowCount(
  main: ReturnType<typeof setupFlow>['main'],
  table: string,
): number {
  return main.prepare(`SELECT count(*) FROM ${table}`).pluck().get() as number;
}

interface EntryRow {
  readonly food_day: string;
  readonly eaten_at: string | null;
  readonly meal: string;
  readonly log_group: string | null;
  readonly logged_from: string | null;
}

function entryRows(main: ReturnType<typeof setupFlow>['main']): EntryRow[] {
  return main
    .prepare(
      'SELECT food_day, eaten_at, meal, log_group, logged_from FROM log_entries ORDER BY rowid',
    )
    .all() as EntryRow[];
}

describe('logFood day rules and sure words', () => {
  it('resolves day, time and meal once and returns the day summary', () => {
    const {app} = setupFlow();
    const result = app.logFood(
      logFoodInputSchema.parse({
        items: [{words: 'dal', amount: 1, unit: 'katori'}],
      }),
    );
    expect(result.logged).toBe(true);
    expect(result.assumed).toEqual(['food_day', 'eaten_at', 'meal']);
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({
      food_day: '2026-12-27',
      eaten_at: '2026-12-27T13:05:00+05:30',
      meal: 'lunch',
      name: 'Dal',
      amount: 1,
      unit: 'katori',
      grams: 150,
      food_key: 'demo:1',
      source: 'catalog',
      exact_words: 'dal',
      flags: [],
    });
    expect(result.entries[0]?.nutrients.kcal).toBe(165);
    expect(result.day?.food_day).toBe('2026-12-27');
    expect(result.day?.entry_count).toBe(1);
    expect(result.day?.total.nutrients.kcal).toBe(165);
    expect(result.days).toEqual([result.day]);
    expect(result.item_assumed).toEqual([
      {index: 0, assumed: ['food_day', 'eaten_at', 'meal']},
    ]);
  });

  it('uses item values for one item and call values for an item without them', () => {
    const {app} = setupFlow();
    const result = app.logFood(
      logFoodInputSchema.parse({
        items: [
          {
            words: 'dal',
            amount: 1,
            unit: 'katori',
            food_day: '2026-12-20',
            eaten_at: '2026-12-20T08:00:00+05:30',
            meal: 'breakfast',
          },
          {food_key: 'demo:2', amount: 100, unit: 'g'},
        ],
      }),
    );
    expect(result.assumed).toEqual(['food_day', 'eaten_at', 'meal']);
    expect(result.item_assumed).toEqual([
      {index: 0, assumed: []},
      {index: 1, assumed: ['food_day', 'eaten_at', 'meal']},
    ]);
    expect(result.days.map(day => day.food_day)).toEqual([
      '2026-12-20',
      '2026-12-27',
    ]);
    expect(result.day?.food_day).toBe('2026-12-27');
    expect(result.entries[0]).toMatchObject({
      food_day: '2026-12-20',
      meal: 'breakfast',
      eaten_at: '2026-12-20T08:00:00+05:30',
    });
    expect(result.entries[1]).toMatchObject({
      food_day: '2026-12-27',
      meal: 'lunch',
      eaten_at: '2026-12-27T13:05:00+05:30',
    });
  });

  it('keeps a sent food day after midnight and reports sent values as not assumed', () => {
    const {app} = setupFlow();
    const result = app.logFood(
      logFoodInputSchema.parse({
        items: [{words: 'dal', amount: 1, unit: 'katori'}],
        food_day: '2026-12-26',
        eaten_at: '2026-12-27T01:30:00+05:30',
        meal: 'breakfast',
      }),
    );
    expect(result.assumed).toEqual([]);
    expect(result.entries[0]?.food_day).toBe('2026-12-26');
    expect(result.entries[0]?.eaten_at).toBe('2026-12-27T01:30:00+05:30');
    expect(result.day?.food_day).toBe('2026-12-26');
  });

  it('uses an amount in the words for a food, a recipe and a saved meal', () => {
    const {app} = setupFlow();
    app.saveRecipe({
      name: 'Zorblax Stew',
      servings: 1,
      ingredients: [{name: 'dal', food_key: 'demo:1', grams: 100}],
    });
    app.saveMeal({
      name: 'Zorblax Breakfast',
      items: [{name: 'dal', food_key: 'demo:1', grams: 100}],
    });
    const kcal = (item: Record<string, unknown>): number | null | undefined =>
      app.logFood(input([item])).entries[0]?.nutrients.kcal;
    expect(kcal({words: '2 katori dal'})).toBe(330);
    expect(kcal({words: 'zorblax stew'})).toBe(110);
    expect(kcal({words: '2 zorblax stew'})).toBe(220);
    expect(kcal({words: '2 zorblax breakfast'})).toBe(220);
    expect(kcal({words: '2 zorblax stew', amount: 3})).toBe(330);
  });

  it('learns the words of the item and not the full message', () => {
    const {app, main} = setupFlow();
    const message = 'my usual dal and some rice';
    app.logFood(
      input([
        {
          words: 'my usual dal',
          food_key: 'demo:1',
          amount: 1,
          unit: 'katori',
          exact_words: message,
        },
      ]),
    );
    expect(
      main.prepare('SELECT words, food_key FROM learned_names').all(),
    ).toEqual([{words: 'my usual dal', food_key: 'demo:1'}]);
  });

  it('turns plain water words into use_log_water and names log_water', () => {
    const {app, main} = setupFlow();
    const error = crumbError(() =>
      app.logFood(input([{words: 'cold water', amount: 1, unit: 'glass'}])),
    );
    expect(error?.code).toBe('use_log_water');
    expect(error?.message).toMatch(/log_water/);
    expect(rowCount(main, 'log_entries')).toBe(0);
  });
});

describe('logFood unsure and all or nothing', () => {
  it('writes nothing when one search is unsure and returns sure items too', () => {
    const {app, main} = setupFlow();
    const result = app.logFood(
      input([
        {words: 'dal', amount: 1, unit: 'katori'},
        {words: 'diet cola', amount: 1, unit: 'can'},
      ]),
    );
    expect(result.logged).toBe(false);
    expect(result.entries).toEqual([]);
    expect(result.day).toBeNull();
    expect(result.days).toEqual([]);
    expect(result.item_assumed).toEqual([
      {index: 0, assumed: result.assumed},
      {index: 1, assumed: result.assumed},
    ]);
    expect(result.unsure.map(item => item.index)).toEqual([0, 1]);
    expect(result.unsure[0]).toMatchObject({
      index: 0,
      words: 'dal',
      sure: true,
      not_sure_because: [],
    });
    expect(result.unsure[0]?.candidates[0]?.food.food_key).toBe('demo:1');
    expect(result.unsure[1]?.sure).toBe(false);
    expect(result.unsure[1]?.candidates.length).toBeGreaterThan(0);
    expect(rowCount(main, 'log_entries')).toBe(0);
    expect(rowCount(main, 'learned_names')).toBe(0);
  });

  it('writes nothing when the last of several items has an unknown key', () => {
    const {app, main} = setupFlow();
    const error = crumbError(() =>
      app.logFood(
        input([
          {words: 'dal', amount: 1, unit: 'katori'},
          {food_key: 'demo:1', amount: 1, unit: 'katori'},
          {food_key: 'demo:999', amount: 1, unit: 'katori'},
        ]),
      ),
    );
    expect(error?.code).toBe('not_found');
    expect(rowCount(main, 'log_entries')).toBe(0);
    expect(rowCount(main, 'learned_names')).toBe(0);
  });

  it('requires a meal when another day has no time', () => {
    const {app, main} = setupFlow();
    const error = crumbError(() =>
      app.logFood(
        logFoodInputSchema.parse({
          items: [{food_key: 'demo:2', amount: 1, unit: 'katori'}],
          food_day: '2026-12-26',
        }),
      ),
    );
    expect(error?.code).toBe('meal_required');
    expect(rowCount(main, 'log_entries')).toBe(0);
  });

  it('rejects blocked foods and deleted foods, and writes nothing', () => {
    const {app, main} = setupFlow();
    const blocked = crumbError(() =>
      app.logFood(input([{food_key: 'demo:41', amount: 20, unit: 'g'}])),
    );
    expect(blocked?.code).toBe('invalid_input');

    const own = app.saveFood({name: 'My Toast', nutrients: {kcal: 200}});
    app.deleteItem({id: own.id});
    const deleted = crumbError(() =>
      app.logFood(input([{food_key: own.id, amount: 100, unit: 'g'}])),
    );
    expect(deleted?.code).toBe('deleted');
    expect(rowCount(main, 'log_entries')).toBe(0);
  });
});

describe('logFood words with stated nutrients', () => {
  it('logs words with stated kcal without a sure match and keeps the key only when sure', () => {
    const {app, main} = setupFlow();
    const unsure = app.logFood(
      input([
        {
          words: 'diet cola',
          amount: 1,
          unit: 'can',
          nutrients: {kcal: 150, protein_g: 1},
        },
      ]),
    );
    expect(unsure.logged).toBe(true);
    expect(unsure.entries[0]).toMatchObject({
      name: 'diet cola',
      food_key: null,
      source: 'stated',
      amount: 1,
      unit: 'can',
      grams: null,
    });
    expect(unsure.entries[0]?.nutrients.kcal).toBe(150);
    expect(unsure.entries[0]?.nutrients.protein_g).toBe(1);
    expect(unsure.entries[0]?.flags).toContain('stated');
    expect(rowCount(main, 'log_entries')).toBe(1);
  });

  it('takes a food key from a sure match and overlays stated fields', () => {
    const {app} = setupFlow();
    const result = app.logFood(
      input([
        {
          words: 'dal',
          amount: 1,
          unit: 'katori',
          nutrients: {kcal: 999, protein_g: 2},
        },
      ]),
    );
    expect(result.entries[0]).toMatchObject({
      name: 'dal',
      food_key: 'demo:1',
      source: 'stated',
      grams: 150,
    });
    expect(result.entries[0]?.nutrients.kcal).toBe(999);
    expect(result.entries[0]?.nutrients.protein_g).toBe(2);
    expect(result.entries[0]?.nutrients.carbs_g).toBe(22.5);
    expect(result.entries[0]?.flags).toContain('stated');
  });

  it('logs a name with stated nutrients as source stated', () => {
    const {app} = setupFlow();
    const result = app.logFood(
      input([
        {
          name: 'Homemade Soup',
          amount: 200,
          unit: 'g',
          grams: 200,
          nutrients: {kcal: 250, protein_g: 10, fat_g: null},
        },
      ]),
    );
    expect(result.entries[0]).toMatchObject({
      name: 'Homemade Soup',
      food_key: null,
      source: 'stated',
      grams: 200,
      exact_words: null,
    });
    expect(result.entries[0]?.nutrients).toEqual({
      kcal: 250,
      protein_g: 10,
      carbs_g: null,
      fat_g: null,
      fibre_g: null,
      sugar_g: null,
      sodium_mg: null,
      micros: {},
    });
    expect(result.entries[0]?.flags).toEqual(['stated']);
  });
});

describe('logFood food_key, portions and flags', () => {
  it('logs a direct food with PortionService grams and the food source', () => {
    const {app} = setupFlow();
    const result = app.logFood(
      input([{food_key: 'demo:2', amount: 1, unit: 'katori'}]),
    );
    expect(result.entries[0]).toMatchObject({
      name: 'Dal Tadka',
      amount: 1,
      unit: 'katori',
      grams: 150,
      food_key: 'demo:2',
      source: 'catalog',
      exact_words: null,
    });
    expect(result.entries[0]?.nutrients.kcal).toBe(195);
  });

  it('uses the source kind for usda and own foods', () => {
    const {app} = setupFlow();
    const usda = app.logFood(
      input([{food_key: 'usda:101', amount: 100, unit: 'g'}]),
    );
    expect(usda.entries[0]).toMatchObject({
      name: 'Broccoli, raw',
      source: 'catalog',
      grams: 100,
    });
    const own = app.saveFood({name: 'My Toast', nutrients: {kcal: 200}});
    const logged = app.logFood(
      input([{food_key: own.id, amount: 100, unit: 'g'}]),
    );
    expect(logged.entries[0]).toMatchObject({
      name: 'My Toast',
      source: 'own',
    });
  });

  it('reports unknown_unit with the food known units and writes nothing', () => {
    const {app, main} = setupFlow();
    const error = crumbError(() =>
      app.logFood(input([{food_key: 'demo:2', amount: 1, unit: 'spaceship'}])),
    );
    expect(error?.code).toBe('unknown_unit');
    expect(error?.message).toContain('katori');
    expect(error?.details).toMatchObject({
      known_units: expect.arrayContaining(['g', 'katori']),
    });
    expect(rowCount(main, 'log_entries')).toBe(0);
  });

  it('copies food flags and adds estimate and stated', () => {
    const {app} = setupFlow();
    const flagged = app.logFood(
      input([{food_key: 'demo:40', amount: 100, unit: 'g'}]),
    );
    expect(flagged.entries[0]?.flags).toContain('kcal_macros_disagree');

    const own = app.saveFood({
      name: 'Estimated Toast',
      estimate: true,
      nutrients: {kcal: 100},
    });
    const estimated = app.logFood(
      input([{food_key: own.id, amount: 100, unit: 'g'}]),
    );
    expect(estimated.entries[0]?.flags).toContain('estimate');

    const stated = app.logFood(
      input([
        {
          food_key: 'demo:40',
          amount: 100,
          unit: 'g',
          nutrients: {kcal: 50},
        },
      ]),
    );
    expect(stated.entries[0]?.flags).toEqual(
      expect.arrayContaining(['kcal_macros_disagree', 'stated']),
    );
  });

  it('rejects changes on a food that is not a recipe or saved meal', () => {
    const {app, main} = setupFlow();
    const error = crumbError(() =>
      app.logFood(
        input([
          {
            food_key: 'demo:2',
            amount: 1,
            unit: 'katori',
            changes: {remove: ['line:anything']},
          },
        ]),
      ),
    );
    expect(error?.code).toBe('invalid_input');
    expect(rowCount(main, 'log_entries')).toBe(0);
  });
});

describe('logFood recipes and saved meals', () => {
  it('logs a recipe as one entry by servings, grams and with changes', () => {
    const {app} = setupFlow();
    const recipe = app.saveRecipe({
      name: 'My Dal',
      servings: 2,
      cooked_grams: 300,
      ingredients: [
        {food_key: 'demo:1', amount: 150, unit: 'g'},
        {food_key: 'demo:2', amount: 150, unit: 'g'},
      ],
    }).recipe;

    const byServing = app.logFood(
      input([{food_key: recipe.id, amount: 2, unit: 'serving'}]),
    );
    expect(byServing.entries).toHaveLength(1);
    expect(byServing.entries[0]).toMatchObject({
      name: 'My Dal',
      food_key: recipe.id,
      source: 'recipe',
      amount: 2,
      unit: 'serving',
      grams: 300,
    });
    expect(byServing.entries[0]?.nutrients.kcal).toBe(360);

    const defaultServing = app.logFood(input([{food_key: recipe.id}]));
    expect(defaultServing.entries[0]).toMatchObject({
      amount: 1,
      unit: 'serving',
    });

    const byGrams = app.logFood(input([{food_key: recipe.id, grams: 150}]));
    expect(byGrams.entries[0]).toMatchObject({
      amount: 150,
      unit: 'g',
      grams: 150,
    });
    expect(byGrams.entries[0]?.nutrients.kcal).toBe(180);

    const line = recipe.ingredients[1];
    const withChanges = app.logFood(
      input([
        {
          food_key: recipe.id,
          amount: 1,
          unit: 'serving',
          changes: {remove: [line?.id ?? '']},
        },
      ]),
    );
    expect(withChanges.entries[0]?.nutrients.kcal).toBe(82.5);
  });

  it('requires a yield when a recipe cannot be logged as asked', () => {
    const {app} = setupFlow();
    const noYield = app.saveRecipe({
      name: 'Mystery Dal',
      ingredients: [{food_key: 'demo:1', amount: 150, unit: 'g'}],
    }).recipe;
    const error = crumbError(() =>
      app.logFood(input([{food_key: noYield.id}])),
    );
    expect(error?.code).toBe('yield_required');
  });

  it('logs a saved meal as one entry per line scaled by amount', () => {
    const {app, main} = setupFlow();
    const meal = app.saveMeal({
      name: 'Usual Dal',
      items: [
        {food_key: 'demo:1', amount: 150, unit: 'g'},
        {food_key: 'demo:2', amount: 150, unit: 'g'},
      ],
    });
    const result = app.logFood(input([{food_key: meal.id, amount: 2}]));
    expect(result.entries).toHaveLength(2);
    expect(result.entries[0]).toMatchObject({
      name: 'Dal',
      food_key: 'demo:1',
      amount: 300,
      unit: 'g',
      grams: 300,
      source: 'meal',
    });
    expect(result.entries[0]?.nutrients.kcal).toBe(330);
    expect(result.entries[1]).toMatchObject({
      name: 'Dal Tadka',
      food_key: 'demo:2',
      amount: 300,
      grams: 300,
    });
    expect(result.day?.entry_count).toBe(2);
    expect(rowCount(main, 'log_entries')).toBe(2);

    const removed = app.logFood(
      input([
        {
          food_key: meal.id,
          changes: {remove: [meal.items[1]?.id ?? '']},
        },
      ]),
    );
    expect(removed.entries).toHaveLength(1);
    expect(removed.entries[0]?.name).toBe('Dal');
  });

  it('rejects a non-serving unit for a saved meal and a bad unit for a recipe', () => {
    const {app} = setupFlow();
    const meal = app.saveMeal({
      name: 'Usual Dal',
      items: [{food_key: 'demo:1', amount: 150, unit: 'g'}],
    });
    expect(
      errorCode(() =>
        app.logFood(input([{food_key: meal.id, amount: 1, unit: 'katori'}])),
      ),
    ).toBe('unknown_unit');

    const recipe = app.saveRecipe({
      name: 'My Dal',
      servings: 2,
      ingredients: [{food_key: 'demo:1', amount: 150, unit: 'g'}],
    }).recipe;
    expect(
      errorCode(() =>
        app.logFood(input([{food_key: recipe.id, amount: 1, unit: 'katori'}])),
      ),
    ).toBe('unknown_unit');
  });
});

describe('logFood new quantity in changes.set', () => {
  /** A recipe and a saved meal, each with one line of 2 katori: 300 g. */
  function saved(typed: {kcal?: number} = {}) {
    const flow = setupFlow();
    const line = {
      food_key: 'demo:1',
      amount: 2,
      unit: 'katori',
      nutrients: typed,
    };
    const recipe = flow.app.saveRecipe({
      name: 'My Dal',
      servings: 1,
      ingredients: [line],
    }).recipe;
    const meal = flow.app.saveMeal({name: 'Usual Dal', items: [line]});
    const sources = [
      {key: recipe.id, line: recipe.ingredients[0]?.id ?? ''},
      {key: meal.id, line: meal.items[0]?.id ?? ''},
    ];
    return {...flow, sources};
  }

  function logChanged(
    app: ReturnType<typeof setupFlow>['app'],
    source: {key: string; line: string},
    change: Record<string, unknown>,
  ) {
    return app.logFood(
      input([
        {food_key: source.key, changes: {set: [{...change, id: source.line}]}},
      ]),
    ).entries[0];
  }

  it('calculates the new amount and unit for a recipe and a saved meal', () => {
    const {app, sources} = saved();
    for (const source of sources) {
      const entry = logChanged(app, source, {amount: 100, unit: 'g'});
      expect(entry?.nutrients.kcal).toBe(110);
    }
  });

  it('scales typed kcal with a unit change', () => {
    const {app, sources} = saved({kcal: 400});
    for (const source of sources) {
      const entry = logChanged(app, source, {amount: 100, unit: 'g'});
      expect(entry?.nutrients.kcal).toBeCloseTo(133.333, 3);
    }
  });

  it('writes nothing for a unit that it cannot calculate', () => {
    const {app, main, sources} = saved();
    for (const source of sources) {
      expect(errorCode(() => logChanged(app, source, {unit: 'blorp'}))).toBe(
        'unknown_unit',
      );
    }
    expect(rowCount(main, 'log_entries')).toBe(0);
  });
});

describe('logFood learning and duplicates', () => {
  it('learns names after words and marks a chosen food_key as corrected', () => {
    const {app, main} = setupFlow();
    app.logFood(input([{words: 'dal tadka', amount: 1, unit: 'katori'}]));
    const learned = main
      .prepare(
        'SELECT words, food_key, amount, unit, corrected, uses FROM learned_names WHERE words = ?',
      )
      .get('dal tadka');
    expect(learned).toEqual({
      words: 'dal tadka',
      food_key: 'demo:2',
      amount: 1,
      unit: 'katori',
      corrected: 0,
      uses: 1,
    });

    const corrected = app.logFood(
      input([
        {words: 'diet cola', food_key: 'demo:1', amount: 1, unit: 'katori'},
      ]),
    );
    expect(corrected.entries[0]).toMatchObject({
      food_key: 'demo:1',
      exact_words: 'diet cola',
    });
    const row = main
      .prepare('SELECT food_key, corrected FROM learned_names WHERE words = ?')
      .get('diet cola');
    expect(row).toEqual({food_key: 'demo:1', corrected: 1});
  });

  it('learns exact_words sent with a food_key but only corrects when words are sent too', () => {
    const {app, main} = setupFlow();
    app.logFood(
      input([
        {
          food_key: 'demo:2',
          exact_words: 'special dal',
          amount: 1,
          unit: 'katori',
        },
      ]),
    );
    expect(
      main
        .prepare(
          'SELECT food_key, corrected FROM learned_names WHERE words = ?',
        )
        .get('special dal'),
    ).toEqual({food_key: 'demo:2', corrected: 0});
  });

  it('adds a duplicate note without a repeat key and stores a repeated call', () => {
    const {app, main} = setupFlow();
    const first = app.logFood(
      input([{food_key: 'demo:2', amount: 1, unit: 'katori'}]),
    );
    const second = app.logFood(
      input([{food_key: 'demo:2', amount: 1, unit: 'katori'}]),
    );
    expect(second.logged).toBe(true);
    expect(second.entries).toHaveLength(1);
    expect(second.notes).toContain(
      `Possible duplicate of ${first.entries[0]?.id ?? ''}`,
    );
    expect(rowCount(main, 'log_entries')).toBe(2);

    const withKey = input([{food_key: 'demo:1', amount: 1, unit: 'katori'}], {
      repeat_key: 'log-repeat',
    });
    const once = app.logFood(withKey);
    app.logFood(input([{food_key: 'demo:2', amount: 1, unit: 'katori'}]));
    const twice = app.logFood(withKey);
    expect(twice).toEqual(once);
    expect(twice.day?.entry_count).toBe(3);
    expect(rowCount(main, 'log_entries')).toBe(4);

    const conflict = crumbError(() =>
      app.logFood(
        input([{food_key: 'demo:2', amount: 1, unit: 'katori'}], {
          repeat_key: 'log-repeat',
        }),
      ),
    );
    expect(conflict?.code).toBe('repeat_conflict');
  });
});

describe('logFood repeat keys and missing search values', () => {
  it('does not add a duplicate note when a repeat key is sent', () => {
    const {app, main} = setupFlow();
    app.logFood(input([{food_key: 'demo:2', amount: 1, unit: 'katori'}]));
    const keyed = app.logFood(
      input([{food_key: 'demo:2', amount: 1, unit: 'katori'}], {
        repeat_key: 'keyed-duplicate',
      }),
    );
    expect(keyed.logged).toBe(true);
    expect(keyed.notes).toEqual([]);
    expect(rowCount(main, 'log_entries')).toBe(2);
  });

  it('logs a saved meal with a default factor of one and recipe by portion unit', () => {
    const {app} = setupFlow();
    const meal = app.saveMeal({
      name: 'One Dal',
      items: [{food_key: 'demo:1', amount: 150, unit: 'g'}],
    });
    const mealLog = app.logFood(input([{food_key: meal.id}]));
    expect(mealLog.entries[0]).toMatchObject({amount: 150, grams: 150});

    const recipe = app.saveRecipe({
      name: 'My Dal',
      servings: 2,
      cooked_grams: 300,
      ingredients: [{food_key: 'demo:1', amount: 150, unit: 'g'}],
    }).recipe;
    const portionLog = app.logFood(
      input([{food_key: recipe.id, amount: 1, unit: 'portion'}]),
    );
    expect(portionLog.entries[0]).toMatchObject({
      amount: 1,
      unit: 'portion',
      grams: 150,
    });
  });
});

describe('logFood missing values and totals', () => {
  it('keeps null nutrients and names what is missing in the day total', () => {
    const {app} = setupFlow();
    const result = app.logFood(
      input([{food_key: 'demo:1', amount: 1, unit: 'katori'}]),
    );
    expect(result.entries[0]?.nutrients.fibre_g).toBeNull();
    expect(result.entries[0]?.nutrients.sugar_g).toBeNull();
    expect(result.day?.total.nutrients.fibre_g).toBeNull();
    expect(result.day?.total.missing).toContainEqual({
      nutrient: 'fibre_g',
      names: ['Dal'],
    });
    expect(result.day?.total.nutrients.fat_g).toBe(4.5);
  });
});

describe('logFood item day, time and meal rules', () => {
  it('takes no day, time or meal from the call when the item has day or time', () => {
    const {app} = setupFlow();
    const result = app.logFood(
      logFoodInputSchema.parse({
        food_day: '2026-12-25',
        eaten_at: '2026-12-25T19:30:00+05:30',
        meal: 'dinner',
        items: [
          {
            food_key: 'demo:1',
            amount: 1,
            unit: 'katori',
            food_day: '2026-12-20',
            eaten_at: '2026-12-20T08:00:00+05:30',
            meal: 'breakfast',
          },
          {
            food_key: 'demo:2',
            amount: 1,
            unit: 'katori',
            food_day: '2026-12-26',
            meal: 'snack',
          },
          {
            food_key: 'demo:1',
            amount: 1,
            unit: 'katori',
            eaten_at: '2026-12-20T08:00:00+05:30',
          },
        ],
      }),
    );
    expect(result.logged).toBe(true);
    expect(result.assumed).toEqual([]);
    expect(result.item_assumed).toEqual([
      {index: 0, assumed: []},
      {index: 1, assumed: ['eaten_at']},
      {index: 2, assumed: ['food_day', 'meal']},
    ]);
    expect(result.entries[0]).toMatchObject({
      food_day: '2026-12-20',
      eaten_at: '2026-12-20T08:00:00+05:30',
      meal: 'breakfast',
    });
    expect(result.entries[1]).toMatchObject({
      food_day: '2026-12-26',
      eaten_at: '2026-12-26T17:30:00+05:30',
      time_assumed: true,
      meal: 'snack',
    });
    expect(result.entries[2]).toMatchObject({
      food_day: '2026-12-20',
      eaten_at: '2026-12-20T08:00:00+05:30',
      meal: 'breakfast',
    });
    expect(result.days.map(day => day.food_day)).toEqual([
      '2026-12-20',
      '2026-12-26',
    ]);
    expect(result.day?.food_day).toBe('2026-12-26');
  });

  it('takes call day and time for an item with only meal and keeps its meal', () => {
    const {app} = setupFlow();
    const result = app.logFood(
      input([
        {food_key: 'demo:2', amount: 1, unit: 'katori', meal: 'breakfast'},
      ]),
    );
    expect(result.assumed).toEqual(['eaten_at']);
    expect(result.item_assumed).toEqual([{index: 0, assumed: ['eaten_at']}]);
    expect(result.entries[0]).toMatchObject({
      food_day: '2026-12-27',
      eaten_at: '2026-12-27T13:05:00+05:30',
      meal: 'breakfast',
    });
  });

  it('accepts an item with only meal when the call has a past day and no meal', () => {
    const {app} = setupFlow();
    const result = app.logFood(
      logFoodInputSchema.parse({
        food_day: '2026-12-26',
        items: [
          {food_key: 'demo:2', amount: 1, unit: 'katori', meal: 'breakfast'},
        ],
      }),
    );
    expect(result.logged).toBe(true);
    expect(result.assumed).toEqual(['eaten_at']);
    expect(result.item_assumed).toEqual([{index: 0, assumed: ['eaten_at']}]);
    expect(result.entries[0]).toMatchObject({
      food_day: '2026-12-26',
      eaten_at: '2026-12-26T08:00:00+05:30',
      time_assumed: true,
      meal: 'breakfast',
    });
    expect(result.days.map(day => day.food_day)).toEqual(['2026-12-26']);
    expect(result.day?.food_day).toBe('2026-12-26');
  });

  it('resolves no call values when every item has its own day or time', () => {
    const {app, main} = setupFlow();
    const result = app.logFood(
      logFoodInputSchema.parse({
        food_day: '2026-12-20',
        items: [
          {
            food_key: 'demo:1',
            amount: 1,
            unit: 'katori',
            food_day: '2026-12-21',
            eaten_at: '2026-12-21T08:00:00+05:30',
            meal: 'breakfast',
          },
          {
            food_key: 'demo:2',
            amount: 1,
            unit: 'katori',
            food_day: '2026-12-22',
            eaten_at: '2026-12-22T12:00:00+05:30',
            meal: 'lunch',
          },
        ],
      }),
    );
    expect(result.logged).toBe(true);
    expect(result.assumed).toEqual([]);
    expect(result.item_assumed).toEqual([
      {index: 0, assumed: []},
      {index: 1, assumed: []},
    ]);
    expect(result.days.map(day => day.food_day)).toEqual([
      '2026-12-21',
      '2026-12-22',
    ]);
    expect(result.day?.food_day).toBe('2026-12-22');
    expect(rowCount(main, 'log_entries')).toBe(2);
  });

  it('does not use the call meal for an item with its own past food day', () => {
    const {app, main} = setupFlow();
    const error = crumbError(() =>
      app.logFood(
        logFoodInputSchema.parse({
          food_day: '2026-12-25',
          eaten_at: '2026-12-25T19:30:00+05:30',
          meal: 'dinner',
          items: [
            {
              food_key: 'demo:1',
              amount: 1,
              unit: 'katori',
              food_day: '2026-12-26',
            },
          ],
        }),
      ),
    );
    expect(error?.code).toBe('meal_required');
    expect(error?.message).toContain('items[0]');
    expect(rowCount(main, 'log_entries')).toBe(0);
  });

  it('derives the meal from an item day and not from the call meal', () => {
    const {app} = setupFlow();
    const result = app.logFood(
      logFoodInputSchema.parse({
        meal: 'dinner',
        items: [
          {
            food_key: 'demo:1',
            amount: 1,
            unit: 'katori',
            food_day: '2026-12-27',
          },
        ],
      }),
    );
    expect(result.assumed).toEqual([]);
    expect(result.item_assumed).toEqual([
      {index: 0, assumed: ['eaten_at', 'meal']},
    ]);
    expect(result.entries[0]).toMatchObject({
      food_day: '2026-12-27',
      eaten_at: '2026-12-27T13:05:00+05:30',
      meal: 'lunch',
    });
  });

  it('names the item position and keeps the code when item resolution fails', () => {
    const {app, main} = setupFlow();
    const ownError = crumbError(() =>
      app.logFood(
        input([
          {food_key: 'demo:1', amount: 1, unit: 'katori'},
          {food_key: 'demo:2', amount: 1, unit: 'katori'},
          {
            food_key: 'demo:1',
            amount: 1,
            unit: 'katori',
            food_day: '2026-12-20',
          },
        ]),
      ),
    );
    expect(ownError?.code).toBe('meal_required');
    expect(ownError?.message).toContain('items[2]');
    expect(rowCount(main, 'log_entries')).toBe(0);

    const callError = crumbError(() =>
      app.logFood(
        logFoodInputSchema.parse({
          food_day: '2026-12-20',
          items: [
            {
              food_key: 'demo:1',
              amount: 1,
              unit: 'katori',
              food_day: '2026-12-21',
              eaten_at: '2026-12-21T08:00:00+05:30',
              meal: 'breakfast',
            },
            {
              food_key: 'demo:2',
              amount: 1,
              unit: 'katori',
              food_day: '2026-12-22',
              eaten_at: '2026-12-22T08:00:00+05:30',
              meal: 'breakfast',
            },
            {food_key: 'demo:1', amount: 1, unit: 'katori'},
          ],
        }),
      ),
    );
    expect(callError?.code).toBe('meal_required');
    expect(callError?.message).toContain('items[2]');

    const unknownError = crumbError(() =>
      app.logFood(
        input([
          {food_key: 'demo:1', amount: 1, unit: 'katori'},
          {food_key: 'demo:2', amount: 1, unit: 'katori'},
          {food_key: 'demo:999', amount: 1, unit: 'katori'},
        ]),
      ),
    );
    expect(unknownError?.code).toBe('not_found');
    expect(unknownError?.message).toContain('items[2]');
  });

  it('uses one moment for now for all items that use the call', () => {
    const {app, clock} = setupFlow();
    const base = Date.parse('2026-12-27T13:05:00+05:30');
    let calls = 0;
    clock.now = () => {
      calls += 1;
      return new Date(base + calls * 1000);
    };
    const result = app.logFood(
      input([
        {food_key: 'demo:1', amount: 1, unit: 'katori'},
        {food_key: 'demo:2', amount: 1, unit: 'katori'},
      ]),
    );
    expect(result.entries[0]?.eaten_at).toBe('2026-12-27T13:05:01+05:30');
    expect(result.entries[1]?.eaten_at).toBe(result.entries[0]?.eaten_at);
  });

  it('uses one moment for now for items with the same item day and meal', () => {
    const {app, clock} = setupFlow();
    const base = Date.parse('2026-12-27T13:05:00+05:30');
    let calls = 0;
    clock.now = () => {
      calls += 1;
      return new Date(base + calls * 1000);
    };
    const result = app.logFood(
      input([
        {
          food_key: 'demo:1',
          amount: 1,
          unit: 'katori',
          food_day: DAY,
          meal: 'breakfast',
        },
        {
          food_key: 'demo:2',
          amount: 1,
          unit: 'katori',
          food_day: DAY,
          meal: 'breakfast',
        },
      ]),
    );
    expect(result.assumed).toEqual([]);
    expect(result.entries[0]?.eaten_at).toBe('2026-12-27T13:05:01+05:30');
    expect(result.entries[1]?.eaten_at).toBe(result.entries[0]?.eaten_at);
  });
});

describe('logFood day summaries, item groups and duplicates', () => {
  it('sorts days without repeats and keeps the call day when an entry went there', () => {
    const {app} = setupFlow();
    const result = app.logFood(
      logFoodInputSchema.parse({
        food_day: '2026-12-20',
        meal: 'lunch',
        items: [
          {food_key: 'demo:1', amount: 1, unit: 'katori'},
          {
            food_key: 'demo:2',
            amount: 1,
            unit: 'katori',
            food_day: '2026-12-21',
            eaten_at: '2026-12-21T08:00:00+05:30',
            meal: 'breakfast',
          },
          {
            food_key: 'demo:1',
            amount: 1,
            unit: 'katori',
            food_day: '2026-12-20',
            eaten_at: '2026-12-20T09:00:00+05:30',
            meal: 'breakfast',
          },
        ],
      }),
    );
    expect(result.days.map(day => day.food_day)).toEqual([
      '2026-12-20',
      '2026-12-21',
    ]);
    expect(result.days[0]?.entry_count).toBe(2);
    expect(result.days[1]?.entry_count).toBe(1);
    expect(result.day?.food_day).toBe('2026-12-20');
  });

  it('returns the newest day when no entry went to the call day', () => {
    const {app} = setupFlow();
    const result = app.logFood(
      logFoodInputSchema.parse({
        food_day: '2026-12-20',
        items: [
          {
            food_key: 'demo:1',
            amount: 1,
            unit: 'katori',
            food_day: '2026-12-21',
            eaten_at: '2026-12-21T08:00:00+05:30',
            meal: 'breakfast',
          },
          {
            food_key: 'demo:2',
            amount: 1,
            unit: 'katori',
            food_day: '2026-12-22',
            eaten_at: '2026-12-22T08:00:00+05:30',
            meal: 'breakfast',
          },
        ],
      }),
    );
    expect(result.days.map(day => day.food_day)).toEqual([
      '2026-12-21',
      '2026-12-22',
    ]);
    expect(result.day?.food_day).toBe('2026-12-22');
  });

  it('sets one new log_group for each item and logged_from only for saved meals', () => {
    const {app, main} = setupFlow();
    const meal = app.saveMeal({
      name: 'Zorblax Plate',
      items: [
        {food_key: 'demo:1', amount: 100, unit: 'g'},
        {food_key: 'demo:2', amount: 100, unit: 'g'},
      ],
    });
    const recipe = app.saveRecipe({
      name: 'Zorblax Stew',
      servings: 2,
      cooked_grams: 300,
      ingredients: [
        {food_key: 'demo:1', amount: 150, unit: 'g'},
        {food_key: 'demo:2', amount: 150, unit: 'g'},
      ],
    }).recipe;
    app.logFood(
      input([
        {food_key: meal.id, amount: 2},
        {food_key: 'demo:1', amount: 100, unit: 'g'},
      ]),
    );
    let rows = entryRows(main);
    expect(rows).toHaveLength(3);
    expect(rows[0]?.logged_from).toBe(meal.id);
    expect(rows[1]?.logged_from).toBe(meal.id);
    expect(rows[0]?.log_group).not.toBeNull();
    expect(rows[0]?.log_group).toBe(rows[1]?.log_group);
    expect(rows[0]?.log_group).toMatch(/^[a-z]+:[a-z0-9]{10}$/);
    expect(rows[2]?.logged_from).toBeNull();
    expect(rows[2]?.log_group).not.toBeNull();
    expect(rows[2]?.log_group).not.toBe(rows[0]?.log_group);

    app.logFood(
      input([
        {
          food_key: meal.id,
          changes: {remove: [meal.items[1]?.id ?? '']},
        },
      ]),
    );
    rows = entryRows(main);
    expect(rows[3]?.logged_from).toBe(meal.id);
    expect(rows[3]?.log_group).not.toBeNull();

    app.logFood(
      input([
        {
          food_key: recipe.id,
          changes: {remove: [recipe.ingredients[1]?.id ?? '']},
        },
      ]),
    );
    rows = entryRows(main);
    expect(rows[4]?.logged_from).toBeNull();
  });

  it('sets logged_from when words find a saved meal', () => {
    const {app, main} = setupFlow();
    const meal = app.saveMeal({
      name: 'Zorblax Breakfast',
      items: [
        {food_key: 'demo:1', amount: 100, unit: 'g'},
        {food_key: 'demo:2', amount: 100, unit: 'g'},
      ],
    });
    const result = app.logFood(input([{words: '2 zorblax breakfast'}]));
    expect(result.entries).toHaveLength(2);
    const rows = entryRows(main);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.logged_from).toBe(meal.id);
    expect(rows[1]?.logged_from).toBe(meal.id);
    expect(rows[0]?.log_group).toBe(rows[1]?.log_group);
  });

  it('adds duplicate notes for matching entries on different days', () => {
    const {app} = setupFlow();
    const request = logFoodInputSchema.parse({
      items: [
        {
          food_key: 'demo:1',
          amount: 1,
          unit: 'katori',
          food_day: '2026-12-20',
          eaten_at: '2026-12-20T08:00:00+05:30',
          meal: 'breakfast',
        },
        {
          food_key: 'demo:1',
          amount: 1,
          unit: 'katori',
          food_day: '2026-12-21',
          eaten_at: '2026-12-21T08:00:00+05:30',
          meal: 'breakfast',
        },
      ],
    });
    const first = app.logFood(request);
    const second = app.logFood(request);
    expect(second.notes).toEqual([
      `Possible duplicate of ${first.entries[0]?.id ?? ''}`,
      `Possible duplicate of ${first.entries[1]?.id ?? ''}`,
    ]);
  });

  it('returns the same answer for a repeat key with item days', () => {
    const {app, main} = setupFlow();
    const request = logFoodInputSchema.parse({
      repeat_key: 'item-days-repeat',
      items: [
        {
          food_key: 'demo:1',
          amount: 1,
          unit: 'katori',
          food_day: '2026-12-20',
          eaten_at: '2026-12-20T08:00:00+05:30',
          meal: 'breakfast',
        },
        {
          food_key: 'demo:2',
          amount: 1,
          unit: 'katori',
          food_day: '2026-12-21',
          eaten_at: '2026-12-21T09:00:00+05:30',
          meal: 'breakfast',
        },
      ],
    });
    const first = app.logFood(request);
    const second = app.logFood(request);
    expect(second).toEqual(first);
    expect(rowCount(main, 'log_entries')).toBe(2);
  });
});
