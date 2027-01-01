import {describe, expect, it} from 'vitest';
import type {Image} from '../../schemas/images.ts';
import type {ImageService} from '../contracts/images.ts';
import {getItemInputSchema} from '../../schemas/items.ts';
import {getLogInputSchema, setGoalInputSchema} from '../../schemas/log.ts';
import {DEFAULT_USER_SETTINGS} from '../contracts/settings.ts';
import {
  copyEntriesInputSchema,
  logFoodInputSchema,
  logWaterInputSchema,
} from '../../schemas/log.ts';
import {CrumbApp} from './crumb_app.ts';
import type {CrumbDeps} from './flow_types.ts';
import {setupFlow} from './test_helpers.ts';

const DAY = '2026-12-27';
const NEXT = '2026-12-28';

function getLog(
  app: ReturnType<typeof setupFlow>['app'],
  data: Record<string, unknown>,
): ReturnType<typeof app.getLog> {
  return app.getLog(getLogInputSchema.parse(data));
}

describe('CrumbApp setup and goals', () => {
  it('passes each image method to the image service', () => {
    const {app} = setupFlow();
    const image: Image = {
      id: 'image:abc',
      width: 10,
      height: 20,
      bytes: 30,
      caption: 'Cover',
      deleted: false,
      created_at: '2026-12-27T08:00:00.000Z',
      updated_at: '2026-12-27T08:00:00.000Z',
    };
    const seen: Array<[string, unknown]> = [];
    const service: ImageService = {
      add(value) {
        seen.push(['add', value]);
        return image;
      },
      get(id) {
        seen.push(['get', id]);
        return image;
      },
      setCaption(id, caption) {
        seen.push(['setCaption', {id, caption}]);
        return image;
      },
      remove() {
        return true;
      },
      restore() {
        return true;
      },
      setLinks() {},
      forTargets() {
        return new Map();
      },
      keep() {},
      copyLinks() {},
      relink() {
        return {deleted: [], gone: []};
      },
      expired(now) {
        seen.push(['expired', now]);
        return ['image:abc'];
      },
      purge(ids) {
        seen.push(['purge', ids]);
      },
      ids() {
        seen.push(['ids', undefined]);
        return ['image:abc'];
      },
    };
    (app as unknown as {deps: {images: ImageService}}).deps.images = service;

    const newImage = {
      id: 'image:abc',
      width: 10,
      height: 20,
      bytes: 30,
      caption: null,
    };
    expect(app.addImage(newImage)).toEqual(image);
    expect(app.getImage('image:abc')).toEqual(image);
    expect(app.updateImage({id: 'image:abc', caption: 'New'})).toEqual(image);
    const now = new Date('2026-12-27T08:00:00.000Z');
    expect(app.expiredImages(now)).toEqual(['image:abc']);
    app.purgeImages(['image:abc']);
    expect(app.imageIds()).toEqual(['image:abc']);
    expect(seen).toEqual([
      ['add', newImage],
      ['get', 'image:abc'],
      ['setCaption', {id: 'image:abc', caption: 'New'}],
      ['expired', now],
      ['purge', ['image:abc']],
      ['ids', undefined],
    ]);
  });

  it('createCrumb returns a CrumbApp', () => {
    const {app} = setupFlow();
    expect(app).toBeInstanceOf(CrumbApp);
  });

  it('reads and saves the default settings through CrumbApp', () => {
    const {app, main} = setupFlow();
    const server = {
      time_zone: 'Asia/Kolkata',
      glass_ml: 250,
      bottle_ml: 1000,
    };
    const first = {...DEFAULT_USER_SETTINGS, ...server};
    expect(app.getSettings()).toEqual(first);
    expect(app.saveSettings({})).toEqual(first);
    const saved = {...first, day_start: '01:00'};
    expect(app.saveSettings({day_start: '01:00'})).toEqual(saved);
    expect(app.getSettings()).toEqual(saved);
    // The values of the server are not in the stored settings.
    expect(
      Object.keys(main.prepare('SELECT * FROM settings').get() as object),
    ).toEqual(['id', 'meal_times_json', 'day_start', 'updated_at']);
  });

  it('defaults a goal start date to today and leaves old days alone', () => {
    const {app} = setupFlow();
    const result = app.setGoal(
      setGoalInputSchema.parse({
        goals: [
          {metric: 'kcal', kind: 'target', amount: 2000},
          {metric: 'water_ml', kind: 'target', amount: 3000},
        ],
      }),
    );
    expect(result.goals).toHaveLength(2);
    expect(result.goals.every(goal => goal.start_date === DAY)).toBe(true);
    expect(result.goals.map(goal => goal.metric)).toEqual(['kcal', 'water_ml']);

    const future = app.setGoal(
      setGoalInputSchema.parse({
        goals: [
          {
            metric: 'protein_g',
            kind: 'minimum',
            amount: 100,
            start_date: NEXT,
          },
        ],
      }),
    );
    expect(future.goals.map(goal => goal.metric)).toEqual(['kcal', 'water_ml']);

    app.logWater(
      logWaterInputSchema.parse({amount: 1, unit: 'glass', food_day: DAY}),
    );
    app.logWater(
      logWaterInputSchema.parse({
        amount: 1,
        unit: 'glass',
        food_day: '2026-12-20',
      }),
    );
    const oldDay = getLog(app, {from: '2026-12-20', view: 'day'});
    expect(oldDay.days[0]?.goals).toEqual([]);
    const today = getLog(app, {from: DAY, view: 'day'});
    expect(today.days[0]?.goals).toHaveLength(2);
  });

  it('replaces a goal with the same metric and start date', () => {
    const {app} = setupFlow();
    app.setGoal(
      setGoalInputSchema.parse({
        goals: [{metric: 'kcal', kind: 'target', amount: 2000}],
      }),
    );
    const result = app.setGoal(
      setGoalInputSchema.parse({
        goals: [{metric: 'kcal', kind: 'maximum', amount: 1800}],
      }),
    );
    expect(result.goals).toEqual([
      {metric: 'kcal', kind: 'maximum', amount: 1800, start_date: DAY},
    ]);
  });
});

