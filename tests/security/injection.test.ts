/** @fileoverview Security tests for SQL, FTS5, LIKE and regular-expression inputs. */
import {performance} from 'node:perf_hooks';
import {afterEach, describe, expect, it} from 'vitest';
import {normalizeText, slugify} from '../../src/core/text/normalize.ts';
import {apiRequest, rawRequest, startSecurityApp} from './helpers.ts';
import type {SecurityApp} from './helpers.ts';

const apps: SecurityApp[] = [];

function testApp(): SecurityApp {
  const app = startSecurityApp();
  apps.push(app);
  return app;
}

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

interface ErrorBody {
  readonly error: {readonly code: string; readonly message: string};
}

interface FoodListBody {
  readonly own_foods: ReadonlyArray<{readonly name: string}>;
  readonly total: number;
}

interface LogBody {
  readonly entries: ReadonlyArray<{readonly name: string}>;
}

interface SearchBody {
  readonly candidates: ReadonlyArray<{
    readonly food: {readonly food_key: string};
  }>;
}

interface WaterBody {
  readonly entry: {readonly id: string};
}

const SQL_ERROR_PATTERN =
  /SQLITE|syntax error|no such table|SELECT \*|INSERT INTO|sqlite_master/i;

async function seedOwn(app: SecurityApp, name: string): Promise<void> {
  const response = await apiRequest(app, '/api/foods', {
    method: 'POST',
    token: app.writeToken,
    body: {name},
  });
  expect(response.status).toBe(200);
}

async function seedMenu(app: SecurityApp): Promise<void> {
  const response = await apiRequest(app, '/api/menu-items', {
    method: 'PUT',
    token: app.writeToken,
    body: {
      restaurant: {name: 'Injection Cafe'},
      name: 'Injection Latte',
      sizes: [{label: 'Regular', nutrients: {kcal: 120}}],
    },
  });
  expect(response.status).toBe(200);
}

