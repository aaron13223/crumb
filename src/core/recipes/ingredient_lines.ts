/**
 * @fileoverview Turns ingredient input into stored lines for recipes and
 * saved meals. A stored line keeps its own nutrient copy.
 */
import {NUTRIENT_KEYS, isCatalogKey} from '../../schemas/common.ts';
import type {Nutrients} from '../../schemas/common.ts';
import type {FoodItem} from '../../schemas/foods.ts';
import type {LogChanges} from '../../schemas/log.ts';
import type {
  Ingredient,
  IngredientInput,
  NotRefreshed,
  NutrientChange,
} from '../../schemas/recipes.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {
  FoodLookup,
  PortionService,
  Replacements,
} from '../contracts/food_lookup.ts';
import {newId} from '../db/ids.ts';
import {
  nutrientsForPortion,
  nutrientsFromJson,
  scaleNutrients,
  unknownNutrients,
  withNutrients,
} from '../nutrition/nutrients.ts';

/** The services that resolve and refresh ingredient lines. */
export interface IngredientLineDeps {
  readonly foods: FoodLookup;
  readonly portions: PortionService;
  /** Used by a refresh. Absent for lines that have no refresh. */
  readonly replacements?: Replacements;
}

/** Lines after a nutrient refresh, with what changed. */
export interface IngredientRefresh {
  readonly lines: Ingredient[];
  readonly changes: NutrientChange[];
  readonly not_refreshed: NotRefreshed[];
}

/** One stored row of `ingredient_lines`. */
export interface IngredientRow {
  readonly id: string;
  readonly food_key: string | null;
  readonly name: string;
  readonly amount: number | null;
  readonly unit: string | null;
  readonly grams: number | null;
  readonly state: string | null;
  readonly note: string | null;
  readonly group_name: string | null;
  readonly nutrients_json: string;
}

/** Builds an ingredient from one stored row. */
export function ingredientFromRow(row: IngredientRow): Ingredient {
  return {
    id: row.id,
    food_key: row.food_key,
    name: row.name,
    amount: row.amount,
    unit: row.unit,
    grams: row.grams,
    state: row.state === 'raw' || row.state === 'cooked' ? row.state : null,
    note: row.note,
    group: row.group_name,
    nutrients: nutrientsFromJson(row.nutrients_json),
  };
}

/** Copies a line, including its nutrient object. */
export function cloneIngredient(line: Ingredient): Ingredient {
  return {...line, nutrients: withNutrients(line.nutrients, {})};
}

/** Scales one line. Unknown amounts and grams stay null. */
export function scaleIngredient(line: Ingredient, factor: number): Ingredient {
  if (factor === 1) return cloneIngredient(line);
  return {
    ...line,
    amount: line.amount === null ? null : line.amount * factor,
    grams: line.grams === null ? null : line.grams * factor,
    nutrients: scaleNutrients(line.nutrients, factor),
  };
}

function lineLabel(input: IngredientInput, fallback?: Ingredient): string {
  return (
    input.name ?? fallback?.name ?? input.food_key ?? input.id ?? 'ingredient'
  );
}

function validateNumbers(input: IngredientInput, label: string): void {
  if (
    input.amount !== undefined &&
    input.amount !== null &&
    input.amount <= 0
  ) {
    throw new CrumbError(
      'invalid_input',
      `Ingredient line "${label}" must have a positive amount.`,
    );
  }
  if (input.grams !== undefined && input.grams !== null && input.grams <= 0) {
    throw new CrumbError(
      'invalid_input',
      `Ingredient line "${label}" must have positive grams.`,
    );
  }
}

function nutrientChanges(
  ingredient: string,
  before: Nutrients,
  after: Nutrients,
): NutrientChange[] {
  const changes: NutrientChange[] = [];
  for (const key of NUTRIENT_KEYS) {
    if (before[key] !== after[key]) {
      changes.push({
        ingredient,
        nutrient: key,
        before: before[key],
        after: after[key],
      });
    }
  }
  const microKeys = new Set([
    ...Object.keys(before.micros),
    ...Object.keys(after.micros),
  ]);
  for (const key of [...microKeys].sort()) {
    const oldValue = before.micros[key] ?? null;
    const newValue = after.micros[key] ?? null;
    if (oldValue !== newValue) {
      changes.push({
        ingredient,
        nutrient: key,
        before: oldValue,
        after: newValue,
      });
    }
  }
  return changes;
}

/** Resolves ingredient input against existing lines and food data. */
export class IngredientLines {
  private readonly foods: FoodLookup;
  private readonly portions: PortionService;
  private readonly replacements: Replacements | undefined;

  constructor(deps: IngredientLineDeps) {
    this.foods = deps.foods;
    this.portions = deps.portions;
    this.replacements = deps.replacements;
  }

