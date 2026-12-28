/** @fileoverview Imports the HealthifyMe food database into catalog foods. */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type {
  CatalogFood,
  CatalogImporter,
  ImportCounts,
  InputFile,
} from '../../core/contracts/catalog.ts';
import type {Nutrients, ServingWeight} from '../../schemas/common.ts';
import {normalizeText, wordsOf} from '../../core/text/normalize.ts';
import {withNutrients} from '../../core/nutrition/nutrients.ts';
import type {Corrections} from './corrections.ts';

/** kcal above this cannot come from food. */
const MAX_KCAL = 900;

/** Known protein, carbs and fat together cannot pass this many grams. */
const MAX_MACRO_GRAMS = 105;

/**
 * The permitted relative difference between kcal and 4P + 4C + 9F. Fibre is
 * part of the carbohydrate value but gives about 2 kcal/g, not 4. The limit of
 * 22.5% includes that and rounded values. A minimum of 20 kcal prevents false
 * flags for foods with very low kcal.
 */
const KCAL_MACRO_RELATIVE_TOLERANCE = 0.225;

/** Absolute gap for very low-calorie foods, where rounding matters. */
const KCAL_MACRO_ABSOLUTE_TOLERANCE = 20;

/** Dry grain and beans have at least this many kcal. Cooked ones have about 100 kcal. */
const MIN_DRY_KCAL = 300;

/** Fried snacks have much more fat than a dry grain or bean. */
const MAX_DRY_FAT_GRAMS = 10;

/** The tables that a Healthify database must have. */
const REQUIRED_TABLES = [
  'foods',
  'foodnames_v2',
  'foodmeasuretoweightmaps',
] as const;

/** The known-zero list in the folder of this file. */
const DEFAULT_KNOWN_ZERO_FILE = path.join(
  import.meta.dirname,
  'known_zero.yaml',
);

/** The dry-staples list in the folder of this file. */
const DEFAULT_DRY_STAPLES_FILE = path.join(
  import.meta.dirname,
  'dry_staples.yaml',
);

/** Words that say a food is dry. Without them the name is the plain one. */
const DRY_WORDS = new Set(['raw', 'dry', 'dried', 'uncooked']);

