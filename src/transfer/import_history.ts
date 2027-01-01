/** @fileoverview Imports old food-history CSV rows into `main.db`. */
import type Database from 'better-sqlite3';
import {MEALS, eatenAtSchema, foodKeySchema} from '../schemas/common.ts';
import type {Meal, Nutrients} from '../schemas/common.ts';
import {CrumbError} from '../core/contracts/errors.ts';
import {DEFAULT_SETTINGS} from '../core/contracts/platform.ts';
import type {Clock} from '../core/contracts/platform.ts';
import {ClockDayRules} from '../core/day/day_rules.ts';
import {newId} from '../core/db/ids.ts';
import {writeEntry} from '../core/log/entry_writes.ts';
import {withPartial} from '../core/nutrition/nutrients.ts';
import {SqliteSettingsService} from '../core/settings/settings_service.ts';
import {hasPhrase} from '../core/text/match.ts';
import {normalizeText} from '../core/text/normalize.ts';
import {readCsv} from './csv.ts';

const REQUIRED_COLUMNS = ['date', 'meal', 'name', 'record_id'] as const;
const MACRO_KEYS: readonly (keyof MacroTotals)[] = [
  'kcal',
  'protein',
  'carbs',
  'fat',
];

/** The four totals that the import report compares. */
export interface MacroTotals {
  readonly kcal: number | null;
  readonly protein: number | null;
  readonly carbs: number | null;
  readonly fat: number | null;
}

/** One row that could not be imported. */
export interface BadRow {
  /** CSV row number, counting the header as row 1. */
  readonly row: number;
  readonly reason: string;
}

/** Totals of one day before the import and after it. */
export interface DayTotals {
  readonly date: string;
  readonly before: MacroTotals;
  readonly after: MacroTotals;
}

/** What an import did, with no food names. */
export interface ImportReport {
  readonly rows: number;
  readonly added: number;
  readonly already_there: number;
  /** The number of existing rows that got an `eaten_at` time. */
  readonly times_filled: number;
  readonly bad_rows: readonly BadRow[];
  readonly day_totals: readonly DayTotals[];
}

/** Options of `importHistory`. */
export interface ImportHistoryOptions {
  readonly db: Database.Database;
  readonly csv: string;
  readonly clock: Clock;
  /** Skip bad rows instead of leaving every row unwritten. */
  readonly skipBad?: boolean;
  /** Give rows that exist the file time, if they have no exact time. */
  readonly fillTimes?: boolean;
  /** The time zone of the server. It gives the usual time of a meal. */
  readonly timezone?: string;
}

interface ImportEntry {
  readonly foodDay: string;
  readonly meal: Meal;
  readonly name: string;
  readonly amount: number | null;
  readonly unit: string | null;
  readonly grams: number | null;
  readonly nutrients: Nutrients;
  readonly foodKey: string | null;
  readonly exactWords: string | null;
  readonly flags: readonly string[];
  readonly recordId: string;
  readonly eatenAt: string | null;
  readonly importKey: string;
}

interface DayContribution {
  readonly date: string;
  readonly macros: MacroTotals;
}

interface DbMacroRow {
  readonly kcal: number | null;
  readonly protein_g: number | null;
  readonly carbs_g: number | null;
  readonly fat_g: number | null;
}

