/**
 * @fileoverview The update of a 0.9.0 database. Each stored answer must still
 * repeat, and must obey the present output schema of its tool.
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
  REQUESTS_0_9_0,
  ROWS_0_9_0,
  database090,
} from '../../tests/fixtures/database_0_9_0.ts';
import {SqliteTokenService} from '../auth/token_service.ts';
import {DEFAULT_SETTINGS} from '../core/contracts/platform.ts';
import {migrate} from '../core/db/migrate.ts';
import {createCrumb} from '../core/flow/create_crumb.ts';
import {errorCode} from '../core/flow/test_helpers.ts';
import {
  copyEntriesInputSchema,
  logFoodInputSchema,
  logWaterInputSchema,
  updateEntryInputSchema,
} from '../schemas/log.ts';
import {createApp} from '../server/app.ts';
import {loadConfig} from '../server/config.ts';
import {mountMcp} from './mount_mcp.ts';
import {strictSchema} from './strict_schema.ts';
import {TOOLS} from './tools.ts';

/** One month after the fixture. Keys do not expire. */
const LATER = '2027-01-27T13:05:00+05:30';

const CALLS = [
  {name: 'log_food', tool: 'log_food', key: 'old-log-food'},
  {name: 'log_water', tool: 'log_water', key: 'old-log-water'},
  {name: 'update_food', tool: 'update_entry', key: 'old-update-food'},
  {name: 'update_water', tool: 'update_entry', key: 'old-update-water'},
  {name: 'copy_entries', tool: 'copy_entries', key: 'old-copy'},
] as const;

const NEW_KEYS = [
  'version',
  'time_assumed',
  'logged_from',
  'log_group',
  'status_version',
];

type Json = Record<string, unknown>;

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

function oldAnswer(key: string): Json {
  const row = ROWS_0_9_0['repeat_keys']?.find(item => item['key'] === key);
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

function appOf(db: Database.Database) {
  return createCrumb({
    main: db,
    restaurants: memoryRestaurants(),
    catalog: fixtureCatalog(),
    settings: DEFAULT_SETTINGS,
    clock: new FixedClock(LATER),
  });
}

function repeat(app: ReturnType<typeof appOf>, name: string): unknown {
  const requests = REQUESTS_0_9_0;
  switch (name) {
    case 'log_food':
      return app.logFood(logFoodInputSchema.parse(requests.log_food));
    case 'log_water':
      return app.logWater(logWaterInputSchema.parse(requests.log_water));
    case 'update_food':
      return app.updateEntry(
        updateEntryInputSchema.parse(requests.update_food),
      );
    case 'update_water':
      return app.updateEntry(
        updateEntryInputSchema.parse(requests.update_water),
      );
    default:
      return app.copyEntries(
        copyEntriesInputSchema.parse(requests.copy_entries),
      );
  }
}

function counts(db: Database.Database): unknown {
  return [
    'log_entries',
    'water_entries',
    'entry_versions',
    'repeat_keys',
    'day_status',
  ].map(table => db.prepare(`SELECT count(*) FROM ${table}`).pluck().get());
}

describe('a 0.9.0 database', () => {
  it('keeps all rows and gets the new columns', () => {
    const db = database090();
    expect(migrate(db, 'main')).toBe(1);
    const added: Record<string, Json> = {
      log_entries: {version: 1, time_assumed: 0},
      water_entries: {version: 1, time_assumed: 0},
      own_foods: {version: 1},
      day_status: {version: 1},
    };
    for (const [table, rows] of Object.entries(ROWS_0_9_0)) {
      if (table === 'repeat_keys') continue;
      expect(
        db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
        table,
      ).toEqual(rows.map(row => ({...row, ...added[table]})));
    }
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db.pragma('integrity_check', {simple: true})).toBe('ok');
    db.close();
  });

  it('gives each old key its call and keeps the request hash', () => {
    const db = database090();
    const select =
      'SELECT key, request_hash, created_at FROM repeat_keys ORDER BY key';
    const before = db.prepare(select).all();
    migrate(db, 'main');
    expect(db.prepare(select).all()).toEqual(before);
    for (const {tool, key} of CALLS) {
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
    const db = database090();
    migrate(db, 'main');
    for (const {key} of CALLS) {
      expect(without(storedAnswer(db, key), NEW_KEYS), key).toEqual(
        oldAnswer(key),
      );
    }
    const logged = storedAnswer(db, 'old-log-food') as {
      entries: Json[];
      days: Json[];
    };
    expect(logged.entries[0]).toMatchObject({
      version: 1,
      time_assumed: false,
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

  it.each(CALLS)(
    'repeats $name with the stored answer and no new row',
    ({name, tool, key}) => {
      const db = database090();
      migrate(db, 'main');
      const app = appOf(db);
      const stored = storedAnswer(db, key);
      const before = counts(db);
      const answer = repeat(app, name);
      expect(answer).toEqual(stored);
      expect(outputSchema(tool).safeParse(answer).error).toBeUndefined();
      expect(counts(db)).toEqual(before);
      db.close();
    },
  );

  it.each(CALLS)('refuses the key of $name for a different call', ({key}) => {
    const db = database090();
    migrate(db, 'main');
    const app = appOf(db);
    const other =
      key === 'old-log-water'
        ? () =>
            app.copyEntries(
              copyEntriesInputSchema.parse({
                from_day: '2026-12-26',
                repeat_key: key,
              }),
            )
        : () =>
            app.logWater(
              logWaterInputSchema.parse({
                amount: 1,
                unit: 'glass',
                repeat_key: key,
              }),
            );
    const before = counts(db);
    expect(errorCode(other)).toBe('repeat_conflict');
    expect(counts(db)).toEqual(before);
    db.close();
  });

  it('repeats each call through MCP', async () => {
    const db = database090();
    migrate(db, 'main');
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
    for (const {name, tool, key} of CALLS) {
      const result = await client.callTool({
        name: tool,
        arguments: {...REQUESTS_0_9_0[name]},
      });
      expect(result.isError ?? false, name).toBe(false);
      expect(result.structuredContent, name).toEqual(storedAnswer(db, key));
    }
    await client.close();
    db.close();
  });
});

/** The stored answers as versions before 0.4.0, 0.6.0 and 0.7.0 wrote them. */
function withOldShapes(): typeof ROWS_0_9_0 {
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
  it.each(CALLS)('obey the present output schema: $name', ({tool, key}) => {
    const db = database090(withOldShapes());
    migrate(db, 'main');
    const answer = storedAnswer(db, key);
    expect(outputSchema(tool).safeParse(answer).error).toBeUndefined();
    db.close();
  });
});
