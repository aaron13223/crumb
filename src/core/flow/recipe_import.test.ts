import {describe, expect, it} from 'vitest';
import {nutrients} from '../../../tests/fixtures/core.ts';
import {
  copyEntriesInputSchema,
  getLogInputSchema,
  logFoodInputSchema,
  updateEntryInputSchema,
} from '../../schemas/log.ts';
import {
  deleteItemInputSchema,
  getItemInputSchema,
} from '../../schemas/items.ts';
import {getMetricsInputSchema} from '../../schemas/metrics.ts';
import {
  saveMealInputSchema,
  saveRecipeInputSchema,
} from '../../schemas/recipes.ts';
import {
  scaleNutrients,
  sumNutrients,
  withNutrients,
  withPartial,
} from '../nutrition/nutrients.ts';
import {crumbError, setupFlow} from './test_helpers.ts';

type App = ReturnType<typeof setupFlow>['app'];

const DAY = '2026-12-26';

function save(app: App, data: Record<string, unknown>) {
  return app.saveRecipe(saveRecipeInputSchema.parse(data));
}

function log(app: App, item: Record<string, unknown>) {
  const result = app.logFood(
    logFoodInputSchema.parse({items: [item], food_day: DAY, meal: 'lunch'}),
  );
  const entry = result.entries[0];
  if (entry === undefined || result.day === null) throw new Error('No entry.');
  return {entry, day: result.day};
}

/** 600 kcal of paneer, and salt without a kcal value. */
const PIE = {
  name: 'Test Pie',
  servings: 2,
  cooked_grams: 400,
  ingredients: [
    {food_key: 'demo:11', amount: 200, unit: 'g', group: 'Filling'},
    {name: 'Zorp sauce', group: 'Dip'},
  ],
};

describe('ingredient groups and links', () => {
  it('keeps the groups and links in an edit, a copy and a scaled view', () => {
    const {app} = setupFlow();
    const links = [
      {url: 'https://example.com/video', title: 'Video'},
      {url: 'https://example.com/b'},
    ];
    const stored = [links[0], {url: 'https://example.com/b', title: null}];
    const {recipe} = save(app, {
      ...PIE,
      links,
      source_url: 'https://example.com/a',
    });
    expect(recipe.links).toEqual(stored);
    expect(recipe.source_url).toBe('https://example.com/a');
    const groups = (item: typeof recipe) =>
      item.ingredients.map(line => line.group);
    expect(groups(recipe)).toEqual(['Filling', 'Dip']);

    const edited = save(app, {
      id: recipe.id,
      version: 1,
      ingredients: [
        {id: recipe.ingredients[0]?.id},
        {id: recipe.ingredients[1]?.id, group: null},
      ],
    }).recipe;
    expect(groups(edited)).toEqual(['Filling', null]);
    expect(edited.links).toEqual(stored);

    const copy = save(app, {copy_from: recipe.id}).recipe;
    expect(groups(copy)).toEqual(['Filling', null]);
    expect(copy.links).toEqual(stored);
    const scaled = app.getItem(
      getItemInputSchema.parse({id: recipe.id, scale: {factor: 2}}),
    ).recipes?.[0];
    expect(scaled?.ingredients[0]?.group).toBe('Filling');
    expect(
      save(app, {id: recipe.id, version: 2, links: []}).recipe.links,
    ).toEqual([]);
  });

  it('refuses a link that is not a URL', () => {
    expect(
      saveRecipeInputSchema.safeParse({...PIE, links: [{url: 'page 12'}]})
        .success,
    ).toBe(false);
  });
});

