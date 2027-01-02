import {describe, expect, it} from 'vitest';
import {
  FIXED_NOW,
  FixedClock,
  fakeLookup,
  fakePortions,
  foodItem,
  memoryMain,
  nutrients,
  noReplacements,
} from '../../../tests/fixtures/core.ts';
import type {FoodItem} from '../../schemas/foods.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {FoodLookup, Replacements} from '../contracts/food_lookup.ts';
import {SqliteRecipeService} from './recipe_service.ts';

const ISO_NOW = new Date(FIXED_NOW).toISOString();
const FOOD_KEY = 'own:testfood01';
const OTHER_KEY = 'own:other00001';

function setup(
  initialFoods: FoodItem[] = [foodItem()],
  replacements: Replacements = noReplacements,
): {
  clock: FixedClock;
  db: ReturnType<typeof memoryMain>;
  foods: FoodItem[];
  service: SqliteRecipeService;
} {
  const db = memoryMain();
  const clock = new FixedClock();
  const foods = [...initialFoods];
  const external = fakeLookup(foods);
  let serviceRef: SqliteRecipeService | null = null;
  const lookup: FoodLookup = {
    get(key) {
      if (key.startsWith('recipe:')) return serviceRef?.get(key) ?? null;
      return external.get(key);
    },
  };
  const service = new SqliteRecipeService({
    replacements,
    db,
    clock,
    foods: lookup,
    portions: fakePortions,
  });
  serviceRef = service;
  return {clock, db, foods, service};
}

function getError(action: () => unknown): CrumbError {
  try {
    action();
  } catch (error) {
    if (error instanceof CrumbError) return error;
    throw error;
  }
  throw new Error('Expected the call to throw a CrumbError.');
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`Missing item at ${index}.`);
  return item;
}

function ingredient(
  foodKey = FOOD_KEY,
  amount = 100,
  unit = 'g',
): {food_key: string; amount: number; unit: string} {
  return {food_key: foodKey, amount, unit};
}

describe('SqliteRecipeService create and totals', () => {
  it('creates a minimal recipe with defaults and summed totals', () => {
    const {service} = setup();
    const output = service.save({
      name: 'Dal',
      ingredients: [ingredient()],
    });
    expect(output.changes).toEqual([]);
    const recipe = output.recipe;
    expect(recipe.id).toMatch(/^recipe:[a-z0-9]{10}$/);
    expect(recipe.version).toBe(1);
    expect(recipe.name).toBe('Dal');
    expect(recipe.aliases).toEqual([]);
    expect(recipe.steps).toEqual([]);
    expect(recipe.prep_min).toBeNull();
    expect(recipe.cook_min).toBeNull();
    expect(recipe.total_min).toBeNull();
    expect(recipe.servings).toBeNull();
    expect(recipe.cooked_grams).toBeNull();
    expect(recipe.tags).toEqual([]);
    expect(recipe.notes).toBeNull();
    expect(recipe.source_url).toBeNull();
    expect(recipe.deleted).toBe(false);
    expect(recipe.created_at).toBe(ISO_NOW);
    expect(recipe.updated_at).toBe(ISO_NOW);
    expect(recipe.per_serving).toBeNull();
    expect(recipe.per_100g).toBeNull();

    const line = at(recipe.ingredients, 0);
    expect(line.id).toMatch(/^line:[a-z0-9]{10}$/);
    expect(line.food_key).toBe(FOOD_KEY);
    expect(line.name).toBe('Test Food');
    expect(line.amount).toBe(100);
    expect(line.unit).toBe('g');
    expect(line.grams).toBe(100);
    expect(line.nutrients.kcal).toBe(100);
    expect(recipe.total.nutrients.kcal).toBe(100);
    expect(recipe.total.nutrients.protein_g).toBe(10);
    const missing = recipe.total.missing.find(
      item => item.nutrient === 'fibre_g',
    );
    expect(missing?.names).toEqual(['Test Food']);
  });

  it('needs a name and at least one ingredient', () => {
    const {service} = setup();
    expect(
      getError(() => service.save({ingredients: [ingredient()]})).code,
    ).toBe('invalid_input');
    expect(getError(() => service.save({name: 'Dal'})).code).toBe(
      'invalid_input',
    );
    expect(
      getError(() => service.save({name: 'Dal', ingredients: []})).code,
    ).toBe('invalid_input');
  });

  it('computes total_min and per-serving/per-100g from known values', () => {
    const {service} = setup();
    const recipe = service.save({
      name: 'Khichdi',
      prep_min: 10,
      cook_min: 20,
      servings: 2,
      cooked_grams: 200,
      ingredients: [ingredient(FOOD_KEY, 100)],
    }).recipe;
    expect(recipe.total_min).toBe(30);
    expect(recipe.per_serving?.kcal).toBe(50);
    expect(recipe.per_serving?.fat_g).toBe(1);
    expect(recipe.per_100g?.kcal).toBe(50);
    expect(recipe.cooked_grams).toBe(200);

    const partlyTimed = service.save({
      name: 'Quick',
      cook_min: 5,
      ingredients: [ingredient()],
    }).recipe;
    expect(partlyTimed.total_min).toBe(5);

    const rawGrams = service.save({
      name: 'Raw and cooked',
      cooked_grams: 100,
      ingredients: [ingredient(FOOD_KEY, 250)],
    }).recipe;
    expect(rawGrams.cooked_grams).toBe(100);
    expect(rawGrams.total.nutrients.kcal).toBe(250);
    expect(rawGrams.per_100g?.kcal).toBe(250);
  });
});

