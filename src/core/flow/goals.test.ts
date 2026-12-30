import {describe, expect, it} from 'vitest';
import {startCrumb, TRANSPORTS} from '../../../tests/contract/clients.ts';
import {mountApi} from '../../api/routes.ts';
import {SqliteTokenService} from '../../auth/token_service.ts';
import {createApp} from '../../server/app.ts';
import {loadConfig} from '../../server/config.ts';
import {setGoalInputSchema} from '../../schemas/log.ts';
import {crumbError, setupFlow} from './test_helpers.ts';

/** The food day of the fixed clock. */
const TODAY = '2026-12-27';

const OLD_KCAL = {
  metric: 'kcal',
  kind: 'target',
  amount: 2000,
  start_date: '2026-12-01',
};
const SODIUM_RANGE = {
  metric: 'sodium_mg',
  kind: 'range',
  amount: 1500,
  amount_max: 2300,
  start_date: TODAY,
};
const LATER_KCAL = {
  metric: 'kcal',
  kind: 'maximum',
  amount: 1800,
  start_date: '2026-12-31',
};
const SENT = [
  OLD_KCAL,
  // Without start_date the goal starts today.
  {metric: 'sodium_mg', kind: 'range', amount: 1500, amount_max: 2300},
  LATER_KCAL,
];
const ALL = {
  goals: [OLD_KCAL, SODIUM_RANGE],
  history: [OLD_KCAL, LATER_KCAL, SODIUM_RANGE],
};

function changes(main: ReturnType<typeof setupFlow>['main']): unknown {
  return main.prepare('SELECT total_changes()').pluck().get();
}

describe('setGoal and getGoals', () => {
  it('gives no goals before the first goal', () => {
    const {app} = setupFlow();
    expect(app.getGoals()).toEqual({goals: [], history: []});
  });

  it('gives the goals of today and all dated goals without food', () => {
    const {app} = setupFlow();
    expect(app.setGoal(setGoalInputSchema.parse({goals: SENT}))).toStrictEqual(
      ALL,
    );
    expect(app.getGoals()).toStrictEqual(ALL);
  });

  it.each([{}, {goals: []}])('writes nothing for the call %j', input => {
    const {app, main} = setupFlow();
    app.setGoal(setGoalInputSchema.parse({goals: SENT}));
    const before = changes(main);
    expect(app.setGoal(setGoalInputSchema.parse(input))).toStrictEqual(ALL);
    expect(changes(main)).toBe(before);
  });

  it('stores nothing if one goal of the call is bad', () => {
    const {app} = setupFlow();
    const error = crumbError(() =>
      app.setGoal(
        setGoalInputSchema.parse({
          goals: [OLD_KCAL, {metric: 'fat_g', kind: 'range', amount: 40}],
        }),
      ),
    );
    expect(error?.code).toBe('invalid_input');
    expect(error?.message).toContain(`fat_g goal from ${TODAY}`);
    expect(app.getGoals()).toEqual({goals: [], history: []});
  });

  it('answers GET /api/goals with the goals', async () => {
    const {app, main, clock} = setupFlow();
    app.setGoal(setGoalInputSchema.parse({goals: SENT}));
    const tokens = new SqliteTokenService(main, clock);
    const server = createApp({
      config: loadConfig({}),
      tokens,
      health: () => ({ok: true}),
      mount: routes => mountApi(routes, app),
    });
    const response = await server.request('/api/goals', {
      headers: {
        host: 'localhost',
        authorization: `Bearer ${tokens.issue('reader', 'read').token}`,
      },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toStrictEqual(ALL);
  });
});

describe.each(TRANSPORTS)('set_goal over %s', transport => {
  it('stores a range, reads it with an empty call and refuses a bad one', async () => {
    const crumb = await startCrumb(transport);
    try {
      const set = await crumb.write.call('set_goal', {goals: SENT});
      expect(set.data).toEqual(ALL);

      const bad = await crumb.write.call('set_goal', {
        goals: [{metric: 'fat_g', kind: 'target', amount: 50, amount_max: 70}],
      });
      expect(bad.ok).toBe(false);
      expect(bad.error).toContain('Remove amount_max, or send the kind range.');
      expect(bad.error).not.toContain('CHECK constraint');

      const read = await crumb.write.call('set_goal', {});
      expect(read.data).toEqual(ALL);
    } finally {
      crumb.close();
    }
  });
});
