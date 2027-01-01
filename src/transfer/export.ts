/** @fileoverview Exports the main database and optional restaurant database. */
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type {Meal, Nutrients} from '../schemas/common.ts';
import type {DayStatus} from '../schemas/log.ts';
import {readSettings} from '../core/settings/settings_service.ts';
import {
  partialFrom,
  scaleNutrients,
  sumNutrients,
  unknownNutrients,
  withNutrients,
  withPartial,
} from '../core/nutrition/nutrients.ts';
import {writeCsv} from './csv.ts';
import type {CsvValue} from './csv.ts';

const FOOD_HEADER = [
  'date',
  'meal',
  'name',
  'quantity',
  'unit',
  'grams',
  'kcal',
  'protein',
  'carbs',
  'fat',
  'fibre',
  'sugar',
  'sodium',
  'source',
  'food_ref',
  'flags',
  'record_id',
  'micros',
  'words',
  'id',
  'eaten_at',
  'partial',
  'time_assumed',
] as const;

const DAILY_HEADER = [
  'food_day',
  'entry_count',
  'kcal',
  'protein_g',
  'carbs_g',
  'fat_g',
  'fibre_g',
  'sugar_g',
  'sodium_mg',
  'water_ml',
  'missing',
  'status',
] as const;

const LOG_ORDER = `
  ORDER BY food_day,
    CASE meal
      WHEN 'breakfast' THEN 0
      WHEN 'lunch' THEN 1
      WHEN 'snack' THEN 2
      ELSE 3
    END,
    CASE WHEN eaten_at IS NULL THEN 1 ELSE 0 END,
    eaten_at,
    rowid
`;

/** Options of `exportAll`. */
export interface ExportOptions {
  readonly main: Database.Database;
  readonly restaurants?: Database.Database | null;
  readonly dir: string;
  /** The source image folder. When set, `exportAll` copies the large WebP files. */
  readonly imagesDir?: string | null;
}

/** What `exportAll` wrote. */
export interface ExportResult {
  readonly imagesWritten: number;
  readonly imagesMissing: number;
}

interface LogRow {
  readonly id: string;
  readonly food_day: string;
  readonly eaten_at: string | null;
  readonly meal: Meal;
  readonly name: string;
  readonly amount: number | null;
  readonly unit: string | null;
  readonly grams: number | null;
  readonly kcal: number | null;
  readonly protein_g: number | null;
  readonly carbs_g: number | null;
  readonly fat_g: number | null;
  readonly fibre_g: number | null;
  readonly sugar_g: number | null;
  readonly sodium_mg: number | null;
  readonly micros_json: string;
  readonly partial_json: string;
  readonly food_key: string | null;
  readonly source: string;
  readonly exact_words: string | null;
  readonly flags_json: string;
  readonly logged_from: string | null;
  readonly log_group: string | null;
  readonly import_key: string | null;
  readonly time_assumed: number;
  readonly version: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly deleted_at: string | null;
}

interface WaterRow {
  readonly id: string;
  readonly food_day: string;
  readonly eaten_at: string | null;
  readonly ml: number;
  readonly exact_words: string | null;
  readonly time_assumed: number;
  readonly version: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly deleted_at: string | null;
}

interface VersionRow {
  readonly entry_id: string;
  readonly version: number;
  readonly row_json: string;
  readonly created_at: string;
}

interface VersionImageRow {
  readonly entry_id: string;
  readonly version: number;
  readonly image_id: string;
}

interface ImportIdRow {
  readonly client_id: string;
  readonly entry_hash: string;
  readonly created_at: string;
}

interface ImportRow {
  readonly client_id: string;
  readonly row_id: string;
  readonly position: number;
}

interface OwnFoodRow {
  readonly id: string;
  readonly version: number;
  readonly name: string;
  readonly aliases_json: string;
  readonly brand: string | null;
  readonly basis: string;
  readonly serving_grams: number | null;
  readonly nutrients_json: string;
  readonly serving_weights_json: string;
  readonly estimate: number;
  readonly source_url: string | null;
  readonly source_note: string | null;
  readonly replaces: string | null;
  readonly flags_json: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly deleted_at: string | null;
}

