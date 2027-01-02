import {describe, expect, it} from 'vitest';
import {foodItem, nutrients} from '../../../tests/fixtures/core.ts';
import type {FoodItem} from '../../schemas/foods.ts';
import {CrumbError} from '../contracts/errors.ts';
import {changeQuantity} from './change_quantity.ts';
import type {Quantity, QuantityChange} from './change_quantity.ts';
import {loadPortionRules, RulePortionService} from './portion_service.ts';

const portions = new RulePortionService(loadPortionRules());

// 100 kcal for 100 g. A katori has 150 g and a cup has 240 g.
const mash = foodItem({name: 'Test Mash'});
const powder = foodItem({
  name: 'Test Powder',
  serving_weights: [{unit: 'scoop', grams: 40}],
});
// Values for one serving and no weight at all.
const box = foodItem({
  name: 'Test Box',
  basis: 'per_serving',
  nutrients: nutrients({kcal: 300}),
});

/** An old quantity. The 400 kcal are typed, not from the food. */
function quantity(changes: Partial<Quantity> = {}): Quantity {
  return {
    amount: 2,
    unit: 'katori',
    grams: 300,
    nutrients: nutrients({kcal: 400, protein_g: 12}),
    ...changes,
  };
}

const inGrams = quantity({amount: 300, unit: 'g'});
const empty = quantity({amount: null, unit: null, grams: null});

function change(
  old: Quantity,
  sent: QuantityChange,
  food: FoodItem | null = mash,
): Quantity {
  return changeQuantity({
    portions,
    food,
    name: 'Test Line',
    old,
    change: sent,
  });
}

function refusal(run: () => Quantity): CrumbError {
  try {
    run();
  } catch (error) {
    if (error instanceof CrumbError) return error;
    throw error;
  }
  throw new Error('Expected a CrumbError');
}

describe('sent grams', () => {
  it('scales typed values by the grams and keeps the amount', () => {
    expect(change(quantity(), {grams: 100})).toEqual({
      amount: 2,
      unit: 'katori',
      grams: 100,
      nutrients: nutrients({kcal: 133.333, protein_g: 4}),
    });
  });

  it.each([
    ['g', 300, 150],
    ['Grams', 300, 150],
    ['kg', 0.3, 0.15],
  ])('lets the amount follow for %s', (unit, amount, expected) => {
    const result = change(quantity({amount, unit}), {grams: 150});
    expect(result.amount).toBe(expected);
    expect(result.nutrients.kcal).toBe(200);
  });

  it('keeps a sent amount with a weight unit', () => {
    const result = change(inGrams, {amount: 160, grams: 150});
    expect(result.amount).toBe(160);
    expect(result.nutrients.kcal).toBe(200);
  });

  it('uses the grams when the amount also changes', () => {
    const result = change(quantity(), {amount: 3, grams: 600});
    expect(result).toMatchObject({amount: 3, grams: 600});
    expect(result.nutrients.kcal).toBe(800);
  });

  it('keeps typed values when the grams were unknown', () => {
    const old = quantity({amount: 1, unit: 'dollop', grams: null});
    expect(change(old, {grams: 50})).toEqual({...old, grams: 50});
  });

  it('compares with the weight that the food gives for the old amount', () => {
    const result = change(quantity({grams: null}), {grams: 150});
    expect(result).toMatchObject({grams: 150, nutrients: {kcal: 200}});
  });

  it('scales by a new amount when the old grams are unknown', () => {
    const result = change(
      quantity({grams: null}),
      {amount: 4, grams: 500},
      null,
    );
    expect(result).toMatchObject({amount: 4, grams: 500});
    expect(result.nutrients.kcal).toBe(800);
  });
});

