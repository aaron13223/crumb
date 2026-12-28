import {describe, expect, it} from 'vitest';
import {importLogInputSchema} from '../../schemas/import_log.ts';
import {CrumbError} from '../contracts/errors.ts';
import {setupFlow} from './test_helpers.ts';

describe('importLog', () => {
  it('reports that import is not ready and writes nothing', () => {
    const {app, main} = setupFlow();
    const input = importLogInputSchema.parse({
      entries: [{client_id: 'client-1'}],
    });
    let caught: unknown = null;
    try {
      app.importLog(input);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CrumbError);
    expect((caught as CrumbError).code).toBe('invalid_input');
    expect((caught as CrumbError).message).toMatch(/not ready/);
    expect(main.prepare('SELECT count(*) FROM import_ids').pluck().get()).toBe(
      0,
    );
  });
});
