/** @fileoverview Own foods: create, edit, copy, remove, restore and lookup. */
import type Database from 'better-sqlite3';
import {isCatalogKey} from '../../schemas/common.ts';
import type {FoodKind, Nutrients, ServingWeight} from '../../schemas/common.ts';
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
import {checkVersion} from '../db/versions.ts';
import {SqliteUsage} from '../history/usage.ts';
import {
  nutrientsFromJson,
  unknownNutrients,
  withNutrients,
} from '../nutrition/nutrients.ts';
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
  readonly flags_json: string;
  readonly version: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly deleted_at: string | null;
}

interface CopySource {
  readonly name: string;
  readonly aliases: readonly string[];
  readonly brand: string | null;
  readonly basis: 'per_100g' | 'per_serving';
  readonly serving_grams: number | null;
  readonly nutrients: Nutrients;
  readonly serving_weights: readonly ServingWeight[];
  readonly estimate: boolean;
  readonly flags: readonly string[];
  readonly source_url: string | null;
  readonly source_note: string | null;
}

const SELECT_OWN_FOOD = `
  SELECT id, name, aliases_json, brand, basis, serving_grams, nutrients_json,
         serving_weights_json, estimate, source_url, source_note, replaces,
         flags_json, version, created_at, updated_at, deleted_at
  FROM own_foods
`;

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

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

function normalizeFlags(flags: readonly string[]): string[] {
  for (const flag of flags) {
    if (flag === 'deleted' || flag === 'blocked') {
      throw new CrumbError(
        'invalid_input',
        `Remove "${flag}" from flags. Crumb sets deleted and blocked itself.`,
      );
    }
  }
  return uniqueStrings(flags);
}

