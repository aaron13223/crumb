/**
 * @fileoverview Rows of a `main.db` of Crumb 0.9.0, with the stored answers of
 * the four calls that had repeat keys, and the requests of those calls. All
 * data is invented. Later releases must still repeat these answers, so do not
 * change this file.
 *
 * How it was made: a script ran the code of the tag v0.9.0 (`setupFlow`, the
 * fixed clock and the invented catalog) and wrote each row of the tables below.
 * `database090` loads the rows into a database with migrations 001 to 007.
 */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

/** The requests, as a client sent them, before the input schema. */
export const REQUESTS_0_9_0 = {
  log_food: {
    items: [
      {
        food_key: 'meal:4fk0qtnrhk',
        exact_words: 'the "usual" थाली, café \\ 🍲\n2',
      },
    ],
    food_day: '2026-12-26',
    meal: 'lunch',
    repeat_key: 'old-log-food',
  },
  log_water: {
    amount: 1,
    unit: 'glass',
    food_day: '2026-12-26',
    exact_words: 'one "glass"',
    repeat_key: 'old-log-water',
  },
  update_food: {
    id: 'entry:p0mmgjd118',
    amount: 1.7,
    repeat_key: 'old-update-food',
  },
  update_water: {
    id: 'water:dlqd7zco1k',
    amount: 333.3,
    unit: 'ml',
    repeat_key: 'old-update-water',
  },
  copy_entries: {
    from_day: '2026-12-26',
    include_water: true,
    repeat_key: 'old-copy',
  },
} as const;

/** The rows of each table, by column name. */
export const ROWS_0_9_0: Readonly<
  Record<string, readonly Readonly<Record<string, string | number | null>>[]>
