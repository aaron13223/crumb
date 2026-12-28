/** @fileoverview Permits one catalog build at a time in a folder. */

/** A lock that a build holds until `release`. */
export interface BuildLock {
  release(): void;
}

/**
 * Takes the lock of the catalog folder. Throws when a different build has it.
 * The system releases the lock when the process stops.
 */
export function takeBuildLock(_dir: string): BuildLock {
  // Stub: there is no lock yet.
  return {release: () => {}};
}
