/** @fileoverview Command-line importer for a YAML restaurant menu. */
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import type Database from 'better-sqlite3';
import {parse as parseYaml} from 'yaml';
import {menuFileSchema} from '../../schemas/restaurants.ts';
import {CrumbError} from '../contracts/errors.ts';
import {DEFAULT_SETTINGS} from '../contracts/platform.ts';
import {ClockDayRules} from '../day/day_rules.ts';
import {openDatabase} from '../db/open.ts';
import {SqliteRestaurantService} from './restaurant_service.ts';

interface ImportArgs {
  readonly file: string;
  readonly dir: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function reviveDates(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (Array.isArray(value)) return value.map(reviveDates);
  if (value !== null && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = reviveDates(item);
    }
    return result;
  }
  return value;
}

function formatIssuePath(segments: readonly PropertyKey[]): string {
  if (segments.length === 0) return '(root)';
  return segments.map(String).join('.');
}

function parseArgs(argv: readonly string[]): ImportArgs {
  let file: string | undefined;
  let dir: string | undefined;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (arg === '--dir') {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith('--')) {
        throw new Error('--dir must have a folder path.');
      }
      dir = next;
      index++;
    } else if (arg.startsWith('--dir=')) {
      dir = arg.slice('--dir='.length);
      if (dir === '') throw new Error('--dir must have a folder path.');
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (file === undefined) {
      file = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  if (file === undefined) {
    throw new Error(
      'Give a YAML menu file: npm run menu:import -- file.yaml [--dir <folder>]',
    );
  }
  const envDir = process.env['CRUMB_DATA_DIR'];
  const dataDir =
    dir ?? (envDir !== undefined && envDir !== '' ? envDir : './var');
  return {file, dir: dataDir};
}

function run(argv: readonly string[]): number {
  let args: ImportArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(errorMessage(error));
    return 1;
  }

  let text: string;
  try {
    text = fs.readFileSync(args.file, 'utf8');
  } catch (error) {
    console.error(`Cannot read ${args.file}: ${errorMessage(error)}`);
    return 1;
  }

  let raw: unknown;
  try {
    raw = reviveDates(parseYaml(text, {schema: 'core'}));
  } catch (error) {
    console.error(`Cannot read YAML in ${args.file}: ${errorMessage(error)}`);
    return 1;
  }

  const parsed = menuFileSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      console.error(`${formatIssuePath(issue.path)}: ${issue.message}`);
    }
    return 1;
  }

  let db: Database.Database | undefined;
  try {
    const dataDir = path.resolve(args.dir);
    fs.mkdirSync(dataDir, {recursive: true});
    db = openDatabase(path.join(dataDir, 'restaurants.db'), 'restaurants');
    const service = new SqliteRestaurantService(db);
    const today = new ClockDayRules(
      {now: () => new Date()},
      DEFAULT_SETTINGS.timezone,
    ).today();
    const saved = service.importMenu(parsed.data, today);
    console.log(
      `Saved ${saved.length} menu item${saved.length === 1 ? '' : 's'}.`,
    );
    return 0;
  } catch (error) {
    if (error instanceof CrumbError) {
      console.error(`${error.code}: ${error.message}`);
    } else {
      console.error(errorMessage(error));
    }
    return 1;
  } finally {
    db?.close();
  }
}

const entry = process.argv[1];
if (
  entry !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(entry)).href
) {
  process.exitCode = run(process.argv.slice(2));
}