interface LineRow {
  readonly id: string;
  readonly recipe_id: string | null;
  readonly meal_id: string | null;
  readonly position: number;
  readonly food_key: string | null;
  readonly name: string;
  readonly amount: number | null;
  readonly unit: string | null;
  readonly grams: number | null;
  readonly state: string | null;
  readonly note: string | null;
  readonly group_name: string | null;
  readonly nutrients_json: string;
}

interface RecipeRow {
  readonly id: string;
  readonly version: number;
  readonly name: string;
  readonly aliases_json: string;
  readonly steps_json: string;
  readonly prep_min: number | null;
  readonly cook_min: number | null;
  readonly servings: number | null;
  readonly cooked_grams: number | null;
  readonly tags_json: string;
  readonly notes: string | null;
  readonly source_url: string | null;
  readonly links_json: string;
  readonly import_key: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly deleted_at: string | null;
}

interface SavedMealRow {
  readonly id: string;
  readonly version: number;
  readonly name: string;
  readonly aliases_json: string;
  readonly notes: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly deleted_at: string | null;
}

interface ImageRow {
  readonly id: string;
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
  readonly caption: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly deleted_at: string | null;
}

interface ImageLinkRow {
  readonly target_id: string;
  readonly image_id: string;
  readonly position: number;
}

interface LearnedRow {
  readonly words: string;
  readonly food_key: string;
  readonly amount: number | null;
  readonly unit: string | null;
  readonly corrected: number;
  readonly uses: number;
  readonly updated_at: string;
}

interface GoalRow {
  readonly metric: string;
  readonly kind: string;
  readonly amount: number | null;
  readonly amount_max: number | null;
  readonly start_date: string;
}

interface DayStatusRow {
  readonly food_day: string;
  /** `null` = the status was cleared. */
  readonly status: DayStatus | null;
  readonly version: number;
  readonly updated_at: string;
}

interface RestaurantRow {
  readonly id: number;
  readonly slug: string;
  readonly name: string;
}

interface RestaurantSourceRow {
  readonly id: number;
  readonly kind: string;
  readonly url: string | null;
  readonly note: string | null;
  readonly checked_on: string;
}

interface MenuItemRow {
  readonly id: number;
  readonly restaurant_id: number;
  readonly slug: string;
  readonly name: string;
  readonly category: string | null;
  readonly allergens: string | null;
  readonly active: number;
}

interface MenuSizeRow {
  readonly id: number;
  readonly item_id: number;
  readonly slug: string;
  readonly label: string;
  readonly is_default: number;
  readonly grams: number | null;
  readonly ml: number | null;
  readonly kcal: number | null;
  readonly protein_g: number | null;
  readonly carbs_g: number | null;
  readonly fat_g: number | null;
  readonly fibre_g: number | null;
  readonly sugar_g: number | null;
  readonly sodium_mg: number | null;
  readonly price_inr: number | null;
  readonly source_id: number;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function decodeStringArray(text: string): string[] {
  const value = parseJson(text);
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function decodeNumberRecord(value: unknown): Record<string, number> {
  if (!isObject(value)) return {};
  const result: Record<string, number> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'number' && Number.isFinite(item)) result[key] = item;
  }
  return result;
}

function decodeStoredNutrients(text: string): Nutrients {
  const value = parseJson(text);
  if (!isObject(value)) return unknownNutrients();
  const nutrients = withNutrients(unknownNutrients(), {
    kcal: numberOrNull(value['kcal']),
    protein_g: numberOrNull(value['protein_g']),
    carbs_g: numberOrNull(value['carbs_g']),
    fat_g: numberOrNull(value['fat_g']),
    fibre_g: numberOrNull(value['fibre_g']),
    sugar_g: numberOrNull(value['sugar_g']),
    sodium_mg: numberOrNull(value['sodium_mg']),
    micros: decodeNumberRecord(value['micros']),
  });
  return withPartial(nutrients, partialFrom(value['partial']));
}

function nutrientsFromLogRow(row: LogRow): Nutrients {
  const nutrients: Nutrients = {
    kcal: row.kcal,
    protein_g: row.protein_g,
    carbs_g: row.carbs_g,
    fat_g: row.fat_g,
    fibre_g: row.fibre_g,
    sugar_g: row.sugar_g,
    sodium_mg: row.sodium_mg,
    micros: decodeNumberRecord(parseJson(row.micros_json)),
  };
  return withPartial(nutrients, partialFrom(parseJson(row.partial_json)));
}

