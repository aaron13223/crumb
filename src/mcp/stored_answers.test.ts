/**
 * @fileoverview The update of a database of an old release. Each stored answer
 * must still repeat, and must obey the present output schema of its tool.
 */
import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import type Database from 'better-sqlite3';
import {describe, expect, it} from 'vitest';
import type {z} from 'zod';
import {fixtureCatalog} from '../../tests/fixtures/catalog.ts';
import {FixedClock, memoryRestaurants} from '../../tests/fixtures/core.ts';
import {
  REQUESTS_0_10_0,
  ROWS_0_10_0,
  database0100,
} from '../../tests/fixtures/database_0_10_0.ts';
import {
  REQUESTS_0_9_0,
  ROWS_0_9_0,
  database090,
} from '../../tests/fixtures/database_0_9_0.ts';
import {SqliteTokenService} from '../auth/token_service.ts';
import type {Crumb} from '../core/contracts/crumb.ts';
import {DEFAULT_SETTINGS} from '../core/contracts/platform.ts';
import {migrate} from '../core/db/migrate.ts';
import {createCrumb} from '../core/flow/create_crumb.ts';
import {errorCode} from '../core/flow/test_helpers.ts';
import {getItemInputSchema} from '../schemas/items.ts';
import {
  copyEntriesInputSchema,
  getLogInputSchema,
  logFoodInputSchema,
  logWaterInputSchema,
  updateEntryInputSchema,
} from '../schemas/log.ts';
import {
  saveMealInputSchema,
  saveRecipeInputSchema,
} from '../schemas/recipes.ts';
import {createApp} from '../server/app.ts';
import {loadConfig} from '../server/config.ts';
import {mountMcp} from './mount_mcp.ts';
import {strictSchema} from './strict_schema.ts';
import {TOOLS} from './tools.ts';

/** One month after the fixtures. Keys do not expire. */
const LATER = '2027-01-27T13:05:00+05:30';

type Json = Record<string, unknown>;
type Rows = typeof ROWS_0_9_0;

/** One call of the fixture with a repeat key. */
interface Call {
  readonly name: string;
  readonly tool: keyof typeof SENDERS;
  readonly key: string;
}

/** The fixture of one release and what the update to the present adds. */
interface Release {
  readonly version: string;
  readonly database: () => Database.Database;
  readonly rows: Rows;
  readonly requests: Readonly<Record<string, object>>;
  readonly calls: readonly Call[];
  /** The number of migrations that the database does not have. */
  readonly migrations: number;
  /** The new columns of each table, with their values in old rows. */
  readonly columns: Readonly<Record<string, Json>>;
  /** The new fields of the stored answers. */
  readonly fields: readonly string[];
}

/** Sends a request as a client did, through the present input schema. */
const SENDERS = {
  log_food: (app: Crumb, request: object) =>
    app.logFood(logFoodInputSchema.parse(request)),
  log_water: (app: Crumb, request: object) =>
    app.logWater(logWaterInputSchema.parse(request)),
  update_entry: (app: Crumb, request: object) =>
    app.updateEntry(updateEntryInputSchema.parse(request)),
  copy_entries: (app: Crumb, request: object) =>
    app.copyEntries(copyEntriesInputSchema.parse(request)),
  save_recipe: (app: Crumb, request: object) =>
    app.saveRecipe(saveRecipeInputSchema.parse(request)),
  save_meal: (app: Crumb, request: object) =>
    app.saveMeal(saveMealInputSchema.parse(request)),
};

const NEW_IN_0_11_0 = {
  columns: {
    log_entries: {made_by_key: null, made_by_item: null},
    water_entries: {made_by_key: null, made_by_item: null},
    ingredient_lines: {estimate: 0},
  },
  fields: ['made_by', 'estimate'],
};

const RELEASE_0_9_0: Release = {
  version: '0.9.0',
  database: database090,
  rows: ROWS_0_9_0,
  requests: REQUESTS_0_9_0,
  calls: [
    {name: 'log_food', tool: 'log_food', key: 'old-log-food'},
    {name: 'log_water', tool: 'log_water', key: 'old-log-water'},
    {name: 'update_food', tool: 'update_entry', key: 'old-update-food'},
    {name: 'update_water', tool: 'update_entry', key: 'old-update-water'},
    {name: 'copy_entries', tool: 'copy_entries', key: 'old-copy'},
  ],
  migrations: 2,
  columns: {
    log_entries: {
      version: 1,
      time_assumed: 0,
      ...NEW_IN_0_11_0.columns.log_entries,
    },
    water_entries: {
      version: 1,
      time_assumed: 0,
      ...NEW_IN_0_11_0.columns.water_entries,
    },
    ingredient_lines: NEW_IN_0_11_0.columns.ingredient_lines,
    own_foods: {version: 1},
    day_status: {version: 1},
  },
  fields: [
    'version',
    'time_assumed',
    'logged_from',
    'log_group',
    'status_version',
    ...NEW_IN_0_11_0.fields,
  ],
};

