/** @fileoverview Test-only setup for the flow tests. */
import type Database from 'better-sqlite3';
import {
  FIXED_NOW,
  FixedClock,
  memoryMain,
  memoryRestaurants,
} from '../../../tests/fixtures/core.ts';
import {fixtureCatalog} from '../../../tests/fixtures/catalog.ts';
import {DEFAULT_SETTINGS} from '../contracts/platform.ts';
import type {CatalogStore} from '../contracts/catalog.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {Crumb} from '../contracts/crumb.ts';
import {createCrumb} from './create_crumb.ts';

/** The app and its real in-memory services. */
export interface FlowTestContext {
  readonly app: Crumb;
  readonly main: Database.Database;
  readonly restaurants: Database.Database;
  readonly catalog: CatalogStore;
  readonly clock: FixedClock;
}

let sharedCatalog: CatalogStore | null = null;

function catalogForTests(): CatalogStore {
  sharedCatalog ??= fixtureCatalog();
  return sharedCatalog;
}

/** Builds CrumbApp with the invented catalog and a fixed clock. */
export function setupFlow(now: string = FIXED_NOW): FlowTestContext {
  const main = memoryMain();
  const restaurants = memoryRestaurants();
  const catalog = catalogForTests();
  const clock = new FixedClock(now);
  const app = createCrumb({
    main,
    restaurants,
    catalog,
    settings: DEFAULT_SETTINGS,
    clock,
  });
  return {app, main, restaurants, catalog, clock};
}

/** The CrumbError thrown by an action, or null when it does not throw. */
export function crumbError(action: () => unknown): CrumbError | null {
  try {
    action();
  } catch (error) {
    return error instanceof CrumbError ? error : null;
  }
  return null;
}

/** The error code of an action, or undefined when it does not throw. */
export function errorCode(action: () => unknown): string | undefined {
  return crumbError(action)?.code;
}