function decodeServingWeights(text: string): {unit: string; grams: number}[] {
  const value = parseJson(text);
  if (!Array.isArray(value)) return [];
  const result: {unit: string; grams: number}[] = [];
  for (const item of value) {
    if (
      isObject(item) &&
      typeof item['unit'] === 'string' &&
      typeof item['grams'] === 'number' &&
      Number.isFinite(item['grams'])
    ) {
      result.push({unit: item['unit'], grams: item['grams']});
    }
  }
  return result;
}

function foodRefOf(foodKey: string | null): string {
  return foodKey ?? '';
}

function recordIdOf(row: LogRow): string {
  if (row.import_key !== null && row.import_key.startsWith('history:')) {
    return row.import_key.slice('history:'.length);
  }
  return row.id;
}

interface ExportLine {
  readonly id: string;
  readonly position: number;
  readonly food_key: string | null;
  readonly name: string;
  readonly amount: number | null;
  readonly unit: string | null;
  readonly grams: number | null;
  readonly state: string | null;
  readonly note: string | null;
  readonly group: string | null;
  readonly nutrients: Nutrients;
}

function lineFromRow(row: LineRow): ExportLine {
  return {
    id: row.id,
    position: row.position,
    food_key: row.food_key,
    name: row.name,
    amount: row.amount,
    unit: row.unit,
    grams: row.grams,
    state: row.state,
    note: row.note,
    group: row.group_name,
    nutrients: decodeStoredNutrients(row.nutrients_json),
  };
}

