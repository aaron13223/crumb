/** @fileoverview Keeps all known keys of each food with a stable ID. */
import type {
  CatalogFood,
  KeyHistory,
  KeyHistoryResult,
} from '../core/contracts/catalog.ts';

/** The key history in `food_keys.json`. A missing file is an empty history. */
export class FileKeyHistory implements KeyHistory {
  readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  add(_food: CatalogFood): void {
    // Stub: nothing is kept yet.
  }

  result(): KeyHistoryResult {
    return {old_keys: new Map(), name_changed: []};
  }

  save(): void {
    // Stub: nothing is written yet.
  }
}