function isUniqueReplacesError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as Error & {readonly code?: unknown}).code;
  return (
    code === 'SQLITE_CONSTRAINT_UNIQUE' &&
    error.message.includes('own_foods.replaces')
  );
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
    nutrients: nutrientsFromJson(row.nutrients_json),
    serving_weights: parseServingWeights(row.serving_weights_json),
    estimate: row.estimate !== 0,
    flags: uniqueStrings(parseStrings(row.flags_json)),
    source_note: row.source_note,
    id: row.id,
    version: row.version,
    replaces: row.replaces,
    source_url: row.source_url,
    images: [],
    times_logged: 0,
    last_logged: null,
    deleted: row.deleted_at !== null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function foodToItem(food: OwnFood): FoodItem {
  const flags = [...food.flags, ...(food.deleted ? ['deleted'] : [])];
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
    flags: uniqueStrings(flags),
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
  private readonly deps: FoodServiceDeps;
  private readonly usage: SqliteUsage;

  constructor(
    db: Database.Database,
    clock: Clock,
    deps: FoodServiceDeps = NO_CATALOG,
  ) {
    this.db = db;
    this.clock = clock;
    this.deps = deps;
    this.usage = new SqliteUsage(db);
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
    return this.usage.withUsage(rowToOwnFood(row), 'food_key');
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
    return this.usage.page(matching, query, 'food_key');
  }

  remove(id: string, version?: number): boolean {
    requireOwnId(id, 'id');
    return this.db.transaction(() => {
      const row = this.getRow(id);
      if (row === undefined) {
        throw new CrumbError('not_found', `Own food ${id} was not found.`);
      }
      if (row.deleted_at !== null) return false;
      checkVersion(`Own food ${id}`, row.version, version);
      const now = this.now();
      this.db
        .prepare(
          'UPDATE own_foods SET deleted_at = ?, version = version + 1, updated_at = ? WHERE id = ?',
        )
        .run(now, now, id);
      return true;
    })();
  }

  restore(id: string, version?: number): boolean {
    requireOwnId(id, 'id');
    return this.db.transaction(() => {
      const row = this.getRow(id);
      if (row === undefined) {
        throw new CrumbError('not_found', `Own food ${id} was not found.`);
      }
      if (row.deleted_at === null) return false;
      checkVersion(`Own food ${id}`, row.version, version);
      if (row.replaces !== null) {
        const owner = this.deps.replacements.ownKeyFor(row.replaces);
        if (owner !== null && owner !== id) {
          throw this.replacesConflict(owner, row.replaces);
        }
      }
      const now = this.now();
      this.writeWithReplacesGuard(row.replaces, id, () => {
        this.db
          .prepare(
            'UPDATE own_foods SET deleted_at = NULL, version = version + 1, updated_at = ? WHERE id = ?',
          )
          .run(now, id);
      });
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
    if (input.version !== undefined) {
      throw new CrumbError(
        'invalid_input',
        'A new own food has no version. Remove version, or send the id of the food to edit.',
      );
    }
    if (input.copy_from !== undefined) return this.copy(input, input.copy_from);
    return this.create(input);
  }

  private create(input: SaveFoodInput): OwnFood {
    if (input.name === undefined) {
      throw new CrumbError('invalid_input', 'A new own food must have a name.');
    }
    requireName(input.name, 'A new own food must have a name.');
    const flags = input.flags === undefined ? [] : normalizeFlags(input.flags);
    const replaces =
      input.replaces === undefined
        ? null
        : this.resolveReplaces(input.replaces, null);
    const id = newId('own');
    const now = this.now();
    this.writeWithReplacesGuard(replaces, id, () => {
      this.db
        .prepare(
          `INSERT INTO own_foods
            (id, name, aliases_json, brand, basis, serving_grams, nutrients_json,
             serving_weights_json, estimate, source_url, source_note, replaces,
             flags_json, created_at, updated_at, deleted_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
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
          replaces,
          JSON.stringify(flags),
          now,
          now,
        );
    });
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
    checkVersion(`Own food ${id}`, row.version, input.version);
    const old = rowToOwnFood(row);
    const name = input.name === undefined ? old.name : input.name;
    requireName(name, 'An own food name cannot be empty.');
    const flags =
      input.flags === undefined ? old.flags : normalizeFlags(input.flags);
    const replaces =
      input.replaces === undefined || input.replaces === old.replaces
        ? old.replaces
        : this.resolveReplaces(input.replaces, id);
    this.writeWithReplacesGuard(replaces, id, () => {
      this.db
        .prepare(
          `UPDATE own_foods
           SET name = ?, aliases_json = ?, brand = ?, basis = ?,
               serving_grams = ?, nutrients_json = ?, serving_weights_json = ?,
               estimate = ?, source_url = ?, source_note = ?, replaces = ?,
               flags_json = ?, version = version + 1, updated_at = ?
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
          replaces,
          JSON.stringify(flags),
          this.now(),
          id,
        );
    });
    return this.load(id);
  }

  private copy(input: SaveFoodInput, sourceKey: string): OwnFood {
    if (isOwnId(sourceKey)) return this.copyOwn(input, sourceKey);
    if (isCatalogKey(sourceKey)) return this.copyCatalog(input, sourceKey);
    throw new CrumbError(
      'invalid_input',
      `copy_from must be an own food or a catalog food key, got "${sourceKey}".`,
    );
  }

  private copyOwn(input: SaveFoodInput, sourceKey: string): OwnFood {
    const sourceRow = this.getRow(sourceKey);
    if (sourceRow === undefined) {
      throw new CrumbError('not_found', `Own food ${sourceKey} was not found.`);
    }
    const source = rowToOwnFood(sourceRow);
    return this.insertCopy(
      input,
      {
        name: source.name,
        aliases: source.aliases,
        brand: source.brand,
        basis: source.basis,
        serving_grams: source.serving_grams,
        nutrients: source.nutrients,
        serving_weights: source.serving_weights,
        estimate: source.estimate,
        flags: source.flags,
        source_url: source.source_url,
        source_note: source.source_note,
      },
      `${source.name} (copy)`,
    );
  }

  private copyCatalog(input: SaveFoodInput, sourceKey: string): OwnFood {
    const food = this.deps.foods.get(sourceKey);
    if (food === null) {
      throw new CrumbError(
        'not_found',
        `Catalog food ${sourceKey} was not found.`,
      );
    }
    const hasReplaces = input.replaces !== undefined && input.replaces !== null;
    const aliases = food.aliases.filter(alias => alias !== food.name);
    const flags = uniqueStrings(
      food.flags.filter(flag => flag !== 'blocked' && flag !== 'deleted'),
    );
    return this.insertCopy(
      input,
      {
        name: food.name,
        aliases,
        brand: food.brand,
        basis: food.basis,
        serving_grams: food.serving_grams,
        nutrients: food.nutrients,
        serving_weights: food.serving_weights,
        estimate: food.estimate,
        flags,
        source_url: null,
        source_note: food.source_note,
      },
      hasReplaces ? food.name : `${food.name} (copy)`,
    );
  }

  private insertCopy(
    input: SaveFoodInput,
    source: CopySource,
    defaultName: string,
  ): OwnFood {
    const name = input.name ?? defaultName;
    requireName(name, 'An own food name cannot be empty.');
    const flags =
      input.flags === undefined
        ? uniqueStrings(source.flags)
        : normalizeFlags(input.flags);
    const replaces =
      input.replaces === undefined
        ? null
        : this.resolveReplaces(input.replaces, null);
    const id = newId('own');
    const now = this.now();
    this.writeWithReplacesGuard(replaces, id, () => {
      this.db
        .prepare(
          `INSERT INTO own_foods
            (id, name, aliases_json, brand, basis, serving_grams, nutrients_json,
             serving_weights_json, estimate, source_url, source_note, replaces,
             flags_json, created_at, updated_at, deleted_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        )
        .run(
          id,
          name,
          JSON.stringify(
            input.aliases === undefined ? [...source.aliases] : input.aliases,
          ),
          input.brand === undefined ? source.brand : input.brand,
          input.basis === undefined ? source.basis : input.basis,
          input.serving_grams === undefined
            ? source.serving_grams
            : input.serving_grams,
          JSON.stringify(
            withNutrients(source.nutrients, input.nutrients ?? {}),
          ),
          JSON.stringify(
            input.serving_weights === undefined
              ? [...source.serving_weights]
              : input.serving_weights,
          ),
          (input.estimate ?? source.estimate) ? 1 : 0,
          input.source_url === undefined ? source.source_url : input.source_url,
          input.source_note === undefined
            ? source.source_note
            : input.source_note,
          replaces,
          JSON.stringify(flags),
          now,
          now,
        );
    });
    return this.load(id);
  }

  private resolveReplaces(
    value: string | null,
    ownId: string | null,
  ): string | null {
    if (value === null) return null;
    if (!isCatalogKey(value)) {
      throw new CrumbError('not_found', `Catalog food ${value} was not found.`);
    }
    const food = this.deps.foods.get(value);
    if (food === null) {
      throw new CrumbError('not_found', `Catalog food ${value} was not found.`);
    }
    const presentKey = food.food_key;
    const owner = this.deps.replacements.ownKeyFor(presentKey);
    if (owner !== null && owner !== ownId) {
      throw this.replacesConflict(owner, presentKey);
    }
    return presentKey;
  }

  private writeWithReplacesGuard(
    replaces: string | null,
    ownId: string,
    write: () => void,
  ): void {
    try {
      write();
    } catch (error) {
      if (replaces === null || !isUniqueReplacesError(error)) throw error;
      throw this.replacesConflict(
        this.findOtherReplacing(replaces, ownId),
        replaces,
      );
    }
  }

  private findOtherReplacing(presentKey: string, ownId: string): string | null {
    const row = this.db
      .prepare(
        `SELECT id FROM own_foods
         WHERE replaces = ? AND deleted_at IS NULL AND id != ?
         LIMIT 1`,
      )
      .get(presentKey, ownId) as {readonly id: string} | undefined;
    return row === undefined ? null : row.id;
  }

  private replacesConflict(
    otherKey: string | null,
    presentKey: string,
  ): CrumbError {
    if (otherKey === null) {
      return new CrumbError(
        'invalid_input',
        `Another own food already replaces ${presentKey}. Edit that food, delete it, or set its replaces to null.`,
      );
    }
    const row = this.getRow(otherKey);
    const otherName = row?.name ?? this.deps.foods.get(otherKey)?.name ?? null;
    const label =
      otherName === null ? otherKey : `"${otherName}" (${otherKey})`;
    return new CrumbError(
      'invalid_input',
      `Own food ${label} already replaces ${presentKey}. Edit that food, delete it, or set its replaces to null.`,
    );
  }

  private load(id: string): OwnFood {
    const row = this.getRow(id);
    if (row === undefined) {
      throw new CrumbError('not_found', `Own food ${id} was not found.`);
    }
    return this.usage.withUsage(rowToOwnFood(row), 'food_key');
  }

  private getRow(id: string): OwnFoodRow | undefined {
    return this.db.prepare(`${SELECT_OWN_FOOD} WHERE id = ?`).get(id) as
      OwnFoodRow | undefined;
  }

  private now(): string {
    return this.clock.now().toISOString();
  }
}
