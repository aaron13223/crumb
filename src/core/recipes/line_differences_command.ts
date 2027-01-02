/**
 * @fileoverview Command that lists lines of recipes and saved meals whose grams
 * do not fit their amount and unit. It only reads.
 */
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import type Database from 'better-sqlite3';
import {FileCatalogStore} from '../../catalog/catalog_store.ts';
import {loadConfig} from '../../server/config.ts';
import type {ServerConfig} from '../../server/config.ts';
import type {CatalogStore} from '../contracts/catalog.ts';
import type {FoodLookup, PortionService} from '../contracts/food_lookup.ts';
import {openReadOnlyDatabase} from '../db/open.ts';
import {ProviderFoodLookup} from '../flow/food_lookup.ts';
import {SqliteFoodService} from '../foods/food_service.ts';
import {
  RulePortionService,
  loadPortionRules,
} from '../portions/portion_service.ts';
import {SqliteRestaurantService} from '../restaurants/restaurant_service.ts';
import {CatalogProvider} from '../search/catalog_provider.ts';
import {SqliteReplacements} from '../search/replacements.ts';
import {ingredientFromRow} from './ingredient_lines.ts';
import type {IngredientRow} from './ingredient_lines.ts';
import {findLineDifferences} from './line_differences.ts';
import type {LineDifference} from './line_differences.ts';
import {SqliteRecipeService} from './recipe_service.ts';

interface OwnedRow extends IngredientRow {
  readonly owner_kind: 'Recipe' | 'Saved meal';
  readonly owner_id: string;
  readonly owner_name: string;
}

type OwnedLine = ReturnType<typeof ownedLine>;

const SELECT_LINES = `
  SELECT CASE WHEN r.id IS NULL THEN 'Saved meal' ELSE 'Recipe' END
           AS owner_kind,
         coalesce(r.id, m.id) AS owner_id,
         coalesce(r.name, m.name) AS owner_name,
         l.id, l.food_key, l.name, l.amount, l.unit, l.grams, l.state, l.note,
         l.group_name, l.nutrients_json, l.estimate
  FROM ingredient_lines l
  LEFT JOIN recipes r ON r.id = l.recipe_id
  LEFT JOIN saved_meals m ON m.id = l.meal_id
  WHERE r.deleted_at IS NULL AND m.deleted_at IS NULL
  ORDER BY owner_kind, owner_name COLLATE NOCASE, owner_id, l.position
`;

function ownedLine(row: OwnedRow) {
  return {
    ...ingredientFromRow(row),
    ownerKind: row.owner_kind,
    ownerId: row.owner_id,
    ownerName: row.owner_name,
  };
}

/** The lookup of each food that can be on a line. A saved meal cannot. */
function foodLookup(
  main: Database.Database,
  restaurants: Database.Database | null,
  catalog: CatalogStore,
  portions: PortionService,
): FoodLookup {
  const clock = {now: () => new Date()};
  const lookup = new ProviderFoodLookup();
  const replacements = new SqliteReplacements(main, catalog);
  lookup.add(new SqliteFoodService(main, clock, {foods: lookup, replacements}));
  lookup.add(
    new SqliteRecipeService({
      db: main,
      clock,
      foods: lookup,
      portions,
      replacements,
    }),
  );
  if (restaurants !== null) {
    lookup.add(new SqliteRestaurantService(restaurants));
  }
  lookup.add(new CatalogProvider(catalog));
  return lookup;
}

function number(value: number): string {
  return String(Math.round(value * 100) / 100);
}

function describe({line, expectedGrams}: LineDifference<OwnedLine>): string {
  const amount = line.amount === null ? 'not known' : number(line.amount);
  const unit = line.unit === null ? 'none' : JSON.stringify(line.unit);
  return (
    `${line.ownerKind} ${JSON.stringify(line.ownerName)} (${line.ownerId}), ` +
    `line ${JSON.stringify(line.name)} (${line.id}): ` +
    `amount ${amount}, unit ${unit}, ` +
    `stored grams ${number(line.grams ?? 0)}, ` +
    `expected grams ${number(expectedGrams)}.`
  );
}

function report(config: ServerConfig): void {
  if (!fs.existsSync(config.mainDb)) {
    throw new Error(
      `There is no database ${config.mainDb}. Give the data folder with --dir.`,
    );
  }
  const catalog = new FileCatalogStore(config.catalogDir);
  let main: Database.Database | null = null;
  let restaurants: Database.Database | null = null;
  try {
    main = openReadOnlyDatabase(config.mainDb, 'main');
    if (fs.existsSync(config.restaurantsDb)) {
      restaurants = openReadOnlyDatabase(config.restaurantsDb, 'restaurants');
    }
    // Unlike `current`, this throws if the catalog cannot be read.
    catalog.reload();
    const portions = new RulePortionService(loadPortionRules());
    const lines = (main.prepare(SELECT_LINES).all() as OwnedRow[]).map(
      ownedLine,
    );
    const differences = findLineDifferences(
      lines,
      foodLookup(main, restaurants, catalog, portions),
      portions,
    );
    if (catalog.current() === null) {
      console.log(
        'There is no food catalog. Lines of catalog foods get a check of g and kg only.',
      );
    }
    for (const difference of differences) console.log(describe(difference));
    const count = differences.length;
    console.log(
      `Found ${count} line${count === 1 ? '' : 's'} with a difference.`,
    );
    console.log(
      'Some weights can be set on purpose, and Crumb corrected nothing.',
    );
  } finally {
    catalog.close();
    restaurants?.close();
    main?.close();
  }
}

function run(args: string[]): number {
  try {
    const {values} = parseArgs({args, options: {dir: {type: 'string'}}});
    const env =
      values.dir === undefined
        ? process.env
        : {...process.env, CRUMB_DATA_DIR: values.dir};
    report(loadConfig(env));
    return 0;
  } catch (error) {
    console.error(
      `error: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
}

const entry = process.argv[1];
if (
  entry !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(entry)).href
) {
  process.exitCode = run(process.argv.slice(2));
}
