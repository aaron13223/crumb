import {describe, expect, it} from 'vitest';
import {canonicalUnit, gramsOfWeightUnit} from './units.ts';

describe('canonicalUnit', () => {
  it.each([
    ['g', 'g'],
    ['Grams', 'g'],
    ['gms', 'g'],
    ['Kilograms', 'kg'],
    ['Tablespoons', 'tbsp'],
    ['pcs', 'piece'],
    ['katoris', 'katori'],
    ['Small Packs', 'small pack'],
  ])('reads %s as %s', (unit, expected) => {
    expect(canonicalUnit(unit)).toBe(expected);
  });
});

describe('gramsOfWeightUnit', () => {
  it.each([
    ['g', 1],
    ['gram', 1],
    ['KG', 1000],
    ['ml', null],
    ['mg', null],
    ['katori', null],
    [null, null],
  ])('gives the grams of %s', (unit, grams) => {
    expect(gramsOfWeightUnit(unit)).toBe(grams);
  });
});