/** Tail words that describe a food rather than name a brand. */
const NON_BRAND_TAILS = new Set([
  'raw',
  'ripe',
  'unripe',
  'cooked',
  'boiled',
  'fried',
  'roasted',
  'baked',
  'grilled',
  'steamed',
  'stewed',
  'braised',
  'broiled',
  'smoked',
  'dried',
  'dry',
  'frozen',
  'fresh',
  'canned',
  'salted',
  'unsalted',
  'sweetened',
  'unsweetened',
  'plain',
  'regular',
  'original',
  'natural',
  'organic',
  'instant',
  'powder',
  'powdered',
  'paste',
  'sauce',
  'syrup',
  'mix',
  'meal',
  'flour',
  'oil',
  'butter',
  'cheese',
  'milk',
  'cream',
  'yogurt',
  'curd',
  'juice',
  'drink',
  'beverage',
  'whole',
  'sliced',
  'chopped',
  'diced',
  'minced',
  'ground',
  'grated',
  'peeled',
  'skinless',
  'boneless',
  'mature',
  'medium',
  'large',
  'small',
  'mini',
  'junior',
  'light',
  'dark',
  'white',
  'yellow',
  'green',
  'red',
  'brown',
  'black',
  'golden',
  'low',
  'fat',
  'free',
  'sugar',
  'salt',
  'added',
  'without',
  'with',
  'and',
  'of',
  'in',
  'on',
  'style',
  'flavor',
  'flavour',
  'flavored',
  'flavoured',
  'single',
  'brand',
  'solid',
  'solids',
  'liquid',
  'liquids',
  'ready',
  'serve',
  'prepared',
  'unprepared',
  'uncooked',
  'heated',
  'unheated',
  'strained',
  'drained',
  'enriched',
  'unenriched',
  'reduced',
  'extra',
  'choice',
  'tender',
  'meatless',
  'home',
  'homemade',
  'commercial',
  'commercially',
  'breast',
  'thigh',
  'wing',
  'leg',
  'fillet',
  'slice',
  'piece',
  'half',
  'quarter',
  'stuffed',
  'topped',
  'coated',
  'breaded',
  'battered',
  'seasoned',
  'spiced',
  'masala',
  'curry',
  'gravy',
  'soup',
  'salad',
  'sandwich',
  'burger',
  'pizza',
  'pasta',
  'rice',
  'dal',
  'roti',
  'bread',
  'cake',
  'biscuit',
  'cookie',
  'bar',
  'candy',
  'chocolate',
  'ice',
  'nuts',
  'seeds',
  'fruit',
  'vegetable',
  'legume',
  'grain',
  'cereal',
  'snack',
  'puffed',
  'flakes',
  'fermented',
  'gouda',
  'coconut',
  'mustard',
  'cider',
  'indian',
  'musk',
  'american',
  'omelet',
  'blue',
  'cheddar',
  'mozzarella',
  'parmesan',
  'vanilla',
  'sweet',
  'apple',
  'orange',
  'banana',
  'mango',
  'strawberry',
  'coffee',
  'tea',
  'lemon',
  'lime',
  'peach',
  'berry',
  'spice',
  'spices',
  'herb',
  'herbs',
  'pepper',
  'onion',
  'garlic',
  'tomato',
  'potato',
  'chicken',
  'beef',
  'pork',
  'lamb',
  'fish',
  'egg',
  'soy',
  'wheat',
  'corn',
  'quinoa',
  'oats',
  'barley',
  'millet',
  'sorghum',
  "cow's milk",
  "buffalo's milk",
  "goat's milk",
  'milk fat',
  'milkfat',
  'variety',
  'seedless',
  'producer',
  'fluid',
  'condensed',
  'evaporated',
  'pasteurized',
  'homogenized',
  'skim',
  'nonfat',
  'part',
  'coarse',
  'fine',
  'gluten',
  'vegan',
  'vegetarian',
  'soft',
  'thick',
  'thin',
  'smooth',
  'creamy',
  'crunchy',
  'crispy',
  'spicy',
  'hot',
  'cold',
  'warm',
  'iced',
  'sour',
  'bitter',
  'mild',
  'strong',
]);

interface Counters {
  foods_seen: number;
  foods_emitted: number;
  names_seen: number;
  names_emitted: number;
  names_dropped_blank: number;
  serving_weights_seen: number;
  serving_weights_emitted: number;
  blank_kcal: number;
  skipped_no_name: number;
  skipped_names_removed: number;
  blocked_over_900_kcal: number;
  blocked_macros_over_105g: number;
  blocked_foods: number;
  dropped_serving_weight_nonpositive: number;
  dropped_serving_weight_blank_unit: number;
  flagged_kcal_macros_disagree: number;
  flagged_dry_values: number;
  zero_kcal: number;
  corrections_blocked: number;
  corrections_values: number;
  names_removed: number;
}

const INITIAL_COUNTS: Counters = {
  foods_seen: 0,
  foods_emitted: 0,
  names_seen: 0,
  names_emitted: 0,
  names_dropped_blank: 0,
  serving_weights_seen: 0,
  serving_weights_emitted: 0,
  blank_kcal: 0,
  skipped_no_name: 0,
  skipped_names_removed: 0,
  blocked_over_900_kcal: 0,
  blocked_macros_over_105g: 0,
  blocked_foods: 0,
  dropped_serving_weight_nonpositive: 0,
  dropped_serving_weight_blank_unit: 0,
  flagged_kcal_macros_disagree: 0,
  flagged_dry_values: 0,
  zero_kcal: 0,
  corrections_blocked: 0,
  corrections_values: 0,
  names_removed: 0,
};

interface FoodRow {
  readonly _id: number;
  readonly food_rank: number | string | null;
  readonly calories: number | string | null;
  readonly protein: number | string | null;
  readonly fats: number | string | null;
  readonly carbs: number | string | null;
  readonly fibre: number | string | null;
}

interface NameRow {
  readonly food_id: number;
  readonly food_name: string;
  readonly canonical_food_name: string;
}

