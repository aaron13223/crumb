/** @fileoverview Creates the sources of a build from the command options. */
import type {
  CatalogImporter,
  CatalogSource,
} from '../core/contracts/catalog.ts';
import type {SourceType} from '../schemas/sources.ts';
import {FoodFileImporter} from '../sources/food_file/food_file_importer.ts';
import {UsdaImporter} from '../sources/usda/usda_importer.ts';

/** The files and folders of the food databases. */
export interface ImporterInputs {
  /** Folders with the USDA CSV files. Null leaves that part out. */
  readonly usdaSrLegacy: string | null;
  readonly usdaFoundation: string | null;
  /** Food files of other databases. */
  readonly foodFiles: readonly string[];
}

function plainSource(
  importer: CatalogImporter,
  type: SourceType,
  name: string,
): CatalogSource {
  return {
    importer,
    info: {
      type,
      name,
      version: null,
      license: null,
      attribution: null,
      url: null,
    },
  };
}

/** Throws when two sources have the same key prefix. */
export function requireOwnPrefixes(sources: readonly CatalogSource[]): void {
  const prefixes = sources.map(({importer}) => importer.source);
  const repeated = prefixes.find((name, i) => prefixes.indexOf(name) !== i);
  if (repeated !== undefined) {
    throw new Error(
      `Two food databases have the prefix "${repeated}". Give each database its own prefix.`,
    );
  }
}

/** Creates every source that is given. The order is the priority. */
export function createSources(inputs: ImporterInputs): CatalogSource[] {
  const sources = inputs.foodFiles.map(file => {
    const importer = new FoodFileImporter(file);
    return plainSource(importer, 'food_file', importer.source);
  });
  if (inputs.usdaSrLegacy !== null || inputs.usdaFoundation !== null) {
    const importer = new UsdaImporter({
      srLegacyDir: inputs.usdaSrLegacy ?? undefined,
      foundationDir: inputs.usdaFoundation ?? undefined,
    });
    sources.push(plainSource(importer, 'usda', 'USDA FoodData Central'));
  }
  requireOwnPrefixes(sources);
  return sources;
}