describe('a new amount in the same unit', () => {
  it('scales the grams and the typed values', () => {
    expect(change(quantity(), {amount: 1})).toEqual({
      amount: 1,
      unit: 'katori',
      grams: 150,
      nutrients: nutrients({kcal: 200, protein_g: 6}),
    });
  });

  it.each([
    ['unknown grams', quantity({grams: null}), mash, 450],
    ['an unknown unit', quantity({unit: 'dollop', grams: null}), null, null],
    ['no unit', quantity({unit: null, grams: null}), null, null],
  ])('scales with %s', (_label, old, food, grams) => {
    const result = change(old, {amount: 3}, food);
    expect(result.grams).toBe(grams);
    expect(result.nutrients.kcal).toBe(600);
  });

  it.each([
    ['gram', 'g'],
    ['g', 'Grams'],
    ['katoris', 'katori'],
    ['KG', 'kilogram'],
  ])('reads %s and %s as one unit', (oldUnit, unit) => {
    // The grams were set on purpose, so the portion rules must not apply.
    const old = quantity({unit: oldUnit, grams: 100});
    const result = change(old, {amount: 4, unit});
    expect(result.grams).toBe(200);
    expect(result.nutrients.kcal).toBe(800);
  });
});

describe('a new unit', () => {
  it('scales by the weights', () => {
    const result = change(quantity(), {amount: 1, unit: 'cup'});
    expect(result).toMatchObject({amount: 1, unit: 'cup', grams: 240});
    expect(result.nutrients.kcal).toBe(320);
  });

  it('uses the weights of the food', () => {
    const result = change(inGrams, {amount: 3, unit: 'scoop'}, powder);
    expect(result.grams).toBe(120);
    expect(result.nutrients.kcal).toBe(160);
  });

  it('turns 400 typed kcal for 300 g into 133.333 at 100 g', () => {
    const result = change(quantity(), {amount: 100, unit: 'g'});
    expect(result.grams).toBe(100);
    expect(result.nutrients.kcal).toBe(133.333);
  });

  it('finds unknown old grams from the old amount and unit', () => {
    const result = change(quantity({grams: null}), {amount: 150, unit: 'g'});
    expect(result.nutrients.kcal).toBe(200);
  });

  it('scales by servings if there are no weights', () => {
    const old = quantity({unit: 'serving', grams: null});
    const result = change(old, {amount: 1, unit: 'medium'}, box);
    expect(result).toMatchObject({amount: 1, unit: 'medium', grams: null});
    expect(result.nutrients.kcal).toBe(200);
  });

  it.each([
    [150, 'g', 150, 200],
    [0.6, 'kg', 600, 800],
  ])('needs no food for %s %s', (amount, unit, grams, kcal) => {
    const result = change(quantity(), {amount, unit}, null);
    expect(result.grams).toBe(grams);
    expect(result.nutrients.kcal).toBe(kcal);
  });

  it('needs no food and no stored grams from g to kg', () => {
    const old = quantity({amount: 300, unit: 'g', grams: null});
    const result = change(old, {amount: 0.6, unit: 'kg'}, null);
    expect(result.grams).toBe(600);
    expect(result.nutrients.kcal).toBe(800);
  });

  it('calculates from the food if no ratio is possible', () => {
    const old = quantity({unit: 'dollop', grams: null});
    const result = change(old, {amount: 50, unit: 'g'});
    expect(result.grams).toBe(50);
    expect(result.nutrients).toEqual(
      nutrients({kcal: 50, protein_g: 5, carbs_g: 5, fat_g: 1}),
    );
  });
});

describe('a quantity that is not possible', () => {
  it.each([
    ['a food', mash],
    ['no food', null],
  ])('is refused with %s', (_label, food) => {
    const error = refusal(() => change(quantity(), {unit: 'dollop'}, food));
    expect(error.code).toBe('unknown_unit');
    expect(error.message).toContain('grams or nutrients');
  });

  it('saves sent nutrients without grams and without old values', () => {
    const sent = {unit: 'dollop', nutrients: {kcal: 90}};
    expect(change(quantity(), sent)).toEqual({
      amount: 2,
      unit: 'dollop',
      grams: null,
      nutrients: nutrients({kcal: 90}),
    });
  });
});

