/**
 * @fileoverview The one rule for a new quantity of the same food. Recipe lines,
 * lines of a saved meal and log entries use it.
 */
import type {Nutrients, NutrientsInput} from '../../schemas/common.ts';
import type {FoodItem, Portion} from '../../schemas/foods.ts';
import type {PortionService} from '../contracts/food_lookup.ts';
import {
  hasKnownValue,
  nutrientsForPortion,
  scaleNutrients,
  unknownNutrients,
  withNutrients,
} from '../nutrition/nutrients.ts';
import {canonicalUnit, gramsOfWeightUnit, isMeasuredUnit} from './units.ts';
import {unknownUnitError} from './unknown_unit.ts';

/** How much of a food there is. */
export interface Measure {
  readonly amount: number | null;
  readonly unit: string | null;
  readonly grams: number | null;
}

/** A measure, with the nutrients for that amount. */
export interface Quantity extends Measure {
  readonly nutrients: Nutrients;
}

/** The sent fields. An absent field stays. `null` clears a field. */
export interface QuantityChange {
  readonly amount?: number | null | undefined;
  readonly unit?: string | null | undefined;
  readonly grams?: number | null | undefined;
  readonly nutrients?: NutrientsInput | undefined;
}

/** A change of the quantity of one food. */
export interface ChangeQuantityOptions {
  readonly portions: PortionService;
  /** `null` if there is no food, or if it is gone. */
  readonly food: FoodItem | null;
  /** The name for the error message. */
  readonly name: string;
  /** The words of the user, for item rules such as "medium pizza". */
  readonly words?: string | undefined;
  readonly old: Quantity;
  readonly change: QuantityChange;
}

function sameUnit(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return canonicalUnit(a) === canonicalUnit(b);
}

function ratio(next: number | null, old: number | null): number | null {
  return next === null || old === null || old <= 0 ? null : next / old;
}

function scaled(value: number | null, factor: number | null): number | null {
  return value === null || factor === null ? null : value * factor;
}

/** True if a number or a unit differs. To clear a field is not a new quantity. */
function isNewQuantity(old: Quantity, change: QuantityChange): boolean {
  return (
    (typeof change.grams === 'number' && change.grams !== old.grams) ||
    (typeof change.amount === 'number' && change.amount !== old.amount) ||
    (typeof change.unit === 'string' && !sameUnit(change.unit, old.unit))
  );
}

/** The stored weight, or the weight that a unit of weight states. */
function gramsOf(old: Measure): number | null {
  return old.grams ?? scaled(old.amount, gramsOfWeightUnit(old.unit));
}

/**
 * True if the edit only fills in fields that were not known. It then describes
 * the same quantity better. An amount in a unit of weight is also a weight.
 */
function onlyFillsIn(old: Measure, next: Measure): boolean {
  const oldGrams = gramsOf(old);
  const nextGrams = gramsOf(next);
  return (
    (old.amount === null ||
      next.amount === null ||
      next.amount === old.amount) &&
    (old.unit === null ||
      next.unit === null ||
      sameUnit(next.unit, old.unit)) &&
    (oldGrams === null || nextGrams === null || nextGrams === oldGrams)
  );
}

/**
 * The amount after an edit. In a unit of weight, the amount is the weight
 * itself, so it follows the grams if the edit has no amount.
 */
export function amountAfter(
  old: Measure,
  change: QuantityChange,
): number | null {
  if (change.amount !== undefined) return change.amount;
  const unitGrams = gramsOfWeightUnit(
    change.unit === undefined ? old.unit : change.unit,
  );
  const grams = change.grams ?? (old.amount === null ? old.grams : null);
  return unitGrams === null || grams === null ? old.amount : grams / unitGrams;
}

/** Resolves an amount and a unit. A unit of weight is known without a food. */
function portionOf(
  options: ChangeQuantityOptions,
  amount: number | null,
  unit: string | null,
): Portion | null {
  const {food, portions, words} = options;
  if (food === null) {
    const grams = scaled(gramsOfWeightUnit(unit), amount ?? 1);
    return grams === null
      ? null
      : {grams, servings: null, known: true, assumed: null};
  }
  const portion = portions.resolve({
    food,
    words,
    amount: amount ?? undefined,
    unit: unit ?? undefined,
  });
  return portion.known ? portion : null;
}

/**
 * The old quantity as a weight or as servings. `null` = there is nothing to
 * compare. For a food, a missing amount is one usual portion, as in a new line.
 */
