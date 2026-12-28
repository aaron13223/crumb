/** @fileoverview Creates the list of catalog importers. */
import type {CatalogImporter} from '../core/contracts/catalog.ts';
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

/** Creates the importer of every source that is given. */
export function createImporters(inputs: ImporterInputs): CatalogImporter[] {
  const importers: CatalogImporter[] = inputs.foodFiles.map(
    file => new FoodFileImporter(file),
  );
  if (inputs.usdaSrLegacy !== null || inputs.usdaFoundation !== null) {
    importers.push(
      new UsdaImporter({
        srLegacyDir: inputs.usdaSrLegacy ?? undefined,
        foundationDir: inputs.usdaFoundation ?? undefined,
      }),
    );
  }
  const sources = importers.map(importer => importer.source);
  const repeated = sources.find((name, i) => sources.indexOf(name) !== i);
  if (repeated !== undefined) {
    throw new Error(
      `Two food databases have the prefix "${repeated}". Give each database its own prefix.`,
    );
  }
  return importers;
}