describe('SqliteRecipeService edits and versions', () => {
  it('requires the current version and increments it on each edit', () => {
    const {service} = setup();
    const created = service.save({
      name: 'Dal',
      prep_min: 5,
      cook_min: 10,
      servings: 2,
      tags: ['dinner'],
      notes: 'old',
      steps: ['boil'],
      ingredients: [ingredient()],
    }).recipe;
    const lineId = at(created.ingredients, 0).id;

    const missing = getError(() => service.save({id: created.id, name: 'x'}));
    expect(missing.code).toBe('invalid_input');

    const conflict = getError(() =>
      service.save({id: created.id, version: 99, name: 'x'}),
    );
    expect(conflict.code).toBe('version_conflict');
    expect(conflict.message).toMatch(/version 1/);

    const edited = service.save({
      id: created.id,
      version: 1,
      prep_min: null,
      notes: null,
      steps: ['step b', 'step a'],
      ingredients: [{id: lineId, amount: 200, unit: 'g'}],
    }).recipe;
    expect(edited.version).toBe(2);
    expect(edited.name).toBe('Dal');
    expect(edited.prep_min).toBeNull();
    expect(edited.cook_min).toBe(10);
    expect(edited.total_min).toBe(10);
    expect(edited.notes).toBeNull();
    expect(edited.servings).toBe(2);
    expect(edited.tags).toEqual(['dinner']);
    expect(edited.steps).toEqual(['step b', 'step a']);
    expect(at(edited.ingredients, 0).amount).toBe(200);
    expect(at(edited.ingredients, 0).grams).toBe(200);
    expect(edited.total.nutrients.kcal).toBe(200);

    const added = service.save({
      id: created.id,
      version: 2,
      ingredients: [{food_key: FOOD_KEY, amount: 100, unit: 'g'}, {id: lineId}],
    }).recipe;
    expect(added.version).toBe(3);
    expect(added.ingredients.map(line => line.id)).toContain(lineId);
    expect(at(added.ingredients, 0).name).toBe('Test Food');
    expect(at(added.ingredients, 1).amount).toBe(200);
    expect(at(added.ingredients, 1).nutrients.kcal).toBe(200);
    expect(added.total.nutrients.kcal).toBe(300);
  });

  it('refuses edits of a deleted recipe and views it as deleted', () => {
    const {service} = setup();
    const recipe = service.save({
      name: 'Dal',
      ingredients: [ingredient()],
    }).recipe;
    expect(service.remove(recipe.id)).toBe(true);
    expect(service.remove(recipe.id)).toBe(false);
    expect(service.view(recipe.id).deleted).toBe(true);
    expect(
      getError(() => service.save({id: recipe.id, version: 1, name: 'New'}))
        .code,
    ).toBe('deleted');
    expect(service.restore(recipe.id)).toBe(true);
    expect(service.restore(recipe.id)).toBe(false);
    expect(service.view(recipe.id).deleted).toBe(false);
  });

  it('rejects wrong ID kinds and unknown recipes', () => {
    const {service} = setup();
    expect(getError(() => service.save({id: 'own:abc'})).code).toBe(
      'invalid_input',
    );
    expect(getError(() => service.save({copy_from: 'meal:abc'})).code).toBe(
      'invalid_input',
    );
    expect(getError(() => service.view('own:abc')).code).toBe('invalid_input');
    expect(getError(() => service.remove('meal:abc')).code).toBe(
      'invalid_input',
    );
    expect(getError(() => service.restore('recipe:')).code).toBe(
      'invalid_input',
    );
    expect(getError(() => service.scale('own:abc', {factor: 2})).code).toBe(
      'invalid_input',
    );
    expect(
      getError(() => service.forLog({id: 'own:abc', servings: 1})).code,
    ).toBe('invalid_input');
    expect(getError(() => service.view('recipe:missing')).code).toBe(
      'not_found',
    );
    expect(
      getError(() =>
        service.save({id: 'recipe:missing', version: 1, name: 'x'}),
      ).code,
    ).toBe('not_found');
    expect(
      getError(() => service.save({copy_from: 'recipe:missing'})).code,
    ).toBe('not_found');
  });
});

describe('SqliteRecipeService new quantity of a line', () => {
  /** A recipe with one line of 2 katori: 300 g. */
  function katoriRecipe(typed: {kcal?: number} = {}) {
    const {service} = setup([
      foodItem({serving_weights: [{unit: 'katori', grams: 150}]}),
    ]);
    const recipe = service.save({
      name: 'Dal',
      ingredients: [{...ingredient(FOOD_KEY, 2, 'katori'), nutrients: typed}],
    }).recipe;
    const id = at(recipe.ingredients, 0).id;
    const edit = (line: {amount?: number; unit?: string}) =>
      service.save({
        id: recipe.id,
        version: 1,
        ingredients: [{...line, id}],
      }).recipe;
    return {service, recipe, edit};
  }

  it('calculates the new amount and unit, and the total', () => {
    const edited = katoriRecipe().edit({amount: 100, unit: 'g'});
    expect(at(edited.ingredients, 0).grams).toBe(100);
    expect(edited.total.nutrients.kcal).toBe(100);
  });

  it('scales typed kcal with a unit change', () => {
    const edited = katoriRecipe({kcal: 400}).edit({amount: 100, unit: 'g'});
    expect(edited.total.nutrients.kcal).toBeCloseTo(133.333, 3);
  });

  it('writes nothing for a unit that it cannot calculate', () => {
    const {service, recipe, edit} = katoriRecipe();
    expect(getError(() => edit({unit: 'handful'})).code).toBe('unknown_unit');
    expect(service.view(recipe.id)).toEqual(recipe);
  });

  it('takes a new line with an unknown unit and names it as missing', () => {
    const {service} = setup();
    const recipe = service.save({
      name: 'Dal',
      ingredients: [ingredient(FOOD_KEY, 1, 'handful')],
    }).recipe;
    expect(at(recipe.ingredients, 0).grams).toBeNull();
    const missing = recipe.total.missing.find(item => item.nutrient === 'kcal');
    expect(missing?.names).toEqual(['Test Food']);
  });
});

