/** @fileoverview Saved meals: named lists of foods with their own versions. */
import type Database from 'better-sqlite3';
import type {FoodKind} from '../../schemas/common.ts';
import type {FoodItem} from '../../schemas/foods.ts';
import type {LogChanges} from '../../schemas/log.ts';
import type {
  Ingredient,
  SavedMeal,
  SaveMealInput,
} from '../../schemas/recipes.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {
  FindQuery,
  FoodLookup,
  PortionService,
} from '../contracts/food_lookup.ts';
import type {ListQuery, Page, SavedMealService} from '../contracts/items.ts';
import type {Clock} from '../contracts/platform.ts';
import {newId} from '../db/ids.ts';
import {checkVersion} from '../db/versions.ts';
import {SqliteUsage} from '../history/usage.ts';
import {
  INCOMPLETE_NUTRITION,
  isIncompleteValue,
  sumNutrients,
} from '../nutrition/nutrients.ts';
import {listTextMatches, matchItems} from '../text/match.ts';
import {
  IngredientLines,
  cloneIngredient,
  hasEstimate,
  ingredientFromRow,
  scaleIngredient,
} from '../recipes/ingredient_lines.ts';
import type {IngredientRow} from '../recipes/ingredient_lines.ts';

interface SavedMealRow {
  readonly id: string;
  readonly version: number;
  readonly name: string;
  readonly aliases_json: string;
  readonly notes: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly deleted_at: string | null;
}

const SELECT_MEAL = `
  SELECT id, version, name, aliases_json, notes, created_at, updated_at,
         deleted_at
  FROM saved_meals
`;

