/** @fileoverview Writes foods into a new catalog database. */
import type Database from 'better-sqlite3';
import type {CatalogFood} from '../contracts/catalog.ts';
import {normalizeText} from '../text/normalize.ts';

/**
 * Inserts foods, their names, serving weights and both search indexes, in one
 * transaction. The database must be migrated. Returns the number of foods.
 */
export function writeCatalog(
  db: Database.Database,
  foods: Iterable<CatalogFood>,
): number {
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
      const seen = new Set<string>();
      for (const text of [item.name, ...item.aliases]) {
        const norm = normalizeText(text);
        if (norm === '' || seen.has(norm)) continue;
        seen.add(norm);
        const nameId = name.run(foodId, text, norm).lastInsertRowid;
        if (item.blocked) continue;
        words.run(nameId, norm);
        trigrams.run(nameId, norm);
      }
      item.serving_weights.forEach((w, position) => {
        weight.run(foodId, position, w.unit, w.grams);
      });
      count++;
    }
  })();
  return count;
}
