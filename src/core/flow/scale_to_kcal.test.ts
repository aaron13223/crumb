import {describe, expect, it} from 'vitest';
import {logFoodInputSchema, updateEntryInputSchema} from '../../schemas/log.ts';
import type {LogEntry} from '../../schemas/log.ts';
import {
  saveMealInputSchema,
  saveRecipeInputSchema,
} from '../../schemas/recipes.ts';
import {crumbError, setupFlow} from './test_helpers.ts';

type App = ReturnType<typeof setupFlow>['app'];

function log(app: App, item: Record<string, unknown>) {
  return app.logFood(
    logFoodInputSchema.parse({
      items: [item],
      food_day: '2026-12-27',
      meal: 'lunch',
    }),
  );
}

function logOne(app: App, item: Record<string, unknown>): LogEntry {
  const entry = log(app, item).entries[0];
  if (entry === undefined) throw new Error('No entry.');
  return entry;
}

function update(app: App, data: Record<string, unknown>): LogEntry | null {
  return app.updateEntry(updateEntryInputSchema.parse(data)).entry;
}

function curry(app: App, cream: Record<string, unknown>): string {
  return app.saveRecipe(
    saveRecipeInputSchema.parse({
      name: 'Test Curry',
      servings: 2,
      cooked_grams: 600,
      ingredients: [
        {food_key: 'demo:11', amount: 200, unit: 'g'},
        {name: 'Cream', nutrients: cream},
      ],
    }),
  ).recipe.id;
}

describe('logFood with scale_to_kcal', () => {
  it('scales the amount and all nutrients in the unit', () => {
    const {app} = setupFlow();
    // One samosa is 60 g and has 186 kcal.
    const entry = logOne(app, {
      food_key: 'demo:35',
      unit: 'piece',
      scale_to_kcal: 465,
    });
    expect(entry).toMatchObject({
      amount: 2.5,
      unit: 'piece',
      grams: 150,
      source: 'catalog',
      flags: ['stated'],
      nutrients: {
        kcal: 465,
        protein_g: 7.5,
        carbs_g: 48,
        fat_g: 27,
        fibre_g: null,
      },
    });
  });

  it('uses grams if there is no unit, and keeps the exact kcal', () => {
    const {app} = setupFlow();
    const entry = logOne(app, {food_key: 'demo:35', scale_to_kcal: 852});
    expect(entry).toMatchObject({amount: 274.839, unit: 'g', grams: 274.839});
    expect(entry.nutrients.kcal).toBe(852);
    expect(entry.nutrients.protein_g).toBeCloseTo(13.742, 3);
  });

  it('works with words, and writes nothing if the food is not sure', () => {
    const {app} = setupFlow();
    expect(logOne(app, {words: 'samosa', scale_to_kcal: 310})).toMatchObject({
      grams: 100,
      food_key: 'demo:35',
    });
    const unsure = log(app, {words: 'granola', scale_to_kcal: 300});
    expect(unsure.logged).toBe(false);
    expect(unsure.unsure).toHaveLength(1);
  });

  it('does not make the amount the usual amount of a learned name', () => {
    const {app} = setupFlow();
    log(app, {words: 'snack', food_key: 'demo:35', amount: 2, unit: 'piece'});
    log(app, {words: 'snack', food_key: 'demo:35', scale_to_kcal: 852});
    const found = app.searchFood({query: 'snack', limit: 5});
    expect(found.candidates[0]?.portion.grams).toBe(120);
  });

  it('scales a recipe and each food of a saved meal', () => {
    const {app} = setupFlow();
    // 600 kcal of paneer and 200 kcal of cream make two servings.
    const recipe = curry(app, {kcal: 200, protein_g: 4});
    expect(logOne(app, {food_key: recipe, scale_to_kcal: 600})).toMatchObject({
      amount: 1.5,
      unit: 'serving',
      grams: 450,
      nutrients: {kcal: 600, protein_g: 30},
    });
    const meal = app.saveMeal(
      saveMealInputSchema.parse({
        name: 'Test Lunch',
        items: [
          {food_key: 'demo:35', amount: 100, unit: 'g'},
          {food_key: 'demo:22', amount: 1, unit: 'cup'},
        ],
      }),
    );
    const entries = log(app, {food_key: meal.id, scale_to_kcal: 620}).entries;
    expect(entries.map(entry => entry.nutrients.kcal)).toEqual([620, 0]);
    expect(entries.map(entry => entry.grams)).toEqual([200, 480]);
  });

  it.each([
    ['0 kcal', {food_key: 'demo:22'}, 'is 0'],
    ['unknown kcal', {food_key: 'demo:25'}, 'is not known'],
  ])('writes nothing for a food with %s', (_name, item, reason) => {
    const {app, main} = setupFlow();
    const error = crumbError(() => log(app, {...item, scale_to_kcal: 100}));
    expect(error?.code).toBe('invalid_input');
    expect(error?.message).toContain(reason);
    expect(error?.message).toContain('Send nutrients');
    expect(main.prepare('SELECT count(*) FROM log_entries').pluck().get()).toBe(
      0,
    );
  });

  it('refuses a recipe with an ingredient without kcal', () => {
    const {app} = setupFlow();
    const recipe = curry(app, {protein_g: 4});
    expect(
      crumbError(() => log(app, {food_key: recipe, scale_to_kcal: 600}))
        ?.message,
    ).toContain('ingredients has no kcal');
  });

  it.each([{amount: 1}, {grams: 100}, {nutrients: {kcal: 100}}, {changes: {}}])(
    'refuses %o in the same item',
    extra => {
      const {app} = setupFlow();
      expect(
        crumbError(() =>
          log(app, {food_key: 'demo:35', scale_to_kcal: 100, ...extra}),
        )?.code,
      ).toBe('invalid_input');
    },
  );

  it('refuses a unit that the food does not have', () => {
    const {app} = setupFlow();
    expect(
      crumbError(() =>
        log(app, {food_key: 'demo:35', unit: 'zorp', scale_to_kcal: 100}),
      )?.code,
    ).toBe('unknown_unit');
  });
});

