/** @fileoverview Imports the Indian Nutrient Databank from a CSV file. */
import type {
  CatalogFood,
  CatalogImporter,
  ImportCounts,
  InputFile,
} from '../../core/contracts/catalog.ts';

/** Reads the "Nutrient Data" sheet of INDB, saved as CSV. */
export class IndbImporter implements CatalogImporter {
  readonly source: 'indb' = 'indb';
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  inputFiles(): readonly InputFile[] {
    return [{name: 'indb.csv', path: this.file}];
  }

  foods(): Iterable<CatalogFood> {
    throw new Error(`Crumb cannot import ${this.file} yet.`);
  }

  counts(): ImportCounts {
    return {};
  }
}
