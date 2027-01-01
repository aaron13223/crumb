import {describe, expect, it} from 'vitest';
import {
  getLogInputSchema,
  logFoodInputSchema,
  logWaterInputSchema,
} from '../../schemas/log.ts';
import {crumbError, errorCode, setupFlow} from './test_helpers.ts';

const DAY = '2026-12-27';
const PAST = '2026-12-26';
const LATER = '2027-01-26T13:05:00+05:30';

type FlowApp = ReturnType<typeof setupFlow>['app'];

const LINES = [{food_key: 'demo:1', amount: 150, unit: 'g'}];

function logInput(repeatKey?: string) {
  return logFoodInputSchema.parse({
    items: [{food_key: 'demo:2', amount: 1, unit: 'katori'}],
    food_day: DAY,
    meal: 'lunch',
    repeat_key: repeatKey,
  });
}

/** One item of each kind that has a version. */
const KINDS: readonly (readonly [string, (app: FlowApp) => string])[] = [
  ['food entry', app => app.logFood(logInput()).entries[0]?.id ?? ''],
  [
    'water',
    app =>
      app.logWater(
        logWaterInputSchema.parse({amount: 1, unit: 'glass', food_day: DAY}),
      ).entry.id,
  ],
  [
    'own food',
    app => app.saveFood({name: 'Test Toast', nutrients: {kcal: 100}}).id,
  ],
  [
    'recipe',
    app => app.saveRecipe({name: 'Test Recipe', ingredients: LINES}).recipe.id,
  ],
  ['saved meal', app => app.saveMeal({name: 'Test Meal', items: LINES}).id],
];

function versionOf(app: FlowApp, id: string): number | undefined {
  const output = app.getItem({
    id,
    include_deleted: true,
    limit: 25,
    offset: 0,
  });
  return (
    output.entry ??
    output.water ??
    output.own_foods?.[0] ??
    output.recipes?.[0] ??
    output.saved_meals?.[0]
  )?.version;
}

function saveMenu(app: FlowApp) {
  return app.saveMenuItem({
    restaurant: {name: 'Cafe One'},
    name: 'Test Toast',
    sizes: [{label: 'Regular', grams: 100, nutrients: {kcal: 300}}],
  });
}

function count(
  main: ReturnType<typeof setupFlow>['main'],
  table: string,
): unknown {
  return main.prepare(`SELECT count(*) FROM ${table}`).pluck().get();
}

describe('repeat keys', () => {
  it('makes no second entry for a repeat after 30 days', () => {
    const {app, main, clock} = setupFlow();
    const first = app.logFood(logInput('key-1'));
    clock.set(LATER);
    expect(app.logFood(logInput('key-1'))).toEqual(first);
    expect(count(main, 'log_entries')).toBe(1);
  });

  it('keeps an entry deleted when the log call comes again', () => {
    const {app, main} = setupFlow();
    const id = app.logFood(logInput('key-1')).entries[0]?.id ?? '';
    app.deleteItem({id});
    app.logFood(logInput('key-1'));
    expect(
      app.getItem({id, include_deleted: true, limit: 25, offset: 0}),
    ).toMatchObject({entry: {deleted: true}});
    expect(count(main, 'log_entries')).toBe(1);
  });

  it('refuses one key for delete and then restore', () => {
    const {app} = setupFlow();
    const id = app.logFood(logInput()).entries[0]?.id ?? '';
    app.deleteItem({id, repeat_key: 'key-1'});
    expect(errorCode(() => app.restoreItem({id, repeat_key: 'key-1'}))).toBe(
      'repeat_conflict',
    );
    expect(versionOf(app, id)).toBe(2);
  });

  it('checks the key before "already so", and then the version', () => {
    const {app} = setupFlow();
    const id = app.logFood(logInput()).entries[0]?.id ?? '';
    const first = app.deleteItem({id, version: 1, repeat_key: 'key-1'});
    expect(first).toMatchObject({changed: true, version: 2});
    // The stored answer, not "already so".
    expect(app.deleteItem({id, version: 1, repeat_key: 'key-1'})).toEqual(
      first,
    );
    // The same key with other content, although the item is already deleted.
    expect(
      errorCode(() => app.deleteItem({id, version: 2, repeat_key: 'key-1'})),
    ).toBe('repeat_conflict');
    // "Already so" wins over an old version.
    expect(app.deleteItem({id, version: 1})).toMatchObject({
      changed: false,
      version: 2,
    });
  });

  it.each([
    [
      'save_food',
      (app: FlowApp) =>
        app.saveFood({name: 'Test Toast', repeat_key: 'key-1'}).id,
      'own_foods',
    ],
    [
      'save_recipe',
      (app: FlowApp) =>
        app.saveRecipe({
          name: 'Test Recipe',
          ingredients: LINES,
          repeat_key: 'key-1',
        }).recipe.id,
      'recipes',
    ],
    [
      'save_meal',
      (app: FlowApp) =>
        app.saveMeal({name: 'Test Meal', items: LINES, repeat_key: 'key-1'}).id,
      'saved_meals',
    ],
  ] as const)('makes no second item for %s', (call, save, table) => {
    const {app, main, clock} = setupFlow();
    const first = save(app);
    clock.set(LATER);
    expect(save(app)).toBe(first);
    expect(count(main, table)).toBe(1);
    expect(main.prepare('SELECT call FROM repeat_keys').pluck().all()).toEqual([
      call,
    ]);
  });

  it('does not add a version for a repeated edit', () => {
    const {app} = setupFlow();
    const {id} = app.saveFood({name: 'Test Toast'});
    const edit = {id, version: 1, name: 'New Toast', repeat_key: 'key-1'};
    const first = app.saveFood(edit);
    expect(app.saveFood(edit)).toEqual(first);
    expect(versionOf(app, id)).toBe(2);
  });

  it('sets a day status one time', () => {
    const {app} = setupFlow();
    const input = {
      food_day: PAST,
      status: 'incomplete' as const,
      version: 0,
      repeat_key: 'key-1',
    };
    const first = app.setDay(input);
    app.setDay({food_day: PAST, status: null, version: 1});
    expect(app.setDay(input)).toEqual(first);
    expect(errorCode(() => app.setDay({...input, repeat_key: 'key-2'}))).toBe(
      'version_conflict',
    );
  });

  it.each(['entries', 'day'])(
    'shows the version of a cleared status of an empty day with view %s',
    view => {
      const {app} = setupFlow();
      const day = '2026-12-20';
      app.setDay({food_day: day, status: 'incomplete'});
      app.setDay({food_day: day, status: null});
      const log = app.getLog(getLogInputSchema.parse({from: day, view}));
      expect(log.days).toMatchObject([
        {food_day: day, status: null, status_version: 2, entry_count: 0},
      ]);
      const version = log.days[0]?.status_version;
      expect(
        app.setDay({food_day: day, status: 'fast', version}),
      ).toMatchObject({version: 3});
    },
  );

  it('refuses a key for a menu item and writes nothing', () => {
    const {app, main} = setupFlow();
    const {id} = saveMenu(app);
    for (const action of [
      () => app.deleteItem({id, repeat_key: 'key-1'}),
      () => app.restoreItem({id, repeat_key: 'key-1'}),
    ]) {
      expect(errorCode(action)).toBe('invalid_input');
    }
    expect(count(main, 'repeat_keys')).toBe(0);
    expect(app.deleteItem({id})).toMatchObject({
      changed: true,
      version: null,
    });
    expect(errorCode(() => app.restoreItem({id, version: 1}))).toBe(
      'invalid_input',
    );
  });
});

