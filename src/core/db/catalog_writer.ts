/** @fileoverview Writes foods into a new catalog database. */
import type Database from 'better-sqlite3';
import type {CatalogFood, SourceInfo} from '../contracts/catalog.ts';
import {normalizeText, wordsOf} from '../text/normalize.ts';

/** One row of the `sources` table, without its food count. */
export interface SourceRow extends SourceInfo {
  readonly prefix: string;
  readonly sha256: string;
}

/**
 * Writes the sources in the order of their priority. Call it after
 * `writeCatalog`, because it counts the foods of each source.
 */
export function writeSources(
  db: Database.Database,
  sources: readonly SourceRow[],
): void {
  const insert = db.prepare(
    `INSERT INTO sources (position, prefix, type, name, version, license,
       attribution, url, sha256, food_count)
     VALUES (@position, @prefix, @type, @name, @version, @license,
       @attribution, @url, @sha256,
       (SELECT count(*) FROM foods
        WHERE blocked = 0
          AND substr(food_key, 1, length(@prefix) + 1) = @prefix || ':'))`,
  );
  db.transaction(() => {
    sources.forEach((source, position) => insert.run({...source, position}));
  })();
}

/** Writes old keys. The present key of each one must be in the catalog. */
export function writeOldKeys(
  db: Database.Database,
  oldKeys: ReadonlyMap<string, string>,
): void {
  const insert = db.prepare(
    'INSERT INTO old_keys (old_key, food_key) VALUES (?, ?)',
  );
  db.transaction(() => {
    for (const [oldKey, foodKey] of oldKeys) insert.run(oldKey, foodKey);
  })();
}

/** Gives the source prefix of a food key. */
function prefixOf(foodKey: string): string {
  const colon = foodKey.indexOf(':');
  return colon === -1 ? foodKey : foodKey.slice(0, colon);
}

/**
 * Inserts foods, their names, serving weights and the search indexes, in one
 * transaction. The database must be migrated. Returns the number of foods.
 * `prefixes` gives the priority of the sources. A prefix that is not in the
 * list comes after them, in the order of the foods.
 */
export function writeCatalog(
  db: Database.Database,
  foods: Iterable<CatalogFood>,
  prefixes: readonly string[] = [],
): number {
  const positions = new Map(prefixes.map((prefix, i) => [prefix, i]));
  const positionOf = (foodKey: string): number => {
    const prefix = prefixOf(foodKey);
    const position = positions.get(prefix) ?? positions.size;
    positions.set(prefix, position);
    return position;
  };
  const food = db.prepare(
    `INSERT INTO foods (food_key, name, brand, rank, kcal, protein_g, carbs_g,
       fat_g, fibre_g, sugar_g, sodium_mg, micros_json, flags_json, blocked)
     VALUES (@food_key, @name, @brand, @rank, @kcal, @protein_g, @carbs_g,
       @fat_g, @fibre_g, @sugar_g, @sodium_mg, @micros, @flags, @blocked)`,
  );
  const name = db.prepare(
    'INSERT INTO food_names (food_id, name, norm) VALUES (?, ?, ?)',
  );
  const weight = db.prepare(
    `INSERT INTO serving_weights (food_id, position, unit, grams)
     VALUES (?, ?, ?, ?)`,
  );
  const words = db.prepare(
    'INSERT INTO name_words (rowid, norm) VALUES (?, ?)',
  );
  const trigrams = db.prepare(
    'INSERT INTO name_trigrams (rowid, norm) VALUES (?, ?)',
  );
  const order = db.prepare(
    `INSERT INTO name_order (name_id, word_count, source_position, rank, food_key)
     VALUES (?, ?, ?, ?, ?)`,
  );
  let count = 0;
  db.transaction(() => {
    for (const item of foods) {
      const {micros, ...values} = item.nutrients;
      const foodId = food.run({
        ...values,
        food_key: item.food_key,
        name: item.name,
        brand: item.brand,
        rank: item.rank,
        micros: JSON.stringify(micros),
        flags: JSON.stringify(item.flags),
        blocked: item.blocked ? 1 : 0,
      }).lastInsertRowid;
      const position = positionOf(item.food_key);
      const seen = new Set<string>();
      for (const text of [item.name, ...item.aliases]) {
        const norm = normalizeText(text);
        if (norm === '' || seen.has(norm)) continue;
        seen.add(norm);
        const nameId = name.run(foodId, text, norm).lastInsertRowid;
        if (item.blocked) continue;
        words.run(nameId, norm);
        trigrams.run(nameId, norm);
        const wordCount = wordsOf(norm).length;
        order.run(nameId, wordCount, position, item.rank, item.food_key);
      }
      item.serving_weights.forEach((serving, index) => {
        weight.run(foodId, index, serving.unit, serving.grams);
      });
      count++;
    }
  })();
  return count;
}
