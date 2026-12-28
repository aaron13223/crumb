/** @fileoverview Creates the importer of a Healthify database. */
import type {CatalogImporter} from '../../core/contracts/catalog.ts';

/** The files of a Healthify source. */
export interface HealthifyFiles {
  /** The SQLite database. */
  readonly path: string;
  /** A YAML file with reviewed corrections. Null means no corrections. */
  readonly corrections: string | null;
}

/** Creates the importer. Its food keys have the prefix `hme`. */
export function createHealthifyImporter(
  files: HealthifyFiles,
): CatalogImporter {
  throw new Error(`Crumb cannot import ${files.path} yet.`);
}