interface ExistingRow {
  readonly id: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function emptyMacros(): MacroTotals {
  return {kcal: null, protein: null, carbs: null, fat: null};
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function addMacros(left: MacroTotals, right: MacroTotals): MacroTotals {
  const result: {
    kcal: number | null;
    protein: number | null;
    carbs: number | null;
    fat: number | null;
  } = {...left};
  for (const key of MACRO_KEYS) {
    const value = right[key];
    if (value !== null) result[key] = round((result[key] ?? 0) + value);
  }
  return result;
}

function sumKnown(values: readonly (number | null)[]): number | null {
  let total: number | null = null;
  for (const value of values) {
    if (value !== null) total = round((total ?? 0) + value);
  }
  return total;
}

function sameMacros(left: MacroTotals, right: MacroTotals): boolean {
  return MACRO_KEYS.every(key => left[key] === right[key]);
}

function isFoodDay(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return false;
  const year = Number(match[1] ?? '');
  const month = Number(match[2] ?? '');
  const day = Number(match[3] ?? '');
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function parseMeal(value: string): Meal | null {
  const normalized = value.trim().toLowerCase();
  return MEALS.find(meal => meal === normalized) ?? null;
}

function parseNullableNumber(value: string): number | null | undefined {
  const text = value.trim();
  if (text === '') return null;
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) {
    return undefined;
  }
  const number = Number(text);
  if (!Number.isFinite(number)) return undefined;
  return number === 0 ? 0 : number;
}

function parseOptionalNumber(
  value: string,
  label: string,
  positive: boolean,
  reasons: string[],
): number | null {
  const parsed = parseNullableNumber(value);
  if (parsed === undefined) {
    reasons.push(`${label} must be a number or blank`);
    return null;
  }
  if (parsed === null) return null;
  if (positive && parsed <= 0) {
    reasons.push(`${label} must be positive or blank`);
    return null;
  }
  if (!positive && parsed < 0) {
    reasons.push(`${label} must be non-negative or blank`);
    return null;
  }
  return parsed;
}

function parseStringList(value: string): string[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return parsePythonStringList(value);
  }
  if (!Array.isArray(parsed) || parsed.some(item => typeof item !== 'string')) {
    return null;
  }
  return parsed as string[];
}

function parsePythonStringList(text: string): string[] | null {
  let index = 0;
  const skipSpace = (): void => {
    while (index < text.length && /\s/.test(text.charAt(index))) index++;
  };
  skipSpace();
  if (text.charAt(index) !== '[') return null;
  index++;
  const result: string[] = [];
  skipSpace();
  if (text.charAt(index) === ']') {
    index++;
    skipSpace();
    return index === text.length ? result : null;
  }

  for (;;) {
    skipSpace();
    const quote = text.charAt(index);
    if (quote !== '"' && quote !== "'") return null;
    index++;
    let value = '';
    let closed = false;
    while (index < text.length) {
      const char = text.charAt(index);
      if (char === '\\') {
        index++;
        if (index >= text.length) return null;
        const escaped = text.charAt(index);
        if (escaped === 'n') value += '\n';
        else if (escaped === 'r') value += '\r';
        else if (escaped === 't') value += '\t';
        else if (escaped === 'b') value += '\b';
        else if (escaped === 'f') value += '\f';
        else if (escaped === 'u' || escaped === 'x') {
          const width = escaped === 'u' ? 4 : 2;
          const hex = text.slice(index + 1, index + 1 + width);
          if (!new RegExp(`^[0-9a-fA-F]{${width}}$`).test(hex)) return null;
          value += String.fromCharCode(Number.parseInt(hex, 16));
          index += width;
        } else {
          value += escaped;
        }
        index++;
        continue;
      }
      if (char === quote) {
        closed = true;
        index++;
        break;
      }
      if (char === '\n' || char === '\r') return null;
      value += char;
      index++;
    }
    if (!closed) return null;
    result.push(value);
    skipSpace();
    const next = text.charAt(index);
    if (next === ',') {
      index++;
      skipSpace();
      if (text.charAt(index) === ']') {
        index++;
        skipSpace();
        return index === text.length ? result : null;
      }
      continue;
    }
    if (next === ']') {
      index++;
      skipSpace();
      return index === text.length ? result : null;
    }
    return null;
  }
}

/** Reads a cell with a list of texts. An empty cell is an empty list. */
function parseListCell(value: string): string[] | null {
  const text = value.trim();
  if (text === '') return [];
  return parseStringList(text);
}

function parseMicros(value: string): Record<string, number> | null {
  const text = value.trim();
  if (text === '') return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const micros: Record<string, number> = {};
  for (const [key, item] of Object.entries(parsed)) {
    if (typeof item !== 'number' || !Number.isFinite(item) || item < 0) {
      return null;
    }
    micros[key] = item;
  }
  return micros;
}

function foodKeyFromRef(value: string): string | null {
  const text = value.trim();
  return foodKeySchema.safeParse(text).success ? text : null;
}

function withBrand(name: string, brand: string): string {
  if (brand === '' || normalizeText(brand) === '') return name;
  return hasPhrase(name, brand) ? name : `${name}, ${brand}`;
}

function addFlag(flags: readonly string[], flag: string): string[] {
  return flags.includes(flag) ? [...flags] : [...flags, flag];
}

function buildHeaderMap(header: readonly string[]): Map<string, number> {
  const map = new Map<string, number>();
  header.forEach((name, index) => {
    if (map.has(name)) {
      throw new CrumbError(
        'invalid_input',
        `CSV header has more than one "${name}" column.`,
      );
    }
    map.set(name, index);
  });
  const missing = REQUIRED_COLUMNS.filter(name => !map.has(name));
  if (missing.length > 0) {
    throw new CrumbError(
      'invalid_input',
      `CSV is missing required columns: ${missing.join(', ')}.`,
    );
  }
  return map;
}

function cell(
  row: readonly string[],
  columns: Map<string, number>,
  name: string,
): string {
  const index = columns.get(name);
  return index === undefined ? '' : (row[index] ?? '');
}

interface RowIdentity {
  readonly foodDay: string | null;
  readonly meal: Meal | null;
  readonly name: string;
  readonly recordId: string;
}

interface RowMeasures {
  readonly amount: number | null;
  readonly unit: string | null;
  readonly grams: number | null;
  readonly kcal: number | null;
  readonly protein: number | null;
  readonly carbs: number | null;
  readonly fat: number | null;
  readonly fibre: number | null;
  readonly sugar: number | null;
  readonly sodium: number | null;
}

interface RowMetadata {
  readonly flags: string[] | null;
  readonly micros: Record<string, number> | null;
  readonly partial: string[] | null;
  readonly foodKey: string | null;
  readonly exactWords: string | null;
}

function parseIdentity(
  row: readonly string[],
  columns: Map<string, number>,
  reasons: string[],
  seenRecords: Set<string>,
): RowIdentity {
  const dateText = cell(row, columns, 'date').trim();
  let foodDay: string | null = null;
  if (!isFoodDay(dateText)) {
    reasons.push('date must be a valid YYYY-MM-DD food day');
  } else {
    foodDay = dateText;
  }

  const meal = parseMeal(cell(row, columns, 'meal'));
  if (meal === null) {
    reasons.push('meal must be breakfast, lunch, snack or dinner');
  }

  const rawName = cell(row, columns, 'name').trim();
  if (rawName === '') reasons.push('name is required');
  const brand = cell(row, columns, 'brand').trim();
  const name = rawName === '' ? '' : withBrand(rawName, brand);

  const recordId = cell(row, columns, 'record_id').trim();
  if (recordId === '') {
    reasons.push('record_id is required');
  } else if (seenRecords.has(recordId)) {
    reasons.push('record_id is repeated');
  } else {
    seenRecords.add(recordId);
  }

  return {foodDay, meal, name, recordId};
}

function parseMeasures(
  row: readonly string[],
  columns: Map<string, number>,
  reasons: string[],
): RowMeasures {
  const amount = parseOptionalNumber(
    cell(row, columns, 'quantity'),
    'quantity',
    true,
    reasons,
  );
  const unitText = cell(row, columns, 'unit').trim();
  const unit = unitText === '' ? null : unitText;
  const grams = parseOptionalNumber(
    cell(row, columns, 'grams'),
    'grams',
    true,
    reasons,
  );
  const macros = (
    ['kcal', 'protein', 'carbs', 'fat', 'fibre', 'sugar', 'sodium'] as const
  ).map(column =>
    parseOptionalNumber(cell(row, columns, column), column, false, reasons),
  );
  const [kcal = null, protein = null, carbs = null, fat = null] = macros;
  return {
    amount,
    unit,
    grams,
    kcal,
    protein,
    carbs,
    fat,
    fibre: macros[4] ?? null,
    sugar: macros[5] ?? null,
    sodium: macros[6] ?? null,
  };
}

function parseMetadata(
  row: readonly string[],
  columns: Map<string, number>,
  reasons: string[],
): RowMetadata {
  const parsedFlags = parseListCell(cell(row, columns, 'flags'));
  if (parsedFlags === null) {
    reasons.push('flags must be a list of strings');
  }
  const micros = parseMicros(cell(row, columns, 'micros'));
  if (micros === null) {
    reasons.push('micros must be a JSON object of non-negative numbers');
  }
  const partial = parseListCell(cell(row, columns, 'partial'));
  if (partial === null) reasons.push('partial must be a list of strings');
  const oldSource = cell(row, columns, 'source').trim();
  const flags =
    parsedFlags === null
      ? null
      : oldSource === ''
        ? parsedFlags
        : addFlag(parsedFlags, `from:${oldSource}`);

  const wordsText = cell(row, columns, 'words');
  const itemWordsText = cell(row, columns, 'item_words');
  const exactWords =
    wordsText.trim() !== ''
      ? wordsText
      : itemWordsText.trim() !== ''
        ? itemWordsText
        : null;
  return {
    flags,
    micros,
    partial,
    foodKey: foodKeyFromRef(cell(row, columns, 'food_ref')),
    exactWords,
  };
}

function parseEatenAt(
  row: readonly string[],
  columns: Map<string, number>,
  reasons: string[],
): string | null {
  const text = cell(row, columns, 'eaten_at').trim();
  // A usual time in an export is not a known time, so it does not come back.
  const assumed = cell(row, columns, 'time_assumed').trim() === 'true';
  if (text === '' || assumed) return null;
  if (!eatenAtSchema.safeParse(text).success) {
    reasons.push('eaten_at must be an ISO 8601 time with an offset');
    return null;
  }
  return text;
}

function parseRow(
  row: readonly string[],
  rowNumber: number,
  columns: Map<string, number>,
  seenRecords: Set<string>,
): {
  entry: ImportEntry | null;
  bad: BadRow | null;
  contribution: DayContribution | null;
} {
  const reasons: string[] = [];
  if (row.length > columns.size) {
    reasons.push(`row has ${row.length} columns, not ${columns.size}`);
  }
  const identity = parseIdentity(row, columns, reasons, seenRecords);
  const measures = parseMeasures(row, columns, reasons);
  const metadata = parseMetadata(row, columns, reasons);
  const eatenAt = parseEatenAt(row, columns, reasons);
  const contribution: DayContribution | null =
    identity.foodDay === null
      ? null
      : {
          date: identity.foodDay,
          macros: {
            kcal: measures.kcal,
            protein: measures.protein,
            carbs: measures.carbs,
            fat: measures.fat,
          },
        };

  if (
    reasons.length > 0 ||
    identity.foodDay === null ||
    identity.meal === null ||
    identity.name === '' ||
    metadata.micros === null ||
    metadata.partial === null ||
    metadata.flags === null ||
    identity.recordId === ''
  ) {
    return {
      entry: null,
      bad: {row: rowNumber, reason: reasons.join('; ')},
      contribution,
    };
  }

  return {
    entry: {
      foodDay: identity.foodDay,
      meal: identity.meal,
      name: identity.name,
      amount: measures.amount,
      unit: measures.unit,
      grams: measures.grams,
      nutrients: withPartial(
        {
          kcal: measures.kcal,
          protein_g: measures.protein,
          carbs_g: measures.carbs,
          fat_g: measures.fat,
          fibre_g: measures.fibre,
          sugar_g: measures.sugar,
          sodium_mg: measures.sodium,
          micros: metadata.micros,
        },
        metadata.partial,
      ),
      foodKey: metadata.foodKey,
      exactWords: metadata.exactWords,
      flags: metadata.flags,
      recordId: identity.recordId,
      eatenAt,
      importKey: `history:${identity.recordId}`,
    },
    bad: null,
    contribution,
  };
}

function collectDayTotals(
  contributions: readonly DayContribution[],
  db: Database.Database,
): DayTotals[] {
  const beforeByDate = new Map<string, MacroTotals>();
  for (const item of contributions) {
    const current = beforeByDate.get(item.date) ?? emptyMacros();
    beforeByDate.set(item.date, addMacros(current, item.macros));
  }
  const select = db.prepare(
    `SELECT kcal, protein_g, carbs_g, fat_g
     FROM log_entries
     WHERE food_day = ? AND deleted_at IS NULL`,
  );
  const result: DayTotals[] = [];
  for (const date of [...beforeByDate.keys()].sort()) {
    const rows = select.all(date) as DbMacroRow[];
    const after: MacroTotals = {
      kcal: sumKnown(rows.map(row => row.kcal)),
      protein: sumKnown(rows.map(row => row.protein_g)),
      carbs: sumKnown(rows.map(row => row.carbs_g)),
      fat: sumKnown(rows.map(row => row.fat_g)),
    };
    const before = beforeByDate.get(date) ?? emptyMacros();
    if (!sameMacros(before, after)) result.push({date, before, after});
  }
  return result;
}

/**
 * Imports old food-history rows into `main.db` in one transaction. The import
 * leaves a row untouched when its `entry:` ID or `import_key` exists. A new
 * row without a CSV time gets the usual time of its meal.
 *
 * With `fillTimes`, an existing live row with a usual time or no time gets the
 * CSV time. Crumb keeps the old version.
 *
 * The report lists bad rows. Unless `skipBad` is set, the import writes no row
 * when any row is bad.
 */
export function importHistory(options: ImportHistoryOptions): ImportReport {
  let table: string[][];
  try {
    table = readCsv(options.csv);
  } catch (error) {
    throw new CrumbError(
      'invalid_input',
      `CSV could not be read: ${errorMessage(error)}`,
    );
  }
  const header = table[0];
  if (header === undefined) {
    throw new CrumbError('invalid_input', 'CSV has no header row.');
  }
  const columns = buildHeaderMap(header);

  const entries: ImportEntry[] = [];
  const badRows: BadRow[] = [];
  const contributions: DayContribution[] = [];
  const seenRecords = new Set<string>();
  let rows = 0;

  for (let index = 1; index < table.length; index++) {
    const row = table[index] ?? [];
    if (row.every(value => value.trim() === '')) continue;
    rows++;
    const parsed = parseRow(row, index + 1, columns, seenRecords);
    if (parsed.entry !== null) entries.push(parsed.entry);
    if (parsed.bad !== null) badRows.push(parsed.bad);
    if (parsed.contribution !== null) contributions.push(parsed.contribution);
  }

  const now = options.clock.now().toISOString();
  const insert = options.db.prepare(
    `INSERT INTO log_entries (
       id, food_day, eaten_at, meal, name, amount, unit, grams,
       kcal, protein_g, carbs_g, fat_g, fibre_g, sugar_g, sodium_mg,
       micros_json, partial_json, food_key, source, exact_words, flags_json, import_key,
       created_at, updated_at, deleted_at, time_assumed
     ) VALUES (
       ?, ?, ?, ?, ?, ?, ?, ?,
       ?, ?, ?, ?, ?, ?, ?,
       ?, ?, ?, 'import', ?, ?, ?,
       ?, ?, NULL, ?
     )`,
  );
  const selectById = options.db.prepare(
    'SELECT id FROM log_entries WHERE id = ?',
  );
  const selectByImportKey = options.db.prepare(
    'SELECT id FROM log_entries WHERE import_key = ?',
  );
  const selectFillable = options.db.prepare(
    `SELECT id FROM log_entries
     WHERE id = ? AND food_day = ? AND deleted_at IS NULL
       AND (eaten_at IS NULL OR time_assumed = 1)`,
  );
  const rules = new ClockDayRules(
    options.clock,
    options.timezone ?? DEFAULT_SETTINGS.timezone,
    new SqliteSettingsService(options.db, options.clock),
  );

  return options.db.transaction(() => {
    let added = 0;
    let alreadyThere = 0;
    let timesFilled = 0;
    const findExisting = (entry: ImportEntry): ExistingRow | null => {
      if (entry.recordId.startsWith('entry:')) {
        const byId = selectById.get(entry.recordId) as ExistingRow | undefined;
        if (byId !== undefined) return byId;
      }
      const byKey = selectByImportKey.get(entry.importKey) as
        ExistingRow | undefined;
      return byKey ?? null;
    };
    const fillTime = (entry: ImportEntry, existing: ExistingRow): void => {
      if (options.fillTimes !== true || entry.eatenAt === null) return;
      // The user can move an entry. The time of the file is for the old day.
      if (selectFillable.get(existing.id, entry.foodDay) === undefined) return;
      writeEntry(options.db, {
        table: 'log_entries',
        id: existing.id,
        set: {eaten_at: entry.eatenAt, time_assumed: 0},
        now,
      });
      timesFilled++;
    };
    const blocked = badRows.length > 0 && options.skipBad !== true;
    if (blocked) {
      for (const entry of entries) {
        if (findExisting(entry) !== null) alreadyThere++;
      }
    } else {
      for (const entry of entries) {
        const existing = findExisting(entry);
        if (existing !== null) {
          alreadyThere++;
          fillTime(entry, existing);
          continue;
        }
        insert.run(
          newId('entry'),
          entry.foodDay,
          entry.eatenAt ?? rules.usualTime(entry.foodDay, entry.meal),
          entry.meal,
          entry.name,
          entry.amount,
          entry.unit,
          entry.grams,
          entry.nutrients.kcal,
          entry.nutrients.protein_g,
          entry.nutrients.carbs_g,
          entry.nutrients.fat_g,
          entry.nutrients.fibre_g,
          entry.nutrients.sugar_g,
          entry.nutrients.sodium_mg,
          JSON.stringify(entry.nutrients.micros),
          JSON.stringify(entry.nutrients.partial ?? []),
          entry.foodKey,
          entry.exactWords,
          JSON.stringify(entry.flags),
          entry.importKey,
          now,
          now,
          entry.eatenAt === null ? 1 : 0,
        );
        added++;
      }
    }
    return {
      rows,
      added,
      already_there: alreadyThere,
      times_filled: timesFilled,
      bad_rows: badRows,
      day_totals: collectDayTotals(contributions, options.db),
    };
  })();
}