interface WeightRow {
  readonly food_id: number;
  readonly measure_name: string;
  readonly measure_weight: number | string | null;
}

interface NameEntry {
  readonly name: string;
  readonly canonical: string;
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const text = value.trim();
    if (text === '') return null;
    const parsed = Number(text);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function textOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text === '' ? null : text;
}

function groupByFood<T extends {readonly food_id: number}>(
  rows: readonly T[],
): Map<number, T[]> {
  const grouped = new Map<number, T[]>();
  for (const row of rows) {
    const group = grouped.get(row.food_id);
    if (group === undefined) grouped.set(row.food_id, [row]);
    else group.push(row);
  }
  return grouped;
}

function trailingTail(name: string): string | null {
  const index = name.lastIndexOf(',');
  if (index <= 0) return null;
  const tail = name.slice(index + 1).trim();
  return tail === '' ? null : tail;
}

function leadingHead(name: string): string | null {
  const index = name.indexOf(',');
  if (index <= 0) return null;
  const head = name.slice(0, index).trim();
  return head === '' ? null : head;
}

function tailWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9']+/)
    .filter(word => word !== '');
}

function isDescriptorTail(tail: string): boolean {
  const lower = tail.toLowerCase();
  if (NON_BRAND_TAILS.has(lower)) return true;
  const words = tailWords(tail);
  return words.length > 0 && words.every(word => NON_BRAND_TAILS.has(word));
}

function wellFormedTail(tail: string, maxWords: number): boolean {
  return (
    tail.length > 0 &&
    tail.length <= 40 &&
    tail.split(/\s+/).length <= maxWords &&
    !tail.includes('%') &&
    !/^[\d\s.,%+\-()/]+$/.test(tail)
  );
}

