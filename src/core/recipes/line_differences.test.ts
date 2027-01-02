import {describe, expect, it} from 'vitest';
import {fakeLookup, foodItem, nutrients} from '../../../tests/fixtures/core.ts';
import type {Ingredient} from '../../schemas/recipes.ts';
import {
  RulePortionService,
  loadPortionRules,
} from '../portions/portion_service.ts';
import {findLineDifferences} from './line_differences.ts';

const portions = new RulePortionService(loadPortionRules());
const food = foodItem({
  food_key: 'own:stew',
  kind: 'own',
  name: 'Moon Stew',
  serving_weights: [{unit: 'katori', grams: 150}],
});
const foods = fakeLookup([food]);

function line(changes: Partial<Ingredient>): Ingredient {
  return {
    id: 'line:1',
    food_key: food.food_key,
    name: food.name,
    amount: 2,
    unit: 'katori',
    grams: 300,
    state: null,
    note: null,
    group: null,
    nutrients: nutrients(),
    estimate: false,
    ...changes,
  };
}

function expectedGrams(changes: Partial<Ingredient>): number[] {
  return findLineDifferences([line(changes)], foods, portions).map(
    difference => difference.expectedGrams,
  );
}

describe('line differences', () => {
  it('accepts grams that fit, also with a small rounding', () => {
    expect(expectedGrams({})).toEqual([]);
    expect(expectedGrams({grams: 302})).toEqual([]);
    expect(expectedGrams({grams: 304})).toEqual([300]);
  });

  it('finds grams that stayed after a new unit', () => {
    expect(expectedGrams({amount: 100, unit: 'g'})).toEqual([100]);
    expect(expectedGrams({amount: 1, unit: 'kg'})).toEqual([1000]);
  });

  it('examines only units of weight without a food', () => {
    const gone = {food_key: 'own:gone', amount: 100, unit: 'g'};
    expect(expectedGrams(gone)).toEqual([100]);
    expect(expectedGrams({...gone, food_key: null})).toEqual([100]);
    expect(expectedGrams({...gone, unit: 'katori'})).toEqual([]);
  });

  it('skips unknown values and unknown units', () => {
    expect(expectedGrams({grams: null})).toEqual([]);
    expect(expectedGrams({amount: null, unit: null})).toEqual([]);
    expect(expectedGrams({amount: null, unit: 'g'})).toEqual([]);
    expect(expectedGrams({unit: 'spaceship'})).toEqual([]);
  });
});