const RELEASE_0_10_0: Release = {
  version: '0.10.0',
  database: database0100,
  rows: ROWS_0_10_0,
  requests: REQUESTS_0_10_0,
  calls: [
    {name: 'log_food', tool: 'log_food', key: 'old-log-food'},
    {name: 'log_water', tool: 'log_water', key: 'old-log-water'},
    {name: 'update_food', tool: 'update_entry', key: 'old-update-food'},
    {name: 'update_water', tool: 'update_entry', key: 'old-update-water'},
    {name: 'copy_day', tool: 'copy_entries', key: 'old-copy-day'},
    {name: 'copy_entry', tool: 'copy_entries', key: 'old-copy-entry'},
    {name: 'copy_water', tool: 'copy_entries', key: 'old-copy-water'},
    {name: 'save_recipe', tool: 'save_recipe', key: 'old-save-recipe'},
    {
      name: 'save_recipe_again',
      tool: 'save_recipe',
      key: 'old-save-recipe-again',
    },
    {name: 'save_meal', tool: 'save_meal', key: 'old-save-meal'},
  ],
  migrations: 1,
  ...NEW_IN_0_11_0,
};

function outputSchema(tool: string): z.ZodType {
  const found = TOOLS.find(item => item.name === tool);
  if (found === undefined) throw new Error(`No tool ${tool}.`);
  return strictSchema(found.outputSchema as unknown as z.ZodType);
}

function storedAnswer(db: Database.Database, key: string): Json {
  const text = db
    .prepare('SELECT answer_json FROM repeat_keys WHERE key = ?')
    .pluck()
    .get(key) as string;
  return JSON.parse(text) as Json;
}

function oldAnswer(release: Release, key: string): Json {
  const row = release.rows['repeat_keys']?.find(item => item['key'] === key);
  return JSON.parse(String(row?.['answer_json'])) as Json;
}

/** A copy of a JSON value without these keys, at each level. */
function without(value: unknown, keys: readonly string[]): unknown {
  if (Array.isArray(value)) return value.map(item => without(item, keys));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !keys.includes(key))
      .map(([key, item]) => [key, without(item, keys)]),
  );
}

function appOf(db: Database.Database): Crumb {
  return createCrumb({
    main: db,
    restaurants: memoryRestaurants(),
    catalog: fixtureCatalog(),
    settings: DEFAULT_SETTINGS,
    clock: new FixedClock(LATER),
  });
}

function requestOf(release: Release, name: string): object {
  const request = release.requests[name];
  if (request === undefined) throw new Error(`No request ${name}.`);
  return request;
}

function counts(db: Database.Database): unknown {
  return [
    'log_entries',
    'water_entries',
    'entry_versions',
    'own_foods',
    'recipes',
    'saved_meals',
    'ingredient_lines',
    'repeat_keys',
    'day_status',
  ].map(table => db.prepare(`SELECT count(*) FROM ${table}`).pluck().get());
}