describe('SqliteRecipeService copies and scale', () => {
  it('copies with a default name, new line IDs and independent values', () => {
    const {clock, service} = setup();
    const source = service.save({
      name: 'Dal',
      prep_min: 5,
      cook_min: 10,
      servings: 2,
      cooked_grams: 300,
      tags: ['x'],
      notes: 'n',
      steps: ['mix'],
      ingredients: [ingredient()],
    }).recipe;
    clock.set('2026-12-28T09:00:00+05:30');
    const copied = service.save({copy_from: source.id}).recipe;
    expect(copied.id).not.toBe(source.id);
    expect(copied.name).toBe('Dal (copy)');
    expect(copied.version).toBe(1);
    expect(copied.prep_min).toBe(5);
    expect(copied.cook_min).toBe(10);
    expect(copied.total_min).toBe(15);
    expect(copied.servings).toBe(2);
    expect(copied.cooked_grams).toBe(300);
    expect(copied.steps).toEqual(['mix']);
    expect(copied.tags).toEqual(['x']);
    expect(copied.notes).toBe('n');
    expect(copied.created_at).toBe(
      new Date('2026-12-28T09:00:00+05:30').toISOString(),
    );
    expect(at(copied.ingredients, 0).id).not.toBe(at(source.ingredients, 0).id);
    expect(at(copied.ingredients, 0).nutrients.kcal).toBe(100);
    expect(at(service.view(source.id).ingredients, 0).grams).toBe(100);
  });

  it('scales a copy by factor or target servings, not times', () => {
    const {service} = setup();
    const source = service.save({
      name: 'Dal',
      prep_min: 5,
      cook_min: 10,
      servings: 2,
      cooked_grams: 300,
      ingredients: [ingredient()],
    }).recipe;

    const doubled = service.save({
      copy_from: source.id,
      name: 'Double',
      scale: {factor: 2},
    }).recipe;
    expect(at(doubled.ingredients, 0).amount).toBe(200);
    expect(at(doubled.ingredients, 0).grams).toBe(200);
    expect(at(doubled.ingredients, 0).nutrients.kcal).toBe(200);
    expect(doubled.servings).toBe(4);
    expect(doubled.cooked_grams).toBe(600);
    expect(doubled.prep_min).toBe(5);
    expect(doubled.cook_min).toBe(10);
    expect(doubled.total_min).toBe(15);

    const halved = service.save({
      copy_from: source.id,
      scale: {servings: 1},
    }).recipe;
    expect(halved.servings).toBe(1);
    expect(at(halved.ingredients, 0).amount).toBe(50);
    expect(at(halved.ingredients, 0).grams).toBe(50);
    expect(at(halved.ingredients, 0).nutrients.kcal).toBe(50);
    expect(halved.cooked_grams).toBe(150);
    expect(halved.prep_min).toBe(5);
    expect(halved.cook_min).toBe(10);
  });

  it('needs servings to scale a copy by servings and accepts a factor without it', () => {
    const {service} = setup();
    const plain = service.save({
      name: 'Plain',
      ingredients: [ingredient()],
    }).recipe;
    const missing = getError(() =>
      service.save({copy_from: plain.id, scale: {servings: 2}}),
    );
    expect(missing.code).toBe('yield_required');
    expect(missing.message).toMatch(/servings/);

    const scaled = service.save({
      copy_from: plain.id,
      scale: {factor: 2},
    }).recipe;
    expect(scaled.servings).toBeNull();
    expect(at(scaled.ingredients, 0).amount).toBe(200);
    expect(scaled.total.nutrients.kcal).toBe(200);
  });
});

describe('SqliteRecipeService refresh_nutrients', () => {
  it('refreshes from food data and reports only changed nutrients', () => {
    const {foods, service} = setup();
    const created = service.save({
      name: 'Dal',
      servings: 2,
      ingredients: [ingredient()],
    }).recipe;
    foods[0] = foodItem({
      nutrients: nutrients({kcal: 150, protein_g: 10, carbs_g: 10, fat_g: 2}),
    });
    const refreshed = service.save({
      id: created.id,
      version: 1,
      refresh_nutrients: true,
    });
    expect(refreshed.recipe.version).toBe(2);
    expect(refreshed.recipe.name).toBe('Dal');
    expect(refreshed.changes).toContainEqual({
      ingredient: 'Test Food',
      nutrient: 'kcal',
      before: 100,
      after: 150,
    });
    expect(
      refreshed.changes.some(change => change.nutrient === 'protein_g'),
    ).toBe(false);
    expect(refreshed.recipe.total.nutrients.kcal).toBe(150);

    const quiet = service.save({
      id: created.id,
      version: 2,
      refresh_nutrients: true,
    });
    expect(quiet.recipe.version).toBe(3);
    expect(quiet.changes).toEqual([]);
  });

  it('keeps stored values when a line food is gone or deleted', () => {
    const {foods, service} = setup();
    const created = service.save({
      name: 'Dal',
      ingredients: [ingredient()],
    }).recipe;
    foods.splice(0, 1);
    const gone = service.save({
      id: created.id,
      version: 1,
      refresh_nutrients: true,
    });
    expect(gone.changes).toEqual([]);
    expect(at(gone.recipe.ingredients, 0).nutrients.kcal).toBe(100);
    expect(gone.recipe.total.nutrients.kcal).toBe(100);

    foods.push(
      foodItem({
        food_key: FOOD_KEY,
        flags: ['deleted'],
        nutrients: nutrients({kcal: 999}),
      }),
    );
    const deleted = service.save({
      id: created.id,
      version: 2,
      refresh_nutrients: true,
    });
    expect(deleted.changes).toEqual([]);
    expect(at(deleted.recipe.ingredients, 0).nutrients.kcal).toBe(100);
  });
});