function b64(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

describe('SQL injection attempts', () => {
  it('keeps SQL metacharacters in text filters, IDs, cursors and options inert', async () => {
    const app = testApp();
    await seedOwn(app, 'Apple');
    await seedOwn(app, "O'Reilly Oats");
    const ownBefore = app.main
      .prepare('SELECT count(*) FROM own_foods')
      .pluck()
      .get();
    const logSeed = await apiRequest(app, '/api/log/food', {
      method: 'POST',
      token: app.writeToken,
      body: {
        items: [
          {name: 'Percent 100%', nutrients: {kcal: 10}},
          {name: 'Plain Oats', nutrients: {kcal: 20}},
        ],
        food_day: '2026-12-27',
        meal: 'lunch',
      },
    });
    expect(logSeed.status).toBe(200);
    const logBefore = app.main
      .prepare('SELECT count(*) FROM log_entries')
      .pluck()
      .get();

    const payload = encodeURIComponent("' OR 1=1 --");
    const search = await apiRequest(app, `/api/foods/search?query=${payload}`, {
      token: app.readToken,
    });
    expect(search.status).toBe(200);
    const searchText = await search.text();
    expect(searchText).not.toMatch(SQL_ERROR_PATTERN);
    expect((JSON.parse(searchText) as SearchBody).candidates).toEqual([]);

    const list = await apiRequest(app, `/api/items?list=own&text=${payload}`, {
      token: app.readToken,
    });
    expect(list.status).toBe(200);
    expect(((await list.json()) as FoodListBody).total).toBe(0);

    const log = await apiRequest(app, `/api/log?text=${payload}`, {
      token: app.readToken,
    });
    expect(log.status).toBe(200);
    expect(((await log.json()) as LogBody).entries).toEqual([]);

    const foodKey = await apiRequest(
      app,
      `/api/log?food_key=${encodeURIComponent("own:abc' OR '1'='1")}`,
      {token: app.readToken},
    );
    expect(foodKey.status).toBe(400);
    expect(((await foodKey.json()) as ErrorBody).error.code).toBe(
      'invalid_input',
    );

    const itemId = await apiRequest(
      app,
      `/api/items/${encodeURIComponent("own:abc' OR 1=1 --")}`,
      {token: app.readToken},
    );
    expect(itemId.status).toBe(400);

    for (const [requestPath, token] of [
      [
        '/api/items?list=own&sort=name%3B%20DROP%20TABLE%20own_foods',
        app.readToken,
      ],
      ['/api/log?sort=name', app.readToken],
      ['/api/log?limit=1%3B%20DROP%20TABLE%20log_entries', app.readToken],
      ['/api/items?list=own&limit=1&limit=2', app.readToken],
    ] as const) {
      const response = await apiRequest(app, requestPath, {token});
      expect(response.status, requestPath).toBe(400);
    }

    const sqlCursor = b64({
      v: 1,
      food_day: '2026-12-27',
      meal: 'lunch',
      eaten_at: null,
      created_at: "2026-12-27' OR 1=1 --",
      seq: 1,
    });
    const badCursor = await apiRequest(
      app,
      `/api/log?cursor=${encodeURIComponent(sqlCursor)}`,
      {token: app.readToken},
    );
    expect(badCursor.status).toBe(400);
    expect(((await badCursor.json()) as ErrorBody).error.code).toBe(
      'invalid_input',
    );

    expect(
      app.main.prepare('SELECT count(*) FROM own_foods').pluck().get(),
    ).toBe(ownBefore);
    expect(
      app.main.prepare('SELECT count(*) FROM log_entries').pluck().get(),
    ).toBe(logBefore);
  });

  it('binds repeat keys and idempotency headers as literals, not SQL', async () => {
    const app = testApp();
    const key = "x'; DROP TABLE water_entries; --";
    const body = JSON.stringify({
      amount: 1,
      unit: 'glass',
      food_day: '2026-12-27',
    });
    const headers = {
      'content-type': 'application/json',
      'idempotency-key': key,
    };
    const first = await rawRequest(app, '/api/log/water', {
      method: 'POST',
      token: app.writeToken,
      body,
      headers,
    });
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as WaterBody;

    const second = await rawRequest(app, '/api/log/water', {
      method: 'POST',
      token: app.writeToken,
      body,
      headers,
    });
    expect(second.status).toBe(200);
    expect(((await second.json()) as WaterBody).entry.id).toBe(
      firstBody.entry.id,
    );
    expect(
      app.main.prepare('SELECT count(*) FROM water_entries').pluck().get(),
    ).toBe(1);
    expect(
      app.main
        .prepare(
          "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'water_entries'",
        )
        .pluck()
        .get(),
    ).toBe(1);

    const conflict = await rawRequest(app, '/api/log/water', {
      method: 'POST',
      token: app.writeToken,
      body: JSON.stringify({
        amount: 2,
        unit: 'glass',
        food_day: '2026-12-27',
      }),
      headers,
    });
    expect(conflict.status).toBe(409);
    expect(((await conflict.json()) as ErrorBody).error.code).toBe(
      'repeat_conflict',
    );
  });
});

describe('FTS5 query syntax and wildcards', () => {
  it('treats FTS5 operators as literal search text in catalog and menu search', async () => {
    const app = testApp();
    await seedMenu(app);
    const queries = [
      '"',
      '""',
      'NEAR(a b)',
      'a NEAR/2 b',
      '*',
      ':',
      '-',
      '^',
      '(',
      ')',
      '[',
      ']',
      'foo OR bar',
      'foo AND bar',
      'foo NOT bar',
      "' OR 1=1 --",
      'a" OR "b',
      '%',
      '_',
      '\\',
      'abc\u0000def',
      '🍎🍌',
      'x*',
      'x:y',
      'x-y',
      'x^y',
      '((((((((',
    ];
    for (const query of queries) {
      for (const kinds of ['catalog,own', 'menu']) {
        const response = await apiRequest(
          app,
          `/api/foods/search?query=${encodeURIComponent(query)}&kinds=${kinds}`,
          {token: app.readToken},
        );
        expect(response.status, `${kinds} ${query}`).toBe(200);
        const text = await response.text();
        expect(text).not.toMatch(SQL_ERROR_PATTERN);
        expect(text).not.toMatch(/fts5|malformed MATCH/i);
        if (query === '*' || query === "' OR 1=1 --") {
          expect(
            (JSON.parse(text) as SearchBody).candidates,
            `${kinds} ${query}`,
          ).toEqual([]);
        }
      }
    }
  });

  it('keeps a LIKE percent wildcard literal in text filters', async () => {
    const app = testApp();
    await seedOwn(app, 'Apple');
    await seedOwn(app, '100% Juice');
    await seedOwn(app, 'A_B Food');
    const logSeed = await apiRequest(app, '/api/log/food', {
      method: 'POST',
      token: app.writeToken,
      body: {
        items: [
          {name: 'Percent 100%', nutrients: {kcal: 10}},
          {name: 'Plain Oats', nutrients: {kcal: 20}},
        ],
        food_day: '2026-12-27',
        meal: 'lunch',
      },
    });
    expect(logSeed.status).toBe(200);

    const ownPercent = await apiRequest(app, '/api/items?list=own&text=%25', {
      token: app.readToken,
    });
    expect(ownPercent.status).toBe(200);
    expect(
      ((await ownPercent.json()) as FoodListBody).own_foods.map(
        food => food.name,
      ),
    ).toEqual(['100% Juice']);

    const logPercent = await apiRequest(
      app,
      '/api/log?text=%25&from=2026-12-27&to=2026-12-27',
      {token: app.readToken},
    );
    expect(logPercent.status).toBe(200);
    expect(
      ((await logPercent.json()) as LogBody).entries.map(entry => entry.name),
    ).toEqual(['Percent 100%']);
  });

  it('treats an underscore or backslash in list text filters as a literal, not match-all', async () => {
    const app = testApp();
    await seedOwn(app, 'Apple');
    await seedOwn(app, '100% Juice');
    await seedOwn(app, 'A_B Food');
    const underscore = await apiRequest(app, '/api/items?list=own&text=_', {
      token: app.readToken,
    });
    expect(underscore.status).toBe(200);
    const underscoreBody = (await underscore.json()) as FoodListBody;
    expect(underscoreBody.own_foods.map(food => food.name)).toEqual([
      'A_B Food',
    ]);

    const backslash = await apiRequest(app, '/api/items?list=own&text=%5C', {
      token: app.readToken,
    });
    expect(backslash.status).toBe(200);
    expect(((await backslash.json()) as FoodListBody).total).toBe(0);
  });
});

describe('regular-expression cost', () => {
  it('handles 10,000-character inputs quickly without backtracking', async () => {
    const app = testApp();
    const longQuery = 'a.'.repeat(5_000);
    expect(longQuery.length).toBe(10_000);
    const started = performance.now();
    const response = await apiRequest(
      app,
      `/api/foods/search?query=${encodeURIComponent(longQuery)}`,
      {token: app.readToken},
    );
    const elapsed = performance.now() - started;
    expect(response.status).toBe(400);
    expect(((await response.json()) as ErrorBody).error.code).toBe(
      'invalid_input',
    );
    expect(elapsed).toBeLessThan(1_000);

    const listStarted = performance.now();
    const list = await apiRequest(
      app,
      `/api/items?list=own&text=${encodeURIComponent('('.repeat(10_000))}`,
      {token: app.readToken},
    );
    expect(list.status).toBe(400);
    expect(performance.now() - listStarted).toBeLessThan(1_000);

    const samples = [
      longQuery,
      '('.repeat(10_000),
      'a'.repeat(10_000),
      '"'.repeat(10_000),
      '🍎'.repeat(5_000),
    ];
    const helperStarted = performance.now();
    for (const sample of samples) {
      normalizeText(sample);
      slugify(sample);
    }
    expect(performance.now() - helperStarted).toBeLessThan(1_000);
  });
});
