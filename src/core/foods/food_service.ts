/** @fileoverview Own foods: create, edit, copy, remove, restore and lookup. */
import type Database from 'better-sqlite3';
import type {
  FoodKind,
  Nutrients,
  NutrientsInput,
  ServingWeight,
} from '../../schemas/common.ts';
import type {FoodItem, OwnFood, SaveFoodInput} from '../../schemas/foods.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {
  FindQuery,
  FoodLookup,
  Replacements,
} from '../contracts/food_lookup.ts';
import type {FoodService, ListQuery, Page} from '../contracts/items.ts';
import type {Clock} from '../contracts/platform.ts';
import {newId} from '../db/ids.ts';
import {unknownNutrients, withNutrients} from '../nutrition/nutrients.ts';
import {listTextMatches, matchItems} from '../text/match.ts';

interface OwnFoodRow {
  readonly id: string;
  readonly name: string;
  readonly aliases_json: string;
  readonly brand: string | null;
  readonly basis: string;
  readonly serving_grams: number | null;
  readonly nutrients_json: string;
  readonly serving_weights_json: string;
  readonly estimate: number;
  readonly source_url: string | null;
  readonly source_note: string | null;
  readonly replaces: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly deleted_at: string | null;
}

const SELECT_OWN_FOOD = `
  SELECT id, name, aliases_json, brand, basis, serving_grams, nutrients_json,
         serving_weights_json, estimate, source_url, source_note, replaces,
         created_at, updated_at, deleted_at
  FROM own_foods
`;