describe('CrumbApp integration totals', () => {
  it('combines a saved meal, water, a copied day and a week average with missing values', () => {
    const {app} = setupFlow();
    app.setGoal(
      setGoalInputSchema.parse({
        goals: [{metric: 'kcal', kind: 'target', amount: 2000}],
      }),
    );
    const meal = app.saveMeal({
      name: 'Dal Meal',
      items: [
        {food_key: 'demo:1', amount: 150, unit: 'g'},
        {food_key: 'demo:2', amount: 150, unit: 'g'},
      ],
    });
    const weekStart = '2026-12-21';
    const weekEnd = '2026-12-22';
    app.logFood(
      logFoodInputSchema.parse({
        items: [{food_key: meal.id, amount: 1}],
        food_day: weekStart,
        meal: 'lunch',
      }),
    );
    app.logWater(
      logWaterInputSchema.parse({
        amount: 2,
        unit: 'glass',
        food_day: weekStart,
      }),
    );
    app.copyEntries(
      copyEntriesInputSchema.parse({
        from_day: weekStart,
        to_day: weekEnd,
        include_water: true,
      }),
    );

    const log = getLog(app, {from: weekStart, to: weekEnd, view: 'week'});
    expect(log.days).toEqual([]);
    expect(log.averages).toHaveLength(1);
    const average = log.averages[0];
    expect(average?.days_with_food).toBe(2);
    expect(average?.average.kcal).toBe(360);
    expect(average?.water_ml).toBe(500);
    expect(average?.days_with_water).toBe(2);
    expect(average?.incomplete).toContainEqual({
      nutrient: 'fibre_g',
      days: [weekStart, weekEnd],
    });
    expect(average?.incomplete).toContainEqual({
      nutrient: 'sugar_g',
      days: [weekStart, weekEnd],
    });
  });

  it('runs a recipe through create, edit, copy, scale, log, delete and restore', () => {
    const {app} = setupFlow();
    const created = app.saveRecipe({
      name: 'My Dal',
      servings: 2,
      ingredients: [{food_key: 'demo:1', amount: 150, unit: 'g'}],
    }).recipe;
    const logged = app.logFood(
      logFoodInputSchema.parse({
        items: [{food_key: created.id, amount: 1, unit: 'serving'}],
        food_day: DAY,
        meal: 'lunch',
      }),
    );
    const original = logged.entries[0];

    const edited = app.saveRecipe({
      id: created.id,
      version: created.version,
      name: 'Edited Dal',
      ingredients: [{food_key: 'demo:2', amount: 150, unit: 'g'}],
    }).recipe;
    expect(edited.version).toBe(2);
    const copied = app.saveRecipe({
      copy_from: created.id,
      name: 'Dal Copy',
    }).recipe;
    expect(copied.id).not.toBe(created.id);
    const scaled = app.getItem(
      getItemInputSchema.parse({id: created.id, scale: {factor: 2}}),
    );
    expect(scaled.recipes?.[0]?.ingredients[0]?.amount).toBe(300);

    const deleted = app.deleteItem({id: created.id});
    expect(deleted.changed).toBe(true);
    expect(
      app.getItem(getItemInputSchema.parse({id: created.id})).recipes?.[0]
        ?.deleted,
    ).toBe(true);
    expect(app.restoreItem({id: created.id}).changed).toBe(true);

    const past = app.getItem(
      getItemInputSchema.parse({id: original?.id ?? ''}),
    );
    expect(past.entry?.name).toBe('My Dal');
    expect(past.entry?.nutrients.kcal).toBe(original?.nutrients.kcal);
  });

  it('passes searchFood and getLog through and shows water and total goals', () => {
    const {app} = setupFlow();
    app.setGoal(
      setGoalInputSchema.parse({
        goals: [{metric: 'water_ml', kind: 'target', amount: 2000}],
      }),
    );
    const search = app.searchFood({query: 'dal', limit: 5});
    expect(search.sure).toBe(true);
    app.logWater(
      logWaterInputSchema.parse({amount: 1, unit: 'glass', food_day: DAY}),
    );
    const log = getLog(app, {from: DAY, view: 'day'});
    expect(log.days[0]?.water_ml).toBe(250);
    expect(log.days[0]?.goals[0]).toMatchObject({
      metric: 'water_ml',
      amount: 2000,
    });
  });

  it('passes own food, recipe and saved meal saves through', () => {
    const {app} = setupFlow();
    const own = app.saveFood({name: 'Toast', nutrients: {kcal: 100}});
    expect(own.food_key).toMatch(/^own:/);
    const recipe = app.saveRecipe({
      name: 'Toast Meal',
      ingredients: [{food_key: own.id, amount: 100, unit: 'g'}],
    });
    expect(recipe.recipe.id).toMatch(/^recipe:/);
    expect(recipe.recipe.name).toBe('Toast Meal');
    const meal = app.saveMeal({
      name: 'Toast Plate',
      items: [{food_key: own.id, amount: 100, unit: 'g'}],
    });
    expect(meal.id).toMatch(/^meal:/);
    expect(meal.total.nutrients.kcal).toBe(100);
  });
});

