import {describe, expect, it} from 'vitest';
import {saveFoodInputSchema} from '../../schemas/foods.ts';
import {importLogInputSchema} from '../../schemas/import_log.ts';
import {getItemInputSchema} from '../../schemas/items.ts';
import {logFoodInputSchema, updateEntryInputSchema} from '../../schemas/log.ts';
import type {LogEntry} from '../../schemas/log.ts';
import {
  saveMealInputSchema,
  saveRecipeInputSchema,
} from '../../schemas/recipes.ts';
import {crumbError, setupFlow} from './test_helpers.ts';
import type {FlowTestContext} from './test_helpers.ts';

const DAY = '2026-12-27';
// The SHA-256 of the sorted JSON of the entry without client_id.
const HASH_OF_0_9_0 =
  '2a21e9b8092e51f47d46af86ce0a6f60b1b221c0071cf855ce49b88218427ede';

function log(flow: FlowTestContext, item: Record<string, unknown>): LogEntry[] {
  return flow.app.logFood(
    logFoodInputSchema.parse({items: [item], food_day: DAY, meal: 'lunch'}),
  ).entries;
}

function update(flow: FlowTestContext, data: Record<string, unknown>) {
  return flow.app.updateEntry(updateEntryInputSchema.parse(data));
}

function importEntries(flow: FlowTestContext, entries: unknown[]) {
  return flow.app.importLog(importLogInputSchema.parse({entries}));
}

function guessFood(flow: FlowTestContext): string {
  return flow.app.saveFood(
    saveFoodInputSchema.parse({
      name: 'Invented bar',
      basis: 'per_serving',
      serving_grams: 50,
      nutrients: {kcal: 100},
      estimate: true,
    }),
  ).food_key;
}

function isEstimate(entry: LogEntry | null | undefined): boolean {
  if (entry === null || entry === undefined) throw new Error('No entry.');
  return entry.flags.includes('estimate');
}

describe('estimate in logFood', () => {
  const paths: [string, Record<string, unknown>][] = [
    ['words', {words: 'dal tadka'}],
    ['words with kcal', {words: 'dal tadka', nutrients: {kcal: 100}}],
    ['food_key', {food_key: 'demo:2'}],
    ['name with nutrients', {name: 'Invented stew', nutrients: {kcal: 90}}],
    ['scale_to_kcal', {food_key: 'demo:2', scale_to_kcal: 200}],
    ['words with scale_to_kcal', {words: 'dal tadka', scale_to_kcal: 200}],
  ];

  it.each(paths)('sets the mark for %s', (_path, item) => {
    const flow = setupFlow();
    expect(isEstimate(log(flow, item)[0])).toBe(false);
    expect(isEstimate(log(flow, {...item, estimate: true})[0])).toBe(true);
  });

  it('wins over the mark of the food, also when absent stays', () => {
    const flow = setupFlow();
    const guess = guessFood(flow);
    expect(isEstimate(log(flow, {food_key: guess})[0])).toBe(true);
    expect(isEstimate(log(flow, {food_key: guess, estimate: false})[0])).toBe(
      false,
    );
  });

  it('applies to a recipe and to each entry of a saved meal', () => {
    const flow = setupFlow();
    const recipe = flow.app.saveRecipe(
      saveRecipeInputSchema.parse({
        name: 'Invented pot',
        ingredients: [{food_key: 'demo:2', amount: 1, unit: 'katori'}],
        servings: 2,
      }),
    );
    const meal = flow.app.saveMeal(
      saveMealInputSchema.parse({
        name: 'Invented plate',
        items: [
          {food_key: 'demo:2', amount: 1, unit: 'katori'},
          {food_key: 'demo:5', amount: 2, unit: 'piece'},
        ],
      }),
    );
    const recipeKey = recipe.recipe.id;
    const mealKey = meal.id;
    expect(
      isEstimate(log(flow, {food_key: recipeKey, estimate: true})[0]),
    ).toBe(true);
    for (const item of [
      {food_key: mealKey, estimate: true},
      {food_key: mealKey, scale_to_kcal: 400, estimate: true},
    ]) {
      const entries = log(flow, item);
      expect(entries).toHaveLength(2);
      expect(entries.map(isEstimate)).toEqual([true, true]);
    }
  });
});

