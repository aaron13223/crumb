/** @fileoverview Finds saved food keys that the new catalog does not have. */
import fs from 'node:fs';
import Database from 'better-sqlite3';
import type {MissingKey, MissingKeysReport} from '../core/contracts/catalog.ts';
import {isCatalogKey} from '../schemas/common.ts';

interface ReferenceRow {
  readonly food_key: string | null;
  readonly used_by: string;
}

interface ColumnRow {
  readonly name: string;
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareMissingKeys(left: MissingKey, right: MissingKey): number {
  return (
    compareText(left.food_key, right.food_key) ||
    compareText(left.used_by, right.used_by)
  );
}

function collectMissing(
  rows: readonly ReferenceRow[],
  present: ReadonlySet<string>,
): MissingKey[] {
  const unique = new Map<string, MissingKey>();
  for (const row of rows) {
    const foodKey = row.food_key;
    if (foodKey === null || !isCatalogKey(foodKey) || present.has(foodKey)) {
      continue;
    }
    const id = `${foodKey}\u0000${row.used_by}`;
    if (!unique.has(id)) {
      unique.set(id, {food_key: foodKey, used_by: row.used_by});
    }
  }
  return [...unique.values()].sort(compareMissingKeys);
}

function hasColumn(
  db: Database.Database,
  table: string,
  column: string,
): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as ColumnRow[];
  return rows.some(row => row.name === column);
}

function rowsOf(db: Database.Database, sql: string): ReferenceRow[] {
  return db.prepare(sql).all() as ReferenceRow[];
}

/**
 * Compares the catalog keys in `main.db` with the catalog file. Opens both
 * files read-only. Returns null when there is no `main.db`.
 */
export function findMissingKeys(options: {
  readonly mainDb: string;
  readonly catalog: string;
}): MissingKeysReport | null {
  if (!fs.existsSync(options.mainDb)) return null;
  let main: Database.Database | null = null;
  let catalog: Database.Database | null = null;
  try {
    main = new Database(options.mainDb, {
      readonly: true,
      fileMustExist: true,
      timeout: 5000,
    });
    catalog = new Database(options.catalog, {
      readonly: true,
      fileMustExist: true,
      timeout: 5000,
    });

    const presentRows = catalog
      .prepare(
        `SELECT food_key FROM foods
         UNION
         SELECT old_key AS food_key FROM old_keys`,
      )
      .all() as Array<{readonly food_key: string}>;
    const present = new Set(presentRows.map(row => row.food_key));

    const learned = rowsOf(
      main,
      'SELECT food_key, words AS used_by FROM learned_names',
    );
    const recipeLines = rowsOf(
      main,
      `SELECT il.food_key AS food_key, r.name AS used_by
       FROM ingredient_lines AS il
       JOIN recipes AS r ON r.id = il.recipe_id
       WHERE r.deleted_at IS NULL`,
    );
    const savedMealLines = rowsOf(
      main,
      `SELECT il.food_key AS food_key, m.name AS used_by
       FROM ingredient_lines AS il
       JOIN saved_meals AS m ON m.id = il.meal_id
       WHERE m.deleted_at IS NULL`,
    );
    const replaces = hasColumn(main, 'own_foods', 'replaces')
      ? rowsOf(
          main,
          `SELECT replaces AS food_key, name AS used_by
           FROM own_foods
           WHERE deleted_at IS NULL AND replaces IS NOT NULL`,
        )
      : [];

    return {
      learned_names: collectMissing(learned, present),
      recipe_lines: collectMissing(recipeLines, present),
      saved_meal_lines: collectMissing(savedMealLines, present),
      replaces: collectMissing(replaces, present),
    };
  } finally {
    try {
      catalog?.close();
    } finally {
      main?.close();
    }
  }
}