function parseStrings(json: string): string[] {
  const value: unknown = JSON.parse(json);
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function isMealId(id: string): boolean {
  return id.startsWith('meal:') && id.length > 'meal:'.length;
}

function requireMealId(id: string, field: string): void {
  if (!isMealId(id)) {
    throw new CrumbError(
      'invalid_input',
      `${field} must be a saved meal ID like meal:abc, got "${id}".`,
    );
  }
}

function requireMealName(name: string): void {
  if (name.trim() === '') {
    throw new CrumbError('invalid_input', 'A saved meal must have a name.');
  }
}

/** Saved meals in `main.db`. Also a provider for search over them. */
export class SqliteSavedMealService implements SavedMealService {
  readonly kinds: readonly FoodKind[] = ['meal'];
  private readonly db: Database.Database;
  private readonly clock: Clock;
  private readonly lines: IngredientLines;
  private readonly usage: SqliteUsage;

  constructor(options: {
    db: Database.Database;
    clock: Clock;
    foods: FoodLookup;
    portions: PortionService;
  }) {
    this.db = options.db;
    this.clock = options.clock;
    this.usage = new SqliteUsage(options.db);
    this.lines = new IngredientLines({
      foods: options.foods,
      portions: options.portions,
    });
  }

  save(input: SaveMealInput): SavedMeal {
    return this.db.transaction(() => this.saveInTransaction(input))();
  }

  view(id: string): SavedMeal {
    requireMealId(id, 'id');
    return this.loadOrThrow(id);
  }

  list(query: ListQuery): Page<SavedMeal> {
    const rows = this.db
      .prepare(`${SELECT_MEAL} ORDER BY name COLLATE NOCASE ASC, id ASC`)
      .all() as SavedMealRow[];
    const matching = rows
      .map(row => this.buildMeal(row, this.getMealItems(row.id)))
      .filter(meal => query.include_deleted || !meal.deleted)
      .filter(meal =>
        listTextMatches(
          [meal.name, ...meal.aliases, ...meal.items.map(item => item.name)],
          query.text,
        ),
      );
    return this.usage.page(matching, query, 'logged_from');
  }

  remove(id: string, version?: number): boolean {
    requireMealId(id, 'id');
    return this.db.transaction(() => {
      const row = this.getRow(id);
      if (row === undefined) {
        throw new CrumbError('not_found', `Saved meal ${id} was not found.`);
      }
      if (row.deleted_at !== null) return false;
      checkVersion(`Saved meal ${id}`, row.version, version);
      const now = this.now();
      this.db
        .prepare(
          'UPDATE saved_meals SET deleted_at = ?, version = version + 1, updated_at = ? WHERE id = ?',
        )
        .run(now, now, id);
      return true;
    })();
  }

  restore(id: string, version?: number): boolean {
    requireMealId(id, 'id');
    return this.db.transaction(() => {
      const row = this.getRow(id);
      if (row === undefined) {
        throw new CrumbError('not_found', `Saved meal ${id} was not found.`);
      }
      if (row.deleted_at === null) return false;
      checkVersion(`Saved meal ${id}`, row.version, version);
      this.db
        .prepare(
          'UPDATE saved_meals SET deleted_at = NULL, version = version + 1, updated_at = ? WHERE id = ?',
        )
        .run(this.now(), id);
      return true;
    })();
  }

  forLog(id: string, changes?: LogChanges, factor = 1): Ingredient[] {
    requireMealId(id, 'id');
    if (!(factor > 0)) {
      throw new CrumbError(
        'invalid_input',
        'The meal factor must be positive.',
      );
    }
    const meal = this.loadOrThrow(id);
    let lines = meal.items.map(cloneIngredient);
    if (changes !== undefined) {
      lines = this.lines.applyChanges(lines, changes);
    }
    if (lines.length === 0) {
      throw new CrumbError(
        'invalid_input',
        'A saved meal log must have at least one food. Do not remove every item.',
      );
    }
    return factor === 1
      ? lines
      : lines.map(line => scaleIngredient(line, factor));
  }

  get(foodKey: string): FoodItem | null {
    if (!isMealId(foodKey)) return null;
    const meal = this.load(foodKey);
    return meal === null ? null : this.toFoodItem(meal);
  }

  find(query: FindQuery): FoodItem[] {
    const rows = this.db
      .prepare(
        `${SELECT_MEAL} WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE ASC, id ASC`,
      )
      .all() as SavedMealRow[];
    const items = rows
      .map(row => this.buildMeal(row, this.getMealItems(row.id)))
      .map(meal => this.toFoodItem(meal));
    return matchItems(items, query);
  }

  private saveInTransaction(input: SaveMealInput): SavedMeal {
    if (input.id !== undefined && input.copy_from !== undefined) {
      throw new CrumbError(
        'invalid_input',
        'Give either id (to edit) or copy_from (to copy), not both.',
      );
    }
    if (input.id !== undefined) return this.saveEdit(input, input.id);
    if (input.copy_from !== undefined)
      return this.saveCopy(input, input.copy_from);
    return this.saveCreate(input);
  }

  private saveCreate(input: SaveMealInput): SavedMeal {
    if (input.name === undefined) {
      throw new CrumbError(
        'invalid_input',
        'A new saved meal must have a name and at least one item.',
      );
    }
    requireMealName(input.name);
    if (input.items === undefined || input.items.length === 0) {
      throw new CrumbError(
        'invalid_input',
        'A new saved meal must have a name and at least one item.',
      );
    }
    const id = newId('meal');
    const now = this.now();
    const items = this.lines.build(input.items, []);
    this.insertMeal({
      id,
      version: 1,
      name: input.name,
      aliases: input.aliases === undefined ? [] : [...input.aliases],
      notes: input.notes ?? null,
      createdAt: now,
      updatedAt: now,
    });
    this.replaceItems(id, items);
    return this.loadOrThrow(id);
  }

  private saveEdit(input: SaveMealInput, id: string): SavedMeal {
    requireMealId(id, 'id');
    if (input.version === undefined) {
      throw new CrumbError(
        'invalid_input',
        `To edit saved meal ${id}, send the version that you read.`,
      );
    }
    if (!Number.isInteger(input.version)) {
      throw new CrumbError(
        'invalid_input',
        'version must be the whole number you read.',
      );
    }
    const row = this.getRow(id);
    if (row === undefined) {
      throw new CrumbError('not_found', `Saved meal ${id} was not found.`);
    }
    if (row.deleted_at !== null) {
      throw new CrumbError(
        'deleted',
        `Saved meal "${row.name}" is deleted. Restore it before editing.`,
      );
    }
    if (row.version !== input.version) {
      throw new CrumbError(
        'version_conflict',
        `Saved meal ${id} is at version ${row.version}. You sent ${input.version}. Read it again.`,
        {version: row.version},
      );
    }

    const existing = this.buildMeal(row, this.getMealItems(id));
    const name = input.name === undefined ? existing.name : input.name;
    requireMealName(name);
    const aliases =
      input.aliases === undefined ? [...existing.aliases] : [...input.aliases];
    const notes = input.notes === undefined ? existing.notes : input.notes;

    let items = existing.items.map(cloneIngredient);
    let itemsChanged = false;
    if (input.items !== undefined) {
      if (input.items.length === 0) {
        throw new CrumbError(
          'invalid_input',
          'A saved meal must have at least one item.',
        );
      }
      items = this.lines.build(input.items, existing.items);
      itemsChanged = true;
    }

    this.db
      .prepare(
        `UPDATE saved_meals
         SET version = ?, name = ?, aliases_json = ?, notes = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        existing.version + 1,
        name,
        JSON.stringify(aliases),
        notes,
        this.now(),
        id,
      );
    if (itemsChanged) this.replaceItems(id, items);
    return this.loadOrThrow(id);
  }

  private saveCopy(input: SaveMealInput, sourceId: string): SavedMeal {
    requireMealId(sourceId, 'copy_from');
    const sourceRow = this.getRow(sourceId);
    if (sourceRow === undefined) {
      throw new CrumbError(
        'not_found',
        `Saved meal ${sourceId} was not found.`,
      );
    }
    const source = this.buildMeal(sourceRow, this.getMealItems(sourceId));
    const name = input.name ?? `${source.name} (copy)`;
    requireMealName(name);
    let items: Ingredient[];
    if (input.items !== undefined) {
      if (input.items.length === 0) {
        throw new CrumbError(
          'invalid_input',
          'A saved meal must have at least one item.',
        );
      }
      items = this.lines.build(input.items, source.items, true);
    } else {
      items = this.lines.copy(source.items);
    }
    const id = newId('meal');
    const now = this.now();
    this.insertMeal({
      id,
      version: 1,
      name,
      aliases:
        input.aliases === undefined ? [...source.aliases] : [...input.aliases],
      notes: input.notes === undefined ? source.notes : input.notes,
      createdAt: now,
      updatedAt: now,
    });
    this.replaceItems(id, items);
    return this.loadOrThrow(id);
  }

  private buildMeal(row: SavedMealRow, items: Ingredient[]): SavedMeal {
    return {
      id: row.id,
      version: row.version,
      name: row.name,
      aliases: parseStrings(row.aliases_json),
      items,
      notes: row.notes,
      total: sumNutrients(
        items.map(item => ({name: item.name, nutrients: item.nutrients})),
      ),
      images: [],
      times_logged: 0,
      last_logged: null,
      deleted: row.deleted_at !== null,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  private toFoodItem(meal: SavedMeal): FoodItem {
    const flags: string[] = [];
    if (meal.deleted) flags.push('deleted');
    if (isIncompleteValue(meal.total.nutrients, 'kcal')) {
      flags.push(INCOMPLETE_NUTRITION);
    }
    return {
      food_key: meal.id,
      kind: 'meal',
      name: meal.name,
      aliases: [...meal.aliases],
      brand: null,
      basis: 'per_serving',
      serving_grams: null,
      nutrients: meal.total.nutrients,
      serving_weights: [],
      estimate: hasEstimate(meal.items),
      flags,
      source_note: meal.notes,
    };
  }

  private insertMeal(meal: {
    id: string;
    version: number;
    name: string;
    aliases: string[];
    notes: string | null;
    createdAt: string;
    updatedAt: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO saved_meals
          (id, version, name, aliases_json, notes, created_at, updated_at,
           deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        meal.id,
        meal.version,
        meal.name,
        JSON.stringify(meal.aliases),
        meal.notes,
        meal.createdAt,
        meal.updatedAt,
      );
  }

  private replaceItems(mealId: string, items: readonly Ingredient[]): void {
    this.db
      .prepare('DELETE FROM ingredient_lines WHERE meal_id = ?')
      .run(mealId);
    const insert = this.db.prepare(
      `INSERT INTO ingredient_lines
        (id, recipe_id, meal_id, position, food_key, name, amount, unit, grams,
         state, note, group_name, nutrients_json, estimate)
       VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    items.forEach((item, position) => {
      insert.run(
        item.id,
        mealId,
        position,
        item.food_key,
        item.name,
        item.amount,
        item.unit,
        item.grams,
        item.state,
        item.note,
        item.group,
        JSON.stringify(item.nutrients),
        item.estimate ? 1 : 0,
      );
    });
  }

  private getMealItems(mealId: string): Ingredient[] {
    const rows = this.db
      .prepare(
        `SELECT id, food_key, name, amount, unit, grams, state, note, group_name,
                nutrients_json, estimate
         FROM ingredient_lines
         WHERE meal_id = ?
         ORDER BY position ASC`,
      )
      .all(mealId) as IngredientRow[];
    return rows.map(ingredientFromRow);
  }

  private getRow(id: string): SavedMealRow | undefined {
    return this.db.prepare(`${SELECT_MEAL} WHERE id = ?`).get(id) as
      SavedMealRow | undefined;
  }

  private load(id: string): SavedMeal | null {
    const row = this.getRow(id);
    if (row === undefined) return null;
    return this.buildMeal(row, this.getMealItems(id));
  }

  private loadOrThrow(id: string): SavedMeal {
    const meal = this.load(id);
    if (meal === null) {
      throw new CrumbError('not_found', `Saved meal ${id} was not found.`);
    }
    return this.usage.withUsage(meal, 'logged_from');
  }

  private now(): string {
    return this.clock.now().toISOString();
  }
}
