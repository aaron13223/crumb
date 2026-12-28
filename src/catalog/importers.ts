/** @fileoverview Creates the sources of a build from the command options. */
import type {
  CatalogImporter,
  CatalogSource,
} from '../core/contracts/catalog.ts';
import {CrumbError} from '../core/contracts/errors.ts';
import type {SourceType} from '../schemas/sources.ts';
import {FoodFileImporter} from '../sources/food_file/food_file_importer.ts';
import {createHealthifyImporter} from '../sources/healthify/healthify_source.ts';
import type {HealthifyFiles} from '../sources/healthify/healthify_source.ts';
import {IndbImporter} from '../sources/indb/indb_importer.ts';
import {UsdaImporter} from '../sources/usda/usda_importer.ts';

/** The files and folders of the food databases. */
export interface ImporterInputs {
  /** Folders with the USDA CSV files. Null leaves that part out. */
  readonly usdaSrLegacy: string | null;
  readonly usdaFoundation: string | null;
  /** Food files of other databases. */
  readonly foodFiles: readonly string[];
}

/** Folders for the USDA importer. */
export interface UsdaImporterInputs {
  /** Folder with the SR Legacy CSV files. */
  readonly srLegacyDir?: string;
  /** Folder with the Foundation CSV files. */
  readonly foundationDir?: string;
}

/** Makers for the importers that `sources.yaml` names. */
export interface SourceImporterFactories {
  /** Makes the Healthify importer. */
  readonly healthify?: (files: HealthifyFiles) => CatalogImporter;
  /** Makes the INDB importer. */
  readonly indb?: (file: string) => CatalogImporter;
  /** Makes the USDA importer. */
  readonly usda?: (options: UsdaImporterInputs) => CatalogImporter;
  /** Makes a food file importer. */
  readonly food_file?: (file: string) => CatalogImporter;
}

/** The real importer makers for the four source types. */
export const DEFAULT_SOURCE_IMPORTER_FACTORIES: Required<SourceImporterFactories> =
  {
    healthify: createHealthifyImporter,
    indb: file => new IndbImporter(file),
    usda: options => new UsdaImporter(options),
    food_file: file => new FoodFileImporter(file),
  };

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

const RESERVED_PREFIXES = new Set([
  'entry',
  'water',
  'image',
  'own',
  'recipe',
  'meal',
  'menu',
]);

/**
 * Throws when a source prefix is reserved or two sources have the same prefix.
 * If `file` is given, the message starts with that file name.
 */
export function requireOwnPrefixes(
  sources: readonly CatalogSource[],
  file?: string,
): void {
  const prefixes = sources.map(({importer}) => importer.source);
  const reserved = prefixes.find(name => RESERVED_PREFIXES.has(name));
  if (reserved !== undefined) {
    const message = `The source prefix "${reserved}" is reserved. Give the source another prefix.`;
    throw new CrumbError(
      'invalid_input',
      file === undefined ? message : `${file}: ${message}`,
    );
  }
  const repeated = prefixes.find((name, i) => prefixes.indexOf(name) !== i);
  if (repeated !== undefined) {
    const message =
      `Two food databases have the prefix "${repeated}". ` +
      'Give each database its own prefix.';
    throw new CrumbError(
      'invalid_input',
      file === undefined ? message : `${file}: ${message}`,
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
