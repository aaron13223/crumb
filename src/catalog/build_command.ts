/** @fileoverview Command that builds the food catalog. */
import path from 'node:path';
import {parseArgs} from 'node:util';
import {buildCatalog} from './build_catalog.ts';
import {createImporters} from './importers.ts';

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
    const importers = createImporters({
      foodFiles: values.db ?? [],
      usdaSrLegacy: values['usda-sr'] ?? null,
      usdaFoundation: values['usda-foundation'] ?? null,
    });
    if (importers.length === 0) throw new Error(USAGE);
    const report = buildCatalog({
      importers,
      dir: values.dir ?? defaultDir(),
      now: new Date(),
    });
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

if (import.meta.main) main();