describe('recipe import with import_key', () => {
  it('adds nothing the second time, and keeps the edits of the user', () => {
    const {app, main} = setupFlow();
    const first = save(app, {...PIE, import_key: 'note-1'});
    expect(first).toMatchObject({
      already_there: false,
      recipe: {import_key: 'note-1', version: 1},
    });
    save(app, {id: first.recipe.id, version: 1, name: 'My Pie'});
    const second = save(app, {...PIE, import_key: 'note-1'});
    expect(second).toMatchObject({
      already_there: true,
      recipe: {id: first.recipe.id, name: 'My Pie', version: 2},
    });
    expect(main.prepare('SELECT count(*) FROM recipes').pluck().get()).toBe(1);
  });

  it('does not bring back a deleted recipe', () => {
    const {app} = setupFlow();
    const {recipe} = save(app, {...PIE, import_key: 'note-1'});
    app.deleteItem(deleteItemInputSchema.parse({id: recipe.id}));
    expect(save(app, {...PIE, import_key: 'note-1'})).toMatchObject({
      already_there: true,
      recipe: {id: recipe.id, deleted: true},
    });
  });

  it('refuses the key with id or copy_from, and does not copy it', () => {
    const {app} = setupFlow();
    const {recipe} = save(app, {...PIE, import_key: 'note-1'});
    for (const data of [{id: recipe.id, version: 1}, {copy_from: recipe.id}]) {
      expect(
        crumbError(() => save(app, {...data, import_key: 'note-2'}))?.code,
      ).toBe('invalid_input');
    }
    expect(save(app, {copy_from: recipe.id}).recipe.import_key).toBeNull();
  });
});