function parseStrings(json: string): string[] {
  const value: unknown = JSON.parse(json);
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function parseServingWeights(json: string): ServingWeight[] {
  const value: unknown = JSON.parse(json);
  if (!Array.isArray(value)) return [];
  const result: ServingWeight[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue;
    const record = item as {unit?: unknown; grams?: unknown};
    if (typeof record.unit === 'string' && typeof record.grams === 'number') {
      result.push({unit: record.unit, grams: record.grams});
    }
  }
  return result;
}

function parseNutrients(json: string): Nutrients {
  const value = JSON.parse(json) as Partial<Nutrients>;
  return withNutrients(unknownNutrients(), value as NutrientsInput);
}

function rowToOwnFood(row: OwnFoodRow): OwnFood {
  return {
    food_key: row.id,
    kind: 'own',
    name: row.name,
    aliases: parseStrings(row.aliases_json),
    brand: row.brand,
    basis: row.basis === 'per_serving' ? 'per_serving' : 'per_100g',
    serving_grams: row.serving_grams,
    nutrients: parseNutrients(row.nutrients_json),
    serving_weights: parseServingWeights(row.serving_weights_json),
    estimate: row.estimate !== 0,
    flags: [],
    source_note: row.source_note,
    id: row.id,
    replaces: row.replaces,
    source_url: row.source_url,
    deleted: row.deleted_at !== null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function foodToItem(food: OwnFood): FoodItem {
  return {
    food_key: food.id,
    kind: 'own',
    name: food.name,
    aliases: [...food.aliases],
    brand: food.brand,
    basis: food.basis,
    serving_grams: food.serving_grams,
    nutrients: food.nutrients,
    serving_weights: food.serving_weights,
    estimate: food.estimate,
    flags: food.deleted ? ['deleted'] : [],
    source_note: food.source_note,
  };
}

function isOwnId(id: string): boolean {
  return id.startsWith('own:') && id.length > 'own:'.length;
}

function requireOwnId(id: string, field: string): void {
  if (!isOwnId(id)) {
    throw new CrumbError(
      'invalid_input',
      `${field} must be an own food ID like own:abc, got "${id}".`,
    );
  }
}

function requireName(name: string, message: string): void {
  if (name.trim() === '') {
    throw new CrumbError('invalid_input', message);
  }
}

/** What own foods must know about catalog foods. */
export interface FoodServiceDeps {
  /** Finds the catalog food for `copy_from` and `replaces`. */
  readonly foods: FoodLookup;
  readonly replacements: Replacements;
}

const NO_CATALOG: FoodServiceDeps = {
  foods: {get: () => null},
  replacements: {ownKeyFor: () => null, keysOf: key => [key]},
};

/** Own foods in `main.db`. Also a provider for search over them. */
export class SqliteFoodService implements FoodService {
  readonly kinds: readonly FoodKind[] = ['own'];
  private readonly db: Database.Database;
  private readonly clock: Clock;
  protected readonly deps: FoodServiceDeps;

  constructor(
    db: Database.Database,
    clock: Clock,
    deps: FoodServiceDeps = NO_CATALOG,
  ) {
    this.db = db;
    this.clock = clock;
    this.deps = deps;
  }

  save(input: SaveFoodInput): OwnFood {
    return this.db.transaction(() => this.saveInTransaction(input))();
  }

  view(id: string): OwnFood {
    requireOwnId(id, 'id');
    const row = this.getRow(id);
    if (row === undefined) {
      throw new CrumbError('not_found', `Own food ${id} was not found.`);
    }
    return rowToOwnFood(row);
  }

  list(query: ListQuery): Page<OwnFood> {
    const rows = this.db
      .prepare(`${SELECT_OWN_FOOD} ORDER BY name COLLATE NOCASE ASC, id ASC`)
      .all() as OwnFoodRow[];
    const matching = rows
      .map(rowToOwnFood)
      .filter(food => query.include_deleted || !food.deleted)
      .filter(food =>
        listTextMatches([food.name, food.brand, ...food.aliases], query.text),
      );
    return {
      items: matching.slice(query.offset, query.offset + query.limit),
      total: matching.length,
    };
  }

  remove(id: string): boolean {
    requireOwnId(id, 'id');
    return this.db.transaction(() => {
      const row = this.getRow(id);
      if (row === undefined) {
        throw new CrumbError('not_found', `Own food ${id} was not found.`);
      }
      if (row.deleted_at !== null) return false;
      const now = this.now();
      this.db
        .prepare(
          'UPDATE own_foods SET deleted_at = ?, updated_at = ? WHERE id = ?',
        )
        .run(now, now, id);
      return true;
    })();
  }

  restore(id: string): boolean {
    requireOwnId(id, 'id');
    return this.db.transaction(() => {
      const row = this.getRow(id);
      if (row === undefined) {
        throw new CrumbError('not_found', `Own food ${id} was not found.`);
      }
      if (row.deleted_at === null) return false;
      this.db
        .prepare(
          'UPDATE own_foods SET deleted_at = NULL, updated_at = ? WHERE id = ?',
        )
        .run(this.now(), id);
      return true;
    })();
  }

  get(foodKey: string): FoodItem | null {
    if (!isOwnId(foodKey)) return null;
    const row = this.getRow(foodKey);
    return row === undefined ? null : foodToItem(rowToOwnFood(row));
  }

  find(query: FindQuery): FoodItem[] {
    const rows = this.db
      .prepare(
        `${SELECT_OWN_FOOD} WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE ASC, id ASC`,
      )
      .all() as OwnFoodRow[];
    return matchItems(
      rows.map(row => foodToItem(rowToOwnFood(row))),
      query,
    );
  }

  private saveInTransaction(input: SaveFoodInput): OwnFood {
    if (input.id !== undefined && input.copy_from !== undefined) {
      throw new CrumbError(
        'invalid_input',
        'Give either id (to edit) or copy_from (to copy), not both.',
      );
    }
    if (input.id !== undefined) return this.edit(input, input.id);
    if (input.copy_from !== undefined) return this.copy(input, input.copy_from);
    return this.create(input);
  }

  private create(input: SaveFoodInput): OwnFood {
    if (input.name === undefined) {
      throw new CrumbError('invalid_input', 'A new own food must have a name.');
    }
    requireName(input.name, 'A new own food must have a name.');
    const id = newId('own');
    const now = this.now();
    this.db
      .prepare(
        `INSERT INTO own_foods
          (id, name, aliases_json, brand, basis, serving_grams, nutrients_json,
           serving_weights_json, estimate, source_url, source_note, created_at,
           updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        id,
        input.name,
        JSON.stringify(input.aliases === undefined ? [] : input.aliases),
        input.brand ?? null,
        input.basis ?? 'per_100g',
        input.serving_grams ?? null,
        JSON.stringify(
          withNutrients(unknownNutrients(), input.nutrients ?? {}),
        ),
        JSON.stringify(
          input.serving_weights === undefined ? [] : input.serving_weights,
        ),
        input.estimate === true ? 1 : 0,
        input.source_url ?? null,
        input.source_note ?? null,
        now,
        now,
      );
    return this.load(id);
  }

  private edit(input: SaveFoodInput, id: string): OwnFood {
    requireOwnId(id, 'id');
    const row = this.getRow(id);
    if (row === undefined) {
      throw new CrumbError('not_found', `Own food ${id} was not found.`);
    }
    if (row.deleted_at !== null) {
      throw new CrumbError(
        'deleted',
        `Own food "${row.name}" is deleted. Restore it before editing.`,
      );
    }
    const old = rowToOwnFood(row);
    const name = input.name === undefined ? old.name : input.name;
    requireName(name, 'An own food name cannot be empty.');
    this.db
      .prepare(
        `UPDATE own_foods
         SET name = ?, aliases_json = ?, brand = ?, basis = ?, serving_grams = ?,
             nutrients_json = ?, serving_weights_json = ?, estimate = ?,
             source_url = ?, source_note = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        name,
        JSON.stringify(
          input.aliases === undefined ? old.aliases : input.aliases,
        ),
        input.brand === undefined ? old.brand : input.brand,
        input.basis === undefined ? old.basis : input.basis,
        input.serving_grams === undefined
          ? old.serving_grams
          : input.serving_grams,
        JSON.stringify(withNutrients(old.nutrients, input.nutrients ?? {})),
        JSON.stringify(
          input.serving_weights === undefined
            ? old.serving_weights
            : input.serving_weights,
        ),
        (input.estimate ?? old.estimate) ? 1 : 0,
        input.source_url === undefined ? old.source_url : input.source_url,
        input.source_note === undefined ? old.source_note : input.source_note,
        this.now(),
        id,
      );
    return this.load(id);
  }

  private copy(input: SaveFoodInput, sourceId: string): OwnFood {
    requireOwnId(sourceId, 'copy_from');
    const sourceRow = this.getRow(sourceId);
    if (sourceRow === undefined) {
      throw new CrumbError('not_found', `Own food ${sourceId} was not found.`);
    }
    const source = rowToOwnFood(sourceRow);
    const name = input.name ?? `${source.name} (copy)`;
    requireName(name, 'An own food name cannot be empty.');
    const id = newId('own');
    const now = this.now();
    this.db
      .prepare(
        `INSERT INTO own_foods
          (id, name, aliases_json, brand, basis, serving_grams, nutrients_json,
           serving_weights_json, estimate, source_url, source_note, created_at,
           updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        id,
        name,
        JSON.stringify(
          input.aliases === undefined ? source.aliases : input.aliases,
        ),
        input.brand === undefined ? source.brand : input.brand,
        input.basis === undefined ? source.basis : input.basis,
        input.serving_grams === undefined
          ? source.serving_grams
          : input.serving_grams,
        JSON.stringify(withNutrients(source.nutrients, input.nutrients ?? {})),
        JSON.stringify(
          input.serving_weights === undefined
            ? source.serving_weights
            : input.serving_weights,
        ),
        (input.estimate ?? source.estimate) ? 1 : 0,
        input.source_url === undefined ? source.source_url : input.source_url,
        input.source_note === undefined
          ? source.source_note
          : input.source_note,
        now,
        now,
      );
    return this.load(id);
  }

  private load(id: string): OwnFood {
    const row = this.getRow(id);
    if (row === undefined) {
      throw new CrumbError('not_found', `Own food ${id} was not found.`);
    }
    return rowToOwnFood(row);
  }

  private getRow(id: string): OwnFoodRow | undefined {
    return this.db.prepare(`${SELECT_OWN_FOOD} WHERE id = ?`).get(id) as
      OwnFoodRow | undefined;
  }

  private now(): string {
    return this.clock.now().toISOString();
  }
}
