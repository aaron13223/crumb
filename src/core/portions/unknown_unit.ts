/** @fileoverview The error for an amount that Crumb cannot calculate. */
import type {FoodItem} from '../../schemas/foods.ts';
import {CrumbError} from '../contracts/errors.ts';

function knownUnits(food: FoodItem): string[] {
  const units = new Set<string>();
  if (food.basis === 'per_100g') units.add('g');
  for (const weight of food.serving_weights) units.add(weight.unit);
  if (
    food.serving_grams !== null ||
    food.basis === 'per_serving' ||
    food.kind === 'recipe' ||
    food.kind === 'meal' ||
    units.size === 0
  ) {
    units.add('serving');
  }
  return [...units];
}

/** The `unknown_unit` error. It names the units that the food knows. */
export function unknownUnitError(
  food: FoodItem | null,
  unit: string | null,
  action: 'log' | 'update',
  name = food?.name,
): CrumbError {
  const units = food === null ? [] : knownUnits(food);
  const wanted = unit === null ? 'the amount' : `the unit "${unit}"`;
  const label = name === undefined ? 'this food' : `"${name}"`;
  const known =
    units.length === 0 ? '' : ` Known units for ${label}: ${units.join(', ')}.`;
  const advice =
    action === 'update'
      ? ' Send grams or nutrients to calculate the values.'
      : ' Send a known unit, grams, or nutrients.';
  return new CrumbError(
    'unknown_unit',
    `Cannot resolve ${wanted} for ${label}.${known}${advice}`,
    {known_units: units},
  );
}