function oldPortion(options: ChangeQuantityOptions): Portion | null {
  const {food, old} = options;
  const isOne =
    old.amount === null && food !== null && !isMeasuredUnit(old.unit);
  const portion =
    old.amount !== null || isOne
      ? portionOf(options, old.amount, old.unit)
      : null;
  const grams = gramsOf(old);
  if (grams === null) return portion;
  return {
    grams,
    servings: portion?.servings ?? null,
    known: true,
    assumed: null,
  };
}

/** The new quantity, and how many times it contains the old quantity. */
interface Step {
  readonly grams: number | null;
  readonly servings: number | null;
  readonly factor: number | null;
}

function stepTo(
  options: ChangeQuantityOptions,
  before: Portion | null,
  amount: number | null,
  unit: string | null,
): Step {
  const {old, change} = options;
  const byAmount =
    sameUnit(unit, old.unit) && typeof change.amount === 'number'
      ? ratio(change.amount, old.amount)
      : null;
  const oldGrams = before?.grams ?? null;
  if (typeof change.grams === 'number') {
    return {
      grams: change.grams,
      servings: null,
      factor: ratio(change.grams, oldGrams) ?? byAmount,
    };
  }
  const next = portionOf(options, amount, unit);
  const nextGrams = next?.grams ?? null;
  const nextServings = next?.servings ?? null;
  // With `grams: null`, the old weight is gone. The food can give a new one.
  const scaledGrams =
    change.grams === null ? null : scaled(old.grams, byAmount);
  return {
    grams: scaledGrams ?? nextGrams,
    servings: nextServings,
    factor:
      byAmount ??
      ratio(nextGrams, oldGrams) ??
      ratio(nextServings, before?.servings ?? null),
  };
}

/**
 * Changes the quantity of a food and keeps its values in proportion, so that
 * values that the user typed stay correct. The first case that fits applies:
 *
 * 1. Only unknown fields filled in, with nothing to compare: the values stay.
 * 2. Sent grams: scale by the grams.
 * 3. A new amount in the same unit: scale by the amount.
 * 4. A new unit: scale by its grams, or by servings if there are no weights.
 * 5. No ratio: calculate from the food, as for a new line.
 * 6. Not possible: keep only the sent nutrients, or throw `unknown_unit`.
 *
 * Sent nutrients always win over the result.
 */
export function changeQuantity(options: ChangeQuantityOptions): Quantity {
  const {food, old, change} = options;
  const sent = change.nutrients;
  const unit = change.unit === undefined ? old.unit : change.unit;
  if (!isNewQuantity(old, change)) {
    return {
      amount: change.amount === undefined ? old.amount : change.amount,
      unit,
      grams: change.grams === undefined ? old.grams : change.grams,
      nutrients: withNutrients(old.nutrients, sent ?? {}),
    };
  }

  const amount = amountAfter(old, change);
  const withSent = (base: Nutrients, grams: number | null): Quantity => ({
    amount,
    unit,
    grams,
    nutrients: withNutrients(base, sent ?? {}),
  });
  const isKnown = hasKnownValue(old.nutrients);
  const fillsIn = onlyFillsIn(old, {
    amount,
    unit,
    grams: change.grams ?? null,
  });
  const keptGrams = change.grams === undefined ? gramsOf(old) : change.grams;
  const before = oldPortion(options);
  if (isKnown && fillsIn && before === null) {
    return withSent(
      old.nutrients,
      keptGrams ?? portionOf(options, amount, unit)?.grams ?? null,
    );
  }

  const step = stepTo(options, before, amount, unit);
  if (step.factor !== null && isKnown) {
    return withSent(scaleNutrients(old.nutrients, step.factor), step.grams);
  }
  if (food !== null) {
    const fromFood = nutrientsForPortion(food, {
      grams: step.grams,
      servings: step.servings,
      known: true,
      assumed: null,
    });
    if (hasKnownValue(fromFood)) return withSent(fromFood, step.grams);
  }
  // A first weight does not change the values. But for a food, a first amount or
  // unit can be a different quantity, so Crumb does not guess.
  const isSameAmount = amount === old.amount && sameUnit(unit, old.unit);
  if (fillsIn && (food === null || isSameAmount)) {
    return withSent(old.nutrients, step.grams ?? keptGrams);
  }
  // Without a known value, there is nothing that can become incorrect.
  if (!isKnown) return withSent(unknownNutrients(), step.grams);
  // The old values are for a different quantity, so they do not stay.
  const onlySent = withSent(unknownNutrients(), step.grams);
  if (hasKnownValue(onlySent.nutrients)) return onlySent;
  throw unknownUnitError(food, unit, 'update', options.name);
}