describe('SqliteRecipeService circular recipes', () => {
  it('rejects a recipe containing itself or a circle through another recipe', () => {
    const {service} = setup();
    const plain = service.save({
      name: 'Plain',
      ingredients: [ingredient()],
    }).recipe;
    const self = getError(() =>
      service.save({
        id: plain.id,
        version: 1,
        ingredients: [{food_key: plain.id, amount: 1, unit: 'serving'}],
      }),
    );
    expect(self.code).toBe('circular_recipe');
    expect(self.message).toContain('Plain');
    expect(service.view(plain.id).version).toBe(1);

    const other = service.save({
      name: 'Other',
      ingredients: [{food_key: plain.id, amount: 1, unit: 'serving'}],
    }).recipe;
    const circle = getError(() =>
      service.save({
        id: plain.id,
        version: 1,
        ingredients: [{food_key: other.id, amount: 1, unit: 'serving'}],
      }),
    );
    expect(circle.code).toBe('circular_recipe');
    expect(service.view(plain.id).version).toBe(1);

    const third = service.save({
      name: 'Third',
      ingredients: [{food_key: other.id, amount: 1, unit: 'serving'}],
    }).recipe;
    const longCircle = getError(() =>
      service.save({
        id: plain.id,
        version: 1,
        ingredients: [{food_key: third.id, amount: 1, unit: 'serving'}],
      }),
    );
    expect(longCircle.code).toBe('circular_recipe');
  });

  it('refuses a restore that would create a circle', () => {
    const {db, service} = setup();
    const b = service.save({
      name: 'B',
      ingredients: [ingredient()],
    }).recipe;
    const a = service.save({
      name: 'A',
      ingredients: [{food_key: b.id, amount: 1, unit: 'serving'}],
    }).recipe;
    service.remove(a.id);
    db.prepare(
      'UPDATE ingredient_lines SET food_key = ? WHERE recipe_id = ?',
    ).run(a.id, b.id);
    const error = getError(() => service.restore(a.id));
    expect(error.code).toBe('circular_recipe');
    expect(service.view(a.id).deleted).toBe(true);
  });
});

describe('SqliteRecipeService scale view and forLog', () => {
  it('scales a view without writing and keeps times', () => {
    const {service} = setup();
    const recipe = service.save({
      name: 'Dal',
      prep_min: 5,
      cook_min: 10,
      servings: 2,
      cooked_grams: 300,
      ingredients: [ingredient()],
    }).recipe;
    const doubled = service.scale(recipe.id, {factor: 2});
    expect(doubled.id).toBe(recipe.id);
    expect(doubled.version).toBe(recipe.version);
    expect(at(doubled.ingredients, 0).amount).toBe(200);
    expect(at(doubled.ingredients, 0).grams).toBe(200);
    expect(at(doubled.ingredients, 0).nutrients.kcal).toBe(200);
    expect(doubled.servings).toBe(4);
    expect(doubled.cooked_grams).toBe(600);
    expect(doubled.prep_min).toBe(5);
    expect(doubled.cook_min).toBe(10);
    expect(doubled.total_min).toBe(15);

    const one = service.scale(recipe.id, {servings: 1});
    expect(one.servings).toBe(1);
    expect(at(one.ingredients, 0).amount).toBe(50);
    expect(at(one.ingredients, 0).nutrients.kcal).toBe(50);
    expect(one.cooked_grams).toBe(150);
    expect(at(service.view(recipe.id).ingredients, 0).amount).toBe(100);
  });

  it('requires servings for a servings scale, and accepts a factor without it', () => {
    const {service} = setup();
    const recipe = service.save({
      name: 'No servings',
      cooked_grams: 100,
      ingredients: [ingredient()],
    }).recipe;
    const missing = getError(() => service.scale(recipe.id, {servings: 2}));
    expect(missing.code).toBe('yield_required');
    expect(missing.message).toMatch(/servings/);
    const scaled = service.scale(recipe.id, {factor: 2});
    expect(scaled.servings).toBeNull();
    expect(scaled.cooked_grams).toBe(200);
    expect(at(scaled.ingredients, 0).nutrients.kcal).toBe(200);
    expect(
      getError(() => service.scale(recipe.id, {servings: 2, factor: 2})).code,
    ).toBe('invalid_input');
  });

  it('logs by servings or cooked grams and asks for the missing yield', () => {
    const {service} = setup([
      foodItem(),
      foodItem({
        food_key: OTHER_KEY,
        name: 'Other Food',
        nutrients: nutrients({kcal: 50, protein_g: 1, carbs_g: 5, fat_g: 1}),
      }),
    ]);
    const recipe = service.save({
      name: 'Dal',
      servings: 2,
      cooked_grams: 300,
      ingredients: [ingredient(), ingredient(OTHER_KEY, 100)],
    }).recipe;
    const byServings = service.forLog({id: recipe.id, servings: 1});
    expect(byServings.name).toBe('Dal');
    expect(byServings.grams).toBe(150);
    expect(byServings.nutrition.nutrients.kcal).toBe(75);
    expect(
      byServings.nutrition.missing.some(item => item.nutrient === 'fibre_g'),
    ).toBe(true);

    const byGrams = service.forLog({id: recipe.id, grams: 150});
    expect(byGrams.grams).toBe(150);
    expect(byGrams.nutrition.nutrients.kcal).toBe(75);

    expect(getError(() => service.forLog({id: recipe.id})).code).toBe(
      'invalid_input',
    );

    const noServings = service.save({
      name: 'No servings',
      cooked_grams: 300,
      ingredients: [ingredient()],
    }).recipe;
    const noServingsError = getError(() =>
      service.forLog({id: noServings.id, servings: 1}),
    );
    expect(noServingsError.code).toBe('yield_required');
    expect(noServingsError.message).toMatch(/servings/);

    const noCooked = service.save({
      name: 'No cooked weight',
      servings: 2,
      ingredients: [ingredient()],
    }).recipe;
    const noCookedError = getError(() =>
      service.forLog({id: noCooked.id, grams: 150}),
    );
    expect(noCookedError.code).toBe('yield_required');
    expect(noCookedError.message).toMatch(/cooked/);
    const noCookedByServings = service.forLog({
      id: noCooked.id,
      servings: 1,
    });
    expect(noCookedByServings.grams).toBeNull();
  });

  it('applies log changes without changing the recipe row', () => {
    const {service} = setup([
      foodItem(),
      foodItem({
        food_key: OTHER_KEY,
        name: 'Other Food',
        nutrients: nutrients({kcal: 50, protein_g: 1, carbs_g: 5, fat_g: 1}),
      }),
    ]);
    const recipe = service.save({
      name: 'Dal',
      servings: 2,
      cooked_grams: 300,
      ingredients: [ingredient(), ingredient(OTHER_KEY, 100)],
    }).recipe;
    const line1 = at(recipe.ingredients, 0);
    const line2 = at(recipe.ingredients, 1);

    const removed = service.forLog({
      id: recipe.id,
      grams: 300,
      changes: {remove: [line2.id]},
    });
    expect(removed.nutrition.nutrients.kcal).toBe(100);

    const set = service.forLog({
      id: recipe.id,
      grams: 300,
      changes: {set: [{id: line1.id, amount: 200}]},
    });
    expect(set.nutrition.nutrients.kcal).toBe(250);

    const added = service.forLog({
      id: recipe.id,
      grams: 300,
      changes: {add: [ingredient(FOOD_KEY, 50)]},
    });
    expect(added.nutrition.nutrients.kcal).toBe(200);

    const after = service.view(recipe.id);
    expect(at(after.ingredients, 0).amount).toBe(100);
    expect(after.ingredients).toHaveLength(2);
    expect(after.total.nutrients.kcal).toBe(150);
    expect(after.version).toBe(1);

    expect(
      getError(() =>
        service.forLog({
          id: recipe.id,
          grams: 300,
          changes: {remove: [line1.id, line2.id]},
        }),
      ).code,
    ).toBe('invalid_input');
    expect(
      getError(() =>
        service.forLog({
          id: recipe.id,
          grams: 300,
          changes: {remove: ['line:missing']},
        }),
      ).code,
    ).toBe('invalid_input');
  });
});

