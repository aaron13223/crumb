/** @fileoverview Reads `sources.yaml`, the list of food sources. */
import type {CatalogSource} from '../core/contracts/catalog.ts';

/** Name of the source list in the data folder. */
export const SOURCE_LIST_FILE = 'sources.yaml';

/** Reads the source list. The order in the file is the priority. */
export function loadSourceList(file: string): CatalogSource[] {
  throw new Error(`Crumb cannot read ${file} yet.`);
}