describe('sent nutrients', () => {
  it.each([[{grams: 150}], [{amount: 1}], [{amount: 100, unit: 'g'}], [{}]])(
    'win over the result of %o',
    sent => {
      const result = change(quantity(), {...sent, nutrients: {kcal: 999}});
      expect(result.nutrients.kcal).toBe(999);
    },
  );
});

describe('null', () => {
  it.each(['amount', 'unit', 'grams'] as const)('only clears %s', field => {
    const old = quantity();
    expect(change(old, {[field]: null}, null)).toEqual({
      ...old,
      [field]: null,
    });
  });

  it('clears all three fields and keeps the values', () => {
    const old = quantity();
    const sent = {amount: null, unit: null, grams: null};
    expect(change(old, sent, null)).toEqual({
      ...empty,
      nutrients: old.nutrients,
    });
  });
});

describe('equal values sent again', () => {
  it.each([
    ['all three', {amount: 2, unit: 'katori', grams: 300}],
    ['another spelling', {unit: 'Katoris'}],
    ['nothing', {}],
  ])('change no number with %s', (_label, sent) => {
    const old = quantity();
    const result = change(old, sent, null);
    expect(result).toMatchObject({amount: 2, grams: 300});
    expect(result.nutrients).toEqual(old.nutrients);
  });

  it('do not fill unknown grams', () => {
    const old = quantity({grams: null});
    expect(change(old, {amount: 2, unit: 'katori'})).toEqual(old);
  });
});

describe('old nutrients that are all unknown', () => {
  const unknown = nutrients();

  it('come from the food', () => {
    const result = change(quantity({nutrients: unknown}), {amount: 1});
    expect(result.nutrients.kcal).toBe(150);
  });

  it.each([
    ['a ratio', {amount: 1}, 150],
    ['only new grams', {amount: 100, unit: 'g'}, 100],
  ])('stay unknown without a food, with %s', (_label, sent, grams) => {
    const old = quantity({nutrients: unknown});
    const result = change(old, sent, null);
    expect(result.grams).toBe(grams);
    expect(result.nutrients).toEqual(unknown);
  });
});

describe('partial marks and micros', () => {
  const old = quantity({
    nutrients: {
      ...nutrients({kcal: 400, protein_g: 12, micros: {iron_mg: 3}}),
      partial: ['kcal', 'iron_mg'],
    },
  });

  it('scale the micros and keep the marks', () => {
    const result = change(old, {amount: 1});
    expect(result.nutrients.micros).toEqual({iron_mg: 1.5});
    expect(result.nutrients.partial).toEqual(['kcal', 'iron_mg']);
  });

  it('remove the mark of a sent value', () => {
    const result = change(old, {amount: 1, nutrients: {kcal: 210}});
    expect(result.nutrients.partial).toEqual(['iron_mg']);
    expect(result.nutrients.kcal).toBe(210);
  });
});

