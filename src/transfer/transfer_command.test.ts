import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';
import {openDatabase} from '../core/db/open.ts';
import {writeCsv} from './csv.ts';

const ROOT = path.resolve(import.meta.dirname, '../..');
const COMMAND = path.join(import.meta.dirname, 'transfer_command.ts');
const dirs: string[] = [];

function makeWorkDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'command-test-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

function envWith(dataDir: string): NodeJS.ProcessEnv {
  return {...process.env, CRUMB_DATA_DIR: dataDir};
}

function runCommand(
  env: NodeJS.ProcessEnv,
  args: readonly string[],
  cwd: string = ROOT,
): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [COMMAND, ...args], {
    cwd,
    env,
    encoding: 'utf8',
  });
}

function countRows(dbFile: string, table: string): number {
  const db = openDatabase(dbFile, 'main');
  try {
    return Number(
      db.prepare(`SELECT count(*) FROM ${table}`).pluck().get() ?? 0,
    );
  } finally {
    db.close();
  }
}

function historyCsv(rows: readonly (readonly string[])[]): string {
  return writeCsv([
    [
      'date',
      'meal',
      'name',
      'kcal',
      'protein',
      'carbs',
      'fat',
      'source',
      'food_ref',
      'flags',
      'record_id',
      'micros',
    ],
    ...rows,
  ]);
}

function timedHistoryCsv(rows: readonly (readonly string[])[]): string {
  return writeCsv([
    [
      'date',
      'meal',
      'name',
      'kcal',
      'protein',
      'carbs',
      'fat',
      'source',
      'food_ref',
      'flags',
      'record_id',
      'micros',
      'eaten_at',
    ],
    ...rows,
  ]);
}

function savedTime(
  dbFile: string,
  importKey: string,
): {eaten_at: string | null; updated_at: string} {
  const db = openDatabase(dbFile, 'main');
  try {
    const row = db
      .prepare(
        'SELECT eaten_at, updated_at FROM log_entries WHERE import_key = ?',
      )
      .get(importKey) as
      {eaten_at: string | null; updated_at: string} | undefined;
    if (row === undefined) throw new Error('expected a saved row');
    return row;
  } finally {
    db.close();
  }
}