describe('versions of delete and restore', () => {
  it.each(KINDS)('checks the version of a %s', (label, make) => {
    const {app} = setupFlow();
    const id = make(app);
    expect(versionOf(app, id)).toBe(1);

    const old = crumbError(() => app.deleteItem({id, version: 0}));
    expect(old?.code).toBe('version_conflict');
    expect(old?.details).toEqual({version: 1});
    expect(versionOf(app, id)).toBe(1);

    expect(app.deleteItem({id, version: 1})).toMatchObject({
      changed: true,
      version: 2,
    });
    expect(app.deleteItem({id, version: 1})).toMatchObject({
      changed: false,
      version: 2,
    });
    expect(errorCode(() => app.restoreItem({id, version: 1}))).toBe(
      'version_conflict',
    );
    expect(app.restoreItem({id, version: 2})).toMatchObject({
      changed: true,
      version: 3,
    });
    expect(app.restoreItem({id, version: 1})).toMatchObject({
      changed: false,
      version: 3,
    });
    // Without a version, there is no check.
    expect(app.deleteItem({id})).toMatchObject({changed: true, version: 4});
    expect(app.restoreItem({id})).toMatchObject({changed: true, version: 5});
  });

  it.each(KINDS)(
    'does not delete a %s again for an old call',
    (label, make) => {
      const {app} = setupFlow();
      const id = make(app);
      const first = {id, version: 1, repeat_key: 'phone-1'};
      const answer = app.deleteItem(first);
      app.restoreItem({id, version: 2, repeat_key: 'web-1'});

      // The same call without its key is a new call with an old version.
      expect(errorCode(() => app.deleteItem({id, version: 1}))).toBe(
        'version_conflict',
      );
      // With its key, it gets the stored answer.
      expect(app.deleteItem(first)).toEqual(answer);
      expect(versionOf(app, id)).toBe(3);
      expect(
        app.getItem({id, include_deleted: true, limit: 25, offset: 0}),
      ).not.toMatchObject({entry: {deleted: true}});
    },
  );
});

describe('versions of own foods', () => {
  it('starts at 1, also for a copy, and adds 1 for each edit', () => {
    const {app} = setupFlow();
    const {id, version} = app.saveFood({name: 'Test Toast'});
    expect(version).toBe(1);
    expect(app.saveFood({id, version: 1, name: 'A'}).version).toBe(2);
    expect(app.saveFood({id, name: 'B'}).version).toBe(3);
    expect(app.saveFood({copy_from: id}).version).toBe(1);
  });

  it('refuses an old version and writes nothing', () => {
    const {app} = setupFlow();
    const {id} = app.saveFood({name: 'Test Toast'});
    app.saveFood({id, name: 'A'});
    const error = crumbError(() => app.saveFood({id, version: 1, name: 'B'}));
    expect(error?.code).toBe('version_conflict');
    expect(error?.details).toEqual({version: 2});
    expect(app.saveFood({id, version: 2}).name).toBe('A');
  });

  it('checks not found, then deleted, then the version', () => {
    const {app} = setupFlow();
    expect(
      errorCode(() => app.saveFood({id: 'own:missing00', version: 1})),
    ).toBe('not_found');
    const {id} = app.saveFood({name: 'Test Toast'});
    app.deleteItem({id});
    expect(errorCode(() => app.saveFood({id, version: 1}))).toBe('deleted');
  });

  it('refuses a version for a new food or a copy', () => {
    const {app, main} = setupFlow();
    const error = crumbError(() =>
      app.saveFood({name: 'Test Toast', version: 1}),
    );
    expect(error?.code).toBe('invalid_input');
    expect(error?.message).toContain('Remove version');
    expect(
      errorCode(() => app.saveFood({copy_from: 'demo:1', version: 0})),
    ).toBe('invalid_input');
    expect(count(main, 'own_foods')).toBe(0);
  });
});