describe('name and estimate of a line', () => {
  function meal(flow: FlowTestContext, items: unknown[]) {
    return flow.app.saveMeal(
      saveMealInputSchema.parse({name: 'Invented plate', items}),
    );
  }

  function recipe(flow: FlowTestContext, data: Record<string, unknown>) {
    return flow.app.saveRecipe(saveRecipeInputSchema.parse(data)).recipe;
  }

  function pot(flow: FlowTestContext, estimate: boolean) {
    return recipe(flow, {
      name: 'Invented pot',
      ingredients: [
        {food_key: 'demo:2', amount: 1, unit: 'katori'},
        {name: 'Invented spice', nutrients: {kcal: 10}, estimate},
      ],
      servings: 2,
    });
  }

  function read(flow: FlowTestContext, data: Record<string, unknown>) {
    return flow.app.getItem(getItemInputSchema.parse(data));
  }

  const PLAIN = {food_key: 'demo:5', amount: 2, unit: 'piece'};

  it('saves, reads and logs the name and the mark of a linked line', () => {
    const flow = setupFlow();
    const saved = meal(flow, [
      {food_key: 'demo:2', name: 'Invented dal', estimate: true},
      PLAIN,
    ]);
    const [stored] = read(flow, {id: saved.id}).saved_meals ?? [];
    expect(stored?.items[0]).toMatchObject({
      food_key: 'demo:2',
      name: 'Invented dal',
      estimate: true,
    });
    expect(stored?.items[1]?.estimate).toBe(false);
    const entries = log(flow, {food_key: saved.id});
    expect(entries[0]?.name).toBe('Invented dal');
    expect(entries.map(isEstimate)).toEqual([true, false]);
  });

  it('takes the name and the mark of the food when they are not sent', () => {
    const flow = setupFlow();
    const guess = guessFood(flow);
    const saved = meal(flow, [
      {food_key: guess},
      {food_key: guess, estimate: false},
      {name: 'Invented spice'},
    ]);
    expect(saved.items[0]?.name).toBe('Invented bar');
    expect(saved.items.map(line => line.estimate)).toEqual([
      true,
      false,
      false,
    ]);
  });

  it('keeps or replaces the name and the mark in an edit', () => {
    const flow = setupFlow();
    const guess = guessFood(flow);
    let saved = meal(flow, [{...PLAIN, name: 'Invented bread'}]);
    const id = saved.items[0]?.id;
    const edit = (line: Record<string, unknown>) => {
      saved = flow.app.saveMeal(
        saveMealInputSchema.parse({
          id: saved.id,
          version: saved.version,
          items: [{id, ...line}],
        }),
      );
      return saved.items[0];
    };
    expect(edit({estimate: true})).toMatchObject({
      name: 'Invented bread',
      estimate: true,
    });
    expect(edit({amount: 3})?.estimate).toBe(true);
    const plain = edit({food_key: 'demo:2'});
    expect(plain?.name).not.toBe('Invented bread');
    expect(plain?.estimate).toBe(false);
    expect(edit({food_key: guess, name: 'Invented snack'})).toMatchObject({
      name: 'Invented snack',
      estimate: true,
    });
  });

  it('keeps the mark in copies and scaled lines', () => {
    const flow = setupFlow();
    const source = pot(flow, true);
    const copy = recipe(flow, {copy_from: source.id, scale: {factor: 2}});
    expect(copy.ingredients.map(line => line.estimate)).toEqual([false, true]);
    const [view] =
      read(flow, {id: source.id, scale: {factor: 3}}).recipes ?? [];
    expect(view?.ingredients.map(line => line.estimate)).toEqual([false, true]);
    const saved = meal(flow, [{...PLAIN, estimate: true}]);
    const mealCopy = flow.app.saveMeal(
      saveMealInputSchema.parse({copy_from: saved.id}),
    );
    expect(mealCopy.items[0]?.estimate).toBe(true);
    expect(isEstimate(log(flow, {food_key: saved.id, amount: 2})[0])).toBe(
      true,
    );
  });

  it('takes the mark of the food in a refresh, and saves it', () => {
    const flow = setupFlow();
    const saved = recipe(flow, {
      name: 'Invented pot',
      ingredients: [
        {food_key: 'demo:2', estimate: true},
        {name: 'Invented spice', estimate: true},
      ],
    });
    const result = flow.app.saveRecipe(
      saveRecipeInputSchema.parse({
        id: saved.id,
        version: saved.version,
        refresh_nutrients: true,
      }),
    );
    // Only the mark of the first line changes, so no value is in the list.
    expect(result.changes).toEqual([]);
    const [stored] = read(flow, {id: saved.id}).recipes ?? [];
    const marks = stored?.ingredients.map(line => line.estimate);
    expect(marks).toEqual([false, true]);
  });

  it('marks a recipe entry from the lines after the changes', () => {
    const flow = setupFlow();
    const marked = pot(flow, true);
    const spice = marked.ingredients[1]?.id;
    const item = {food_key: marked.id};
    expect(isEstimate(log(flow, item)[0])).toBe(true);
    const removed = {...item, changes: {remove: [spice]}};
    expect(isEstimate(log(flow, removed)[0])).toBe(false);
    const cleared = {...item, changes: {set: [{id: spice, estimate: false}]}};
    expect(isEstimate(log(flow, cleared)[0])).toBe(false);
    const added = {
      ...removed,
      changes: {...removed.changes, add: [{name: 'Salt', estimate: true}]},
    };
    expect(isEstimate(log(flow, added)[0])).toBe(true);
    expect(isEstimate(log(flow, {...item, estimate: false})[0])).toBe(false);
  });

  it('passes the mark on through recipes and other ways to log', () => {
    const flow = setupFlow();
    const inner = pot(flow, true);
    const middle = recipe(flow, {
      name: 'Invented middle',
      ingredients: [{food_key: inner.id, amount: 1, unit: 'serving'}],
      servings: 1,
    });
    const outer = recipe(flow, {
      name: 'Invented outer',
      ingredients: [{food_key: middle.id, amount: 1, unit: 'serving'}],
      servings: 1,
    });
    expect(outer.ingredients[0]?.estimate).toBe(true);
    expect(isEstimate(log(flow, {food_key: outer.id})[0])).toBe(true);
    const scaled = {food_key: outer.id, scale_to_kcal: 100};
    expect(isEstimate(log(flow, scaled)[0])).toBe(true);
    const id = log(flow, {food_key: 'demo:2'})[0]?.id;
    expect(isEstimate(update(flow, {id, food_key: outer.id}).entry)).toBe(true);
  });

  it('marks one entry that is a full saved meal', () => {
    const flow = setupFlow();
    const saved = meal(flow, [{...PLAIN, estimate: true}]);
    const id = log(flow, {food_key: 'demo:2'})[0]?.id;
    expect(isEstimate(update(flow, {id, food_key: saved.id}).entry)).toBe(true);
  });

  it('logs an own recipe or meal with an estimated line by its words', () => {
    const flow = setupFlow();
    pot(flow, true);
    meal(flow, [{...PLAIN, estimate: true}]);
    for (const words of ['Invented pot', 'Invented plate']) {
      const entries = log(flow, {words});
      expect(entries).toHaveLength(1);
      expect(isEstimate(entries[0])).toBe(true);
    }
  });
});

