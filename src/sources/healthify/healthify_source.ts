/** @fileoverview Creates the importer of a Healthify database. */
import path from 'node:path';
import type {CatalogImporter} from '../../core/contracts/catalog.ts';
import {loadCorrections} from './corrections.ts';
import {HealthifyImporter} from './healthify_importer.ts';
import {loadNameList} from './name_list.ts';

/** The files of a Healthify source. */
export interface HealthifyFiles {
  /** The SQLite database. */
  readonly path: string;
  /** A YAML file with reviewed corrections. Null means no corrections. */
  readonly corrections: string | null;
}

/** Creates the importer. Its food keys have the prefix `hme`. */
export function createHealthifyImporter(
  files: HealthifyFiles,
): CatalogImporter {
  const knownZeroFile = path.join(import.meta.dirname, 'known_zero.yaml');
  const dryStaplesFile = path.join(import.meta.dirname, 'dry_staples.yaml');
  const knownZero = loadNameList(knownZeroFile);
  const dryStaples = loadNameList(dryStaplesFile);
  const corrections =
    files.corrections === null ? {} : loadCorrections(files.corrections);
  return new HealthifyImporter({
    file: files.path,
    corrections,
    knownZero,
    dryStaples,
    correctionsFile: files.corrections,
    knownZeroFile,
    dryStaplesFile,
  });
}