describe('transfer command', () => {
  it('rolls back a dry run, imports once and leaves a repeat unchanged', () => {
    const work = makeWorkDir();
    const dataDir = path.join(work, 'data');
    const csvFile = path.join(work, 'history.csv');
    fs.writeFileSync(
      csvFile,
      historyCsv([
        [
          '2026-12-27',
          'lunch',
          'Dal',
          '250',
          '12',
          '30',
          '8',
          'demo',
          'demo:29',
          "['macro_mismatch']",
          'rec-1',
          '{"iron_mg":2}',
        ],
      ]),
      'utf8',
    );

    const dry = runCommand(envWith(dataDir), ['history', csvFile, '--dry-run']);
    expect(dry.status).toBe(0);
    expect(JSON.parse(String(dry.stdout))).toMatchObject({
      rows: 1,
      added: 1,
      already_there: 0,
      times_filled: 0,
      bad_rows: [],
    });
    expect(countRows(path.join(dataDir, 'main.db'), 'log_entries')).toBe(0);

    const first = runCommand(envWith(dataDir), ['history', csvFile]);
    expect(first.status).toBe(0);
    expect(JSON.parse(String(first.stdout))).toMatchObject({
      added: 1,
      already_there: 0,
      times_filled: 0,
      bad_rows: [],
    });

    const second = runCommand(envWith(dataDir), ['history', csvFile]);
    expect(second.status).toBe(0);
    expect(JSON.parse(String(second.stdout))).toMatchObject({
      added: 0,
      already_there: 1,
      times_filled: 0,
      bad_rows: [],
    });
    expect(countRows(path.join(dataDir, 'main.db'), 'log_entries')).toBe(1);
  });

  it('refuses bad rows without --skip-bad and writes them with it', () => {
    const work = makeWorkDir();
    const dataDir = path.join(work, 'data');
    const csvFile = path.join(work, 'bad.csv');
    fs.writeFileSync(
      csvFile,
      historyCsv([
        [
          '2026-12-27',
          'lunch',
          'Dal',
          '100',
          '5',
          '10',
          '2',
          '',
          '',
          '',
          'ok-1',
          '',
        ],
        [
          '2026-12-27',
          'brunch',
          'Bad meal',
          '50',
          '5',
          '10',
          '2',
          '',
          '',
          '',
          'bad-1',
          '',
        ],
      ]),
      'utf8',
    );

    const refused = runCommand(envWith(dataDir), ['history', csvFile]);
    expect(refused.status).toBe(1);
    const refusedReport = JSON.parse(String(refused.stdout)) as {
      added: number;
      bad_rows: unknown[];
    };
    expect(refusedReport.added).toBe(0);
    expect(refusedReport.bad_rows).toHaveLength(1);
    expect(countRows(path.join(dataDir, 'main.db'), 'log_entries')).toBe(0);

    const skipped = runCommand(envWith(dataDir), [
      'history',
      csvFile,
      '--skip-bad',
    ]);
    expect(skipped.status).toBe(0);
    expect(JSON.parse(String(skipped.stdout))).toMatchObject({
      added: 1,
      already_there: 0,
      times_filled: 0,
    });
    expect(countRows(path.join(dataDir, 'main.db'), 'log_entries')).toBe(1);
  });

  it('fills a usual time with --fill-times and rolls back on --dry-run', () => {
    const work = makeWorkDir();
    const dataDir = path.join(work, 'data');
    const csvFile = path.join(work, 'times.csv');
    fs.writeFileSync(
      csvFile,
      historyCsv([
        [
          '2026-12-27',
          'lunch',
          'Dal',
          '250',
          '12',
          '30',
          '8',
          '',
          '',
          '',
          'rec-fill-1',
          '{}',
        ],
      ]),
      'utf8',
    );
    const initial = runCommand(envWith(dataDir), ['history', csvFile]);
    expect(initial.status).toBe(0);
    const dbFile = path.join(dataDir, 'main.db');
    const before = savedTime(dbFile, 'history:rec-fill-1');
    // The default time zone is Asia/Kolkata.
    expect(before.eaten_at).toBe('2026-12-27T13:30:00+05:30');

    fs.writeFileSync(
      csvFile,
      timedHistoryCsv([
        [
          '2026-12-27',
          'lunch',
          'Dal',
          '250',
          '12',
          '30',
          '8',
          '',
          '',
          '',
          'rec-fill-1',
          '{}',
          '2026-12-27T02:30:00-08:00',
        ],
      ]),
      'utf8',
    );

    const noOption = runCommand(envWith(dataDir), ['history', csvFile]);
    expect(noOption.status).toBe(0);
    expect(JSON.parse(String(noOption.stdout))).toMatchObject({
      added: 0,
      already_there: 1,
      times_filled: 0,
    });
    expect(savedTime(dbFile, 'history:rec-fill-1')).toEqual(before);

    const dry = runCommand(envWith(dataDir), [
      'history',
      csvFile,
      '--dry-run',
      '--fill-times',
    ]);
    expect(dry.status).toBe(0);
    expect(JSON.parse(String(dry.stdout))).toMatchObject({
      rows: 1,
      added: 0,
      already_there: 1,
      times_filled: 1,
      bad_rows: [],
    });
    expect(savedTime(dbFile, 'history:rec-fill-1')).toEqual(before);

    const filled = runCommand(envWith(dataDir), [
      'history',
      csvFile,
      '--fill-times',
    ]);
    expect(filled.status).toBe(0);
    expect(JSON.parse(String(filled.stdout))).toMatchObject({
      rows: 1,
      added: 0,
      already_there: 1,
      times_filled: 1,
      bad_rows: [],
    });
    const after = savedTime(dbFile, 'history:rec-fill-1');
    expect(after.eaten_at).toBe('2026-12-27T02:30:00-08:00');
    expect(after.updated_at).not.toBe(before.updated_at);

    const repeat = runCommand(envWith(dataDir), [
      'history',
      csvFile,
      '--fill-times',
    ]);
    expect(repeat.status).toBe(0);
    expect(JSON.parse(String(repeat.stdout))).toMatchObject({
      added: 0,
      already_there: 1,
      times_filled: 0,
    });
    expect(savedTime(dbFile, 'history:rec-fill-1')).toEqual(after);
  });

  it('imports learned names and exports the data folder', () => {
    const work = makeWorkDir();
    const dataDir = path.join(work, 'data');
    const csvFile = path.join(work, 'history.csv');
    const mapFile = path.join(work, 'food_map.json');
    const outDir = path.join(work, 'export');
    fs.writeFileSync(
      csvFile,
      historyCsv([
        [
          '2026-12-27',
          'lunch',
          'Dal',
          '250',
          '12',
          '30',
          '8',
          '',
          '',
          '',
          'rec-1',
          '',
        ],
      ]),
      'utf8',
    );
    fs.writeFileSync(
      mapFile,
      JSON.stringify({
        'dal tadka': [
          {
            corrected: true,
            count: 2,
            food_key: 'demo:29',
            measure: 'katori',
            quantity: 1,
          },
        ],
        'one two three four five six seven': [
          {corrected: true, count: 1, food_key: 'demo:1'},
        ],
      }),
      'utf8',
    );

    expect(runCommand(envWith(dataDir), ['history', csvFile]).status).toBe(0);
    const learned = runCommand(envWith(dataDir), ['learned', mapFile]);
    expect(learned.status).toBe(0);
    expect(JSON.parse(String(learned.stdout))).toEqual({
      added: 1,
      updated: 0,
      skipped: 1,
    });
    expect(countRows(path.join(dataDir, 'main.db'), 'learned_names')).toBe(1);

    fs.mkdirSync(dataDir, {recursive: true});
    const restaurantsFile = path.join(dataDir, 'restaurants.db');
    const restaurants = openDatabase(restaurantsFile, 'restaurants');
    try {
      restaurants
        .prepare(
          `INSERT INTO sources (id, kind, checked_on)
           VALUES (1, 'official', '2026-12-01')`,
        )
        .run();
      restaurants
        .prepare(
          `INSERT INTO restaurants (id, slug, name)
           VALUES (1, 'blue-tokai', 'Blue Tokai')`,
        )
        .run();
    } finally {
      restaurants.close();
    }

    const exported = runCommand(envWith(dataDir), ['export', outDir]);
    expect(exported.status).toBe(0);
    expect(String(exported.stdout)).toContain('exported to');
    expect(fs.readdirSync(outDir).sort()).toEqual([
      'crumb.json',
      'daily.csv',
      'food.csv',
    ]);
    const crumb = JSON.parse(
      fs.readFileSync(path.join(outDir, 'crumb.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(crumb['entries']).toHaveLength(1);
    expect(crumb['learned_names']).toHaveLength(1);
    expect(crumb).not.toHaveProperty('tokens');
    expect(crumb).not.toHaveProperty('repeat_keys');
    expect(crumb).toHaveProperty('restaurants');
  });

  it('uses ./var when CRUMB_DATA_DIR is not set', () => {
    const work = makeWorkDir();
    const csvFile = path.join(work, 'history.csv');
    fs.writeFileSync(
      csvFile,
      historyCsv([
        [
          '2026-12-27',
          'lunch',
          'Dal',
          '100',
          '5',
          '10',
          '2',
          '',
          '',
          '',
          'rec-1',
          '',
        ],
      ]),
      'utf8',
    );
    const env = {...process.env};
    delete env['CRUMB_DATA_DIR'];
    const result = runCommand(env, ['history', csvFile], work);
    expect(result.status).toBe(0);
    expect(countRows(path.join(work, 'var', 'main.db'), 'log_entries')).toBe(1);
  });

  it('prints usage and exits with code 2 for wrong arguments', () => {
    const work = makeWorkDir();
    const dataDir = path.join(work, 'data');
    const cases: readonly (readonly string[])[] = [
      [],
      ['unknown'],
      ['history'],
      ['history', 'a.csv', 'b.csv'],
      ['history', 'a.csv', '--oops'],
      ['learned'],
      ['learned', 'a.json', 'b.json'],
      ['learned', '--bad'],
      ['export'],
      ['export', 'a', 'b'],
      ['export', '--bad'],
    ];
    for (const args of cases) {
      const result = runCommand(envWith(dataDir), args);
      expect(result.status).toBe(2);
      expect(String(result.stderr)).toContain('Usage:');
    }
    const usage = runCommand(envWith(dataDir), ['history']);
    expect(String(usage.stderr)).toContain('--fill-times');
  });

  it('exits with code 1 when a file cannot be read', () => {
    const work = makeWorkDir();
    const result = runCommand(envWith(path.join(work, 'data')), [
      'history',
      path.join(work, 'missing.csv'),
    ]);
    expect(result.status).toBe(1);
    expect(String(result.stderr)).toContain('error:');
  });
});

describe('the history command and entries without a time', () => {
  it('gives them the usual time, but not in a dry run', () => {
    const work = makeWorkDir();
    const dataDir = path.join(work, 'data');
    const csvFile = path.join(work, 'empty.csv');
    fs.writeFileSync(csvFile, historyCsv([]), 'utf8');
    fs.mkdirSync(dataDir);
    const dbFile = path.join(dataDir, 'main.db');
    const db = openDatabase(dbFile, 'main');
    db.exec(
      `INSERT INTO water_entries (id, food_day, ml, created_at, updated_at)
       VALUES ('water:blank', '2026-12-20', 250, '', '')`,
    );
    db.close();
    const saved = () => {
      const open = openDatabase(dbFile, 'main');
      try {
        return open.prepare('SELECT eaten_at FROM water_entries').pluck().get();
      } finally {
        open.close();
      }
    };
    const env = {...envWith(dataDir), CRUMB_TIMEZONE: 'Europe/Berlin'};

    expect(runCommand(env, ['history', csvFile, '--dry-run']).status).toBe(0);
    expect(saved()).toBeNull();
    expect(runCommand(env, ['history', csvFile]).status).toBe(0);
    expect(saved()).toBe('2026-12-20T12:00:00+01:00');
  });
});
