/** @fileoverview A bad input gets a message that says what to send. */
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {startCrumb, TRANSPORTS} from './clients.ts';

describe.each(TRANSPORTS)('input messages over %s', transport => {
  let crumb: Awaited<ReturnType<typeof startCrumb>>;

  beforeEach(async () => {
    crumb = await startCrumb(transport);
  });
  afterEach(() => crumb.close());

  it.each([{}, {status: 'done'}])(
    'names each status for set_day %o',
    async args => {
      const answer = await crumb.write.call('set_day', {
        food_day: '2026-12-26',
        ...args,
      });
      expect(answer.error).toContain('complete, incomplete, fast or null');
      expect(answer.error).toContain('null clears');
    },
  );

  it('says what to send for a nutrient name without a unit', async () => {
    const answer = await crumb.read.call('get_metrics', {
      nutrients: transport === 'MCP' ? ['iron'] : 'iron',
    });
    expect(answer.error).toContain('for example kcal,iron_mg');
  });
});