describe('SqliteRecipeService as a food provider and store', () => {
  it('uses per_serving, then per_100g, then unknown per_serving', () => {
    const {service} = setup();
    const withBoth = service.save({
      name: 'With both',
      servings: 2,
      cooked_grams: 300,
      ingredients: [ingredient()],
    }).recipe;
    const asFood = service.get(withBoth.id);
    expect(asFood).not.toBeNull();
    expect(asFood?.food_key).toBe(withBoth.id);
    expect(asFood?.kind).toBe('recipe');
    expect(asFood?.basis).toBe('per_serving');
    expect(asFood?.nutrients.kcal).toBe(50);
    expect(asFood?.serving_grams).toBe(150);
    expect(asFood?.flags).toEqual([]);

    const cookedOnly = service.save({
      name: 'Cooked only',
      cooked_grams: 200,
      ingredients: [ingredient()],
    }).recipe;
    const cookedFood = service.get(cookedOnly.id);
    expect(cookedFood?.basis).toBe('per_100g');
    expect(cookedFood?.nutrients.kcal).toBe(50);

    const neither = service.save({
      name: 'Neither',
      ingredients: [ingredient()],
    }).recipe;
    const unknownFood = service.get(neither.id);
    expect(unknownFood?.basis).toBe('per_serving');
    expect(unknownFood?.nutrients.kcal).toBeNull();

    const incomplete = service.save({
      name: 'Incomplete',
      ingredients: [{name: 'Mystery item'}],
    }).recipe;
    expect(service.get(incomplete.id)?.flags).toContain('incomplete_nutrition');
  });

  it('returns deleted recipes with the deleted flag and never finds them', () => {
    const {service} = setup();
    const live = service.save({
      name: 'Egg Curry',
      aliases: ['Masala Eggs'],
      ingredients: [ingredient()],
    }).recipe;
    const deleted = service.save({
      name: 'Omelette',
      ingredients: [ingredient()],
    }).recipe;
    service.remove(deleted.id);
    expect(service.kinds).toEqual(['recipe']);
    expect(service.get(deleted.id)?.flags).toContain('deleted');
    expect(service.get('own:abc')).toBeNull();
    expect(service.get('recipe:missing')).toBeNull();

    const found = service.find({
      text: 'masala',
      wordGroups: [['masala']],
      mode: 'words',
      limit: 5,
    });
    expect(found.map(item => item.food_key)).toEqual([live.id]);
    const omitted = service.find({
      text: 'omelette',
      wordGroups: [['omelette']],
      mode: 'words',
      limit: 5,
    });
    expect(omitted).toEqual([]);
  });

  it('lists by name, pages stably, filters text and includes deleted on request', () => {
    const {service} = setup();
    const zeta = service.save({
      name: 'Zeta',
      aliases: ['Favourite'],
      tags: ['quick'],
      ingredients: [ingredient()],
    }).recipe;
    const alpha = service.save({
      name: 'alpha',
      ingredients: [ingredient()],
    }).recipe;
    const beta = service.save({
      name: 'Beta',
      ingredients: [ingredient()],
    }).recipe;
    service.remove(beta.id);

    const live = service.list({include_deleted: false, limit: 10, offset: 0});
    expect(live.items.map(recipe => recipe.name)).toEqual(['alpha', 'Zeta']);
    expect(live.total).toBe(2);

    const paged = service.list({
      include_deleted: true,
      limit: 1,
      offset: 1,
    });
    expect(paged.items.map(recipe => recipe.name)).toEqual(['Beta']);
    expect(paged.total).toBe(3);

    expect(
      service
        .list({
          text: 'quick',
          include_deleted: false,
          limit: 10,
          offset: 0,
        })
        .items.map(recipe => recipe.id),
    ).toEqual([zeta.id]);
    expect(
      service
        .list({
          text: 'favourite',
          include_deleted: false,
          limit: 10,
          offset: 0,
        })
        .items.map(recipe => recipe.id),
    ).toEqual([zeta.id]);
    expect(
      service
        .list({
          text: 'test food',
          include_deleted: false,
          limit: 10,
          offset: 0,
        })
        .items.map(recipe => recipe.id),
    ).toContain(zeta.id);
    expect(alpha.id).not.toBe(zeta.id);
  });
});

