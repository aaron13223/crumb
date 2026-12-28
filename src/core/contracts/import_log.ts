/** @fileoverview Storage of imported entry IDs and their rows. */

/** One entry that an earlier import wrote. */
export interface KnownImport {
  /** Hash of the entry that the client sent. */
  entry_hash: string;
  /** IDs of the rows that the entry made. */
  row_ids: string[];
}

/** Finds and records imported entries. */
export interface ImportIds {
  /**
   * Returns each known client ID with its stored hash and row IDs.
   * The map has no key for a client ID that Crumb does not know.
   */
  find(clientIds: readonly string[]): Map<string, KnownImport>;
  /**
   * Stores one client ID, its entry hash and its rows.
   * The caller writes the rows in the same transaction.
   */
  record(clientId: string, entryHash: string, rowIds: readonly string[]): void;
}
