/** @fileoverview Which own foods replace catalog foods, and all keys of a food. */
import type Database from 'better-sqlite3';
import type {CatalogStore} from '../contracts/catalog.ts';
import type {Replacements} from '../contracts/food_lookup.ts';

/** Reads `own_foods` in `main.db` and `old_keys` in the catalog. */
export class SqliteReplacements implements Replacements {
  private readonly db: Database.Database;
  private readonly catalog: CatalogStore;

  constructor(db: Database.Database, catalog: CatalogStore) {
    this.db = db;
    this.catalog = catalog;
  }

  ownKeyFor(_catalogKey: string): string | null {
    // Stub: no own food replaces a catalog food yet.
    void this.db;
    void this.catalog;
    return null;
  }

  keysOf(foodKey: string): readonly string[] {
    return [foodKey];
  }
}
