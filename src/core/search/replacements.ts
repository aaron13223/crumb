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

  private catalogKeys(catalogKey: string): string[] {
    const catalog = this.catalog.current();
    if (catalog === null) return [catalogKey];
    const present = catalog
      .prepare('SELECT food_key FROM old_keys WHERE old_key = ?')
      .pluck()
      .get(catalogKey) as string | undefined;
    const presentKey = present ?? catalogKey;
    const oldKeys = catalog
      .prepare(
        'SELECT old_key FROM old_keys WHERE food_key = ? ORDER BY old_key',
      )
      .pluck()
      .all(presentKey) as string[];
    return uniqueKeys([catalogKey, presentKey, ...oldKeys]);
  }
}