describe('updateEntry with scale_to_kcal', () => {
  it('scales the present entry', () => {
    const {app} = setupFlow();
    const {id} = logOne(app, {food_key: 'demo:35', amount: 1, unit: 'piece'});
    expect(update(app, {id, scale_to_kcal: 372})).toMatchObject({
      amount: 2,
      unit: 'piece',
      grams: 120,
      flags: ['stated'],
      nutrients: {kcal: 372, protein_g: 6},
    });
  });

  it('corrects an entry with stated kcal and old macros with food_key', () => {
    const {app} = setupFlow();
    const {id} = logOne(app, {
      food_key: 'demo:35',
      amount: 1,
      unit: 'piece',
      nutrients: {kcal: 372},
    });
    expect(
      update(app, {
        id,
        food_key: 'demo:35',
        unit: 'piece',
        scale_to_kcal: 372,
      }),
    ).toMatchObject({amount: 2, nutrients: {kcal: 372, protein_g: 6}});
  });

  it('scales an entry without an amount, and refuses unknown kcal', () => {
    const {app} = setupFlow();
    const known = logOne(app, {
      name: 'Pie',
      nutrients: {kcal: 200, fat_g: 10},
    });
    expect(update(app, {id: known.id, scale_to_kcal: 300})).toMatchObject({
      amount: null,
      grams: null,
      nutrients: {kcal: 300, fat_g: 15, protein_g: null},
    });
    const unknown = logOne(app, {name: 'Pie', nutrients: {fat_g: 10}});
    expect(
      crumbError(() => update(app, {id: unknown.id, scale_to_kcal: 300}))
        ?.message,
    ).toContain('not known');
  });

  it('refuses an amount, a unit without food_key, and water', () => {
    const {app} = setupFlow();
    const {id} = logOne(app, {food_key: 'demo:35', amount: 1, unit: 'piece'});
    const water = app.logWater({amount: 200, unit: 'ml'}).entry.id;
    for (const data of [{id, amount: 2}, {id, unit: 'g'}, {id: water}]) {
      expect(
        crumbError(() => update(app, {...data, scale_to_kcal: 100}))?.code,
      ).toBe('invalid_input');
    }
  });
});
