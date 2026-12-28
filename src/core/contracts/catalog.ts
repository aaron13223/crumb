/** @fileoverview The catalog file and the importers that fill it. */
import type Database from 'better-sqlite3';
import type {Nutrients, ServingWeight} from '../../schemas/common.ts';
import type {ListSourcesOutput, SourceType} from '../../schemas/sources.ts';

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
  /**
   * An ID that stays when the source gives the food a new key, for example
   * `sr_legacy/11090`. Absent when `food_key` never changes.
   */
  readonly stable_id?: string;
}

/** One file that an importer reads. */
export interface InputFile {
  /** Name inside the source, for example `sr_legacy/food.csv`. */
  readonly name: string;
  readonly path: string;
}

/** Counts of an import, by a short name such as `skipped_no_name`. */
export type ImportCounts = Record<string, number>;

/** Reads one source. Call `counts` after the iterator is finished. */
export interface CatalogImporter {
  /** The prefix of the food keys, for example `usda`. */
  readonly source: string;
  /** Every file that can change the result. Used for the hash. */
  inputFiles(): readonly InputFile[];
  foods(): Iterable<CatalogFood>;
  counts(): ImportCounts;
}

/** What the user tells about a source. Null = not known. */
export interface SourceInfo {
  readonly type: SourceType;
  readonly name: string;
  readonly version: string | null;
  readonly license: string | null;
  readonly attribution: string | null;
  readonly url: string | null;
}

/** One source of a build. The order of the sources is their priority. */
export interface CatalogSource {
  readonly info: SourceInfo;
  readonly importer: CatalogImporter;
}

/** A food with the same stable ID, but with a new key and a new name. */
export interface NameChange {
  readonly stable_id: string;
  readonly old_key: string;
  readonly old_name: string;
  readonly new_key: string;
  readonly new_name: string;
}

/** What the key history knows after all foods of a build are added. */
export interface KeyHistoryResult {
  /** Old key to present key. A present key is never an old key. */
  readonly old_keys: ReadonlyMap<string, string>;
  /** Keys that are not connected, because the name changed too. */
  readonly name_changed: readonly NameChange[];
}

/** All known keys of each food with a stable ID. */
export interface KeyHistory {
  /** Adds one food of the present build. Ignores a food with no stable ID. */
  add(food: CatalogFood): void;
  result(): KeyHistoryResult;
  /** Writes the history in one step. Call it before the catalog swap. */
  save(): void;
}

/** One saved reference to a food that the catalog does not have. */
export interface MissingKey {
  readonly food_key: string;
  /** The learned words, or the name of the recipe, saved meal or own food. */
  readonly used_by: string;
}

/** Saved references that the catalog does not have. */
export interface MissingKeysReport {
  readonly learned_names: readonly MissingKey[];
  readonly recipe_lines: readonly MissingKey[];
  readonly saved_meal_lines: readonly MissingKey[];
  readonly replaces: readonly MissingKey[];
}

/** Lists the food sources of the open catalog. */
export interface SourceService {
  list(): ListSourcesOutput;
}

/** The open catalog, read only. */
export interface CatalogStore {
  /** null when no catalog was built yet. Do not keep the handle. */
  current(): Database.Database | null;
  /** Opens the newest file if there is one and closes the old one. */
  reload(): void;
  close(): void;
}