describe('recipe full life', () => {
  it('creates, edits, copies, scales, deletes and restores one recipe', () => {
    const {service} = setup();
    const created = service.save({
      name: 'Dal',
      prep_min: 5,
      cook_min: 15,
      servings: 2,
      cooked_grams: 300,
      ingredients: [ingredient()],
    }).recipe;

    const edited = service.save({
      id: created.id,
      version: 1,
      notes: 'edited',
      ingredients: [{id: at(created.ingredients, 0).id, amount: 200}],
    }).recipe;
    expect(edited.version).toBe(2);
    expect(edited.total.nutrients.kcal).toBe(200);

    const copied = service.save({
      copy_from: edited.id,
      name: 'Dal batch',
      scale: {factor: 2},
    }).recipe;
    expect(copied.id).not.toBe(edited.id);
    expect(copied.version).toBe(1);
    expect(copied.total.nutrients.kcal).toBe(400);

    const scaled = service.scale(copied.id, {servings: 1});
    expect(scaled.servings).toBe(1);
    expect(at(scaled.ingredients, 0).amount).toBe(100);
    expect(service.view(copied.id).servings).toBe(4);

    const log = service.forLog({id: copied.id, servings: 1});
    expect(log.grams).toBe(150);
    expect(log.nutrition.nutrients.kcal).toBe(100);

    expect(service.remove(created.id)).toBe(true);
    expect(service.view(created.id).deleted).toBe(true);
    expect(
      service
        .find({
          text: 'dal',
          wordGroups: [['dal']],
          mode: 'words',
          limit: 10,
        })
        .map(item => item.food_key),
    ).not.toContain(created.id);

    expect(service.restore(created.id)).toBe(true);
    expect(service.view(created.id).deleted).toBe(false);
    expect(
      service
        .find({
          text: 'dal',
          wordGroups: [['dal']],
          mode: 'words',
          limit: 10,
        })
        .map(item => item.food_key),
    ).toContain(created.id);
  });
});

describe('SqliteRecipeService refresh replacements', () => {
  it('uses the replacement food and returns to the catalog food', () => {
    const catalog = foodItem({
      food_key: 'demo:1',
      kind: 'catalog',
      name: 'Catalog Dal',
      nutrients: nutrients({kcal: 100, protein_g: 5}),
    });
    const own = foodItem({
      food_key: 'own:replace01',
      name: 'Home Dal',
      nutrients: nutrients({kcal: 250, protein_g: 8}),
    });
    let replacement: string | null = 'own:replace01';
    const replacements: Replacements = {
      ownKeyFor: key => (key === 'demo:1' ? replacement : null),
      keysOf: key => [key],
    };
    const {foods, service} = setup([foodItem(), catalog, own], replacements);
    const created = service.save({
      name: 'Dal bowl',
      ingredients: [{food_key: 'demo:1', amount: 100, unit: 'g'}],
    }).recipe;
    expect(created.total.nutrients.kcal).toBe(100);

    const refreshed = service.save({
      id: created.id,
      version: 1,
      refresh_nutrients: true,
    });
    expect(refreshed.not_refreshed).toEqual([]);
    expect(refreshed.changes).toContainEqual({
      ingredient: 'Catalog Dal',
      nutrient: 'kcal',
      before: 100,
      after: 250,
    });
    expect(at(refreshed.recipe.ingredients, 0).food_key).toBe('demo:1');
    expect(refreshed.recipe.total.nutrients.kcal).toBe(250);

    replacement = null;
    foods.splice(2, 1);
    const again = service.save({
      id: created.id,
      version: 2,
      refresh_nutrients: true,
    });
    expect(again.not_refreshed).toEqual([]);
    expect(at(again.recipe.ingredients, 0).food_key).toBe('demo:1');
    expect(again.recipe.total.nutrients.kcal).toBe(100);
  });

  it('returns missing and deleted lines in not_refreshed', () => {
    const dal = foodItem({
      food_key: 'demo:1',
      kind: 'catalog',
      name: 'Catalog Dal',
      nutrients: nutrients({kcal: 100}),
    });
    const rice = foodItem({
      food_key: 'demo:2',
      kind: 'catalog',
      name: 'Catalog Rice',
      nutrients: nutrients({kcal: 200}),
    });
    const {foods, service} = setup([foodItem(), dal, rice]);
    const created = service.save({
      name: 'Dal and rice',
      ingredients: [
        {food_key: 'demo:1', amount: 100, unit: 'g'},
        {food_key: 'demo:2', amount: 100, unit: 'g'},
      ],
    }).recipe;
    expect(created.total.nutrients.kcal).toBe(300);

    foods.splice(1, 1);
    foods[1] = foodItem({
      food_key: 'demo:2',
      kind: 'catalog',
      name: 'Catalog Rice',
      flags: ['deleted'],
      nutrients: nutrients({kcal: 999}),
    });
    const refreshed = service.save({
      id: created.id,
      version: 1,
      refresh_nutrients: true,
    });
    expect(refreshed.changes).toEqual([]);
    expect(refreshed.not_refreshed).toEqual([
      {ingredient: 'Catalog Dal', food_key: 'demo:1', reason: 'missing'},
      {ingredient: 'Catalog Rice', food_key: 'demo:2', reason: 'deleted'},
    ]);
    expect(refreshed.recipe.total.nutrients.kcal).toBe(300);
    expect(at(refreshed.recipe.ingredients, 0).nutrients.kcal).toBe(100);
    expect(at(refreshed.recipe.ingredients, 1).nutrients.kcal).toBe(200);
  });
});