function isStrongBrandTail(tail: string): boolean {
  if (!wellFormedTail(tail, 3) || isDescriptorTail(tail)) return false;
  if (!/[A-Z]/.test(tail)) return false;
  const hasLower = /[a-z]/.test(tail);
  if (/[&.\d]/.test(tail)) return true;
  if (/['’]/.test(tail) && tail.split(/\s+/).length <= 2) return true;
  return !hasLower && /[A-Z]{2}/.test(tail);
}

function isStrongBrandHead(head: string): boolean {
  if (/[\d"()%]/.test(head)) return false;
  return isStrongBrandTail(head);
}

function isTitleBrandTail(tail: string): boolean {
  if (!wellFormedTail(tail, 3) || isDescriptorTail(tail)) return false;
  return /^[A-Z]/.test(tail) && /[a-z]/.test(tail);
}

function buildTitleBrands(names: readonly NameRow[]): ReadonlySet<string> {
  const counts = new Map<string, number>();
  const lastFood = new Map<string, number>();
  let commaFoods = 0;
  let previousFood = -1;
  for (const row of names) {
    const name = textOrNull(row.food_name);
    if (name === null) continue;
    const tail = trailingTail(name);
    if (tail === null) continue;
    if (row.food_id !== previousFood) {
      commaFoods++;
      previousFood = row.food_id;
    }
    if (!isTitleBrandTail(tail)) continue;
    const key = tail.toLowerCase();
    if (lastFood.get(key) === row.food_id) continue;
    lastFood.set(key, row.food_id);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const threshold = Math.max(2, Math.ceil(commaFoods / 5000));
  const brands = new Set<string>();
  for (const [key, count] of counts) {
    if (count >= threshold) brands.add(key);
  }
  return brands;
}

function brandFromName(
  name: string,
  titleBrands: ReadonlySet<string>,
): string | null {
  const tail = trailingTail(name);
  if (tail !== null) {
    if (
      isStrongBrandTail(tail) ||
      (isTitleBrandTail(tail) && titleBrands.has(tail.toLowerCase()))
    ) {
      return tail;
    }
  }
  const head = leadingHead(name);
  if (head !== null && isStrongBrandHead(head)) return head;
  return null;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripBrand(name: string, brand: string | null): string {
  if (brand === null) return name.trim();
  const escaped = escapeRegExp(brand);
  let cleaned = name.trim();
  for (const pattern of [
    new RegExp(`^\\s*${escaped}\\s*,\\s*`, 'i'),
    new RegExp(`\\s*,\\s*${escaped}\\s*$`, 'i'),
    new RegExp(`\\s+-\\s*${escaped}\\s*$`, 'i'),
  ]) {
    cleaned = cleaned.replace(pattern, '').trim();
  }
  return cleaned === '' ? name.trim() : cleaned;
}

function uniqueNames(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of names) {
    const name = raw.trim();
    const key = name.toLowerCase();
    if (name === '' || seen.has(key)) continue;
    seen.add(key);
    result.push(name);
  }
  return result;
}

function chooseMainName(entries: readonly NameEntry[]): string {
  const counts = new Map<string, number>();
  const firstIndex = new Map<string, number>();
  entries.forEach((entry, index) => {
    const key = entry.canonical.trim().toLowerCase();
    if (key === '') return;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (!firstIndex.has(key)) firstIndex.set(key, index);
  });
  let chosen: string | null = null;
  let bestCount = 0;
  let bestIndex = Number.POSITIVE_INFINITY;
  for (const [key, count] of counts) {
    const index = firstIndex.get(key) ?? Number.POSITIVE_INFINITY;
    if (count > bestCount || (count === bestCount && index < bestIndex)) {
      chosen = key;
      bestCount = count;
      bestIndex = index;
    }
  }
  if (chosen !== null) {
    const exact = entries.find(
      entry => entry.name.trim().toLowerCase() === chosen,
    );
    if (exact !== undefined) return exact.name.trim();
    const inGroup = entries
      .filter(entry => entry.canonical.trim().toLowerCase() === chosen)
      .map(entry => entry.name.trim());
    if (inGroup.length > 0) {
      return inGroup.reduce((best, name) =>
        name.length < best.length ? name : best,
      );
    }
  }
  return entries[0]?.name.trim() ?? '';
}

// Unknown macros are not 0. Because nutrients are non-negative, a known sum
// over the limit is enough to prove that the full sum is over the limit too.
function knownMacroGrams(nutrients: Nutrients): number {
  let total = 0;
  if (nutrients.protein_g !== null) total += nutrients.protein_g;
  if (nutrients.carbs_g !== null) total += nutrients.carbs_g;
  if (nutrients.fat_g !== null) total += nutrients.fat_g;
  return total;
}

function withoutDryWords(name: string): string {
  return wordsOf(normalizeText(name))
    .filter(word => !DRY_WORDS.has(word))
    .join(' ');
}

function kcalMacrosDisagree(nutrients: Nutrients): boolean {
  const {kcal, protein_g, carbs_g, fat_g} = nutrients;
  if (
    kcal === null ||
    protein_g === null ||
    carbs_g === null ||
    fat_g === null
  ) {
    return false;
  }
  const expected = 4 * protein_g + 4 * carbs_g + 9 * fat_g;
  const tolerance = Math.max(
    KCAL_MACRO_ABSOLUTE_TOLERANCE,
    KCAL_MACRO_RELATIVE_TOLERANCE * kcal,
  );
  return Math.abs(kcal - expected) > tolerance;
}

/** Imports one HealthifyMe SQLite file as catalog foods. */
export class HealthifyImporter implements CatalogImporter {
  readonly source = 'hme';
  private readonly file: string;
  private readonly corrections: Corrections;
  private readonly knownZero: ReadonlySet<string>;
  private readonly dryStaples: ReadonlySet<string>;
  private readonly correctionsFile: string | null;
  private readonly knownZeroFile: string;
  private readonly dryStaplesFile: string;
  private counters: Counters = {...INITIAL_COUNTS};

  constructor(options: {
    readonly file: string;
    readonly corrections?: Corrections;
    readonly knownZero?: readonly string[];
    readonly dryStaples?: readonly string[];
    readonly correctionsFile?: string | null;
    readonly knownZeroFile?: string;
    readonly dryStaplesFile?: string;
  }) {
    this.file = options.file;
    this.corrections = options.corrections ?? {};
    this.knownZero = new Set(
      (options.knownZero ?? [])
        .map(name => name.trim().toLowerCase())
        .filter(name => name !== ''),
    );
    this.dryStaples = new Set((options.dryStaples ?? []).map(normalizeText));
    this.correctionsFile = options.correctionsFile ?? null;
    this.knownZeroFile = options.knownZeroFile ?? DEFAULT_KNOWN_ZERO_FILE;
    this.dryStaplesFile = options.dryStaplesFile ?? DEFAULT_DRY_STAPLES_FILE;
  }

  inputFiles(): readonly InputFile[] {
    const files: InputFile[] = [{name: 'healthify.sqlite', path: this.file}];
    if (this.correctionsFile !== null) {
      files.push({name: 'corrections.yaml', path: this.correctionsFile});
    }
    files.push(
      {name: 'known_zero.yaml', path: this.knownZeroFile},
      {name: 'dry_staples.yaml', path: this.dryStaplesFile},
    );
    return files;
  }

  *foods(): Iterable<CatalogFood> {
    this.counters = {...INITIAL_COUNTS};
    const db = this.openDatabase();
    try {
      const foodRows = db
        .prepare(
          `SELECT _id, food_rank, calories, protein, fats, carbs, fibre
           FROM foods ORDER BY _id`,
        )
        .all() as FoodRow[];
      const nameRows = db
        .prepare(
          `SELECT food_id, food_name, canonical_food_name
           FROM foodnames_v2 ORDER BY food_id, _id`,
        )
        .all() as NameRow[];
      const weightRows = db
        .prepare(
          `SELECT food_id, measure_name, measure_weight
           FROM foodmeasuretoweightmaps
           ORDER BY food_id, measure_rank, _id`,
        )
        .all() as WeightRow[];

      const namesByFood = groupByFood(nameRows);
      const titleBrands = buildTitleBrands(nameRows);
      this.counters.foods_seen = foodRows.length;
      this.counters.names_seen = nameRows.length;
      this.counters.names_dropped_blank = nameRows.filter(
        row => textOrNull(row.food_name) === null,
      ).length;
      this.counters.serving_weights_seen = weightRows.length;

      const weightsByFood = new Map<number, ServingWeight[]>();
      for (const weightRow of weightRows) {
        const grams = numberOrNull(weightRow.measure_weight);
        const unit = textOrNull(weightRow.measure_name);
        if (grams === null || grams <= 0) {
          this.counters.dropped_serving_weight_nonpositive++;
          continue;
        }
        if (unit === null) {
          this.counters.dropped_serving_weight_blank_unit++;
          continue;
        }
        const list = weightsByFood.get(weightRow.food_id);
        if (list === undefined) {
          weightsByFood.set(weightRow.food_id, [{unit, grams}]);
        } else {
          list.push({unit, grams});
        }
      }

      for (const row of foodRows) {
        if (numberOrNull(row.calories) === null) this.counters.blank_kcal++;
        const food = this.importFood(
          row,
          namesByFood.get(row._id) ?? [],
          weightsByFood.get(row._id) ?? [],
          titleBrands,
        );
        if (food === null) continue;
        this.counters.foods_emitted++;
        if (food.blocked) this.counters.blocked_foods++;
        this.counters.names_emitted += 1 + food.aliases.length;
        this.counters.serving_weights_emitted += food.serving_weights.length;
        yield food;
      }
    } finally {
      db.close();
    }
  }

  counts(): ImportCounts {
    return {...this.counters};
  }

  private openDatabase(): Database.Database {
    if (!fs.existsSync(this.file)) {
      throw new Error(
        `The Healthify database file "${this.file}" does not exist. Give a path to an existing Healthify database file.`,
      );
    }
    let db: Database.Database;
    try {
      db = new Database(this.file, {readonly: true, fileMustExist: true});
    } catch (error) {
      throw new Error(
        `The file "${this.file}" is not a SQLite database file. Give a path to an existing Healthify database file.`,
        {cause: error},
      );
    }
    let rows: Array<{name: string}>;
    try {
      rows = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{name: string}>;
    } catch (error) {
      db.close();
      throw new Error(
        `The file "${this.file}" is not a SQLite database file. Give a path to an existing Healthify database file.`,
        {cause: error},
      );
    }
    const names = new Set(rows.map(row => row.name.toLowerCase()));
    const missing = REQUIRED_TABLES.filter(table => !names.has(table));
    if (missing.length > 0) {
      db.close();
      throw new Error(
        `The file "${this.file}" does not have the expected tables. It is missing ${missing.join(', ')}. Use a Healthify database file.`,
      );
    }
    return db;
  }

  private importFood(
    row: FoodRow,
    nameRows: readonly NameRow[],
    weightRows: readonly ServingWeight[],
    titleBrands: ReadonlySet<string>,
  ): CatalogFood | null {
    const entries: NameEntry[] = [];
    for (const nameRow of nameRows) {
      const name = textOrNull(nameRow.food_name);
      if (name === null) continue;
      entries.push({
        name,
        canonical: textOrNull(nameRow.canonical_food_name) ?? '',
      });
    }
    if (entries.length === 0) {
      this.counters.skipped_no_name++;
      return null;
    }

    const foodKey = `hme:${row._id}`;
    const correction = this.corrections[foodKey];
    let blocked = correction?.block === true;
    if (blocked) this.counters.corrections_blocked++;
    if (correction?.values !== undefined) this.counters.corrections_values++;

    let keptEntries = entries;
    if (correction?.remove_names !== undefined) {
      const remove = new Set(
        correction.remove_names.map(name => name.trim().toLowerCase()),
      );
      keptEntries = entries.filter(
        entry => !remove.has(entry.name.trim().toLowerCase()),
      );
      this.counters.names_removed += entries.length - keptEntries.length;
      if (keptEntries.length === 0) {
        this.counters.skipped_names_removed++;
        return null;
      }
    }

    const rawKcal = numberOrNull(row.calories);
    let nutrients: Nutrients = {
      kcal: rawKcal,
      protein_g: numberOrNull(row.protein),
      carbs_g: numberOrNull(row.carbs),
      fat_g: numberOrNull(row.fats),
      fibre_g: numberOrNull(row.fibre),
      sugar_g: null,
      sodium_mg: null,
      micros: {},
    };
    if (correction?.values !== undefined) {
      nutrients = withNutrients(nutrients, correction.values);
    }

    const mainSource = chooseMainName(keptEntries);
    const orderedNames = uniqueNames([
      mainSource,
      ...keptEntries.map(entry => entry.name),
    ]);
    let brand: string | null = null;
    for (const name of orderedNames) {
      brand = brandFromName(name, titleBrands);
      if (brand !== null) break;
    }
    const cleanedNames = uniqueNames(
      orderedNames.map(name => stripBrand(name, brand)),
    );
    const name = cleanedNames[0] ?? mainSource;
    const aliases = cleanedNames.slice(1);

    if (
      nutrients.kcal === null &&
      [name, ...aliases].some(candidate =>
        this.knownZero.has(candidate.trim().toLowerCase()),
      )
    ) {
      nutrients = {...nutrients, kcal: 0};
      this.counters.zero_kcal++;
    }

    const flags: string[] = [];
    if (kcalMacrosDisagree(nutrients)) {
      flags.push('kcal_macros_disagree');
      this.counters.flagged_kcal_macros_disagree++;
    }

    if (
      nutrients.kcal !== null &&
      nutrients.kcal >= MIN_DRY_KCAL &&
      (nutrients.fat_g === null || nutrients.fat_g <= MAX_DRY_FAT_GRAMS) &&
      [name, ...aliases].some(n => this.dryStaples.has(withoutDryWords(n)))
    ) {
      flags.push('dry_values');
      this.counters.flagged_dry_values++;
    }

    if (nutrients.kcal !== null && nutrients.kcal > MAX_KCAL) {
      blocked = true;
      this.counters.blocked_over_900_kcal++;
    }
    if (knownMacroGrams(nutrients) > MAX_MACRO_GRAMS) {
      blocked = true;
      this.counters.blocked_macros_over_105g++;
    }

    return {
      food_key: foodKey,
      name,
      aliases,
      brand,
      rank: numberOrNull(row.food_rank),
      nutrients,
      serving_weights: [...weightRows],
      flags,
      blocked,
    };
  }
}