describe('estimate in updateEntry', () => {
  it('sets and removes the mark when sent alone', () => {
    const flow = setupFlow();
    const entry = log(flow, {food_key: 'demo:2'})[0];
    const id = entry?.id ?? '';
    const set = update(flow, {id, estimate: true}).entry;
    expect(isEstimate(set)).toBe(true);
    expect(set?.nutrients).toEqual(entry?.nutrients);
    expect(isEstimate(update(flow, {id, estimate: false}).entry)).toBe(false);
  });

  it.each([
    ['amount', {amount: 2, unit: 'katori'}],
    ['nutrients', {nutrients: {protein_g: 3}}],
    ['kcal', {scale_to_kcal: 300}],
    ['grams', {grams: 80}],
    ['the same food', {food_key: 'demo:2'}],
  ])('keeps the mark when the edit changes %s', (_kind, edit) => {
    const flow = setupFlow();
    const marked = log(flow, {food_key: 'demo:2', estimate: true})[0];
    const plain = log(flow, {food_key: 'demo:2'})[0];
    expect(isEstimate(update(flow, {id: marked?.id, ...edit}).entry)).toBe(
      true,
    );
    expect(isEstimate(update(flow, {id: plain?.id, ...edit}).entry)).toBe(
      false,
    );
  });

  it('lets a new food decide, unless estimate is sent', () => {
    const flow = setupFlow();
    const guess = guessFood(flow);
    const id = log(flow, {food_key: 'demo:2', estimate: true})[0]?.id ?? '';
    expect(isEstimate(update(flow, {id, food_key: 'demo:3'}).entry)).toBe(
      false,
    );
    expect(isEstimate(update(flow, {id, food_key: guess}).entry)).toBe(true);
    expect(
      isEstimate(update(flow, {id, food_key: 'demo:2', estimate: true}).entry),
    ).toBe(true);
    expect(
      isEstimate(update(flow, {id, food_key: guess, estimate: false}).entry),
    ).toBe(false);
    expect(
      isEstimate(
        update(flow, {id, food_key: 'demo:3', scale_to_kcal: 100}).entry,
      ),
    ).toBe(false);
  });

  it('lets a new food decide when the user states its kcal', () => {
    const flow = setupFlow();
    const noWeight = flow.app.saveFood(
      saveFoodInputSchema.parse({
        name: 'Invented cube',
        basis: 'per_serving',
        nutrients: {kcal: 10},
      }),
    ).food_key;
    const id =
      log(flow, {food_key: 'demo:2', grams: 100, estimate: true})[0]?.id ?? '';
    const refused = crumbError(() =>
      update(flow, {id, food_key: noWeight, grams: 200}),
    );
    expect(refused?.code).toBe('unknown_unit');
    const result = update(flow, {
      id,
      food_key: noWeight,
      grams: 200,
      nutrients: {kcal: 40},
    });
    expect(result.entry?.grams).toBe(200);
    // The values of the old food do not stay.
    expect(result.entry?.nutrients).toMatchObject({kcal: 40, protein_g: null});
    expect(isEstimate(result.entry)).toBe(false);
  });

  it('goes back to the old mark', () => {
    const flow = setupFlow();
    const id = log(flow, {food_key: 'demo:2'})[0]?.id ?? '';
    update(flow, {id, estimate: true});
    expect(isEstimate(update(flow, {id, to_version: 1}).entry)).toBe(false);
    expect(isEstimate(update(flow, {id, to_version: 2}).entry)).toBe(true);
  });

  it('refuses estimate for water', () => {
    const flow = setupFlow();
    const imported = importEntries(flow, [
      {client_id: 'w-1', food_day: DAY, water: {amount: 250, unit: 'ml'}},
    ]);
    const id = imported.results[0]?.row_ids[0] ?? '';
    const error = crumbError(() => update(flow, {id, estimate: false}));
    expect(error?.code).toBe('invalid_input');
    expect(error?.message).toContain('Remove estimate');
  });
});