describe('fields that were unknown', () => {
  const onlyGrams = quantity({amount: null, unit: null});

  it('takes the old weight from a unit of weight', () => {
    const old = quantity({amount: 300, unit: 'g', grams: null});
    for (const food of [null, mash]) {
      const result = change(old, {grams: 150}, food);
      expect(result).toMatchObject({amount: 150, grams: 150});
      expect(result.nutrients.kcal).toBe(200);
    }
  });

  it.each([
    ['g', 300],
    ['kg', 0.3],
  ])('gives the known weight as the amount for %s', (unit, amount) => {
    expect(change(onlyGrams, {unit})).toEqual({...onlyGrams, amount, unit});
  });

  it('keeps the values for a first weight or a first amount', () => {
    expect(change(empty, {grams: 150}, null)).toEqual({...empty, grams: 150});
    expect(change(empty, {amount: 2}, null)).toEqual({...empty, amount: 2});
    const bowl = quantity({amount: 1, unit: 'bowl', grams: null});
    expect(change(bowl, {grams: 350}, null)).toEqual({...bowl, grams: 350});
  });

  it.each(['g', 'kg', 'ml', 'l'])(
    'keeps typed values for a first amount in %s',
    unit => {
      const old = quantity({amount: null, unit, grams: null});
      const result = change(old, {amount: 100});
      expect(result).toMatchObject({amount: 100, unit});
      expect(result.nutrients).toEqual(old.nutrients);
    },
  );

  it('keeps a known weight for an amount without a unit', () => {
    expect(change(onlyGrams, {amount: 1}, null)).toEqual({
      ...onlyGrams,
      amount: 1,
    });
  });

  it('does not guess a first amount or unit of a food', () => {
    for (const sent of [{amount: 1}, {amount: 2, unit: 'dollop'}]) {
      const error = refusal(() => change(onlyGrams, sent));
      expect(error.code).toBe('unknown_unit');
    }
  });

  it('scales a known weight to a first amount and unit', () => {
    const inKatori = change(onlyGrams, {amount: 1, unit: 'katori'});
    expect(inKatori).toMatchObject({grams: 150, nutrients: {kcal: 200}});
    const weight = change(quantity({amount: null, unit: 'g'}), {amount: 150});
    expect(weight).toMatchObject({grams: 150, nutrients: {kcal: 200}});
  });

  it('does not read a missing amount as 1 for a different unit', () => {
    const old = quantity({amount: null, unit: 'g', grams: null});
    const result = change(old, {amount: 2, unit: 'katori'});
    expect(result).toMatchObject({grams: 300, nutrients: {kcal: 300}});
  });

  it('keeps the known weight for a first unit that Crumb cannot calculate', () => {
    expect(change(onlyGrams, {amount: 2, unit: 'dollop'}, null)).toEqual({
      ...onlyGrams,
      amount: 2,
      unit: 'dollop',
    });
  });

  it('refuses a different unit, also with empty nutrients', () => {
    const error = refusal(() =>
      change(quantity(), {unit: 'dollop', nutrients: {}}, null),
    );
    expect(error.code).toBe('unknown_unit');
  });
});

describe('a missing amount of a food', () => {
  const scoop = foodItem({
    name: 'Test Scoop',
    serving_weights: [{unit: 'piece', grams: 40}],
  });

  it('is one usual portion', () => {
    const old = quantity({amount: null, unit: null, grams: 40});
    const two = change(old, {amount: 2}, scoop);
    expect(two).toMatchObject({amount: 2, grams: 80, nutrients: {kcal: 800}});
    const three = change(two, {amount: 3}, scoop);
    expect(three).toMatchObject({grams: 120, nutrients: {kcal: 1200}});
  });

  it('is one serving if there is no weight', () => {
    const old = quantity({amount: null, unit: null, grams: null});
    expect(change(old, {amount: 2}, box).nutrients.kcal).toBe(800);
  });

  it('is one of its unit', () => {
    const old = quantity({amount: null, grams: 150});
    const result = change(old, {amount: 2});
    expect(result).toMatchObject({grams: 300, nutrients: {kcal: 800}});
  });
});

describe('an old quantity without values', () => {
  const unknown = quantity({nutrients: nutrients(), amount: 1, grams: null});

  it('gets the values of the food for a new amount', () => {
    const serving = {...unknown, unit: 'serving'};
    expect(change(serving, {amount: 2}, box).nutrients.kcal).toBe(600);
    const result = change({...unknown, unit: 'scoop'}, {amount: 2}, powder);
    expect(result).toMatchObject({grams: 80, nutrients: {kcal: 80}});
  });

  it('takes a unit that Crumb cannot calculate', () => {
    const pinch = {...unknown, unit: 'pinch'};
    expect(change(pinch, {unit: 'dollop'}, null)).toEqual({
      ...pinch,
      unit: 'dollop',
    });
  });
});
