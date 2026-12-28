/** @fileoverview Test helpers for core code. */
import type Database from 'better-sqlite3';
import type {Nutrients, NutrientsInput} from '../../src/schemas/common.ts';
import type {FoodItem} from '../../src/schemas/foods.ts';
import type {
  FoodLookup,
  PortionService,
  Replacements,
} from '../../src/core/contracts/food_lookup.ts';
import type {Clock} from '../../src/core/contracts/platform.ts';
import {openDatabase} from '../../src/core/db/open.ts';
import {
  unknownNutrients,
  withNutrients,
} from '../../src/core/nutrition/nutrients.ts';

/** 27 December 2026, 13:05 in India. */
export const FIXED_NOW = '2026-12-27T13:05:00+05:30';

/** A clock that stands still until `set` is called. */
export class FixedClock implements Clock {
  private time: Date;

  constructor(iso: string = FIXED_NOW) {
    this.time = new Date(iso);
  }

  now(): Date {
    return new Date(this.time);
  }

  set(iso: string): void {
    this.time = new Date(iso);
  }
}

/** A new, empty, migrated in-memory `main.db`. */
export function memoryMain(): Database.Database {
  return openDatabase(':memory:', 'main');
}

/** A new, empty, migrated in-memory `restaurants.db`. */
export function memoryRestaurants(): Database.Database {
  return openDatabase(':memory:', 'restaurants');
}

/** Nutrients with only the given values known. */
export function nutrients(values: NutrientsInput = {}): Nutrients {
  return withNutrients(unknownNutrients(), values);
}

/** An invented food. Per 100 g, 100 kcal, unless changed. */
export function foodItem(changes: Partial<FoodItem> = {}): FoodItem {
  return {
    food_key: 'own:testfood01',
    kind: 'own',
    name: 'Test Food',
    aliases: [],
    brand: null,
    basis: 'per_100g',
    serving_grams: null,
    nutrients: nutrients({kcal: 100, protein_g: 10, carbs_g: 10, fat_g: 2}),
    serving_weights: [],
    estimate: false,
    flags: [],
    source_note: null,
    ...changes,
  };
}

/** A lookup over a fixed list. Change the list to change the foods. */
export function fakeLookup(foods: FoodItem[]): FoodLookup {
  return {get: key => foods.find(f => f.food_key === key) ?? null};
}

/** No own food replaces a catalog food, and each food has one key. */
export const noReplacements: Replacements = {
  ownKeyFor: () => null,
  keysOf: key => [key],
};

/** Knows g, serving and the serving weights of the food. Nothing else. */
export const fakePortions: PortionService = {
  readQuery(text) {
    return {text};
  },
  resolve({food, amount = 1, unit = 'serving', grams}) {
    const weight = food.serving_weights.find(w => w.unit === unit)?.grams;
    const perUnit =
      unit === 'g'
        ? 1
        : (weight ?? (unit === 'serving' ? food.serving_grams : null));
    const total = grams ?? (perUnit === null ? null : perUnit * amount);
    const servings =
      food.basis !== 'per_serving'
        ? null
        : unit === 'serving' && grams === undefined
          ? amount
          : total !== null && food.serving_grams !== null
            ? total / food.serving_grams
            : null;
    return {
      grams: total,
      servings,
      known: total !== null || servings !== null,
      assumed: null,
    };
  },
};
