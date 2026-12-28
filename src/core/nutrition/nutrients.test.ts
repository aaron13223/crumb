import {describe, expect, it} from 'vitest';
import {foodItem, nutrients} from '../../../tests/fixtures/core.ts';
import {
  nutrientsForPortion,
  scaleNutrients,
  sumNutrients,
} from './nutrients.ts';

describe('sumNutrients', () => {
  it('adds known values and names what is missing', () => {
    const sum = sumNutrients([
      {name: 'A', nutrients: nutrients({kcal: 100, protein_g: 1})},
      {name: 'B', nutrients: nutrients({kcal: 50, micros: {iron_mg: 2}})},
    ]);
    expect(sum.nutrients.kcal).toBe(150);
    expect(sum.nutrients.protein_g).toBe(1);
    expect(sum.nutrients.fat_g).toBeNull();
    expect(sum.nutrients.micros).toEqual({iron_mg: 2});
    expect(sum.missing).toContainEqual({nutrient: 'protein_g', names: ['B']});
    expect(sum.missing.map(m => m.nutrient)).not.toContain('kcal');
  });

  it('knows nothing about no lines', () => {
    expect(sumNutrients([]).nutrients.kcal).toBeNull();
  });
});

describe('nutrientsForPortion', () => {
  const portion = {known: true, assumed: null, grams: null, servings: null};

  it('uses grams for a food per 100 g', () => {
    const result = nutrientsForPortion(foodItem(), {...portion, grams: 150});
    expect(result.kcal).toBe(150);
  });

  it('uses servings, or grams with a serving weight', () => {
    const food = foodItem({basis: 'per_serving', serving_grams: 50});
    expect(nutrientsForPortion(food, {...portion, servings: 2}).kcal).toBe(200);
    expect(nutrientsForPortion(food, {...portion, grams: 25}).kcal).toBe(50);
  });

  it('is unknown when the portion does not fit', () => {
    expect(nutrientsForPortion(foodItem(), portion).kcal).toBeNull();
  });
});

it('does not turn unknown into 0', () => {
  expect(scaleNutrients(nutrients(), 2).kcal).toBeNull();
});