describe.each([RELEASE_0_9_0, RELEASE_0_10_0])(
  'a $version database',
  release => {
    const {calls} = release;

    function migrated(): Database.Database {
      const db = release.database();
      migrate(db, 'main');
      return db;
    }

    it('keeps all rows and gets the new columns', () => {
      const db = release.database();
      expect(migrate(db, 'main')).toBe(release.migrations);
      for (const [table, rows] of Object.entries(release.rows)) {
        if (table === 'repeat_keys') continue;
        expect(
          db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
          table,
        ).toEqual(rows.map(row => ({...row, ...release.columns[table]})));
      }
      expect(db.pragma('foreign_key_check')).toEqual([]);
      expect(db.pragma('integrity_check', {simple: true})).toBe('ok');
      db.close();
    });

    it('gives each old key its call and keeps the request hash', () => {
      const db = release.database();
      const select =
        'SELECT key, request_hash, created_at FROM repeat_keys ORDER BY key';
      const before = db.prepare(select).all();
      migrate(db, 'main');
      expect(db.prepare(select).all()).toEqual(before);
      for (const {tool, key} of calls) {
        expect(
          db
            .prepare('SELECT call FROM repeat_keys WHERE key = ?')
            .pluck()
            .get(key),
        ).toBe(tool);
      }
      db.close();
    });

    it('adds only the new fields to the stored answers', () => {
      const db = migrated();
      for (const {key} of calls) {
        expect(without(storedAnswer(db, key), release.fields), key).toEqual(
          oldAnswer(release, key),
        );
      }
      db.close();
    });

    it.each(calls)(
      'repeats $name with the stored answer and no new row',
      ({name, tool, key}) => {
        const db = migrated();
        const stored = storedAnswer(db, key);
        const before = counts(db);
        const answer = SENDERS[tool](appOf(db), requestOf(release, name));
        expect(answer).toEqual(stored);
        expect(outputSchema(tool).safeParse(answer).error).toBeUndefined();
        expect(counts(db)).toEqual(before);
        db.close();
      },
    );

    it.each(calls)(
      'refuses the key of $name for a different call',
      ({tool, key}) => {
        const db = migrated();
        const app = appOf(db);
        const other =
          tool === 'log_water'
            ? () =>
                SENDERS.copy_entries(app, {
                  from_day: '2026-12-26',
                  repeat_key: key,
                })
            : () =>
                SENDERS.log_water(app, {
                  amount: 1,
                  unit: 'glass',
                  repeat_key: key,
                });
        const before = counts(db);
        expect(errorCode(other)).toBe('repeat_conflict');
        expect(counts(db)).toEqual(before);
        db.close();
      },
    );

    it('repeats each call through MCP', async () => {
      const db = migrated();
      const tokens = new SqliteTokenService(db, new FixedClock(LATER));
      const crumb = appOf(db);
      const server = createApp({
        config: loadConfig({CRUMB_ALLOWED_HOSTS: 'localhost'}),
        tokens,
        health: () => ({ok: true}),
        mount: app => mountMcp(app, crumb),
      });
      const token = tokens.issue('writer', 'write').token;
      const client = new Client({name: 'crumb-test', version: '1.0.0'});
      await client.connect(
        new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
          requestInit: {headers: {authorization: `Bearer ${token}`}},
          fetch: async (input, init) => {
            const request =
              input instanceof Request ? input : new Request(input, init);
            request.headers.set('host', 'localhost');
            return server.request(request);
          },
        }),
      );
      for (const {name, tool, key} of calls) {
        const result = await client.callTool({
          name: tool,
          arguments: {...requestOf(release, name)},
        });
        expect(result.isError ?? false, name).toBe(false);
        expect(result.structuredContent, name).toEqual(storedAnswer(db, key));
      }
      await client.close();
      db.close();
    });

    it('gives old entries made_by null and old lines estimate false', () => {
      const db = migrated();
      const app = appOf(db);
      const log = app.getLog(
        getLogInputSchema.parse({
          from: '2026-12-26',
          to: '2026-12-27',
          include_deleted: true,
        }),
      );
      for (const entry of [...log.entries, ...log.water]) {
        expect(entry.made_by, entry.id).toBeNull();
      }
      const ids = db
        .prepare(`SELECT id FROM recipes UNION ALL SELECT id FROM saved_meals`)
        .pluck()
        .all() as string[];
      expect(ids.length).toBeGreaterThan(0);
      for (const id of ids) {
        const {recipes, saved_meals: meals} = app.getItem(
          getItemInputSchema.parse({id}),
        );
        const lines = [
          ...(recipes ?? []).flatMap(recipe => recipe.ingredients),
          ...(meals ?? []).flatMap(meal => meal.items),
        ];
        expect(new Set(lines.map(line => line.estimate)), id).toEqual(
          new Set([false]),
        );
      }
      db.close();
    });
  },
);

describe('the stored answers of a 0.9.0 database', () => {
  it('get the group, the versions and the status of each day', () => {
    const db = database090();
    migrate(db, 'main');
    const logged = storedAnswer(db, 'old-log-food') as {
      entries: Json[];
      days: Json[];
    };
    expect(logged.entries[0]).toMatchObject({
      version: 1,
      time_assumed: false,
      made_by: null,
      logged_from: ROWS_0_9_0['saved_meals']?.[0]?.['id'],
      log_group: ROWS_0_9_0['log_entries']?.[0]?.['log_group'],
    });
    expect(logged.days[0]).toMatchObject({status_version: 1});
    // The day of the copy has no status.
    expect(storedAnswer(db, 'old-copy')['day']).toMatchObject({
      status: null,
      status_version: 0,
    });
    db.close();
  });
});

describe('an old version from before the update', () => {
  it.each(['update_food', 'update_water'] as const)(
    'can be copied, and gives made_by null after go back: %s',
    name => {
      const db = database0100();
      migrate(db, 'main');
      const {id} = REQUESTS_0_10_0[name];
      const app = appOf(db);
      const copy = SENDERS.copy_entries(app, {entries: [{id, version: 1}]});
      expect([...copy.entries, ...copy.water]).toMatchObject([{made_by: null}]);
      const answer = SENDERS.update_entry(app, {id, to_version: 1});
      expect(answer.entry ?? answer.water).toMatchObject({
        version: 3,
        made_by: null,
      });
      db.close();
    },
  );
});

/** The stored answers as versions before 0.4.0, 0.6.0 and 0.7.0 wrote them. */
function withOldShapes(): Rows {
  return {
    ...ROWS_0_9_0,
    repeat_keys: (ROWS_0_9_0['repeat_keys'] ?? []).map(row => ({
      ...row,
      answer_json: JSON.stringify(
        without(JSON.parse(String(row['answer_json'])), [
          'status',
          'images',
          'item_assumed',
          ...(row['key'] === 'old-log-food' ? ['days'] : []),
        ]),
      ),
    })),
  };
}

describe('answers of versions before 0.9.0', () => {
  it.each(RELEASE_0_9_0.calls)(
    'obey the present output schema: $name',
    ({tool, key}) => {
      const db = database090(withOldShapes());
      migrate(db, 'main');
      const answer = storedAnswer(db, key);
      expect(outputSchema(tool).safeParse(answer).error).toBeUndefined();
      db.close();
    },
  );
});
