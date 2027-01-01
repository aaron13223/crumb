/** @fileoverview Command to import history, import learned names and export. */
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import type Database from 'better-sqlite3';
import type {Clock} from '../core/contracts/platform.ts';
import {fillEntryTimes} from '../core/day/fill_times.ts';
import {openDatabase} from '../core/db/open.ts';
import {loadConfig} from '../server/config.ts';
import {exportAll} from './export.ts';
import {importHistory} from './import_history.ts';
import type {ImportReport} from './import_history.ts';
import {importLearned} from './import_learned.ts';

const USAGE = [
  'Usage: node src/transfer/transfer_command.ts history <csv> [--dry-run] [--skip-bad] [--fill-times]',
  '       node src/transfer/transfer_command.ts learned <json>',
  '       node src/transfer/transfer_command.ts export <dir>',
].join('\n');

class DryRunRollback extends Error {}

interface HistoryArgs {
  readonly file: string;
  readonly dryRun: boolean;
  readonly skipBad: boolean;
  readonly fillTimes: boolean;
}

function printUsage(): void {
  console.error(USAGE);
  process.exitCode = 2;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function dataDirFromEnv(env: NodeJS.ProcessEnv): string {
  const raw = env['CRUMB_DATA_DIR'];
  const value = raw === undefined || raw.trim() === '' ? './var' : raw.trim();
  return path.resolve(value);
}

function parseHistoryArgs(args: readonly string[]): HistoryArgs | null {
  let file: string | null = null;
  let dryRun = false;
  let skipBad = false;
  let fillTimes = false;
  for (const arg of args) {
    if (arg === '--dry-run') dryRun = true;
    else if (arg === '--skip-bad') skipBad = true;
    else if (arg === '--fill-times') fillTimes = true;
    else if (arg.startsWith('--')) return null;
    else if (file === null) file = arg;
    else return null;
  }
  return file === null ? null : {file, dryRun, skipBad, fillTimes};
}

/** Gives old entries a time, then imports the file. */
function runImport(
  db: Database.Database,
  csv: string,
  clock: Clock,
  timezone: string,
  {skipBad, fillTimes}: HistoryArgs,
): ImportReport {
  fillEntryTimes(db, timezone, clock);
  return importHistory({db, csv, clock, timezone, skipBad, fillTimes});
}

function runRolledBack(
  db: Database.Database,
  action: () => ImportReport,
): ImportReport {
  let report: ImportReport | null = null;
  const rolledBack = db.transaction(() => {
    report = action();
    throw new DryRunRollback();
  });
  try {
    rolledBack();
  } catch (error) {
    if (!(error instanceof DryRunRollback)) throw error;
  }
  if (report === null) throw new Error('The dry run produced no report.');
  return report;
}

function runHistory(
  args: readonly string[],
  dataDir: string,
  clock: Clock,
): void {
  const parsed = parseHistoryArgs(args);
  if (parsed === null) {
    printUsage();
    return;
  }
  // The server uses the same setting. It decides the usual times.
  const {timezone} = loadConfig(process.env).settings;
  const csv = fs.readFileSync(parsed.file, 'utf8');
  fs.mkdirSync(dataDir, {recursive: true, mode: 0o700});
  const db = openDatabase(path.join(dataDir, 'main.db'), 'main');
  try {
    const action = () => runImport(db, csv, clock, timezone, parsed);
    const report = parsed.dryRun ? runRolledBack(db, action) : action();
    console.log(JSON.stringify(report, null, 2));
    if (report.bad_rows.length > 0 && !parsed.skipBad) {
      process.exitCode = 1;
    }
  } finally {
    db.close();
  }
}

function runLearned(
  args: readonly string[],
  dataDir: string,
  clock: Clock,
): void {
  if (args.length !== 1 || (args[0] ?? '').startsWith('--')) {
    printUsage();
    return;
  }
  const json = fs.readFileSync(args[0] ?? '', 'utf8');
  fs.mkdirSync(dataDir, {recursive: true, mode: 0o700});
  const db = openDatabase(path.join(dataDir, 'main.db'), 'main');
  try {
    const report = importLearned({db, json, clock});
    console.log(JSON.stringify(report, null, 2));
  } finally {
    db.close();
  }
}

function runExport(args: readonly string[], dataDir: string): void {
  if (args.length !== 1 || (args[0] ?? '').startsWith('--')) {
    printUsage();
    return;
  }
  fs.mkdirSync(dataDir, {recursive: true, mode: 0o700});
  const main = openDatabase(path.join(dataDir, 'main.db'), 'main');
  let restaurants: Database.Database | null = null;
  const restaurantsFile = path.join(dataDir, 'restaurants.db');
  try {
    if (fs.existsSync(restaurantsFile)) {
      restaurants = openDatabase(restaurantsFile, 'restaurants');
    }
    const result = exportAll({
      main,
      restaurants,
      dir: args[0] ?? '',
      imagesDir: path.join(dataDir, 'images'),
    });
    console.log(
      `exported to ${path.resolve(args[0] ?? '')} ` +
        `(${result.imagesWritten} images, ${result.imagesMissing} missing)`,
    );
  } finally {
    main.close();
    restaurants?.close();
  }
}

function run(args: readonly string[]): void {
  const [command, ...rest] = args;
  if (command !== 'history' && command !== 'learned' && command !== 'export') {
    printUsage();
    return;
  }
  const dataDir = dataDirFromEnv(process.env);
  const clock: Clock = {now: () => new Date()};
  if (command === 'history') runHistory(rest, dataDir, clock);
  else if (command === 'learned') runLearned(rest, dataDir, clock);
  else runExport(rest, dataDir);
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    run(process.argv.slice(2));
  } catch (error) {
    console.error(`error: ${errorMessage(error)}`);
    process.exitCode = 1;
  }
}