function dependenciesOf(app: ReturnType<typeof setupFlow>['app']): CrumbDeps {
  return (app as unknown as {readonly deps: CrumbDeps}).deps;
}

describe('CrumbDeps atomic', () => {
  it('undoes every write when the action throws', () => {
    const {app, main} = setupFlow();
    const {atomic} = dependenciesOf(app);
    expect(() =>
      atomic(() => {
        main
          .prepare(
            'INSERT INTO import_ids (client_id, entry_hash, created_at) VALUES (?, ?, ?)',
          )
          .run('client-1', 'hash', '2026-12-27T08:00:00.000Z');
        main
          .prepare(
            'INSERT INTO import_rows (client_id, row_id, position) VALUES (?, ?, ?)',
          )
          .run('client-1', 'entry:abc', 0);
        throw new Error('stop');
      }),
    ).toThrow('stop');
    expect(main.prepare('SELECT count(*) FROM import_ids').pluck().get()).toBe(
      0,
    );
    expect(main.prepare('SELECT count(*) FROM import_rows').pluck().get()).toBe(
      0,
    );
  });

  it('works inside another transaction', () => {
    const {app, main} = setupFlow();
    const {atomic} = dependenciesOf(app);
    main.transaction(() => {
      atomic(() => {
        main
          .prepare(
            'INSERT INTO import_ids (client_id, entry_hash, created_at) VALUES (?, ?, ?)',
          )
          .run('client-1', 'hash', '2026-12-27T08:00:00.000Z');
        main
          .prepare(
            'INSERT INTO import_rows (client_id, row_id, position) VALUES (?, ?, ?)',
          )
          .run('client-1', 'entry:abc', 0);
      });
    })();
    expect(main.prepare('SELECT count(*) FROM import_ids').pluck().get()).toBe(
      1,
    );
    expect(main.prepare('SELECT count(*) FROM import_rows').pluck().get()).toBe(
      1,
    );
  });
});

describe('CrumbApp groups of entries', () => {
  it('gives the foods of one logged saved meal the same group', () => {
    const {app} = setupFlow();
    const meal = app.saveMeal({
      name: 'Test Thali',
      items: [{food_key: 'demo:1'}, {food_key: 'demo:5'}],
    });
    const log = () =>
      app.logFood(
        logFoodInputSchema.parse({items: [{food_key: meal.id}], meal: 'lunch'}),
      ).entries;
    const first = log();
    const second = log();
    const groupsOf = (entries: readonly {log_group: string | null}[]) => [
      ...new Set(entries.map(entry => entry.log_group)),
    ];
    for (const entries of [first, second]) {
      expect(entries).toHaveLength(2);
      expect(entries.map(entry => entry.logged_from)).toEqual([
        meal.id,
        meal.id,
      ]);
      expect(groupsOf(entries)).toEqual([expect.stringMatching(/^group:/)]);
    }
    expect(groupsOf(first)).not.toEqual(groupsOf(second));

    // Each later answer shows the same two fields.
    const fields = (entry: (typeof first)[number]) => ({
      id: entry.id,
      logged_from: entry.logged_from,
      log_group: entry.log_group,
    });
    expect(getLog(app, {from: DAY}).entries.map(fields)).toEqual(
      expect.arrayContaining([...first, ...second].map(fields)),
    );
    const one = first[0];
    if (one === undefined) throw new Error('No entry.');
    const updated = app.updateEntry({id: one.id, amount: 2}).entry;
    expect(updated === null ? null : fields(updated)).toEqual(fields(one));
    // A copy of the day keeps the meal and makes one new group for each.
    const copies = app.copyEntries(
      copyEntriesInputSchema.parse({from_day: DAY, to_day: NEXT}),
    ).entries;
    expect(copies.map(entry => entry.logged_from)).toEqual(
      Array.from({length: 4}, () => meal.id),
    );
    expect(groupsOf(copies)).toHaveLength(2);
    for (const group of groupsOf(copies)) {
      expect([...groupsOf(first), ...groupsOf(second)]).not.toContain(group);
    }
  });
});