  /**
   * Builds the whole list in input order. Existing IDs keep their line unless
   * the input asks for a change. `freshIds` is for copies.
   */
  build(
    inputs: readonly IngredientInput[],
    oldLines: readonly Ingredient[],
    freshIds = false,
  ): Ingredient[] {
    const oldById = new Map(oldLines.map(line => [line.id, line]));
    const usedIds = new Set<string>();
    const result: Ingredient[] = [];
    for (const input of inputs) {
      if (input.id === undefined) {
        const id = this.unusedId(usedIds);
        result.push(this.resolveNew(input, id));
        continue;
      }
      const old = oldById.get(input.id);
      if (old === undefined) {
        throw new CrumbError(
          'invalid_input',
          `Unknown ingredient line "${input.id}". Send the IDs from the current version.`,
        );
      }
      if (!freshIds && usedIds.has(old.id)) {
        throw new CrumbError(
          'invalid_input',
          `Ingredient line "${input.id}" appears more than once.`,
        );
      }
      const id = freshIds ? this.unusedId(usedIds) : old.id;
      usedIds.add(id);
      result.push(this.resolveExisting(input, old, id));
    }
    return result;
  }

  /** Copies lines with new line IDs and independent nutrient objects. */
  copy(lines: readonly Ingredient[]): Ingredient[] {
    return lines.map(line => ({...cloneIngredient(line), id: newId('line')}));
  }

  /** Applies a one-call remove, set and add list to ingredient lines. */
  applyChanges(
    lines: readonly Ingredient[],
    changes: LogChanges,
  ): Ingredient[] {
    let current = lines.map(cloneIngredient);
    if (changes.remove !== undefined) {
      const removeIds = new Set(changes.remove);
      for (const id of removeIds) {
        if (!current.some(line => line.id === id)) {
          throw new CrumbError(
            'invalid_input',
            `Unknown ingredient line "${id}".`,
          );
        }
      }
      current = current.filter(line => !removeIds.has(line.id));
    }
    if (changes.set !== undefined && changes.set.length > 0) {
      const resolved = this.build(changes.set, current);
      const byId = new Map(resolved.map(line => [line.id, line]));
      current = current.map(line => byId.get(line.id) ?? line);
    }
    if (changes.add !== undefined && changes.add.length > 0) {
      current = [...current, ...this.build(changes.add, [])];
    }
    return current;
  }

  /**
   * Looks up every food line again. A catalog line uses its live replacement.
   * A missing or deleted food keeps its stored values and goes to
   * `not_refreshed`. Differences are returned as changes.
   */
  refresh(lines: readonly Ingredient[]): IngredientRefresh {
    const nextLines: Ingredient[] = [];
    const changes: NutrientChange[] = [];
    const notRefreshed: NotRefreshed[] = [];
    for (const line of lines) {
      if (line.food_key === null) {
        nextLines.push(cloneIngredient(line));
        continue;
      }
      const food = this.foods.get(this.refreshKey(line.food_key));
      if (food === null) {
        notRefreshed.push({
          ingredient: line.name,
          food_key: line.food_key,
          reason: 'missing',
        });
        nextLines.push(cloneIngredient(line));
        continue;
      }
      if (food.flags.includes('deleted')) {
        notRefreshed.push({
          ingredient: line.name,
          food_key: line.food_key,
          reason: 'deleted',
        });
        nextLines.push(cloneIngredient(line));
        continue;
      }
      const portion = this.portions.resolve({
        food,
        amount: line.amount ?? undefined,
        unit: line.unit ?? undefined,
        grams: line.grams ?? undefined,
      });
      const grams = portion.known ? portion.grams : null;
      const nutrients = portion.known
        ? nutrientsForPortion(food, portion)
        : unknownNutrients();
      changes.push(...nutrientChanges(line.name, line.nutrients, nutrients));
      nextLines.push({...cloneIngredient(line), grams, nutrients});
    }
    return {lines: nextLines, changes, not_refreshed: notRefreshed};
  }

  private refreshKey(foodKey: string): string {
    if (this.replacements === undefined || !isCatalogKey(foodKey)) {
      return foodKey;
    }
    return this.replacements.ownKeyFor(foodKey) ?? foodKey;
  }

  private resolveNew(input: IngredientInput, id: string): Ingredient {
    const foodKey = input.food_key ?? null;
    if (foodKey !== null) {
      const label = lineLabel(input);
      validateNumbers(input, label);
      const food = this.lookupFood(foodKey, label);
      const portion = this.portions.resolve({
        food,
        amount: input.amount ?? undefined,
        unit: input.unit ?? undefined,
        grams: input.grams ?? undefined,
      });
      const grams = portion.known ? portion.grams : null;
      const base = portion.known
        ? nutrientsForPortion(food, portion)
        : unknownNutrients();
      return {
        id,
        food_key: foodKey,
        name: food.name,
        amount: input.amount ?? null,
        unit: input.unit ?? null,
        grams,
        state: input.state ?? null,
        note: input.note ?? null,
        group: input.group ?? null,
        nutrients: withNutrients(base, input.nutrients ?? {}),
      };
    }
    if (input.name === undefined || input.name.trim() === '') {
      throw new CrumbError(
        'invalid_input',
        `Ingredient line ${id} must have a name or a food_key.`,
      );
    }
    validateNumbers(input, input.name);
    return {
      id,
      food_key: null,
      name: input.name,
      amount: input.amount ?? null,
      unit: input.unit ?? null,
      grams: input.grams ?? null,
      state: input.state ?? null,
      note: input.note ?? null,
      group: input.group ?? null,
      nutrients: withNutrients(unknownNutrients(), input.nutrients ?? {}),
    };
  }

