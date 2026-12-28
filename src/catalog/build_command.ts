/** @fileoverview Command that builds the food catalog. */
import fs from 'node:fs';
import path from 'node:path';
import {parseArgs} from 'node:util';
import type {
  CatalogSource,
  MissingKeysReport,
} from '../core/contracts/catalog.ts';
import {buildCatalog} from './build_catalog.ts';
import {createSources} from './importers.ts';
import {FileKeyHistory} from './key_history.ts';
import {findMissingKeys} from './missing_keys.ts';
import {SOURCE_LIST_FILE, loadSourceList} from './source_list.ts';

const USAGE = [
  'Usage: npm run catalog:build -- [--sources <file>] [--dir <folder>].',
  'Usage: npm run catalog:build -- [--db <food file>]... [--usda-sr <folder>] [--usda-foundation <folder>] [--dir <folder>].',
  'Without source options, the command reads sources.yaml in the data folder.',
  'Use --sources for a different list.',
  'Do not use --sources with --db, --usda-sr or --usda-foundation.',
].join('\n');

const OPTIONS = {
  db: {type: 'string', multiple: true},
  'usda-sr': {type: 'string'},
  'usda-foundation': {type: 'string'},
  sources: {type: 'string'},
  dir: {type: 'string'},
} as const;

function defaultDir(): string {
  return path.join(process.env['CRUMB_DATA_DIR'] ?? './var', 'catalog');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function selectSources(
  values: {
    readonly db?: readonly string[];
    readonly 'usda-sr'?: string;
    readonly 'usda-foundation'?: string;
    readonly sources?: string;
  },
  dataDir: string,
): CatalogSource[] {
  const oldOptions =
    (values.db?.length ?? 0) > 0 ||
    values['usda-sr'] !== undefined ||
    values['usda-foundation'] !== undefined;
  if (values.sources !== undefined && oldOptions) {
    throw new Error(
      `${USAGE}\nDo not use --sources with --db, --usda-sr or --usda-foundation.`,
    );
  }
  if (values.sources !== undefined) {
    return loadSourceList(path.resolve(values.sources));
  }
  if (oldOptions) {
    return createSources({
      foodFiles: values.db ?? [],
      usdaSrLegacy: values['usda-sr'] ?? null,
      usdaFoundation: values['usda-foundation'] ?? null,
    });
  }
  const expected = path.join(dataDir, SOURCE_LIST_FILE);
  if (!fs.existsSync(expected)) {
    throw new Error(
      `${USAGE}\nNo source list at ${expected}. Create it or give --sources <file>.`,
    );
  }
  return loadSourceList(expected);
}

/** Builds a catalog from the given command arguments. */
export function runBuild(argv: readonly string[]): void {
  const {values} = parseArgs({args: [...argv], options: OPTIONS});
  const dir = path.resolve(values.dir ?? defaultDir());
  // The data folder contains the catalog folder.
  const dataDir = path.dirname(dir);
  const sources = selectSources(values, dataDir);
  if (sources.length === 0) throw new Error(USAGE);
  const report = buildCatalog({
    sources,
    keyHistory: new FileKeyHistory(path.join(dataDir, 'food_keys.json')),
    dir,
    now: new Date(),
  });
  let missingKeys: MissingKeysReport | null = null;
  try {
    missingKeys = findMissingKeys({
      mainDb: path.join(dataDir, 'main.db'),
      catalog: report.path,
    });
  } catch (error) {
    console.error(errorMessage(error));
  }
  console.log(JSON.stringify({...report, missingKeys}, null, 2));
}

function main(): void {
  try {
    runBuild(process.argv.slice(2));
  } catch (error) {
    console.error(errorMessage(error));
    process.exitCode = 1;
  }
}

if (import.meta.main) main();