interface RecipeLogOptions {
  readonly logGroup?: string | null;
  readonly foodDay?: string;
  readonly eatenAt?: string | null;
}

let recipeLogSequence = 0;

function addRecipeLog(
  db: ReturnType<typeof memoryMain>,
  recipeId: string,
  options: RecipeLogOptions = {},
): void {
  recipeLogSequence++;
  db.prepare(
    `INSERT INTO log_entries
       (id, food_day, eaten_at, meal, name, source, food_key, log_group,
        created_at, updated_at)
     VALUES (?, ?, ?, 'lunch', 'Test', 'recipe', ?, ?, ?, ?)`,
  ).run(
    `entry:recipe${String(recipeLogSequence).padStart(7, '0')}`,
    options.foodDay ?? '2026-12-27',
    options.eatenAt ?? null,
    recipeId,
    options.logGroup ?? null,
    '2026-12-27T00:00:00.000Z',
    '2026-12-27T00:00:00.000Z',
  );
}

function recipeInput(
  name: string,
  tags: string[] = [],
): {
  name: string;
  tags: string[];
  ingredients: {food_key: string; amount: number; unit: string}[];
} {
  return {name, tags, ingredients: [ingredient()]};
}

describe('SqliteRecipeService usage, sort and tag', () => {
  it('fills counts and latest log on save, view, list and scale', () => {
    const {db, service} = setup();
    const recipe = service.save(recipeInput('Dal')).recipe;
    expect(recipe).toMatchObject({times_logged: 0, last_logged: null});
    addRecipeLog(db, recipe.id, {
      logGroup: 'group:r1',
      eatenAt: '2026-12-27T08:00:00+05:30',
    });
    addRecipeLog(db, recipe.id, {
      logGroup: 'group:r1',
      eatenAt: '2026-12-27T09:00:00+05:30',
    });
    addRecipeLog(db, recipe.id, {
      logGroup: 'group:r2',
      eatenAt: '2026-12-27T10:00:00+05:30',
    });
    const saved = service.save({
      id: recipe.id,
      version: recipe.version,
      name: 'Dal 2',
    }).recipe;
    expect(saved).toMatchObject({
      times_logged: 2,
      last_logged: '2026-12-27T10:00:00+05:30',
    });
    expect(service.view(recipe.id)).toMatchObject({
      times_logged: 2,
      last_logged: '2026-12-27T10:00:00+05:30',
    });
    expect(service.scale(recipe.id, {factor: 2})).toMatchObject({
      times_logged: 2,
      last_logged: '2026-12-27T10:00:00+05:30',
    });
    const page = service.list({
      include_deleted: false,
      limit: 10,
      offset: 0,
    });
    expect(at(page.items, 0)).toMatchObject({
      times_logged: 2,
      last_logged: '2026-12-27T10:00:00+05:30',
    });
  });

  it('sorts by name, newest, last_eaten and most_eaten', () => {
    const {db, service} = setup();
    const alpha = service.save(recipeInput('alpha')).recipe;
    const bravo = service.save(recipeInput('Bravo')).recipe;
    const charlie = service.save(recipeInput('Charlie')).recipe;
    const delta = service.save(recipeInput('delta')).recipe;
    const echo = service.save(recipeInput('echo')).recipe;
    const foxtrot = service.save(recipeInput('Foxtrot')).recipe;
    const setCreated = db.prepare(
      'UPDATE recipes SET created_at = ? WHERE id = ?',
    );
    setCreated.run('2026-12-20T00:00:00.000Z', alpha.id);
    setCreated.run('2026-12-21T00:00:00.000Z', bravo.id);
    setCreated.run('2026-12-22T00:00:00.000Z', charlie.id);
    setCreated.run('2026-12-23T00:00:00.000Z', delta.id);
    setCreated.run('2026-12-24T00:00:00.000Z', echo.id);
    setCreated.run('2026-12-25T00:00:00.000Z', foxtrot.id);
    addRecipeLog(db, alpha.id, {
      logGroup: 'group:a1',
      eatenAt: '2026-12-27T06:00:00Z',
    });
    addRecipeLog(db, bravo.id, {
      logGroup: 'group:b1',
      eatenAt: '2026-12-27T10:00:00+05:30',
    });
    addRecipeLog(db, bravo.id, {
      logGroup: 'group:b2',
      foodDay: '2026-12-20',
    });
    addRecipeLog(db, charlie.id, {logGroup: 'group:c1'});
    addRecipeLog(db, charlie.id, {logGroup: 'group:c2'});
    addRecipeLog(db, charlie.id, {logGroup: 'group:c3', foodDay: '2026-12-28'});
    addRecipeLog(db, echo.id, {
      logGroup: 'group:e1',
      foodDay: '2026-12-27',
    });
    addRecipeLog(db, echo.id, {
      logGroup: 'group:e2',
      eatenAt: '2026-12-27T00:30:00+05:30',
    });
    addRecipeLog(db, foxtrot.id, {
      logGroup: 'group:f1',
      foodDay: '2026-12-27',
    });

    const query = {include_deleted: false, limit: 10, offset: 0};
    expect(
      service.list({...query, sort: 'name'}).items.map(recipe => recipe.name),
    ).toEqual(['alpha', 'Bravo', 'Charlie', 'delta', 'echo', 'Foxtrot']);
    expect(
      service.list({...query, sort: 'newest'}).items.map(recipe => recipe.name),
    ).toEqual(['Foxtrot', 'echo', 'delta', 'Charlie', 'Bravo', 'alpha']);
    expect(
      service
        .list({...query, sort: 'most_eaten'})
        .items.map(recipe => recipe.name),
    ).toEqual(['Charlie', 'Bravo', 'echo', 'alpha', 'Foxtrot', 'delta']);
    expect(
      service
        .list({...query, sort: 'last_eaten'})
        .items.map(recipe => recipe.name),
    ).toEqual(['Charlie', 'alpha', 'Bravo', 'echo', 'Foxtrot', 'delta']);

    const firstPage = service.list({
      include_deleted: false,
      limit: 2,
      offset: 0,
      sort: 'most_eaten',
    });
    expect(firstPage.items.map(recipe => recipe.name)).toEqual([
      'Charlie',
      'Bravo',
    ]);
    expect(firstPage.total).toBe(6);
    const secondPage = service.list({
      include_deleted: false,
      limit: 2,
      offset: 2,
      sort: 'most_eaten',
    });
    expect(secondPage.items.map(recipe => recipe.name)).toEqual([
      'echo',
      'alpha',
    ]);
    expect(secondPage.total).toBe(6);
  });

  it('breaks ties by name and then by ID', () => {
    const {service} = setup();
    const tieOne = service.save(recipeInput('Tie')).recipe;
    const tieTwo = service.save(recipeInput('Tie')).recipe;
    const another = service.save(recipeInput('Another')).recipe;
    const page = service.list({
      include_deleted: false,
      limit: 10,
      offset: 0,
      sort: 'most_eaten',
    });
    expect(page.items.map(recipe => recipe.id)).toEqual([
      another.id,
      ...[tieOne.id, tieTwo.id].sort(),
    ]);
  });

  it('filters a full tag without case or outer spaces', () => {
    const {db, service} = setup();
    const full = service.save(recipeInput('Dal', ['Quick Dinner'])).recipe;
    const partial = service.save(recipeInput('Dal', ['Quick'])).recipe;
    const spaced = service.save(recipeInput('Dal')).recipe;
    db.prepare('UPDATE recipes SET tags_json = ? WHERE id = ?').run(
      '["  quick dinner  "]',
      spaced.id,
    );
    const other = service.save(recipeInput('Rice', ['Quick Dinner'])).recipe;
    const removed = service.save(recipeInput('Dal', ['Quick Dinner'])).recipe;
    service.remove(removed.id);
    addRecipeLog(db, full.id, {logGroup: 'group:full'});
    addRecipeLog(db, spaced.id, {logGroup: 'group:s1'});
    addRecipeLog(db, spaced.id, {logGroup: 'group:s2'});

    const live = service.list({
      text: 'dal',
      tag: '  QUICK DINNER  ',
      sort: 'most_eaten',
      include_deleted: false,
      limit: 10,
      offset: 0,
    });
    expect(live.items.map(recipe => recipe.id)).toEqual([spaced.id, full.id]);
    expect(live.total).toBe(2);

    const withDeleted = service.list({
      text: 'dal',
      tag: '  quick dinner ',
      sort: 'most_eaten',
      include_deleted: true,
      limit: 10,
      offset: 0,
    });
    expect(withDeleted.items.map(recipe => recipe.id)).toEqual([
      spaced.id,
      full.id,
      removed.id,
    ]);
    expect(withDeleted.total).toBe(3);

    const shortTag = service.list({
      tag: 'QUICK',
      include_deleted: false,
      limit: 10,
      offset: 0,
    });
    expect(shortTag.items.map(recipe => recipe.id)).toEqual([partial.id]);
    expect(shortTag.items.map(recipe => recipe.id)).not.toContain(other.id);
  });

  it('queries counts only for the page when the sort does not use them', () => {
    const {db, service} = setup();
    service.save(recipeInput('Alpha'));
    service.save(recipeInput('Beta'));
    service.save(recipeInput('Gamma'));
    const original = db.prepare.bind(db);
    const logQueries: string[] = [];
    Object.defineProperty(db, 'prepare', {
      value: (sql: string) => {
        if (sql.includes('FROM log_entries')) logQueries.push(sql);
        return original(sql);
      },
    });
    service.list({
      include_deleted: false,
      limit: 1,
      offset: 0,
      sort: 'name',
    });
    expect((logQueries[0]?.match(/\?/g) ?? []).length).toBe(1);

    service.list({
      include_deleted: false,
      limit: 1,
      offset: 0,
      sort: 'most_eaten',
    });
    expect((logQueries[1]?.match(/\?/g) ?? []).length).toBe(3);
  });
});
