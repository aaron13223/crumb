/** @fileoverview Which own foods replace catalog foods, and all keys of a food. */
import type Database from 'better-sqlite3';
import {isCatalogKey} from '../../schemas/common.ts';
import type {CatalogStore} from '../contracts/catalog.ts';
import type {Replacements} from '../contracts/food_lookup.ts';

function uniqueKeys(keys: readonly string[]): string[] {
  const result: string[] = [];
  for (const key of keys) {
    if (!result.includes(key)) result.push(key);
  }
  return result;
}

/** Reads `own_foods` in `main.db` and `old_keys` in the catalog. */
export class SqliteReplacements implements Replacements {
  private readonly db: Database.Database;
  private readonly catalog: CatalogStore;

  constructor(db: Database.Database, catalog: CatalogStore) {
    this.db = db;
    this.catalog = catalog;
  }

  ownKeyFor(catalogKey: string): string | null {
    if (!isCatalogKey(catalogKey)) return null;
    const keys = this.catalogKeys(catalogKey);
    const marks = keys.map(() => '?').join(',');
    const row = this.db
      .prepare(
        `SELECT id FROM own_foods
         WHERE deleted_at IS NULL AND replaces IN (${marks})
         ORDER BY updated_at DESC, id DESC
         LIMIT 1`,
      )
      .get(...keys) as {readonly id: string} | undefined;
    return row?.id ?? null;
  }

  keysOf(foodKey: string): readonly string[] {
    if (isCatalogKey(foodKey)) return this.catalogKeys(foodKey);
    if (foodKey.startsWith('own:')) {
      const row = this.db
        .prepare('SELECT replaces FROM own_foods WHERE id = ?')
        .get(foodKey) as {readonly replaces: string | null} | undefined;
      if (row !== undefined && row.replaces !== null) {
        return uniqueKeys([foodKey, ...this.catalogKeys(row.replaces)]);
      }
    }
    return [foodKey];
  }

  ownKeysFor(catalogKeys: readonly string[]): Map<string, string | null> {
    const result = new Map<string, string | null>();
    const inputs = uniqueKeys(catalogKeys);
    const catalogInputs = inputs.filter(isCatalogKey);
    for (const input of inputs) {
      if (!isCatalogKey(input)) result.set(input, null);
    }
    if (catalogInputs.length === 0) return result;
    const keysByInput = this.catalogKeysMany(catalogInputs);
    const keyToInputs = new Map<string, string[]>();
    for (const [input, keys] of keysByInput) {
      for (const key of keys) {
        const list = keyToInputs.get(key) ?? [];
        list.push(input);
        keyToInputs.set(key, list);
      }
    }
    const allKeys = uniqueKeys([...keysByInput.values()].flat());
    const marks = allKeys.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT id, replaces FROM own_foods
         WHERE deleted_at IS NULL AND replaces IN (${marks})
         ORDER BY updated_at DESC, id DESC`,
      )
      .all(...allKeys) as Array<{
      readonly id: string;
      readonly replaces: string;
    }>;
    const assigned = new Set<string>();
    for (const row of rows) {
      for (const input of keyToInputs.get(row.replaces) ?? []) {
        if (assigned.has(input)) continue;
        assigned.add(input);
        result.set(input, row.id);
      }
    }
    for (const input of catalogInputs) {
      if (!assigned.has(input)) result.set(input, null);
    }
    return result;
  }

  keysOfMany(foodKeys: readonly string[]): Map<string, readonly string[]> {
    const result = new Map<string, readonly string[]>();
    const inputs = uniqueKeys(foodKeys);
    if (inputs.length === 0) return result;
    const catalogInputs = inputs.filter(isCatalogKey);
    const catalogMap = this.catalogKeysMany(catalogInputs);
    const ownInputs = inputs.filter(key => key.startsWith('own:'));
    const ownRows =
      ownInputs.length === 0
        ? []
        : (this.db
            .prepare(
              `SELECT id, replaces FROM own_foods
               WHERE id IN (${ownInputs.map(() => '?').join(',')})`,
            )
            .all(...ownInputs) as Array<{
            readonly id: string;
            readonly replaces: string | null;
          }>);
    const replacesByOwn = new Map(ownRows.map(row => [row.id, row.replaces]));
    const replacesValues = uniqueKeys(
      ownRows
        .map(row => row.replaces)
        .filter((value): value is string => value !== null),
    );
    const replacesMap = this.catalogKeysMany(replacesValues);
    for (const input of inputs) {
      if (isCatalogKey(input)) {
        result.set(input, catalogMap.get(input) ?? [input]);
        continue;
      }
      if (input.startsWith('own:')) {
        const replaces = replacesByOwn.get(input);
        if (replaces !== undefined && replaces !== null) {
          result.set(
            input,
            uniqueKeys([input, ...(replacesMap.get(replaces) ?? [replaces])]),
          );
          continue;
        }
      }
      result.set(input, [input]);
    }
    return result;
  }

  private catalogKeys(catalogKey: string): string[] {
    return this.catalogKeysMany([catalogKey]).get(catalogKey) ?? [catalogKey];
  }

  private catalogKeysMany(
    catalogKeys: readonly string[],
  ): Map<string, string[]> {
    const result = new Map<string, string[]>();
    const inputs = uniqueKeys(catalogKeys);
    if (inputs.length === 0) return result;
    const catalog = this.catalog.current();
    if (catalog === null) {
      for (const input of inputs) result.set(input, [input]);
      return result;
    }
    const inputMarks = inputs.map(() => '?').join(',');
    const presentRows = catalog
      .prepare(
        `SELECT old_key, food_key FROM old_keys WHERE old_key IN (${inputMarks})`,
      )
      .all(...inputs) as Array<{
      readonly old_key: string;
      readonly food_key: string;
    }>;
    const presentByInput = new Map(
      presentRows.map(row => [row.old_key, row.food_key]),
    );
    const presentKeys = uniqueKeys(
      inputs.map(input => presentByInput.get(input) ?? input),
    );
    const presentMarks = presentKeys.map(() => '?').join(',');
    const oldRows = catalog
      .prepare(
        `SELECT old_key, food_key FROM old_keys
         WHERE food_key IN (${presentMarks}) ORDER BY old_key`,
      )
      .all(...presentKeys) as Array<{
      readonly old_key: string;
      readonly food_key: string;
    }>;
    const oldByFood = new Map<string, string[]>();
    for (const row of oldRows) {
      const list = oldByFood.get(row.food_key) ?? [];
      list.push(row.old_key);
      oldByFood.set(row.food_key, list);
    }
    for (const input of inputs) {
      const present = presentByInput.get(input) ?? input;
      result.set(
        input,
        uniqueKeys([input, present, ...(oldByFood.get(present) ?? [])]),
      );
    }
    return result;
  }
}
