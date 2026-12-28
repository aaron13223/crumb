/** @fileoverview Finds saved food keys that the new catalog does not have. */
import type {MissingKeysReport} from '../core/contracts/catalog.ts';

/**
 * Compares the catalog keys in `main.db` with the catalog file. Opens both
 * files read-only. Returns null when there is no `main.db`.
 */
export function findMissingKeys(_options: {
  readonly mainDb: string;
  readonly catalog: string;
}): MissingKeysReport | null {
  // Stub: no key is examined yet.
  return null;
}
