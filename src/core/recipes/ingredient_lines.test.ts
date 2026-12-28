import {describe, expect, it} from 'vitest';
import {
  fakePortions,
  foodItem,
  nutrients,
} from '../../../tests/fixtures/core.ts';
import type {FoodItem} from '../../schemas/foods.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {FoodLookup, Replacements} from '../contracts/food_lookup.ts';
import {IngredientLines} from './ingredient_lines.ts';

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`Missing item at ${index}.`);
  return item;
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

function setup(
  extraFoods: FoodItem[] = [],
  replacements?: Replacements,
): {
  foods: FoodItem[];
  lookups: () => number;
  resolver: IngredientLines;
} {
  const foods = [foodItem(), ...extraFoods];
  let calls = 0;
  const lookup: FoodLookup = {
    get(key) {
      calls++;
      return foods.find(food => food.food_key === key) ?? null;
    },
  };
  return {
    foods,
    lookups: () => calls,
    resolver: new IngredientLines({
      foods: lookup,
      portions: fakePortions,
      replacements,
    }),
  };
}

describe('IngredientLines.build', () => {
  it('keeps an existing line exactly when only its id is sent', () => {
    const {resolver} = setup();
    const old = resolver.build(
      [{food_key: 'own:testfood01', amount: 100, unit: 'g', state: 'raw'}],
      [],
    );
    const first = at(old, 0);
    const kept = resolver.build([{id: first.id}], old);
    expect(at(kept, 0)).toEqual(first);
  });

  it('rescales by amount when the unit is the same without a lookup', () => {
    const {foods, lookups, resolver} = setup();
    const old = resolver.build(
      [{food_key: 'own:testfood01', amount: 100, unit: 'g'}],
      [],
    );
    const first = at(old, 0);
    foods[0] = foodItem({nutrients: nutrients({kcal: 999})});
    const before = lookups();
    const changed = at(
      resolver.build([{id: first.id, amount: 200, unit: 'g'}], old),
      0,
    );
    expect(lookups()).toBe(before);
    expect(changed.amount).toBe(200);
    expect(changed.grams).toBe(200);
    expect(changed.nutrients.kcal).toBe(200);
    expect(changed.name).toBe('Test Food');
  });

  it('rescales by grams and does not look up new values', () => {
    const {foods, lookups, resolver} = setup();
    const old = resolver.build(
      [{food_key: 'own:testfood01', amount: 100, unit: 'g'}],
      [],
    );
    const first = at(old, 0);
    foods[0] = foodItem({nutrients: nutrients({kcal: 999})});
    const before = lookups();
    const changed = at(resolver.build([{id: first.id, grams: 50}], old), 0);
    expect(lookups()).toBe(before);
    expect(changed.amount).toBe(100);
    expect(changed.grams).toBe(50);
    expect(changed.nutrients.kcal).toBe(50);
  });

  it('uses grams even when the unit changes', () => {
    const {resolver} = setup();
    const old = resolver.build(
      [{food_key: 'own:testfood01', amount: 100, unit: 'g'}],
      [],
    );
    const first = at(old, 0);
    const changed = at(
      resolver.build([{id: first.id, unit: 'serving', grams: 150}], old),
      0,
    );
    expect(changed.unit).toBe('serving');
    expect(changed.grams).toBe(150);
    expect(changed.nutrients.kcal).toBe(150);
  });

  it('takes another food when the food key changes', () => {
    const other = foodItem({
      food_key: 'own:other00001',
      name: 'Other Food',
      nutrients: nutrients({kcal: 200, protein_g: 5}),
    });
    const {resolver} = setup([other]);
    const old = resolver.build(
      [{food_key: 'own:testfood01', amount: 100, unit: 'g'}],
      [],
    );
    const first = at(old, 0);
    const changed = at(
      resolver.build(
        [
          {
            id: first.id,
            food_key: 'own:other00001',
            amount: 100,
            unit: 'g',
          },
        ],
        old,
      ),
      0,
    );
    expect(changed.id).toBe(first.id);
    expect(changed.food_key).toBe('own:other00001');
    expect(changed.name).toBe('Other Food');
    expect(changed.grams).toBe(100);
    expect(changed.nutrients.kcal).toBe(200);
    expect(changed.nutrients.protein_g).toBe(5);
  });

  it('resolves a new food line and lets stated nutrients win', () => {
    const {resolver} = setup();
    const lines = resolver.build(
      [
        {
          food_key: 'own:testfood01',
          amount: 150,
          unit: 'g',
          nutrients: {kcal: 42, protein_g: 3},
        },
      ],
      [],
    );
    const line = at(lines, 0);
    expect(line.id).toMatch(/^line:[a-z0-9]{10}$/);
    expect(line.food_key).toBe('own:testfood01');
    expect(line.name).toBe('Test Food');
    expect(line.amount).toBe(150);
    expect(line.unit).toBe('g');
    expect(line.grams).toBe(150);
    expect(line.nutrients.kcal).toBe(42);
    expect(line.nutrients.protein_g).toBe(3);
    expect(line.nutrients.carbs_g).toBe(15);
  });

  it('allows a line with only a name and unknown nutrients', () => {
    const {resolver} = setup();
    const line = at(resolver.build([{name: 'Mystery dal'}], []), 0);
    expect(line.food_key).toBeNull();
    expect(line.name).toBe('Mystery dal');
    expect(line.amount).toBeNull();
    expect(line.unit).toBeNull();
    expect(line.grams).toBeNull();
    expect(line.state).toBeNull();
    expect(line.note).toBeNull();
    expect(line.nutrients.kcal).toBeNull();
  });

  it('keeps grams null and nutrients unknown for an unknown portion', () => {
    const {resolver} = setup();
    const line = at(
      resolver.build(
        [{food_key: 'own:testfood01', amount: 1, unit: 'katori'}],
        [],
      ),
      0,
    );
    expect(line.grams).toBeNull();
    expect(line.nutrients.kcal).toBeNull();
    expect(line.amount).toBe(1);
    expect(line.unit).toBe('katori');
  });

  it('reports unknown and deleted foods with the line name', () => {
    const deleted = foodItem({
      food_key: 'own:deleted01',
      name: 'Old Dal',
      flags: ['deleted'],
    });
    const {resolver} = setup([deleted]);

    const unknown = getError(() =>
      resolver.build(
        [
          {
            food_key: 'own:gone',
            name: 'Mystery dal',
            amount: 100,
            unit: 'g',
          },
        ],
        [],
      ),
    );
    expect(unknown.code).toBe('not_found');
    expect(unknown.message).toContain('Mystery dal');

    const removed = getError(() =>
      resolver.build(
        [
          {
            food_key: 'own:deleted01',
            name: 'Deleted line',
            amount: 100,
            unit: 'g',
          },
        ],
        [],
      ),
    );
    expect(removed.code).toBe('deleted');
    expect(removed.message).toContain('Deleted line');
  });

  it('rejects unknown line IDs and saved meals as ingredients', () => {
    const {resolver} = setup();
    const unknownId = getError(() =>
      resolver.build([{id: 'line:missing'}], []),
    );
    expect(unknownId.code).toBe('invalid_input');
    expect(unknownId.message).toContain('line:missing');

    const meal = getError(() =>
      resolver.build(
        [
          {
            food_key: 'meal:abc',
            name: 'Usual breakfast',
            amount: 1,
            unit: 'serving',
          },
        ],
        [],
      ),
    );
    expect(meal.code).toBe('invalid_input');
    expect(meal.message).toContain('Usual breakfast');
  });
});

