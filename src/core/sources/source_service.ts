/** @fileoverview Lists the food sources of the open catalog. */
import type {ListSourcesOutput} from '../../schemas/sources.ts';
import type {CatalogStore, SourceService} from '../contracts/catalog.ts';

/** Reads the `sources` table of the catalog. */
export class CatalogSourceService implements SourceService {
  private readonly store: CatalogStore;

  constructor(store: CatalogStore) {
    this.store = store;
  }

  list(): ListSourcesOutput {
    // Stub: the table is not read yet.
    this.store.current();
    return {built_at: null, sources: []};
  }
}
