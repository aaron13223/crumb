import {describe, expect, it} from 'vitest';
import {saveFoodInputSchema} from '../../schemas/foods.ts';
import {importLogInputSchema} from '../../schemas/import_log.ts';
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

  it('lets a new food decide when only its grams scale the entry', () => {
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
    const result = update(flow, {id, food_key: noWeight, grams: 200});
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
