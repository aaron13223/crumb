/** @fileoverview Lists the food sources of the open catalog. */
import type {FoodSource, ListSourcesOutput} from '../../schemas/sources.ts';
import type {CatalogStore, SourceService} from '../contracts/catalog.ts';

interface BuiltAtRow {
  readonly value: string;
}

/** Reads the `sources` table of the catalog. */
export class CatalogSourceService implements SourceService {
  private readonly store: CatalogStore;

  constructor(store: CatalogStore) {
    this.store = store;
  }

  /** Reads the sources in priority order and the build time. */
  list(): ListSourcesOutput {
    const db = this.store.current();
    if (db === null) return {built_at: null, sources: []};
    const builtAt = db
      .prepare("SELECT value FROM catalog_info WHERE key = 'built_at'")
      .get() as BuiltAtRow | undefined;
    const sources = db
      .prepare(
        `SELECT prefix, type, name, version, license, attribution, url,
           sha256, food_count
         FROM sources ORDER BY position`,
      )
      .all() as FoodSource[];
    return {built_at: builtAt?.value ?? null, sources};
  }
}