describe('estimate in importLog', () => {
  it('sets the mark and refuses it for water', () => {
    const flow = setupFlow();
    const result = importEntries(flow, [
      {
        client_id: 'f-1',
        food_day: DAY,
        meal: 'lunch',
        food_key: 'demo:2',
        estimate: true,
      },
    ]);
    expect(result.written).toBe(true);
    expect(
      flow.main.prepare('SELECT flags_json FROM log_entries').pluck().get(),
    ).toContain('estimate');

    const water = importEntries(flow, [
      {
        client_id: 'w-1',
        food_day: DAY,
        water: {amount: 250, unit: 'ml'},
        estimate: false,
      },
    ]);
    expect(water.results[0]?.error).toMatchObject({code: 'invalid_input'});
    expect(water.results[0]?.error?.message).toContain('Remove estimate');
  });

  it('keeps the hash of an entry without estimate', () => {
    const flow = setupFlow();
    const entry = {
      client_id: 'f-1',
      food_day: DAY,
      meal: 'lunch',
      food_key: 'demo:2',
    };
    importEntries(flow, [entry]);
    // Version 0.9.0 stored the same hash for this entry.
    expect(
      flow.main.prepare('SELECT entry_hash FROM import_ids').pluck().get(),
    ).toBe(HASH_OF_0_9_0);
    expect(importEntries(flow, [entry]).results[0]?.status).toBe(
      'already_there',
    );
  });
});
