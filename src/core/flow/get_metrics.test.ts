import {describe, expect, it} from 'vitest';
import {getMetricsInputSchema} from '../../schemas/metrics.ts';
import {setupFlow} from './test_helpers.ts';

describe('getMetrics', () => {
  it('reads the last 7 finished days through the app', () => {
    const {app} = setupFlow();
    app.setDay({food_day: '2026-12-26', status: 'fast'});
    const result = app.getMetrics(
      getMetricsInputSchema.parse({nutrients: ['kcal']}),
    );
    // The clock stands on 2026-12-27.
    expect(result).toMatchObject({
      from: '2026-12-20',
      to: '2026-12-26',
      days: {in_period: 7, counted: 1},
      nutrients: [{nutrient: 'kcal', mean: 0, days_used: 1}],
    });
  });
});