describe('IngredientLines.refresh', () => {
  it('uses the replacement own food and keeps the catalog key', () => {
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
      ownKeyFor: () => replacement,
      keysOf: key => [key],
    };
    const {resolver} = setup([catalog, own], replacements);
    const old = resolver.build(
      [{food_key: 'demo:1', amount: 100, unit: 'g'}],
      [],
    );
    const first = at(old, 0);
    expect(first.nutrients.kcal).toBe(100);

    const refreshed = resolver.refresh(old);
    const line = at(refreshed.lines, 0);
    expect(refreshed.not_refreshed).toEqual([]);
    expect(line.food_key).toBe('demo:1');
    expect(line.name).toBe('Catalog Dal');
    expect(line.nutrients.kcal).toBe(250);
    expect(line.nutrients.protein_g).toBe(8);
    expect(refreshed.changes).toContainEqual({
      ingredient: 'Catalog Dal',
      nutrient: 'kcal',
      before: 100,
      after: 250,
    });

    replacement = null;
    const again = resolver.refresh(refreshed.lines);
    expect(again.not_refreshed).toEqual([]);
    expect(at(again.lines, 0).food_key).toBe('demo:1');
    expect(at(again.lines, 0).nutrients.kcal).toBe(100);
  });

  it('reports a missing food and keeps the stored values', () => {
    const catalog = foodItem({
      food_key: 'demo:1',
      kind: 'catalog',
      name: 'Catalog Dal',
      nutrients: nutrients({kcal: 100}),
    });
    const {foods, resolver} = setup([catalog]);
    const old = resolver.build(
      [{food_key: 'demo:1', amount: 100, unit: 'g'}],
      [],
    );
    foods.splice(1, 1);
    const refreshed = resolver.refresh(old);
    expect(refreshed.changes).toEqual([]);
    expect(refreshed.not_refreshed).toEqual([
      {ingredient: 'Catalog Dal', food_key: 'demo:1', reason: 'missing'},
    ]);
    expect(at(refreshed.lines, 0).nutrients.kcal).toBe(100);
    expect(at(refreshed.lines, 0).food_key).toBe('demo:1');
  });

  it('reports a deleted catalog food and keeps the stored values', () => {
    const catalog = foodItem({
      food_key: 'demo:1',
      kind: 'catalog',
      name: 'Catalog Dal',
      nutrients: nutrients({kcal: 100}),
    });
    const {foods, resolver} = setup([catalog]);
    const old = resolver.build(
      [{food_key: 'demo:1', amount: 100, unit: 'g'}],
      [],
    );
    foods[1] = foodItem({
      food_key: 'demo:1',
      kind: 'catalog',
      name: 'Catalog Dal',
      flags: ['deleted'],
      nutrients: nutrients({kcal: 999}),
    });
    const refreshed = resolver.refresh(old);
    expect(refreshed.changes).toEqual([]);
    expect(refreshed.not_refreshed).toEqual([
      {ingredient: 'Catalog Dal', food_key: 'demo:1', reason: 'deleted'},
    ]);
    expect(at(refreshed.lines, 0).nutrients.kcal).toBe(100);
  });

  it('reports a deleted replacement and keeps the catalog key', () => {
    const catalog = foodItem({
      food_key: 'demo:1',
      kind: 'catalog',
      name: 'Catalog Dal',
      nutrients: nutrients({kcal: 100}),
    });
    const own = foodItem({
      food_key: 'own:replace01',
      name: 'Home Dal',
      flags: ['deleted'],
      nutrients: nutrients({kcal: 250}),
    });
    const replacements: Replacements = {
      ownKeyFor: key => (key === 'demo:1' ? 'own:replace01' : null),
      keysOf: key => [key],
    };
    const {resolver} = setup([catalog, own], replacements);
    const old = resolver.build(
      [{food_key: 'demo:1', amount: 100, unit: 'g'}],
      [],
    );
    const refreshed = resolver.refresh(old);
    expect(refreshed.changes).toEqual([]);
    expect(refreshed.not_refreshed).toEqual([
      {ingredient: 'Catalog Dal', food_key: 'demo:1', reason: 'deleted'},
    ]);
    expect(at(refreshed.lines, 0).food_key).toBe('demo:1');
    expect(at(refreshed.lines, 0).nutrients.kcal).toBe(100);
  });

  it('leaves a line with no food key out of not_refreshed', () => {
    const {resolver} = setup();
    const old = resolver.build(
      [{name: 'Mystery dal', nutrients: {kcal: 42}}],
      [],
    );
    const refreshed = resolver.refresh(old);
    expect(refreshed.changes).toEqual([]);
    expect(refreshed.not_refreshed).toEqual([]);
    expect(at(refreshed.lines, 0)).toEqual(at(old, 0));
  });
});
