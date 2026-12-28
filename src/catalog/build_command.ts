/** @fileoverview Command that builds the food catalog. */
import path from 'node:path';
import {parseArgs} from 'node:util';
import {buildCatalog} from './build_catalog.ts';
import {createSources} from './importers.ts';
import {FileKeyHistory} from './key_history.ts';
import {findMissingKeys} from './missing_keys.ts';

const USAGE =
  'Usage: npm run catalog:build -- [--usda-sr <folder>] ' +
  '[--usda-foundation <folder>] [--db <food file>]... [--dir <folder>]\n' +
  'Give one or more sources.';

const OPTIONS = {
  db: {type: 'string', multiple: true},
  'usda-sr': {type: 'string'},
  'usda-foundation': {type: 'string'},
  dir: {type: 'string'},
} as const;

function defaultDir(): string {
  return path.join(process.env['CRUMB_DATA_DIR'] ?? './var', 'catalog');
}

function main(): void {
  try {
    const {values} = parseArgs({options: OPTIONS});
    const sources = createSources({
      foodFiles: values.db ?? [],
      usdaSrLegacy: values['usda-sr'] ?? null,
      usdaFoundation: values['usda-foundation'] ?? null,
    });
    if (sources.length === 0) throw new Error(USAGE);
    const dir = path.resolve(values.dir ?? defaultDir());
    // The data folder contains the catalog folder.
    const dataDir = path.dirname(dir);
    const report = buildCatalog({
      sources,
      keyHistory: new FileKeyHistory(path.join(dataDir, 'food_keys.json')),
      dir,
      now: new Date(),
    });
    const missingKeys = findMissingKeys({
      mainDb: path.join(dataDir, 'main.db'),
      catalog: report.path,
    });
    console.log(JSON.stringify({...report, missingKeys}, null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

if (import.meta.main) main();
