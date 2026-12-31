import {describe, expect, it} from 'vitest';
import {energyPercent, perThousandKcal} from './energy.ts';
import type {DayValue} from './types.ts';

function day(date: number, known: number, counts = true): DayValue {
  return {
    food_day: `2026-03-0${date}`,
    known,
    entries: 1,
    missing: counts ? 0 : 1,
    has_value: true,
    counts,
  };
}

describe('energyPercent', () => {
  const kcal = [day(1, 2000)];

  it('uses 4 kcal per g of protein and carbs, and 9 per g of fat', () => {
    const grams = [day(1, 50)];
    expect(energyPercent('protein_g', grams, kcal)).toBe(10);
    expect(energyPercent('carbs_g', grams, kcal)).toBe(10);
    expect(energyPercent('fat_g', grams, kcal)).toBe(22.5);
    expect(energyPercent('saturated_fat_g', grams, kcal)).toBe(22.5);
  });

  it('gives null for a different nutrient', () => {
    expect(energyPercent('fibre_g', [day(1, 50)], kcal)).toBeNull();
    expect(energyPercent('sugar_g', [day(1, 50)], kcal)).toBeNull();
  });

  it('divides the sum of the energy by the sum of the kcal', () => {
    // 4 * (100 + 30) / (1000 + 3000) = 13%. The mean of the days is 20.5%.
    const protein = [day(1, 100), day(2, 30)];
    const energy = [day(1, 1000), day(2, 3000)];
    expect(energyPercent('protein_g', protein, energy)).toBe(13);
  });

  it('uses only the days that count in both lists, matched by date', () => {
    const protein = [day(1, 50), day(2, 900, false), day(3, 900), day(4, 900)];
    const energy = [day(5, 100), day(3, 100, false), day(2, 100), day(1, 2000)];
    expect(energyPercent('protein_g', protein, energy)).toBe(10);
  });

  it('gives null with no day for both, or with 0 kcal', () => {
    expect(energyPercent('protein_g', [], [])).toBeNull();
    expect(energyPercent('protein_g', [day(2, 5)], kcal)).toBeNull();
    expect(energyPercent('protein_g', [day(1, 0)], [day(1, 0)])).toBeNull();
  });

  it('gives 0 for a known zero, and rounds to 3 decimals', () => {
    expect(energyPercent('fat_g', [day(1, 0)], kcal)).toBe(0);
    expect(energyPercent('protein_g', [day(1, 25)], [day(1, 300)])).toBe(
      33.333,
    );
  });
});

describe('perThousandKcal', () => {
  it('gives the fibre per 1000 kcal from the two sums', () => {
    // 1000 * (10 + 20) / (1000 + 3000) = 7.5
    const fibre = [day(1, 10), day(2, 20)];
    const kcal = [day(2, 3000), day(1, 1000)];
    expect(perThousandKcal(fibre, kcal)).toBe(7.5);
  });

  it('leaves out a day that does not count in one list', () => {
    const fibre = [day(1, 10), day(2, 90, false), day(3, 90)];
    const kcal = [day(1, 3000), day(2, 1000), day(3, 500, false)];
    expect(perThousandKcal(fibre, kcal)).toBe(3.333);
  });

  it('gives null with 0 kcal or no day', () => {
    expect(perThousandKcal([day(1, 0)], [day(1, 0)])).toBeNull();
    expect(perThousandKcal([], [])).toBeNull();
  });
});