describe('partial nutrients', () => {
  it('scales, sums and replaces partial values', () => {
    const partial = withPartial(nutrients({kcal: 100, fat_g: 5}), [
      'kcal',
      'fat_g',
      'sugar_g',
    ]);
    // An unknown value is not partial.
    expect(partial.partial).toEqual(['kcal', 'fat_g']);
    expect(scaleNutrients(partial, 2)).toMatchObject({
      kcal: 200,
      partial: ['kcal', 'fat_g'],
    });
    expect(withNutrients(partial, {kcal: 150}).partial).toEqual(['fat_g']);
    expect(withNutrients(partial, {kcal: 150, fat_g: 6})).not.toHaveProperty(
      'partial',
    );
    const sum = sumNutrients([
      {name: 'Pie', nutrients: partial},
      {name: 'Tea', nutrients: nutrients({kcal: 10, fat_g: 0})},
    ]);
    expect(sum.nutrients).toMatchObject({
      kcal: 110,
      partial: ['kcal', 'fat_g'],
    });
    expect(sum.missing).toContainEqual({nutrient: 'kcal', names: ['Pie']});
  });

  it('shows a partial recipe in the recipe, the entry and the day', () => {
    const {app} = setupFlow();
    const {recipe} = save(app, PIE);
    expect(recipe.per_serving).toMatchObject({kcal: 300});
    expect(recipe.per_serving?.partial).toContain('kcal');
    expect(recipe.per_100g?.partial).toContain('kcal');
    const {entry, day} = log(app, {food_key: recipe.id, amount: 1});
    expect(entry.nutrients).toMatchObject({kcal: 300});
    expect(entry.nutrients.partial).toContain('kcal');
    expect(day.total.missing).toContainEqual({
      nutrient: 'kcal',
      names: ['Test Pie'],
    });
    const copy = app.copyEntries(
      copyEntriesInputSchema.parse({entry_id: entry.id, to_day: DAY}),
    ).entries[0];
    expect(copy?.nutrients.partial).toContain('kcal');
  });

  it('does not count the day in the mean, but gives a minimum', () => {
    const {app} = setupFlow();
    log(app, {food_key: save(app, PIE).recipe.id, amount: 1});
    const kcal = app.getMetrics(
      getMetricsInputSchema.parse({from: DAY, to: DAY, nutrients: ['kcal']}),
    ).nutrients[0];
    expect(kcal).toMatchObject({days_used: 0, mean: null, at_least: 300});
    const week = app.getLog(getLogInputSchema.parse({from: DAY, view: 'week'}));
    expect(week.averages?.[0]?.average.kcal).toBeNull();
  });

  it('is complete again if the user states the kcal', () => {
    const {app} = setupFlow();
    const {recipe} = save(app, PIE);
    const {entry} = log(app, {food_key: recipe.id, amount: 1});
    const updated = app.updateEntry(
      updateEntryInputSchema.parse({id: entry.id, nutrients: {kcal: 340}}),
    );
    expect(updated.entry?.nutrients.partial).not.toContain('kcal');
    expect(
      updated.days[0]?.total.missing.some(item => item.nutrient === 'kcal'),
    ).toBe(false);
  });

  it('stays partial inside a different recipe and a saved meal', () => {
    const {app} = setupFlow();
    const {recipe} = save(app, PIE);
    const line = {food_key: recipe.id, amount: 1, unit: 'serving'};
    const outer = save(app, {
      name: 'Test Platter',
      servings: 1,
      ingredients: [line],
    }).recipe;
    expect(outer.total.nutrients.partial).toContain('kcal');
    expect(outer.total.missing).toContainEqual({
      nutrient: 'kcal',
      names: ['Test Pie'],
    });
    const meal = app.saveMeal(
      saveMealInputSchema.parse({name: 'Test Set', items: [line]}),
    );
    expect(log(app, {food_key: meal.id}).entry.nutrients.partial).toContain(
      'kcal',
    );
    const error = crumbError(() =>
      log(app, {food_key: meal.id, scale_to_kcal: 500}),
    );
    expect(error?.message).toContain('has no kcal value');
  });

  it('adds no field if all values are known', () => {
    const {app} = setupFlow();
    const {entry} = log(app, {food_key: 'demo:11', amount: 100, unit: 'g'});
    expect(entry.nutrients).not.toHaveProperty('partial');
  });

  it('makes the flag of the entry agree with its kcal', () => {
    const {app} = setupFlow();
    const {recipe} = save(app, PIE);
    const flag = 'incomplete_nutrition';
    const sauce = recipe.ingredients[1]?.id;
    const portion = {food_key: recipe.id, amount: 1};
    const flagsAfter = (changes: Record<string, unknown>) =>
      log(app, {...portion, changes}).entry.flags;
    expect(log(app, portion).entry.flags).toContain(flag);
    expect(flagsAfter({remove: [sauce]})).not.toContain(flag);
    expect(
      flagsAfter({set: [{id: sauce, nutrients: {kcal: 20}}]}),
    ).not.toContain(flag);

    const full = save(app, {
      ...PIE,
      name: 'Full Pie',
      ingredients: [PIE.ingredients[0]],
    }).recipe;
    const added = log(app, {
      food_key: full.id,
      amount: 1,
      changes: {add: [{name: 'Zorp salt'}]},
    }).entry;
    expect(added.flags).toContain(flag);
    expect(added.nutrients.partial).toContain('kcal');

    const {entry} = log(app, portion);
    const update = (nutrients: Record<string, number>) =>
      app.updateEntry(updateEntryInputSchema.parse({id: entry.id, nutrients}))
        .entry?.flags;
    expect(update({fat_g: 3})).toContain(flag);
    expect(update({kcal: 340})).toEqual(['stated']);
  });

  it('marks only the partial food of a saved meal', () => {
    const {app} = setupFlow();
    const {recipe} = save(app, PIE);
    const meal = app.saveMeal(
      saveMealInputSchema.parse({
        name: 'Test Set',
        items: [
          {food_key: recipe.id, amount: 1, unit: 'serving'},
          {food_key: 'demo:11', amount: 100, unit: 'g', group: 'Side'},
        ],
      }),
    );
    expect(meal.items[1]?.group).toBe('Side');
    const entries = app.logFood(
      logFoodInputSchema.parse({
        items: [{food_key: meal.id}],
        food_day: DAY,
        meal: 'lunch',
      }),
    ).entries;
    expect(
      entries.map(entry => entry.flags.includes('incomplete_nutrition')),
    ).toEqual([true, false]);
  });

  it('marks a micro that only some lines have', () => {
    const micro = (potassium: number) => ({
      kcal: 10,
      micros: {potassium_mg: potassium},
    });
    const sum = sumNutrients([
      {name: 'A', nutrients: nutrients(micro(100))},
      {name: 'B', nutrients: nutrients({kcal: 10})},
    ]);
    expect(sum.nutrients.partial).toContain('potassium_mg');
    expect(sum.missing.map(item => item.nutrient)).not.toContain(
      'potassium_mg',
    );
    expect(scaleNutrients(sum.nutrients, 2).partial).toContain('potassium_mg');
    expect(
      withNutrients(sum.nutrients, micro(150)).partial ?? [],
    ).not.toContain('potassium_mg');
  });
});
