import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import {describe, expect, it} from 'vitest';
import {FIXED_NOW, FixedClock, memoryMain} from '../../tests/fixtures/core.ts';
import {CrumbError} from '../core/contracts/errors.ts';
import {writeCsv} from './csv.ts';
import {exportAll} from './export.ts';
import {importHistory} from './import_history.ts';

const HEADER = [
  'date',
  'meal',
  'name',
  'brand',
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
  'server_id',
  'ledger_ref',
  'words',
  'item_words',
  'dm',
  'confidence',
  'alt_name',
  'alt_kcal',
  'origin',
  'eaten_at',
] as const;

type Column = (typeof HEADER)[number];

function dataRow(values: Partial<Record<Column, string>> = {}): string[] {
  return HEADER.map(column => values[column] ?? '');
}

function csvOf(rows: readonly (readonly string[])[]): string {
  return writeCsv([HEADER, ...rows]);
}

interface SavedRow {
  readonly id: string;
  readonly food_day: string;
  readonly eaten_at: string | null;
  readonly meal: string;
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
  readonly food_key: string | null;
  readonly source: string;
  readonly exact_words: string | null;
  readonly flags_json: string;
  readonly import_key: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly deleted_at: string | null;
}

const SELECT_SAVED = `SELECT id, food_day, eaten_at, meal, name, amount, unit,
  grams, kcal, protein_g, carbs_g, fat_g, fibre_g, sugar_g, sodium_mg,
  micros_json, food_key, source, exact_words, flags_json, import_key,
  created_at, updated_at, deleted_at
  FROM log_entries ORDER BY rowid`;

function savedRows(db: Database.Database): SavedRow[] {
  return db.prepare(SELECT_SAVED).all() as SavedRow[];
}

function onlyRow(db: Database.Database): SavedRow {
  const rows = savedRows(db);
  expect(rows).toHaveLength(1);
  const row = rows[0];
  if (row === undefined) throw new Error('expected a saved row');
  return row;
}

function validRecord(
  recordId: string,
  changes: Partial<Record<Column, string>> = {},
): string[] {
  return dataRow({
    date: '2026-12-27',
    meal: 'lunch',
    name: 'Dal Tadka',
    quantity: '1',
    unit: 'katori',
    grams: '150',
    kcal: '250',
    protein: '12',
    carbs: '30',
    fat: '8',
    fibre: '4',
    sugar: '3',
    sodium: '500',
    source: 'demo',
    food_ref: 'demo:29',
    record_id: recordId,
    ...changes,
  });
}

