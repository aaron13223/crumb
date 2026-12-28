/** @fileoverview Import entries from another food log. */
import type {
  ImportLogInput,
  ImportLogOutput,
} from '../../schemas/import_log.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {CrumbDeps} from './flow_types.ts';

const NOT_READY =
  'Importing is not ready. Send no entries until the server has the import feature.';

/** Imports entries from another food log. */
export function importLog(
  deps: CrumbDeps,
  input: ImportLogInput,
): ImportLogOutput {
  void deps;
  void input;
  throw new CrumbError('invalid_input', NOT_READY);
}
