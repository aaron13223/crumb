/** @fileoverview The catalog file and the importers that fill it. */
import type Database from 'better-sqlite3';
import type {Nutrients, ServingWeight} from '../../schemas/common.ts';

/** One food as an importer gives it to the catalog build. */
export interface CatalogFood {
  readonly food_key: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly brand: string | null;
  /** Lower is more common. Null when the source has none. */
  readonly rank: number | null;
  /** For 100 g. */
  readonly nutrients: Nutrients;
  readonly serving_weights: readonly ServingWeight[];
  /** Doubts, for example `kcal_macros_disagree`. */
  readonly flags: readonly string[];
  /** Blocked foods are kept for the report but are never found. */
  readonly blocked: boolean;
}

/** Counts of an import, by a short name such as `skipped_no_name`. */
export type ImportCounts = Record<string, number>;

/** Reads one source. Call `counts` after the iterator is finished. */
export interface CatalogImporter {
  /** The prefix of the food keys, for example `usda`. */
  readonly source: string;
  foods(): Iterable<CatalogFood>;
  counts(): ImportCounts;
}

/** The open catalog, read only. */
export interface CatalogStore {
  /** null when no catalog was built yet. Do not keep the handle. */
  current(): Database.Database | null;
  /** Opens the newest file if there is one and closes the old one. */
  reload(): void;
  close(): void;
}