> = {
  own_foods: [
    {
      id: 'own:tde1gn9n2l',
      name: 'Test Laddoo',
      aliases_json: '[]',
      brand: null,
      basis: 'per_serving',
      serving_grams: null,
      nutrients_json:
        '{"kcal":95.3,"protein_g":2.1,"carbs_g":null,"fat_g":null,"fibre_g":null,"sugar_g":null,"sodium_mg":null,"micros":{}}',
      serving_weights_json: '[]',
      estimate: 0,
      source_url: null,
      source_note: null,
      created_at: '2026-12-27T07:35:00.000Z',
      updated_at: '2026-12-27T07:35:00.000Z',
      deleted_at: null,
      replaces: null,
      flags_json: '[]',
    },
  ],
  saved_meals: [
    {
      id: 'meal:4fk0qtnrhk',
      version: 1,
      name: 'Test Thali',
      aliases_json: '[]',
      notes: null,
      created_at: '2026-12-27T07:35:00.000Z',
      updated_at: '2026-12-27T07:35:00.000Z',
      deleted_at: null,
    },
  ],
  ingredient_lines: [
    {
      id: 'line:g2iw90fuwo',
      recipe_id: null,
      meal_id: 'meal:4fk0qtnrhk',
      position: 0,
      food_key: 'demo:1',
      name: 'Dal',
      amount: 1.3,
      unit: 'katori',
      grams: 195,
      state: null,
      note: null,
      nutrients_json:
        '{"kcal":214.5,"protein_g":13.26,"carbs_g":29.25,"fat_g":5.85,"fibre_g":null,"sugar_g":null,"sodium_mg":null,"micros":{}}',
      group_name: null,
    },
    {
      id: 'line:174fq7usyu',
      recipe_id: null,
      meal_id: 'meal:4fk0qtnrhk',
      position: 1,
      food_key: 'own:tde1gn9n2l',
      name: 'Test Laddoo',
      amount: 1,
      unit: 'serving',
      grams: null,
      state: null,
      note: null,
      nutrients_json:
        '{"kcal":95.3,"protein_g":2.1,"carbs_g":null,"fat_g":null,"fibre_g":null,"sugar_g":null,"sodium_mg":null,"micros":{}}',
      group_name: null,
    },
  ],
  day_status: [
    {
      food_day: '2026-12-26',
      status: 'incomplete',
      updated_at: '2026-12-27T07:35:00.000Z',
    },
  ],
  log_entries: [
    {
      id: 'entry:p0mmgjd118',
      food_day: '2026-12-26',
      eaten_at: null,
      meal: 'lunch',
      name: 'Dal',
      amount: 1.7,
      unit: 'katori',
      grams: 255,
      kcal: 280.5,
      protein_g: 17.34,
      carbs_g: 38.25,
      fat_g: 7.65,
      fibre_g: null,
      sugar_g: null,
      sodium_mg: null,
      micros_json: '{}',
      food_key: 'demo:1',
      source: 'meal',
      exact_words: 'the "usual" थाली, café \\ 🍲\n2',
      flags_json: '[]',
      import_key: null,
      created_at: '2026-12-27T07:35:00.000Z',
      updated_at: '2026-12-27T07:35:00.000Z',
      deleted_at: null,
      logged_from: 'meal:4fk0qtnrhk',
      log_group: 'group:jcv8ngqayb',
      partial_json: '[]',
    },
    {
      id: 'entry:koo4zil85q',
      food_day: '2026-12-26',
      eaten_at: null,
      meal: 'lunch',
      name: 'Test Laddoo',
      amount: 1,
      unit: 'serving',
      grams: null,
      kcal: 95.3,
      protein_g: 2.1,
      carbs_g: null,
      fat_g: null,
      fibre_g: null,
      sugar_g: null,
      sodium_mg: null,
      micros_json: '{}',
      food_key: 'own:tde1gn9n2l',
      source: 'meal',
      exact_words: 'the "usual" थाली, café \\ 🍲\n2',
      flags_json: '[]',
      import_key: null,
      created_at: '2026-12-27T07:35:00.000Z',
      updated_at: '2026-12-27T07:35:00.000Z',
      deleted_at: null,
      logged_from: 'meal:4fk0qtnrhk',
      log_group: 'group:jcv8ngqayb',
      partial_json: '[]',
    },
    {
      id: 'entry:c21cfizlaz',
      food_day: '2026-12-27',
      eaten_at: null,
      meal: 'lunch',
      name: 'Dal',
      amount: 1.7,
      unit: 'katori',
      grams: 255,
      kcal: 280.5,
      protein_g: 17.34,
      carbs_g: 38.25,
      fat_g: 7.65,
      fibre_g: null,
      sugar_g: null,
      sodium_mg: null,
      micros_json: '{}',
      food_key: 'demo:1',
      source: 'meal',
      exact_words: 'the "usual" थाली, café \\ 🍲\n2',
      flags_json: '[]',
      import_key: null,
      created_at: '2026-12-27T07:35:00.000Z',
      updated_at: '2026-12-27T07:35:00.000Z',
      deleted_at: null,
      logged_from: 'meal:4fk0qtnrhk',
      log_group: 'group:z47icorre1',
      partial_json: '[]',
    },
    {
      id: 'entry:iweskz4kcn',
      food_day: '2026-12-27',
      eaten_at: null,
      meal: 'lunch',
      name: 'Test Laddoo',
      amount: 1,
      unit: 'serving',
      grams: null,
      kcal: 95.3,
      protein_g: 2.1,
      carbs_g: null,
      fat_g: null,
      fibre_g: null,
      sugar_g: null,
      sodium_mg: null,
      micros_json: '{}',
      food_key: 'own:tde1gn9n2l',
      source: 'meal',
      exact_words: 'the "usual" थाली, café \\ 🍲\n2',
      flags_json: '[]',
      import_key: null,
      created_at: '2026-12-27T07:35:00.000Z',
      updated_at: '2026-12-27T07:35:00.000Z',
      deleted_at: null,
      logged_from: 'meal:4fk0qtnrhk',
      log_group: 'group:z47icorre1',
      partial_json: '[]',
    },
    {
      id: 'entry:r6adcm9n0r',
      food_day: '2026-12-27',
      eaten_at: '2026-12-27T09:15:00+05:30',
      meal: 'breakfast',
      name: 'Deleted Toast',
      amount: null,
      unit: null,
      grams: null,
      kcal: 100,
      protein_g: null,
      carbs_g: null,
      fat_g: null,
      fibre_g: null,
      sugar_g: null,
      sodium_mg: null,
      micros_json: '{}',
      food_key: null,
      source: 'stated',
      exact_words: null,
      flags_json: '["stated"]',
      import_key: null,
      created_at: '2026-12-27T07:35:00.000Z',
      updated_at: '2026-12-27T07:35:00.000Z',
      deleted_at: '2026-12-27T07:35:00.000Z',
      logged_from: null,
      log_group: 'group:wo92rxu2kc',
      partial_json: '[]',
    },
  ],
  water_entries: [
    {
      id: 'water:dlqd7zco1k',
      food_day: '2026-12-26',
      eaten_at: null,
      ml: 333.3,
      exact_words: 'one "glass"',
      created_at: '2026-12-27T07:35:00.000Z',
      updated_at: '2026-12-27T07:35:00.000Z',
      deleted_at: null,
    },
    {
      id: 'water:83mxrqs1kh',
      food_day: '2026-12-27',
      eaten_at: null,
      ml: 333.3,
      exact_words: 'one "glass"',
      created_at: '2026-12-27T07:35:00.000Z',
      updated_at: '2026-12-27T07:35:00.000Z',
      deleted_at: null,
    },
  ],
  repeat_keys: [
    {
      key: 'old-log-food',
      request_hash:
        'ddac9a46ecc784ff15ed6b0d5c9f5b78a0504d35f82bdcd53c951fe230a22030',
      answer_json:
        '{"logged":true,"entries":[{"id":"entry:p0mmgjd118","food_day":"2026-12-26","eaten_at":null,"meal":"lunch","name":"Dal","amount":1.3,"unit":"katori","grams":195,"nutrients":{"kcal":214.5,"protein_g":13.26,"carbs_g":29.25,"fat_g":5.85,"fibre_g":null,"sugar_g":null,"sodium_mg":null,"micros":{}},"food_key":"demo:1","source":"meal","exact_words":"the \\"usual\\" थाली, café \\\\ 🍲\\n2","flags":[],"images":[],"deleted":false,"created_at":"2026-12-27T07:35:00.000Z","updated_at":"2026-12-27T07:35:00.000Z"},{"id":"entry:koo4zil85q","food_day":"2026-12-26","eaten_at":null,"meal":"lunch","name":"Test Laddoo","amount":1,"unit":"serving","grams":null,"nutrients":{"kcal":95.3,"protein_g":2.1,"carbs_g":null,"fat_g":null,"fibre_g":null,"sugar_g":null,"sodium_mg":null,"micros":{}},"food_key":"own:tde1gn9n2l","source":"meal","exact_words":"the \\"usual\\" थाली, café \\\\ 🍲\\n2","flags":[],"images":[],"deleted":false,"created_at":"2026-12-27T07:35:00.000Z","updated_at":"2026-12-27T07:35:00.000Z"}],"unsure":[],"assumed":[],"item_assumed":[{"index":0,"assumed":[]}],"days":[{"food_day":"2026-12-26","entry_count":2,"total":{"nutrients":{"kcal":309.8,"protein_g":15.36,"carbs_g":29.25,"fat_g":5.85,"fibre_g":null,"sugar_g":null,"sodium_mg":null,"micros":{},"partial":["carbs_g","fat_g"]},"missing":[{"nutrient":"carbs_g","names":["Test Laddoo"]},{"nutrient":"fat_g","names":["Test Laddoo"]},{"nutrient":"fibre_g","names":["Dal","Test Laddoo"]},{"nutrient":"sugar_g","names":["Dal","Test Laddoo"]},{"nutrient":"sodium_mg","names":["Dal","Test Laddoo"]}]},"water_ml":null,"goals":[],"status":"incomplete"}],"notes":[],"day":{"food_day":"2026-12-26","entry_count":2,"total":{"nutrients":{"kcal":309.8,"protein_g":15.36,"carbs_g":29.25,"fat_g":5.85,"fibre_g":null,"sugar_g":null,"sodium_mg":null,"micros":{},"partial":["carbs_g","fat_g"]},"missing":[{"nutrient":"carbs_g","names":["Test Laddoo"]},{"nutrient":"fat_g","names":["Test Laddoo"]},{"nutrient":"fibre_g","names":["Dal","Test Laddoo"]},{"nutrient":"sugar_g","names":["Dal","Test Laddoo"]},{"nutrient":"sodium_mg","names":["Dal","Test Laddoo"]}]},"water_ml":null,"goals":[],"status":"incomplete"}}',
      created_at: '2026-12-27T07:35:00.000Z',
    },
    {
      key: 'old-log-water',
      request_hash:
        '08c80a2305c1192e84e1081749cd09aff1d10507b510038ba2b29f43055f02a2',
      answer_json:
        '{"entry":{"id":"water:dlqd7zco1k","food_day":"2026-12-26","eaten_at":null,"ml":250,"exact_words":"one \\"glass\\"","deleted":false,"created_at":"2026-12-27T07:35:00.000Z","updated_at":"2026-12-27T07:35:00.000Z"},"assumed":[],"notes":[],"day":{"food_day":"2026-12-26","entry_count":2,"total":{"nutrients":{"kcal":309.8,"protein_g":15.36,"carbs_g":29.25,"fat_g":5.85,"fibre_g":null,"sugar_g":null,"sodium_mg":null,"micros":{},"partial":["carbs_g","fat_g"]},"missing":[{"nutrient":"carbs_g","names":["Test Laddoo"]},{"nutrient":"fat_g","names":["Test Laddoo"]},{"nutrient":"fibre_g","names":["Dal","Test Laddoo"]},{"nutrient":"sugar_g","names":["Dal","Test Laddoo"]},{"nutrient":"sodium_mg","names":["Dal","Test Laddoo"]}]},"water_ml":250,"goals":[],"status":"incomplete"}}',
      created_at: '2026-12-27T07:35:00.000Z',
    },
    {
      key: 'old-update-food',
      request_hash:
        '6552e69ed5271c5fb0282a45b151814865a24cef753666d35410552fcde6e6a3',
      answer_json:
        '{"entry":{"id":"entry:p0mmgjd118","food_day":"2026-12-26","eaten_at":null,"meal":"lunch","name":"Dal","amount":1.7,"unit":"katori","grams":255,"nutrients":{"kcal":280.5,"protein_g":17.34,"carbs_g":38.25,"fat_g":7.65,"fibre_g":null,"sugar_g":null,"sodium_mg":null,"micros":{}},"food_key":"demo:1","source":"meal","exact_words":"the \\"usual\\" थाली, café \\\\ 🍲\\n2","flags":[],"images":[],"deleted":false,"created_at":"2026-12-27T07:35:00.000Z","updated_at":"2026-12-27T07:35:00.000Z"},"water":null,"notes":[],"days":[{"food_day":"2026-12-26","entry_count":2,"total":{"nutrients":{"kcal":375.8,"protein_g":19.44,"carbs_g":38.25,"fat_g":7.65,"fibre_g":null,"sugar_g":null,"sodium_mg":null,"micros":{},"partial":["carbs_g","fat_g"]},"missing":[{"nutrient":"carbs_g","names":["Test Laddoo"]},{"nutrient":"fat_g","names":["Test Laddoo"]},{"nutrient":"fibre_g","names":["Dal","Test Laddoo"]},{"nutrient":"sugar_g","names":["Dal","Test Laddoo"]},{"nutrient":"sodium_mg","names":["Dal","Test Laddoo"]}]},"water_ml":250,"goals":[],"status":"incomplete"}]}',
      created_at: '2026-12-27T07:35:00.000Z',
    },
    {
      key: 'old-update-water',
      request_hash:
        '43c676722d7918878280dabf422a59d5345cc14a275cade71f2371246bfbd5ee',
      answer_json:
        '{"entry":null,"water":{"id":"water:dlqd7zco1k","food_day":"2026-12-26","eaten_at":null,"ml":333.3,"exact_words":"one \\"glass\\"","deleted":false,"created_at":"2026-12-27T07:35:00.000Z","updated_at":"2026-12-27T07:35:00.000Z"},"notes":[],"days":[{"food_day":"2026-12-26","entry_count":2,"total":{"nutrients":{"kcal":375.8,"protein_g":19.44,"carbs_g":38.25,"fat_g":7.65,"fibre_g":null,"sugar_g":null,"sodium_mg":null,"micros":{},"partial":["carbs_g","fat_g"]},"missing":[{"nutrient":"carbs_g","names":["Test Laddoo"]},{"nutrient":"fat_g","names":["Test Laddoo"]},{"nutrient":"fibre_g","names":["Dal","Test Laddoo"]},{"nutrient":"sugar_g","names":["Dal","Test Laddoo"]},{"nutrient":"sodium_mg","names":["Dal","Test Laddoo"]}]},"water_ml":333.3,"goals":[],"status":"incomplete"}]}',
      created_at: '2026-12-27T07:35:00.000Z',
    },
    {
      key: 'old-copy',
      request_hash:
        '86a5abd517fd09bf319a8a65d9b1b7ee199052048440b85cd41358fae42f3b4b',
      answer_json:
        '{"entries":[{"id":"entry:c21cfizlaz","food_day":"2026-12-27","eaten_at":null,"meal":"lunch","name":"Dal","amount":1.7,"unit":"katori","grams":255,"nutrients":{"kcal":280.5,"protein_g":17.34,"carbs_g":38.25,"fat_g":7.65,"fibre_g":null,"sugar_g":null,"sodium_mg":null,"micros":{}},"food_key":"demo:1","source":"meal","exact_words":"the \\"usual\\" थाली, café \\\\ 🍲\\n2","flags":[],"images":[],"deleted":false,"created_at":"2026-12-27T07:35:00.000Z","updated_at":"2026-12-27T07:35:00.000Z"},{"id":"entry:iweskz4kcn","food_day":"2026-12-27","eaten_at":null,"meal":"lunch","name":"Test Laddoo","amount":1,"unit":"serving","grams":null,"nutrients":{"kcal":95.3,"protein_g":2.1,"carbs_g":null,"fat_g":null,"fibre_g":null,"sugar_g":null,"sodium_mg":null,"micros":{}},"food_key":"own:tde1gn9n2l","source":"meal","exact_words":"the \\"usual\\" थाली, café \\\\ 🍲\\n2","flags":[],"images":[],"deleted":false,"created_at":"2026-12-27T07:35:00.000Z","updated_at":"2026-12-27T07:35:00.000Z"}],"water":[{"id":"water:83mxrqs1kh","food_day":"2026-12-27","eaten_at":null,"ml":333.3,"exact_words":"one \\"glass\\"","deleted":false,"created_at":"2026-12-27T07:35:00.000Z","updated_at":"2026-12-27T07:35:00.000Z"}],"notes":[],"day":{"food_day":"2026-12-27","entry_count":2,"total":{"nutrients":{"kcal":375.8,"protein_g":19.44,"carbs_g":38.25,"fat_g":7.65,"fibre_g":null,"sugar_g":null,"sodium_mg":null,"micros":{},"partial":["carbs_g","fat_g"]},"missing":[{"nutrient":"carbs_g","names":["Test Laddoo"]},{"nutrient":"fat_g","names":["Test Laddoo"]},{"nutrient":"fibre_g","names":["Dal","Test Laddoo"]},{"nutrient":"sugar_g","names":["Dal","Test Laddoo"]},{"nutrient":"sodium_mg","names":["Dal","Test Laddoo"]}]},"water_ml":333.3,"goals":[],"status":null}}',
      created_at: '2026-12-27T07:35:00.000Z',
    },
  ],
};

/** A new in-memory `main.db` of version 7 with the rows. Not yet migrated. */
export function database090(
  rows: typeof ROWS_0_9_0 = ROWS_0_9_0,
): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  const dir = path.resolve(import.meta.dirname, '../../migrations/main');
  for (const file of fs.readdirSync(dir).sort().slice(0, 7)) {
    db.exec(fs.readFileSync(path.join(dir, file), 'utf8'));
  }
  db.pragma('user_version = 7');
  for (const [table, list] of Object.entries(rows)) {
    for (const row of list) {
      const columns = Object.keys(row);
      db.prepare(
        `INSERT INTO ${table} (${columns.join(', ')})
         VALUES (${columns.map(() => '?').join(', ')})`,
      ).run(...Object.values(row));
    }
  }
  return db;
}
