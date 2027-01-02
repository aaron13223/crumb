import {describe, expect, it} from 'vitest';
import {memoryMain} from '../../../tests/fixtures/core.ts';
import {CONTENT_COLUMNS} from './write_old_version.ts';

/** The columns that going back never restores. */
const KEPT = [
  'id',
  'version',
  'created_at',
  'updated_at',
  'deleted_at',
  'import_key',
  'logged_from',
  'log_group',
  'made_by_key',
  'made_by_item',
];

describe('CONTENT_COLUMNS', () => {
  // A new column must go into CONTENT_COLUMNS or into the kept columns.
  it.each(['log_entries', 'water_entries'] as const)(
    'decides about each column of %s',
    table => {
      const columns = (
        memoryMain().pragma(`table_info(${table})`) as {name: string}[]
      ).map(column => column.name);
      expect(columns.filter(column => !KEPT.includes(column)).sort()).toEqual(
        [...CONTENT_COLUMNS[table]].sort(),
      );
    },
  );
});