function recipeJson(
  row: RecipeRow,
  lines: readonly LineRow[],
): Record<string, unknown> {
  const ingredients = lines.map(lineFromRow);
  const total = sumNutrients(
    ingredients.map(line => ({name: line.name, nutrients: line.nutrients})),
  );
  const perServing =
    row.servings === null
      ? null
      : scaleNutrients(total.nutrients, 1 / row.servings);
  const per100g =
    row.cooked_grams === null
      ? null
      : scaleNutrients(total.nutrients, 100 / row.cooked_grams);
  const totalMin =
    row.prep_min === null && row.cook_min === null
      ? null
      : (row.prep_min ?? 0) + (row.cook_min ?? 0);
  return {
    id: row.id,
    version: row.version,
    name: row.name,
    aliases: decodeStringArray(row.aliases_json),
    ingredients,
    steps: decodeStringArray(row.steps_json),
    prep_min: row.prep_min,
    cook_min: row.cook_min,
    total_min: totalMin,
    servings: row.servings,
    cooked_grams: row.cooked_grams,
    tags: decodeStringArray(row.tags_json),
    notes: row.notes,
    source_url: row.source_url,
    links: parseJson(row.links_json),
    import_key: row.import_key,
    total,
    per_serving: perServing,
    per_100g: per100g,
    deleted: row.deleted_at !== null,
    deleted_at: row.deleted_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function savedMealJson(
  row: SavedMealRow,
  lines: readonly LineRow[],
): Record<string, unknown> {
  const items = lines.map(lineFromRow);
  const total = sumNutrients(
    items.map(line => ({name: line.name, nutrients: line.nutrients})),
  );
  return {
    id: row.id,
    version: row.version,
    name: row.name,
    aliases: decodeStringArray(row.aliases_json),
    items,
    notes: row.notes,
    total,
    deleted: row.deleted_at !== null,
    deleted_at: row.deleted_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function imageJson(row: ImageRow): Record<string, unknown> {
  return {
    id: row.id,
    width: row.width,
    height: row.height,
    bytes: row.bytes,
    caption: row.caption,
    deleted: row.deleted_at !== null,
    deleted_at: row.deleted_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function ownFoodJson(row: OwnFoodRow): Record<string, unknown> {
  return {
    id: row.id,
    version: row.version,
    food_key: row.id,
    kind: 'own',
    name: row.name,
    aliases: decodeStringArray(row.aliases_json),
    brand: row.brand,
    basis: row.basis,
    serving_grams: row.serving_grams,
    nutrients: decodeStoredNutrients(row.nutrients_json),
    serving_weights: decodeServingWeights(row.serving_weights_json),
    estimate: row.estimate === 1,
    flags: decodeStringArray(row.flags_json),
    source_note: row.source_note,
    source_url: row.source_url,
    replaces: row.replaces,
    deleted: row.deleted_at !== null,
    deleted_at: row.deleted_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function logEntryJson(row: LogRow): Record<string, unknown> {
  return {
    id: row.id,
    food_day: row.food_day,
    eaten_at: row.eaten_at,
    meal: row.meal,
    name: row.name,
    amount: row.amount,
    unit: row.unit,
    grams: row.grams,
    nutrients: nutrientsFromLogRow(row),
    food_key: row.food_key,
    source: row.source,
    exact_words: row.exact_words,
    flags: decodeStringArray(row.flags_json),
    logged_from: row.logged_from,
    log_group: row.log_group,
    import_key: row.import_key,
    time_assumed: row.time_assumed !== 0,
    version: row.version,
    deleted: row.deleted_at !== null,
    deleted_at: row.deleted_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function waterJson(row: WaterRow): Record<string, unknown> {
  return {
    id: row.id,
    food_day: row.food_day,
    eaten_at: row.eaten_at,
    ml: row.ml,
    exact_words: row.exact_words,
    time_assumed: row.time_assumed !== 0,
    version: row.version,
    deleted: row.deleted_at !== null,
    deleted_at: row.deleted_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function selectWaterRows(main: Database.Database): WaterRow[] {
  return main
    .prepare(
      `SELECT id, food_day, eaten_at, ml, exact_words, time_assumed, version,
         created_at, updated_at, deleted_at
       FROM water_entries
       ORDER BY food_day,
         CASE WHEN eaten_at IS NULL THEN 1 ELSE 0 END,
         eaten_at, rowid`,
    )
    .all() as WaterRow[];
}

function selectMainRows(main: Database.Database): LogRow[] {
  return main
    .prepare(
      `SELECT id, food_day, eaten_at, meal, name, amount, unit, grams,
         kcal, protein_g, carbs_g, fat_g, fibre_g, sugar_g, sodium_mg,
         micros_json, partial_json, food_key, source, exact_words, flags_json,
         logged_from, log_group, import_key, time_assumed, version, created_at,
         updated_at, deleted_at
       FROM log_entries ${LOG_ORDER}`,
    )
    .all() as LogRow[];
}

/**
 * The status that applies to each day, by the rules of `DayStatusService`.
 * `fast` applies only without food, and `complete` only with food. One query
 * reads all days, because an export has no limit for the range.
 */
function selectStatuses(main: Database.Database): Map<string, DayStatus> {
  const rows = main
    .prepare(
      `WITH food_days AS (
         SELECT DISTINCT food_day FROM log_entries WHERE deleted_at IS NULL
       )
       SELECT food_day, status
       FROM day_status LEFT JOIN food_days USING (food_day)
       WHERE status = 'incomplete'
         OR (status = 'fast' AND food_days.food_day IS NULL)
         OR (status = 'complete' AND food_days.food_day IS NOT NULL)`,
    )
    .all() as {food_day: string; status: DayStatus}[];
  return new Map(rows.map(row => [row.food_day, row.status]));
}

/** The state of each food and water entry before each change. */
function entryVersionsJson(main: Database.Database): unknown[] {
  const rows = main
    .prepare(
      `SELECT entry_id, version, row_json, created_at
       FROM entry_versions ORDER BY entry_id, version`,
    )
    .all() as VersionRow[];
  const imageRows = main
    .prepare(
      `SELECT entry_id, version, image_id
       FROM entry_version_images ORDER BY entry_id, version, position`,
    )
    .all() as VersionImageRow[];
  const imageIds = new Map<string, string[]>();
  for (const row of imageRows) {
    const key = `${row.entry_id} ${row.version}`;
    const ids = imageIds.get(key) ?? [];
    ids.push(row.image_id);
    imageIds.set(key, ids);
  }
  return rows.map(row => ({
    entry_id: row.entry_id,
    version: row.version,
    created_at: row.created_at,
    entry: row.entry_id.startsWith('water:')
      ? waterJson(JSON.parse(row.row_json) as WaterRow)
      : logEntryJson(JSON.parse(row.row_json) as LogRow),
    image_ids: imageIds.get(`${row.entry_id} ${row.version}`) ?? [],
  }));
}

function foodCsv(entries: readonly LogRow[]): string {
  const rows: CsvValue[][] = [Array.from(FOOD_HEADER)];
  for (const row of entries) {
    if (row.deleted_at !== null) continue;
    const nutrients = nutrientsFromLogRow(row);
    rows.push([
      row.food_day,
      row.meal,
      row.name,
      row.amount,
      row.unit,
      row.grams,
      nutrients.kcal,
      nutrients.protein_g,
      nutrients.carbs_g,
      nutrients.fat_g,
      nutrients.fibre_g,
      nutrients.sugar_g,
      nutrients.sodium_mg,
      row.source,
      foodRefOf(row.food_key),
      JSON.stringify(decodeStringArray(row.flags_json)),
      recordIdOf(row),
      JSON.stringify(nutrients.micros),
      row.exact_words,
      row.id,
      row.eaten_at,
      JSON.stringify(nutrients.partial ?? []),
      String(row.time_assumed !== 0),
    ]);
  }
  return writeCsv(rows);
}

function dailyCsv(
  entries: readonly LogRow[],
  water: readonly WaterRow[],
  statuses: ReadonlyMap<string, DayStatus>,
): string {
  const entriesByDay = new Map<string, LogRow[]>();
  for (const row of entries) {
    if (row.deleted_at !== null) continue;
    const list = entriesByDay.get(row.food_day) ?? [];
    list.push(row);
    entriesByDay.set(row.food_day, list);
  }
  const waterByDay = new Map<string, number>();
  for (const row of water) {
    if (row.deleted_at !== null) continue;
    waterByDay.set(row.food_day, (waterByDay.get(row.food_day) ?? 0) + row.ml);
  }
  // A day with a status gets a row, also without food or water.
  const days = [
    ...new Set([
      ...entriesByDay.keys(),
      ...waterByDay.keys(),
      ...statuses.keys(),
    ]),
  ].sort();
  const rows: CsvValue[][] = [Array.from(DAILY_HEADER)];
  for (const day of days) {
    const dayEntries = entriesByDay.get(day) ?? [];
    const status = statuses.get(day) ?? null;
    const total = sumNutrients(
      dayEntries.map(row => ({
        name: row.name,
        nutrients: nutrientsFromLogRow(row),
      })),
    );
    // A fast day has real zeros. A different day without food has no values.
    const nutrients =
      status === 'fast'
        ? withNutrients(total.nutrients, {
            kcal: 0,
            protein_g: 0,
            carbs_g: 0,
            fat_g: 0,
            fibre_g: 0,
            sugar_g: 0,
            sodium_mg: 0,
          })
        : total.nutrients;
    const missing = total.missing.map(item => item.nutrient).join(',');
    const waterMl = waterByDay.get(day) ?? null;
    rows.push([
      day,
      dayEntries.length,
      nutrients.kcal,
      nutrients.protein_g,
      nutrients.carbs_g,
      nutrients.fat_g,
      nutrients.fibre_g,
      nutrients.sugar_g,
      nutrients.sodium_mg,
      waterMl,
      missing,
      status,
    ]);
  }
  return writeCsv(rows);
}

function restaurantAliases(
  db: Database.Database,
  table: string,
  column: string,
  id: number,
): string[] {
  const rows = db
    .prepare(`SELECT alias FROM ${table} WHERE ${column} = ? ORDER BY alias`)
    .all(id) as {alias: string}[];
  return rows.map(row => row.alias);
}

function restaurantsJson(db: Database.Database): Record<string, unknown> {
  const sources = db
    .prepare('SELECT id, kind, url, note, checked_on FROM sources ORDER BY id')
    .all() as RestaurantSourceRow[];
  const restaurants = (
    db
      .prepare('SELECT id, slug, name FROM restaurants ORDER BY id')
      .all() as RestaurantRow[]
  ).map(row => ({
    ...row,
    aliases: restaurantAliases(
      db,
      'restaurant_aliases',
      'restaurant_id',
      row.id,
    ),
  }));
  const menuItems = (
    db
      .prepare(
        `SELECT id, restaurant_id, slug, name, category, allergens, active
         FROM menu_items ORDER BY id`,
      )
      .all() as MenuItemRow[]
  ).map(row => ({
    ...row,
    active: row.active === 1,
    aliases: restaurantAliases(db, 'menu_item_aliases', 'item_id', row.id),
  }));
  const menuSizes = (
    db
      .prepare(
        `SELECT id, item_id, slug, label, is_default, grams, ml, kcal,
           protein_g, carbs_g, fat_g, fibre_g, sugar_g, sodium_mg, price_inr,
           source_id
         FROM menu_sizes ORDER BY id`,
      )
      .all() as MenuSizeRow[]
  ).map(row => ({...row, is_default: row.is_default === 1}));
  return {sources, restaurants, menu_items: menuItems, menu_sizes: menuSizes};
}

function crumbJson(
  main: Database.Database,
  entries: readonly LogRow[],
  water: readonly WaterRow[],
  restaurants: Database.Database | null | undefined,
): Record<string, unknown> {
  const ownFoods = main
    .prepare(
      `SELECT id, version, name, aliases_json, brand, basis, serving_grams,
         nutrients_json, serving_weights_json, estimate, source_url,
         source_note, replaces, flags_json, created_at, updated_at, deleted_at
       FROM own_foods ORDER BY rowid`,
    )
    .all() as OwnFoodRow[];
  const recipeRows = main
    .prepare(
      `SELECT id, version, name, aliases_json, steps_json, prep_min, cook_min,
         servings, cooked_grams, tags_json, notes, source_url, links_json,
         import_key, created_at,
         updated_at, deleted_at
       FROM recipes ORDER BY rowid`,
    )
    .all() as RecipeRow[];
  const lineRows = main
    .prepare(
      `SELECT id, recipe_id, meal_id, position, food_key, name, amount, unit,
         grams, state, note, group_name, nutrients_json
       FROM ingredient_lines ORDER BY position, rowid`,
    )
    .all() as LineRow[];
  const mealRows = main
    .prepare(
      `SELECT id, version, name, aliases_json, notes, created_at, updated_at,
         deleted_at
       FROM saved_meals ORDER BY rowid`,
    )
    .all() as SavedMealRow[];
  const learned = main
    .prepare(
      `SELECT words, food_key, amount, unit, corrected, uses, updated_at
       FROM learned_names ORDER BY rowid`,
    )
    .all() as LearnedRow[];
  const goals = main
    .prepare(
      `SELECT metric, kind, amount, amount_max, start_date
       FROM goals ORDER BY metric, start_date`,
    )
    .all() as GoalRow[];
  // The stored rows, also a status that does not apply now.
  const dayStatus = main
    .prepare(
      `SELECT food_day, status, version, updated_at
       FROM day_status ORDER BY food_day`,
    )
    .all() as DayStatusRow[];
  const importIdRows = main
    .prepare(
      `SELECT client_id, entry_hash, created_at
       FROM import_ids ORDER BY created_at, client_id`,
    )
    .all() as ImportIdRow[];
  const importRows = main
    .prepare(
      `SELECT client_id, row_id, position
       FROM import_rows ORDER BY client_id, position`,
    )
    .all() as ImportRow[];
  const imageRows = main
    .prepare(
      `SELECT id, width, height, bytes, caption, created_at, updated_at,
             deleted_at
           FROM images ORDER BY rowid`,
    )
    .all() as ImageRow[];
  const imageLinks = main
    .prepare(
      `SELECT target_id, image_id, position
           FROM image_links ORDER BY target_id, position`,
    )
    .all() as ImageLinkRow[];
  const rowIdsByClient = new Map<string, string[]>();
  for (const row of importRows) {
    const rowIds = rowIdsByClient.get(row.client_id) ?? [];
    rowIds.push(row.row_id);
    rowIdsByClient.set(row.client_id, rowIds);
  }

  const result: Record<string, unknown> = {
    images: imageRows.map(imageJson),
    image_links: imageLinks,
    entries: entries.map(logEntryJson),
    water: water.map(waterJson),
    entry_versions: entryVersionsJson(main),
    own_foods: ownFoods.map(ownFoodJson),
    recipes: recipeRows.map(row =>
      recipeJson(
        row,
        lineRows.filter(line => line.recipe_id === row.id),
      ),
    ),
    saved_meals: mealRows.map(row =>
      savedMealJson(
        row,
        lineRows.filter(line => line.meal_id === row.id),
      ),
    ),
    learned_names: learned.map(row => ({
      ...row,
      corrected: row.corrected === 1,
    })),
    goals,
    day_status: dayStatus,
    settings: readSettings(main),
    import_ids: importIdRows.map(row => ({
      client_id: row.client_id,
      entry_hash: row.entry_hash,
      created_at: row.created_at,
      row_ids: rowIdsByClient.get(row.client_id) ?? [],
    })),
  };
  if (restaurants !== null && restaurants !== undefined) {
    result['restaurants'] = restaurantsJson(restaurants);
  }
  return result;
}

function writeExportFiles(
  dir: string,
  files: readonly {name: string; content: string}[],
): void {
  fs.mkdirSync(dir, {recursive: true, mode: 0o700});
  const pending: {temp: string; final: string}[] = [];
  try {
    for (const file of files) {
      const temp = path.join(dir, `.${file.name}.${process.pid}.tmp`);
      pending.push({temp, final: path.join(dir, file.name)});
      fs.writeFileSync(temp, file.content, {encoding: 'utf8', mode: 0o600});
    }
    for (const file of pending) fs.renameSync(file.temp, file.final);
  } finally {
    for (const file of pending) {
      if (fs.existsSync(file.temp)) fs.rmSync(file.temp, {force: true});
    }
  }
}

function liveImageIds(main: Database.Database): string[] {
  const ids = main
    .prepare('SELECT id FROM images WHERE deleted_at IS NULL ORDER BY rowid')
    .pluck()
    .all();
  return ids.filter((id): id is string => typeof id === 'string');
}

function largeImageName(id: string): string {
  if (!id.startsWith('image:')) {
    throw new Error(`Image ID ${id} must start with "image:".`);
  }
  return `${id.slice('image:'.length)}.webp`;
}

function writeExportImages(
  sourceDir: string,
  destDir: string,
  ids: readonly string[],
): ExportResult {
  fs.mkdirSync(destDir, {recursive: true, mode: 0o700});
  fs.chmodSync(destDir, 0o700);
  let imagesWritten = 0;
  let imagesMissing = 0;
  const pending: {temp: string; final: string}[] = [];
  try {
    for (const id of ids) {
      const name = largeImageName(id);
      const source = path.join(sourceDir, name);
      const final = path.join(destDir, name);
      if (!fs.existsSync(source) || !fs.statSync(source).isFile()) {
        imagesMissing++;
        continue;
      }
      const temp = path.join(destDir, `.${name}.${process.pid}.tmp`);
      pending.push({temp, final});
      fs.rmSync(temp, {recursive: true, force: true});
      fs.copyFileSync(source, temp);
      fs.chmodSync(temp, 0o600);
      fs.renameSync(temp, final);
      imagesWritten++;
    }
  } finally {
    for (const file of pending) {
      if (fs.existsSync(file.temp)) fs.rmSync(file.temp, {force: true});
    }
  }
  return {imagesWritten, imagesMissing};
}

/**
 * Writes `food.csv`, `daily.csv` and `crumb.json` to `dir`. When `imagesDir`
 * is set, it also copies the large WebP file of each live image to `images/`.
 * CSV files contain live rows only. The JSON also contains deleted rows, with
 * the mark `deleted`. `daily.csv` gives the status that applies to a day, and
 * `crumb.json` gives each stored status, also a cleared one (`null`), with its
 * version. `entry_versions` in the JSON has the state of each entry before
 * each change, with its image IDs. The column `time_assumed` of `food.csv`
 * tells the history import that a time is not a known time. Tokens and repeat
 * keys are never exported. Each file is written to a temporary name and then
 * renamed. The result gives the image counts.
 */
export function exportAll(options: ExportOptions): ExportResult {
  const entries = selectMainRows(options.main);
  const water = selectWaterRows(options.main);
  const crumb = crumbJson(options.main, entries, water, options.restaurants);
  writeExportFiles(options.dir, [
    {name: 'food.csv', content: foodCsv(entries)},
    {
      name: 'daily.csv',
      content: dailyCsv(entries, water, selectStatuses(options.main)),
    },
    {name: 'crumb.json', content: `${JSON.stringify(crumb, null, 2)}\n`},
  ]);
  const sourceImages = options.imagesDir;
  if (sourceImages === undefined || sourceImages === null) {
    return {imagesWritten: 0, imagesMissing: 0};
  }
  const ids = liveImageIds(options.main);
  if (ids.length === 0) return {imagesWritten: 0, imagesMissing: 0};
  return writeExportImages(sourceImages, path.join(options.dir, 'images'), ids);
}