function snapshotTables(db: Database.Database): Record<string, unknown[]> {
  const tables = db
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
       ORDER BY name`,
    )
    .all() as {name: string}[];
  const snapshot: Record<string, unknown[]> = {};
  for (const table of tables) {
    snapshot[table.name] = db
      .prepare(
        `SELECT rowid AS crumb_rowid, * FROM "${table.name}" ORDER BY rowid`,
      )
      .all();
  }
  return snapshot;
}

function savedRowByImportKey(
  db: Database.Database,
  importKey: string,
): SavedRow {
  const row = savedRows(db).find(item => item.import_key === importKey);
  if (row === undefined) throw new Error('expected a saved row');
  return row;
}

function dayMacroTotals(db: Database.Database): unknown[] {
  return db
    .prepare(
      `SELECT food_day, SUM(kcal) AS kcal, SUM(protein_g) AS protein,
         SUM(carbs_g) AS carbs, SUM(fat_g) AS fat
       FROM log_entries
       WHERE deleted_at IS NULL
       GROUP BY food_day
       ORDER BY food_day`,
    )
    .all();
}

function withTempDir<T>(run: (dir: string) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crumb-import-'));
  try {
    return run(dir);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
}

function mixedExportSource(): Database.Database {
  const db = memoryMain();
  const report = importHistory({
    db,
    csv: csvOf([
      validRecord('export-1', {
        name: 'Dal One',
        eaten_at: '2026-12-27T08:00:00+05:30',
        kcal: '250',
        protein: '12',
        carbs: '30',
        fat: '8',
      }),
      validRecord('export-2', {
        name: 'Roti Two',
        eaten_at: '',
        kcal: '',
        protein: '',
        carbs: '30',
        fat: '',
      }),
      validRecord('export-3', {
        name: 'Rice Three',
        eaten_at: '2026-12-28T01:30:00Z',
        kcal: '100',
        protein: '5',
        carbs: '',
        fat: '',
      }),
    ]),
    clock: new FixedClock(),
  });
  if (report.added !== 3) throw new Error('expected three imported rows');
  db.prepare(
    "UPDATE log_entries SET import_key = NULL WHERE import_key = 'history:export-2'",
  ).run();
  return db;
}

function insertManual(
  db: Database.Database,
  id: string,
  values: {kcal: number | null; protein: number | null},
): void {
  db.prepare(
    `INSERT INTO log_entries
       (id, food_day, eaten_at, meal, name, amount, unit, grams, kcal,
        protein_g, carbs_g, fat_g, fibre_g, sugar_g, sodium_mg, micros_json,
        food_key, source, exact_words, flags_json, created_at, updated_at)
     VALUES (?, '2026-12-27', NULL, 'lunch', 'Other food', 1, 'serving', NULL,
       ?, ?, NULL, NULL, NULL, NULL, NULL, '{}', NULL, 'stated', NULL, '[]', ?, ?)`,
  ).run(
    id,
    values.kcal,
    values.protein,
    new Date(FIXED_NOW).toISOString(),
    new Date(FIXED_NOW).toISOString(),
  );
}

describe('importHistory field mapping', () => {
  it('maps the old row, keeps nulls, joins brand, keeps food keys and adds flags', () => {
    const db = memoryMain();
    const clock = new FixedClock();
    const csv = csvOf([
      dataRow({
        date: '2026-12-27',
        meal: 'lunch',
        name: 'Dal\u00a0Tadka',
        brand: 'Homemade',
        quantity: '1.5',
        unit: 'katori',
        grams: '150',
        kcal: '250',
        protein: '12',
        carbs: '30',
        fat: '8',
        fibre: '4',
        sugar: '3',
        sodium: '500',
        source: 'demo',
        food_ref: 'demo:29',
        flags: "['macro_mismatch']",
        record_id: 'old-1',
        micros: '{"iron_mg":2.5}',
        server_id: 'srv-9',
        words: '2 dal tadka',
        item_words: 'dal tadka',
        origin: 'phone',
      }),
    ]);

    const report = importHistory({db, csv, clock});
    const row = onlyRow(db);
    const now = new Date(FIXED_NOW).toISOString();

    expect(report).toEqual({
      rows: 1,
      added: 1,
      already_there: 0,
      times_filled: 0,
      bad_rows: [],
      day_totals: [],
    });
    expect(row.id).toMatch(/^entry:[a-z0-9]{10}$/);
    expect(row.food_day).toBe('2026-12-27');
    // The usual lunch time, 13:30, is later than now.
    expect(row.eaten_at).toBe('2026-12-27T13:05:00+05:30');
    expect(row.meal).toBe('lunch');
    expect(row.name).toBe('Dal\u00a0Tadka, Homemade');
    expect(row.amount).toBe(1.5);
    expect(row.unit).toBe('katori');
    expect(row.grams).toBe(150);
    expect(row.kcal).toBe(250);
    expect(row.protein_g).toBe(12);
    expect(row.carbs_g).toBe(30);
    expect(row.fat_g).toBe(8);
    expect(row.fibre_g).toBe(4);
    expect(row.sugar_g).toBe(3);
    expect(row.sodium_mg).toBe(500);
    expect(row.micros_json).toBe('{"iron_mg":2.5}');
    expect(row.food_key).toBe('demo:29');
    expect(row.source).toBe('import');
    expect(row.exact_words).toBe('2 dal tadka');
    expect(JSON.parse(row.flags_json)).toEqual(['macro_mismatch', 'from:demo']);
    expect(row.import_key).toBe('history:old-1');
    expect(row.created_at).toBe(now);
    expect(row.updated_at).toBe(now);
    expect(row.deleted_at).toBeNull();
  });

  it('does not add the brand again when it is already in the name', () => {
    const db = memoryMain();
    const csv = csvOf([
      dataRow({
        date: '2026-12-27',
        meal: 'breakfast',
        name: 'Chai',
        brand: 'Blue Tokai',
        record_id: 'brand-1',
      }),
      dataRow({
        date: '2026-12-27',
        meal: 'breakfast',
        name: 'Chai, Blue Tokai',
        brand: 'Blue Tokai',
        record_id: 'brand-2',
      }),
      dataRow({
        date: '2026-12-27',
        meal: 'breakfast',
        name: 'Blue Tokai Chai',
        brand: 'Blue Tokai',
        record_id: 'brand-3',
      }),
    ]);
    importHistory({db, csv, clock: new FixedClock()});
    expect(savedRows(db).map(row => row.name)).toEqual([
      'Chai, Blue Tokai',
      'Chai, Blue Tokai',
      'Blue Tokai Chai',
    ]);
  });

  it('maps food references and leaves blanks null', () => {
    const db = memoryMain();
    const csv = csvOf([
      validRecord('ref-1', {food_ref: 'demo:29'}),
      validRecord('ref-2', {food_ref: 'entry:29'}),
      validRecord('ref-3', {food_ref: 'Demo 29'}),
      validRecord('ref-4', {food_ref: 'usda:123'}),
      validRecord('ref-5', {food_ref: 'not-a-known-reference'}),
      validRecord('ref-6', {food_ref: '', kcal: '0'}),
    ]);
    importHistory({db, csv, clock: new FixedClock()});
    const rows = savedRows(db);
    expect(rows.map(row => row.food_key)).toEqual([
      'demo:29',
      null,
      null,
      'usda:123',
      null,
      null,
    ]);
    expect(rows[5]?.kcal).toBe(0);
    expect(rows[5]?.protein_g).toBe(12);
  });

  it('stores blank amounts, units, grams, nutrients and micros as null or empty', () => {
    const db = memoryMain();
    const csv = csvOf([
      dataRow({
        date: '2026-12-27',
        meal: 'snack',
        name: 'Water',
        quantity: '',
        unit: '',
        grams: '',
        kcal: '',
        protein: '',
        carbs: '',
        fat: '',
        fibre: '',
        sugar: '',
        sodium: '',
        record_id: 'blank-1',
        micros: '',
      }),
      dataRow({
        date: '2026-12-27',
        meal: 'snack',
        name: 'Zero tea',
        kcal: '0',
        record_id: 'blank-2',
      }),
    ]);
    importHistory({db, csv, clock: new FixedClock()});
    const rows = savedRows(db);
    const blank = rows[0];
    if (blank === undefined) throw new Error('expected row');
    expect(blank.amount).toBeNull();
    expect(blank.unit).toBeNull();
    expect(blank.grams).toBeNull();
    expect(blank.kcal).toBeNull();
    expect(blank.protein_g).toBeNull();
    expect(blank.carbs_g).toBeNull();
    expect(blank.fat_g).toBeNull();
    expect(blank.fibre_g).toBeNull();
    expect(blank.sugar_g).toBeNull();
    expect(blank.sodium_mg).toBeNull();
    expect(blank.micros_json).toBe('{}');
    expect(rows[1]?.kcal).toBe(0);
  });

  it('parses Python flags and adds the old source without repeating it', () => {
    const db = memoryMain();
    const csv = csvOf([
      validRecord('flag-1', {
        source: 'old-app',
        flags: "['macro_mismatch', 'it\\'s fine']",
      }),
      validRecord('flag-2', {
        source: 'old-app',
        flags: "['from:old-app']",
      }),
      validRecord('flag-3', {source: '', flags: '["json_flag"]'}),
    ]);
    importHistory({db, csv, clock: new FixedClock()});
    const rows = savedRows(db);
    expect(JSON.parse(rows[0]?.flags_json ?? '[]')).toEqual([
      'macro_mismatch',
      "it's fine",
      'from:old-app',
    ]);
    expect(JSON.parse(rows[1]?.flags_json ?? '[]')).toEqual(['from:old-app']);
    expect(JSON.parse(rows[2]?.flags_json ?? '[]')).toEqual(['json_flag']);
  });
});

describe('importHistory repeat and bad rows', () => {
  it('does not add or change anything on a second import', () => {
    const db = memoryMain();
    const csv = csvOf([validRecord('same-1')]);
    const first = importHistory({db, csv, clock: new FixedClock()});
    const before = onlyRow(db);
    const second = importHistory({
      db,
      csv,
      clock: new FixedClock('2026-12-30T10:00:00+05:30'),
    });
    const after = onlyRow(db);

    expect(first.added).toBe(1);
    expect(second).toEqual({
      rows: 1,
      added: 0,
      already_there: 1,
      times_filled: 0,
      bad_rows: [],
      day_totals: [],
    });
    expect(after).toEqual(before);
  });

  it('writes nothing when a row is bad unless skipBad is set', () => {
    const db = memoryMain();
    const csv = csvOf([
      validRecord('good-1', {name: 'Secret Omelette', kcal: '100'}),
      validRecord('bad-1', {
        name: 'Secret Lunch',
        meal: 'brunch',
        kcal: '50',
      }),
      validRecord('bad-2', {name: '', kcal: '25'}),
    ]);

    const blocked = importHistory({db, csv, clock: new FixedClock()});
    expect(blocked.rows).toBe(3);
    expect(blocked.added).toBe(0);
    expect(blocked.already_there).toBe(0);
    expect(blocked.bad_rows).toHaveLength(2);
    expect(blocked.bad_rows[0]?.row).toBe(3);
    expect(blocked.bad_rows[0]?.reason).toContain('meal');
    expect(blocked.bad_rows[1]?.row).toBe(4);
    expect(blocked.bad_rows[1]?.reason).toContain('name');
    expect(JSON.stringify(blocked)).not.toContain('Secret');
    expect(savedRows(db)).toHaveLength(0);
    expect(blocked.day_totals).toEqual([
      {
        date: '2026-12-27',
        before: {kcal: 175, protein: 36, carbs: 90, fat: 24},
        after: {kcal: null, protein: null, carbs: null, fat: null},
      },
    ]);

    const skipped = importHistory({
      db,
      csv,
      clock: new FixedClock(),
      skipBad: true,
    });
    expect(skipped.rows).toBe(3);
    expect(skipped.added).toBe(1);
    expect(skipped.bad_rows).toHaveLength(2);
    expect(savedRows(db)).toHaveLength(1);
    expect(skipped.day_totals).toEqual([
      {
        date: '2026-12-27',
        before: {kcal: 175, protein: 36, carbs: 90, fat: 24},
        after: {kcal: 100, protein: 12, carbs: 30, fat: 8},
      },
    ]);
  });

  it('reports each invalid field with its row number and never writes', () => {
    const db = memoryMain();
    const rows = [
      validRecord('bad-field-1', {quantity: 'many'}),
      validRecord('bad-field-2', {grams: '0'}),
      validRecord('bad-field-3', {kcal: '-1'}),
      validRecord('bad-field-4', {flags: '[1, 2]'}),
      validRecord('bad-field-5', {micros: 'nope'}),
      validRecord('bad-field-6', {date: '2026-02-30'}),
      validRecord('bad-field-1', {name: 'Repeated record'}),
      [...validRecord('bad-field-7'), 'extra'],
    ];
    const report = importHistory({
      db,
      csv: csvOf(rows),
      clock: new FixedClock(),
    });
    const reasons = new Map(
      report.bad_rows.map(item => [item.row, item.reason]),
    );
    expect(reasons.get(2)).toContain('quantity');
    expect(reasons.get(3)).toContain('grams');
    expect(reasons.get(4)).toContain('kcal');
    expect(reasons.get(5)).toContain('flags');
    expect(reasons.get(6)).toContain('micros');
    expect(reasons.get(7)).toContain('date');
    expect(reasons.get(8)).toContain('record_id');
    expect(reasons.get(9)).toContain('columns');
    expect(savedRows(db)).toHaveLength(0);
  });

  it('compares CSV totals with earlier database rows and keeps nulls distinct', () => {
    const db = memoryMain();
    insertManual(db, 'entry:manual0001', {kcal: 100, protein: 20});
    const csv = csvOf([
      validRecord('compare-1', {
        kcal: '50',
        protein: '',
        carbs: '',
        fat: '',
      }),
    ]);
    const report = importHistory({db, csv, clock: new FixedClock()});
    expect(report.day_totals).toEqual([
      {
        date: '2026-12-27',
        before: {kcal: 50, protein: null, carbs: null, fat: null},
        after: {kcal: 150, protein: 20, carbs: null, fat: null},
      },
    ]);
  });

  it('rolls back the whole transaction when a database write fails', () => {
    const db = memoryMain();
    db.exec(`
      CREATE TRIGGER fail_boom BEFORE INSERT ON log_entries
      WHEN NEW.name = 'Boom' BEGIN SELECT RAISE(ABORT, 'boom'); END;
    `);
    const csv = csvOf([
      validRecord('tx-1', {name: 'Good'}),
      validRecord('tx-2', {name: 'Boom'}),
    ]);
    expect(() => importHistory({db, csv, clock: new FixedClock()})).toThrow(
      /boom/,
    );
    expect(savedRows(db)).toHaveLength(0);
  });
});

describe('importHistory errors', () => {
  it('rejects a missing required column, an unclosed quote and empty input', () => {
    const db = memoryMain();
    const missing = writeCsv([
      ['date', 'meal', 'name'],
      ['2026-12-27', 'lunch', 'Dal'],
    ]);
    expect(() =>
      importHistory({db, csv: missing, clock: new FixedClock()}),
    ).toThrow(/missing required columns/);

    const unclosed = 'date,meal,name,record_id\n"2026-12-27,lunch,Dal,r1\n';
    expect(() =>
      importHistory({db, csv: unclosed, clock: new FixedClock()}),
    ).toThrow(CrumbError);

    expect(() => importHistory({db, csv: '', clock: new FixedClock()})).toThrow(
      /no header row/,
    );
  });
});

describe('importHistory times and dedupe', () => {
  it('reads eaten_at offsets and gives a blank time the usual time', () => {
    const db = memoryMain();
    const csv = csvOf([
      validRecord('time-1', {eaten_at: '2026-12-27T08:00:00+05:30'}),
      validRecord('time-2', {eaten_at: ''}),
      validRecord('time-3', {eaten_at: '2026-12-27T02:30:00Z'}),
      validRecord('time-4', {eaten_at: '2026-12-27T08:00:00.500-03:30'}),
    ]);
    const report = importHistory({db, csv, clock: new FixedClock()});
    expect(report.added).toBe(4);
    expect(report.bad_rows).toEqual([]);
    expect(savedRows(db).map(row => row.eaten_at)).toEqual([
      '2026-12-27T08:00:00+05:30',
      '2026-12-27T13:05:00+05:30',
      '2026-12-27T02:30:00Z',
      '2026-12-27T08:00:00.500-03:30',
    ]);
  });

  it('imports a file without the eaten_at column', () => {
    const db = memoryMain();
    const csv = writeCsv([
      ['date', 'meal', 'name', 'record_id'],
      ['2026-12-27', 'lunch', 'Dal', 'no-time-column'],
    ]);
    const report = importHistory({db, csv, clock: new FixedClock()});
    expect(report.bad_rows).toEqual([]);
    expect(report.added).toBe(1);
    expect(onlyRow(db).eaten_at).toBe('2026-12-27T13:05:00+05:30');
  });

  it('reports times without an offset and invalid times as bad rows', () => {
    const db = memoryMain();
    const csv = csvOf([
      validRecord('good-time', {eaten_at: '2026-12-27T08:00:00+05:30'}),
      validRecord('bad-time-1', {eaten_at: '2026-12-27T08:00:00'}),
      validRecord('bad-time-2', {eaten_at: '2026-12-27T25:00:00+05:30'}),
      validRecord('bad-time-3', {eaten_at: '2026-02-30T08:00:00Z'}),
      validRecord('bad-time-4', {eaten_at: 'tomorrow'}),
    ]);
    const blocked = importHistory({db, csv, clock: new FixedClock()});
    expect(blocked.rows).toBe(5);
    expect(blocked.added).toBe(0);
    expect(blocked.bad_rows).toHaveLength(4);
    for (const bad of blocked.bad_rows) {
      expect(bad.reason).toContain('eaten_at');
    }
    expect(savedRows(db)).toHaveLength(0);

    const skipped = importHistory({
      db,
      csv,
      clock: new FixedClock(),
      skipBad: true,
    });
    expect(skipped.added).toBe(1);
    expect(skipped.bad_rows).toHaveLength(4);
    expect(onlyRow(db).eaten_at).toBe('2026-12-27T08:00:00+05:30');
  });

  it('leaves every table unchanged when an export goes into the same database', () => {
    const db = mixedExportSource();
    withTempDir(dir => {
      exportAll({main: db, dir});
      const csv = fs.readFileSync(path.join(dir, 'food.csv'), 'utf8');
      const before = snapshotTables(db);
      const report = importHistory({
        db,
        csv,
        clock: new FixedClock('2026-12-30T10:00:00+05:30'),
      });
      expect(report).toEqual({
        rows: 3,
        added: 0,
        already_there: 3,
        times_filled: 0,
        bad_rows: [],
        day_totals: [],
      });
      expect(snapshotTables(db)).toEqual(before);
    });
  });

  it('round-trips an export into an empty database and a repeat adds nothing', () => {
    const original = mixedExportSource();
    withTempDir(dir => {
      exportAll({main: original, dir});
      const csv = fs.readFileSync(path.join(dir, 'food.csv'), 'utf8');
      const empty = memoryMain();
      const first = importHistory({
        db: empty,
        csv,
        clock: new FixedClock(),
      });
      expect(first.added).toBe(3);
      expect(first.already_there).toBe(0);
      expect(first.times_filled).toBe(0);
      expect(first.bad_rows).toEqual([]);
      expect(first.day_totals).toEqual([]);
      expect(dayMacroTotals(empty)).toEqual(dayMacroTotals(original));

      const originalTimes = savedRows(original)
        .filter(row => row.deleted_at === null)
        .map(row => ({name: row.name, eaten_at: row.eaten_at}))
        .sort((left, right) => left.name.localeCompare(right.name));
      const importedTimes = savedRows(empty)
        .map(row => ({name: row.name, eaten_at: row.eaten_at}))
        .sort((left, right) => left.name.localeCompare(right.name));
      expect(importedTimes).toEqual(originalTimes);
      expect(importedTimes.every(row => row.eaten_at !== null)).toBe(true);
      expect(
        importedTimes.some(row => row.eaten_at === '2026-12-28T01:30:00Z'),
      ).toBe(true);

      const beforeRepeat = snapshotTables(empty);
      const second = importHistory({
        db: empty,
        csv,
        clock: new FixedClock('2026-12-30T10:00:00+05:30'),
      });
      expect(second).toEqual({
        rows: 3,
        added: 0,
        already_there: 3,
        times_filled: 0,
        bad_rows: [],
        day_totals: [],
      });
      expect(snapshotTables(empty)).toEqual(beforeRepeat);
    });
  });

  it('imports a new entry ID once and skips the repeat by import key', () => {
    const db = memoryMain();
    const csv = csvOf([
      validRecord('entry:missing0001', {
        eaten_at: '2026-12-27T08:00:00+05:30',
      }),
    ]);
    const first = importHistory({db, csv, clock: new FixedClock()});
    expect(first.added).toBe(1);
    expect(onlyRow(db).import_key).toBe('history:entry:missing0001');

    const before = snapshotTables(db);
    const second = importHistory({db, csv, clock: new FixedClock()});
    expect(second).toEqual({
      rows: 1,
      added: 0,
      already_there: 1,
      times_filled: 0,
      bad_rows: [],
      day_totals: [],
    });
    expect(snapshotTables(db)).toEqual(before);
  });

  it('skips a deleted entry ID and does not fill its time', () => {
    const db = memoryMain();
    importHistory({
      db,
      csv: csvOf([validRecord('deleted-1')]),
      clock: new FixedClock(),
    });
    const row = onlyRow(db);
    db.prepare('UPDATE log_entries SET deleted_at = ? WHERE id = ?').run(
      new Date(FIXED_NOW).toISOString(),
      row.id,
    );
    const before = snapshotTables(db);
    const report = importHistory({
      db,
      csv: csvOf([
        validRecord(row.id, {
          name: 'Changed',
          eaten_at: '2026-12-27T10:00:00+05:30',
        }),
      ]),
      clock: new FixedClock('2026-12-30T10:00:00+05:30'),
      fillTimes: true,
    });
    expect(report.added).toBe(0);
    expect(report.already_there).toBe(1);
    expect(report.times_filled).toBe(0);
    expect(savedRows(db)).toHaveLength(1);
    expect(snapshotTables(db)).toEqual(before);
  });

  it('fills a time when the entry ID already exists', () => {
    const db = memoryMain();
    importHistory({
      db,
      csv: csvOf([
        validRecord('entry:seedtime01', {name: 'Seed', eaten_at: ''}),
      ]),
      clock: new FixedClock(),
    });
    const before = onlyRow(db);
    const fillClock = new FixedClock('2026-12-30T10:00:00+05:30');
    const report = importHistory({
      db,
      csv: csvOf([
        validRecord(before.id, {
          name: 'Changed',
          eaten_at: '2026-12-27T02:30:00Z',
        }),
      ]),
      clock: fillClock,
      fillTimes: true,
    });
    expect(report).toMatchObject({
      added: 0,
      already_there: 1,
      times_filled: 1,
      bad_rows: [],
    });
    expect(onlyRow(db)).toEqual({
      ...before,
      eaten_at: '2026-12-27T02:30:00Z',
      updated_at: fillClock.now().toISOString(),
    });
  });

  it('does not fill the time of an entry on a different day', () => {
    const db = memoryMain();
    const clock = new FixedClock();
    const csv = (eatenAt: string) =>
      csvOf([validRecord('fill-moved', {eaten_at: eatenAt})]);
    importHistory({db, csv: csv(''), clock});
    db.exec("UPDATE log_entries SET food_day = '2026-12-20'");
    const report = importHistory({
      db,
      csv: csv('2026-12-27T06:00:00+05:30'),
      clock,
      fillTimes: true,
    });
    expect(report).toMatchObject({already_there: 1, times_filled: 0});
  });

  it('does not change times without fillTimes and fills only a usual live time', () => {
    const db = memoryMain();
    importHistory({
      db,
      csv: csvOf([
        validRecord('fill-null', {name: 'Original Null', eaten_at: ''}),
        validRecord('fill-set', {
          name: 'Original Set',
          eaten_at: '2026-12-27T06:00:00+05:30',
        }),
        validRecord('fill-deleted', {
          name: 'Original Deleted',
          eaten_at: '',
        }),
      ]),
      clock: new FixedClock(),
    });
    db.prepare(
      'UPDATE log_entries SET deleted_at = ? WHERE import_key = ?',
    ).run(new Date(FIXED_NOW).toISOString(), 'history:fill-deleted');
    const beforeNull = savedRowByImportKey(db, 'history:fill-null');
    const beforeSet = savedRowByImportKey(db, 'history:fill-set');
    const beforeDeleted = savedRowByImportKey(db, 'history:fill-deleted');
    const csv = csvOf([
      validRecord('fill-null', {
        name: 'Changed Null',
        kcal: '999',
        eaten_at: '2026-12-27T02:30:00-08:00',
      }),
      validRecord('fill-set', {
        name: 'Changed Set',
        kcal: '999',
        eaten_at: '2026-12-27T09:00:00+05:30',
      }),
      validRecord('fill-deleted', {
        name: 'Changed Deleted',
        kcal: '999',
        eaten_at: '2026-12-27T10:00:00+05:30',
      }),
    ]);

    const noFillSnapshot = snapshotTables(db);
    const noFill = importHistory({
      db,
      csv,
      clock: new FixedClock('2026-12-30T10:00:00+05:30'),
    });
    expect(noFill).toMatchObject({
      added: 0,
      already_there: 3,
      times_filled: 0,
    });
    expect(snapshotTables(db)).toEqual(noFillSnapshot);

    const fillClock = new FixedClock('2026-12-30T10:00:00+05:30');
    const filled = importHistory({
      db,
      csv,
      clock: fillClock,
      fillTimes: true,
    });
    expect(filled).toMatchObject({
      rows: 3,
      added: 0,
      already_there: 3,
      times_filled: 1,
      bad_rows: [],
    });
    expect(savedRowByImportKey(db, 'history:fill-null')).toEqual({
      ...beforeNull,
      eaten_at: '2026-12-27T02:30:00-08:00',
      updated_at: fillClock.now().toISOString(),
    });
    expect(
      db
        .prepare(
          'SELECT version, time_assumed FROM log_entries WHERE import_key = ?',
        )
        .get('history:fill-null'),
    ).toEqual({version: 2, time_assumed: 0});
    expect(savedRowByImportKey(db, 'history:fill-set')).toEqual(beforeSet);
    expect(savedRowByImportKey(db, 'history:fill-deleted')).toEqual(
      beforeDeleted,
    );
  });

  it('keeps the day totals check when an existing row is skipped', () => {
    const db = memoryMain();
    importHistory({
      db,
      csv: csvOf([validRecord('day-skip-1', {name: 'Kept', kcal: '100'})]),
      clock: new FixedClock(),
    });
    const report = importHistory({
      db,
      csv: csvOf([
        validRecord('day-skip-1', {name: 'Kept', kcal: '100'}),
        validRecord('day-skip-2', {name: 'Added', kcal: '50'}),
      ]),
      clock: new FixedClock(),
    });
    expect(report.added).toBe(1);
    expect(report.already_there).toBe(1);
    expect(report.day_totals).toEqual([]);
    expect(savedRows(db)).toHaveLength(2);
  });
});

describe('importHistory and the usual time', () => {
  const marked = (db: Database.Database) =>
    db.prepare('SELECT eaten_at, time_assumed, version FROM log_entries').get();

  it('gives a new row without a time the usual time of the time zone', () => {
    const db = memoryMain();
    importHistory({
      db,
      csv: csvOf([validRecord('zone-1', {date: '2026-12-20'})]),
      clock: new FixedClock(),
      timezone: 'Europe/Berlin',
    });
    expect(marked(db)).toEqual({
      eaten_at: '2026-12-20T13:30:00+01:00',
      time_assumed: 1,
      version: 1,
    });
  });

  it('fills a usual time as a change that keeps the old version', () => {
    const db = memoryMain();
    const clock = new FixedClock();
    importHistory({db, csv: csvOf([validRecord('mark-1')]), clock});
    const csv = csvOf([
      validRecord('mark-1', {eaten_at: '2026-12-27T09:15:00+05:30'}),
    ]);
    const first = importHistory({db, csv, clock, fillTimes: true});
    expect(first.times_filled).toBe(1);
    expect(marked(db)).toEqual({
      eaten_at: '2026-12-27T09:15:00+05:30',
      time_assumed: 0,
      version: 2,
    });
    const old = db
      .prepare('SELECT version, row_json FROM entry_versions')
      .all() as {version: number; row_json: string}[];
    expect(old.map(row => row.version)).toEqual([1]);
    expect(JSON.parse(old[0]?.row_json ?? '{}')).toMatchObject({
      eaten_at: '2026-12-27T13:05:00+05:30',
      time_assumed: 1,
    });

    const before = snapshotTables(db);
    const second = importHistory({db, csv, clock, fillTimes: true});
    expect(second.times_filled).toBe(0);
    expect(snapshotTables(db)).toEqual(before);
  });
});
