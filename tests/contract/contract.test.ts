/** @fileoverview The plan's end conditions, each over REST and over MCP. */
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import type {z} from 'zod';
import {
  ownFoodSchema,
  searchFoodOutputSchema,
} from '../../src/schemas/foods.ts';
import {
  getItemOutputSchema,
  removeOutputSchema,
} from '../../src/schemas/items.ts';
import {
  copyEntriesOutputSchema,
  getLogOutputSchema,
  logFoodOutputSchema,
  logWaterOutputSchema,
  setGoalOutputSchema,
  updateEntryOutputSchema,
} from '../../src/schemas/log.ts';
import {
  savedMealSchema,
  saveRecipeOutputSchema,
} from '../../src/schemas/recipes.ts';
import {menuItemSchema} from '../../src/schemas/restaurants.ts';
import {settingsOutputSchema} from '../../src/schemas/settings.ts';
import {DEFAULT_USER_SETTINGS} from '../../src/core/contracts/settings.ts';
import {startCrumb, TRANSPORTS} from './clients.ts';

const DAY = '2026-12-27';

describe.each(TRANSPORTS)('Crumb over %s', transport => {
  let crumb: Awaited<ReturnType<typeof startCrumb>>;

  beforeEach(async () => {
    crumb = await startCrumb(transport);
  });
  afterEach(() => crumb.close());

  /** Calls a tool that has to work, and checks the answer by its schema. */
  async function ok<T extends z.ZodType>(
    schema: T,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<z.infer<T>> {
    const answer = await crumb.write.call(tool, args);
    expect(answer.error).toBe('');
    return schema.parse(answer.data);
  }

  async function logOne(item: Record<string, unknown>, more = {}) {
    const answer = await ok(logFoodOutputSchema, 'log_food', {
      food_day: DAY,
      meal: 'lunch',
      items: [item],
      ...more,
    });
    expect(answer.logged).toBe(true);
    const [entry] = answer.entries;
    if (entry === undefined) throw new Error('Nothing was logged.');
    return entry;
  }

  it('creates, edits, copies, scales, logs, deletes and restores a recipe', async () => {
    const created = await ok(saveRecipeOutputSchema, 'save_recipe', {
      name: 'Test Bowl',
      servings: 2,
      ingredients: [
        {food_key: 'demo:1', amount: 300, unit: 'g'},
        {name: 'Secret Powder', grams: 10, nutrients: {kcal: 40}},
      ],
      steps: ['Mix.'],
    });
    const {id, version, ingredients} = created.recipe;
    expect(created.recipe.total.nutrients.kcal).toBeCloseTo(370);
    expect(created.recipe.total.missing).not.toEqual([]);

    const entry = await logOne({food_key: id, amount: 1, unit: 'serving'});
    expect(entry.nutrients.kcal).toBeCloseTo(185);

    const edited = await ok(saveRecipeOutputSchema, 'save_recipe', {
      id,
      version,
      ingredients: ingredients.slice(0, 1).map(line => ({
        id: line.id,
        food_key: 'demo:1',
        amount: 600,
        unit: 'g',
      })),
    });
    expect(edited.recipe.total.nutrients.kcal).toBeCloseTo(660);
    const old = await crumb.write.call('save_recipe', {
      id,
      version,
      name: 'Too Late',
    });
    expect(old.error).toContain('version_conflict');

    const past = await ok(getItemOutputSchema, 'get_item', {id: entry.id});
    expect(past.entry).toEqual(entry);

    const scaled = await ok(getItemOutputSchema, 'get_item', {
      id,
      scale: {servings: 4},
    });
    expect(scaled.recipes?.[0]?.total.nutrients.kcal).toBeCloseTo(1320);
    const stored = await ok(getItemOutputSchema, 'get_item', {id});
    expect(stored.recipes?.[0]?.servings).toBe(2);

    const copy = await ok(saveRecipeOutputSchema, 'save_recipe', {
      copy_from: id,
      name: 'Test Bowl Copy',
      scale: {factor: 0.5},
    });
    expect(copy.recipe.id).not.toBe(id);
    expect(copy.recipe.total.nutrients.kcal).toBeCloseTo(330);

    await ok(removeOutputSchema, 'delete_item', {id});
    const gone = await crumb.write.call('log_food', {
      food_day: DAY,
      meal: 'lunch',
      items: [{food_key: id}],
    });
    expect(gone.error).toContain('deleted');
    const again = await ok(removeOutputSchema, 'delete_item', {id});
    expect(again.changed).toBe(false);
    const restored = await ok(removeOutputSchema, 'restore_item', {id});
    expect(restored).toMatchObject({id, deleted: false, changed: true});
    await logOne({food_key: id, amount: 1, unit: 'serving'});
  });

  it('keeps an entry at 01:30 on the food day that was sent', async () => {
    const entry = await logOne(
      {words: 'banana', amount: 1},
      {
        food_day: '2026-12-26',
        eaten_at: '2026-12-27T01:30:00+05:30',
        meal: 'dinner',
      },
    );
    expect(entry.food_day).toBe('2026-12-26');
    expect(entry.eaten_at).toContain('2026-12-27T01:30');
    const moved = await ok(updateEntryOutputSchema, 'update_entry', {
      id: entry.id,
      eaten_at: '2026-12-27T02:00:00+05:30',
    });
    expect(moved.entry?.food_day).toBe('2026-12-26');
  });

  it('does not change last week with a new goal', async () => {
    const goal = {metric: 'kcal', kind: 'maximum'};
    await ok(setGoalOutputSchema, 'set_goal', {
      goals: [{...goal, amount: 2500, start_date: '2026-12-01'}],
    });
    await ok(setGoalOutputSchema, 'set_goal', {
      goals: [{...goal, amount: 2000}],
    });
    await logOne({words: 'banana', amount: 1}, {food_day: '2026-12-20'});
    await logOne({words: 'banana', amount: 1});
    const log = await ok(getLogOutputSchema, 'get_log', {
      from: '2026-12-20',
      to: DAY,
    });
    const goals = Object.fromEntries(
      log.days.map(day => [day.food_day, day.goals[0]?.amount]),
    );
    expect(goals['2026-12-20']).toBe(2500);
    expect(goals[DAY]).toBe(2000);
  });

  it('adds up water, a saved meal, a copied day and a week average', async () => {
    const meal = await ok(savedMealSchema, 'save_meal', {
      name: 'Usual Plate',
      items: [
        {food_key: 'demo:1', amount: 100, unit: 'g'},
        {food_key: 'demo:2', amount: 100, unit: 'g'},
      ],
    });
    const plate = await ok(logFoodOutputSchema, 'log_food', {
      food_day: '2026-12-21',
      meal: 'lunch',
      items: [{food_key: meal.id}],
    });
    expect(plate.entries).toHaveLength(2);
    expect(plate.day?.total.nutrients.kcal).toBeCloseTo(240);
    await ok(logWaterOutputSchema, 'log_water', {
      amount: 2,
      unit: 'glass',
      food_day: '2026-12-21',
    });

    const dry = await ok(copyEntriesOutputSchema, 'copy_entries', {
      from_day: '2026-12-21',
      to_day: '2026-12-22',
    });
    expect(dry.day.water_ml).toBeNull();
    const wet = await ok(copyEntriesOutputSchema, 'copy_entries', {
      from_day: '2026-12-21',
      to_day: '2026-12-23',
      include_water: true,
    });
    expect(wet.day).toMatchObject({entry_count: 2, water_ml: 500});
    expect(wet.day.total.nutrients.kcal).toBeCloseTo(240);

    // Stated kcal only: the other values are not known, and not 0.
    await logOne(
      {name: 'Fair Snack', nutrients: {kcal: 260}},
      {food_day: '2026-12-23'},
    );
    const log = await ok(getLogOutputSchema, 'get_log', {
      from: '2026-12-21',
      to: DAY,
      view: 'week',
    });
    const [week] = log.averages;
    expect(week?.average.kcal).toBeCloseTo((240 + 240 + 500) / 3);
    expect(week?.days_with_food).toBe(3);
    const protein = week?.incomplete.find(
      part => part.nutrient === 'protein_g',
    );
    expect(protein?.days).toEqual(['2026-12-23']);
    expect(week?.water_ml).toBe(500);
  });

  it('finds and logs a new menu item without a restart', async () => {
    const item = await ok(menuItemSchema, 'save_menu_item', {
      restaurant: {name: 'Test Diner'},
      name: 'Zapper Wrap',
      sizes: [
        {
          label: 'Regular',
          is_default: true,
          grams: 200,
          nutrients: {kcal: 450},
          source: {
            kind: 'official',
            url: 'https://example.com/menu',
            checked_on: DAY,
          },
        },
      ],
    });
    const found = await ok(searchFoodOutputSchema, 'search_food', {
      query: 'test diner zapper wrap',
    });
    const [first] = found.candidates;
    expect(first?.food.food_key).toContain(item.id);
    const entry = await logOne({food_key: first?.food.food_key, amount: 2});
    expect(entry.nutrients.kcal).toBe(900);
  });

  it('edits, corrects and removes own foods and entries', async () => {
    const own = await ok(ownFoodSchema, 'save_food', {
      name: 'Home Mix',
      basis: 'per_100g',
      nutrients: {kcal: 400},
    });
    await ok(ownFoodSchema, 'save_food', {id: own.id, nutrients: {kcal: 500}});
    const entry = await logOne({words: 'home mix', amount: 50, unit: 'g'});
    expect(entry.nutrients).toMatchObject({kcal: 250, protein_g: null});
    const updated = await ok(updateEntryOutputSchema, 'update_entry', {
      id: entry.id,
      amount: 100,
    });
    expect(updated.entry?.nutrients.kcal).toBe(500);
    await ok(removeOutputSchema, 'delete_item', {id: entry.id});
    const log = await ok(getLogOutputSchema, 'get_log', {from: DAY});
    expect(log.entries).toEqual([]);
  });

  it('writes nothing when one item is not sure, and nothing twice', async () => {
    const items = [
      {words: 'banana', amount: 1},
      {words: 'mystery laddu', amount: 1},
    ];
    const unsure = await ok(logFoodOutputSchema, 'log_food', {
      food_day: DAY,
      meal: 'snack',
      items,
      repeat_key: 'contract-1',
    });
    expect(unsure).toMatchObject({logged: false, entries: [], day: null});
    const sure = {
      food_day: DAY,
      meal: 'snack',
      items: items.slice(0, 1),
      repeat_key: 'contract-1',
    };
    const first = await ok(logFoodOutputSchema, 'log_food', sure);
    const second = await ok(logFoodOutputSchema, 'log_food', sure);
    expect(second).toEqual(first);
    const log = await ok(getLogOutputSchema, 'get_log', {from: DAY});
    expect(log.entries).toHaveLength(1);
  });

  it('shows and saves the settings, and refuses a repeated start time', async () => {
    const server = {
      time_zone: 'Asia/Kolkata',
      glass_ml: 250,
      bottle_ml: 1000,
    };
    const settings = await ok(settingsOutputSchema, 'save_settings', {});
    expect(settings).toEqual({...DEFAULT_USER_SETTINGS, ...server});
    const saved = await ok(settingsOutputSchema, 'save_settings', {
      day_start: '04:00',
    });
    expect(saved).toEqual({...settings, day_start: '04:00'});
    // A client cannot change the values of the server.
    for (const [key, value] of Object.entries(server)) {
      const refused = await crumb.write.call('save_settings', {[key]: value});
      expect([key, refused.ok]).toEqual([key, false]);
      expect(refused.error).toContain(
        transport === 'REST' ? 'invalid_input' : key,
      );
    }
    const answer = await crumb.write.call('save_settings', {
      meal_times: [
        {time: '08:00', meal: 'breakfast'},
        {time: '08:00', meal: 'lunch'},
      ],
    });
    expect(answer.ok).toBe(false);
    expect(answer.error).toContain('invalid_input');
    expect(await ok(settingsOutputSchema, 'save_settings', {})).toEqual(saved);
  });

  it('puts a snack at 01:30 on the day before when the food day starts at 04:00', async () => {
    await ok(settingsOutputSchema, 'save_settings', {day_start: '04:00'});
    const food = {name: 'Test Toast', nutrients: {kcal: 100}};
    const logged = await ok(logFoodOutputSchema, 'log_food', {
      items: [
        {...food, eaten_at: '2026-12-26T17:00:00+05:30'},
        {...food, eaten_at: '2026-12-26T20:00:00+05:30'},
        {...food, eaten_at: '2026-12-27T01:30:00+05:30'},
        {...food, eaten_at: '2026-12-27T04:00:00+05:30', meal: 'breakfast'},
      ],
    });
    expect(logged.entries.map(entry => [entry.food_day, entry.meal])).toEqual([
      ['2026-12-26', 'snack'],
      ['2026-12-26', 'dinner'],
      ['2026-12-26', 'snack'],
      ['2026-12-27', 'breakfast'],
    ]);
    expect(logged.days.map(day => day.food_day)).toEqual([
      '2026-12-26',
      '2026-12-27',
    ]);
    const log = await ok(getLogOutputSchema, 'get_log', {from: '2026-12-26'});
    const meals = log.days[0]?.meals ?? [];
    expect(meals.map(meal => [meal.meal, meal.first_eaten_at])).toEqual([
      ['snack', '2026-12-26T17:00:00+05:30'],
      ['dinner', '2026-12-26T20:00:00+05:30'],
      ['snack', '2026-12-27T01:30:00+05:30'],
    ]);
    expect(log.days[0]?.total.nutrients.kcal).toBe(300);
  });

  it('refuses every write with a read token, and plain water as food', async () => {
    const entry = await logOne({words: 'banana', amount: 1});
    const writes: Array<[string, Record<string, unknown>]> = [
      [
        'log_food',
        {food_day: DAY, meal: 'lunch', items: [{words: 'banana', amount: 1}]},
      ],
      ['log_water', {amount: 1, unit: 'glass'}],
      ['update_entry', {id: entry.id, amount: 5}],
      ['copy_entries', {entry_id: entry.id}],
      ['save_food', {name: 'X', basis: 'per_100g', nutrients: {kcal: 1}}],
      ['save_recipe', {name: 'X', ingredients: [{food_key: 'demo:1'}]}],
      ['save_meal', {name: 'X', items: [{food_key: 'demo:1'}]}],
      [
        'save_menu_item',
        {restaurant: {name: 'X'}, name: 'Y', sizes: [{label: 'Z'}]},
      ],
      ['set_goal', {goals: [{metric: 'kcal', kind: 'target', amount: 1}]}],
      ['save_settings', {day_start: '01:00'}],
      ['delete_item', {id: entry.id}],
      ['restore_item', {id: entry.id}],
    ];
    for (const [tool, args] of writes) {
      const answer = await crumb.read.call(tool, args);
      expect([tool, answer.ok]).toEqual([tool, false]);
      expect(answer.error).toMatch(/write/);
    }
    const log = await crumb.read.call('get_log', {from: DAY});
    expect(getLogOutputSchema.parse(log.data).entries).toEqual([entry]);

    const water = await crumb.write.call('log_food', {
      food_day: DAY,
      meal: 'lunch',
      items: [{words: 'water', amount: 1, unit: 'glass'}],
    });
    expect(water.error).toContain('use_log_water');
  });
});