  private resolveExisting(
    input: IngredientInput,
    old: Ingredient,
    id: string,
  ): Ingredient {
    const label = lineLabel(input, old);
    validateNumbers(input, label);
    if (input.food_key !== undefined && input.food_key !== old.food_key) {
      return this.replaceFood(input, old, id, input.food_key, label);
    }
    return this.keepFood(input, old, id);
  }

  private replaceFood(
    input: IngredientInput,
    old: Ingredient,
    id: string,
    foodKey: string,
    label: string,
  ): Ingredient {
    const food = this.lookupFood(foodKey, label);
    const amount = input.amount === undefined ? old.amount : input.amount;
    const unit = input.unit === undefined ? old.unit : input.unit;
    let gramsForPortion: number | undefined;
    if (input.grams !== undefined) {
      gramsForPortion = input.grams ?? undefined;
    } else if (input.amount === undefined && input.unit === undefined) {
      gramsForPortion = old.grams ?? undefined;
    }
    const portion = this.portions.resolve({
      food,
      amount: amount ?? undefined,
      unit: unit ?? undefined,
      grams: gramsForPortion,
    });
    const grams = portion.known ? portion.grams : null;
    const base = portion.known
      ? nutrientsForPortion(food, portion)
      : unknownNutrients();
    return {
      id,
      food_key: foodKey,
      name: food.name,
      amount,
      unit,
      grams,
      state: input.state === undefined ? old.state : input.state,
      note: input.note === undefined ? old.note : input.note,
      group: input.group === undefined ? old.group : input.group,
      nutrients: withNutrients(base, input.nutrients ?? {}),
    };
  }

  private keepFood(
    input: IngredientInput,
    old: Ingredient,
    id: string,
  ): Ingredient {
    const amount = input.amount === undefined ? old.amount : input.amount;
    const unit = input.unit === undefined ? old.unit : input.unit;
    let grams = input.grams === undefined ? old.grams : input.grams;
    let nutrients = withNutrients(old.nutrients, {});

    const amountProvided = input.amount !== undefined;
    const gramsProvided = input.grams !== undefined;
    const sameUnit = unit === old.unit;
    let factor: number | null = null;

    if (gramsProvided) {
      if (
        input.grams !== null &&
        input.grams !== undefined &&
        old.grams !== null &&
        old.grams > 0
      ) {
        factor = input.grams / old.grams;
      } else if (
        amountProvided &&
        input.amount !== null &&
        input.amount !== undefined &&
        sameUnit &&
        old.amount !== null &&
        old.amount > 0
      ) {
        factor = input.amount / old.amount;
      }
    } else if (
      amountProvided &&
      input.amount !== null &&
      input.amount !== undefined &&
      sameUnit &&
      old.amount !== null &&
      old.amount > 0
    ) {
      factor = input.amount / old.amount;
      if (old.grams !== null) grams = old.grams * factor;
    }

    if (factor !== null && factor !== 1) {
      nutrients = scaleNutrients(old.nutrients, factor);
    }
    nutrients = withNutrients(nutrients, input.nutrients ?? {});
    return {
      id,
      food_key: old.food_key,
      name: input.name ?? old.name,
      amount,
      unit,
      grams,
      state: input.state === undefined ? old.state : input.state,
      note: input.note === undefined ? old.note : input.note,
      group: input.group === undefined ? old.group : input.group,
      nutrients,
    };
  }

  private lookupFood(foodKey: string, label: string): FoodItem {
    if (foodKey.startsWith('meal:')) {
      throw new CrumbError(
        'invalid_input',
        `Ingredient line "${label}" uses saved meal ${foodKey}. A saved meal cannot be an ingredient.`,
      );
    }
    const food = this.foods.get(foodKey);
    if (food === null) {
      throw new CrumbError(
        'not_found',
        `Food ${foodKey} on ingredient line "${label}" was not found.`,
      );
    }
    if (food.flags.includes('deleted')) {
      throw new CrumbError(
        'deleted',
        `Food "${food.name}" on ingredient line "${label}" is deleted. Choose another food.`,
      );
    }
    return food;
  }

  private unusedId(usedIds: Set<string>): string {
    let id = newId('line');
    while (usedIds.has(id)) id = newId('line');
    usedIds.add(id);
    return id;
  }
}
