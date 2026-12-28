/** @fileoverview Security tests for token storage, revocation and write scope. */
import {createHash} from 'node:crypto';
import {afterEach, describe, expect, it} from 'vitest';
import {
  apiRequest,
  mcpRequest,
  mcpToolBody,
  parseMcpEvents,
  rawRequest,
  readMcpToolResult,
  startSecurityApp,
} from './helpers.ts';
import type {McpEvent, SecurityApp} from './helpers.ts';

const apps: SecurityApp[] = [];

function testApp(env: NodeJS.ProcessEnv = {}): SecurityApp {
  const app = startSecurityApp(env);
  apps.push(app);
  return app;
}

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

interface ErrorBody {
  readonly error: {readonly code: string; readonly message: string};
}

interface FoodResponse {
  readonly food_key: string;
}

interface WaterResponse {
  readonly entry: {readonly id: string};
}

interface LogFoodResponse {
  readonly entries: ReadonlyArray<{readonly id: string}>;
}

interface RecipeResponse {
  readonly recipe: {readonly id: string; readonly version: number};
}

interface MealResponse {
  readonly id: string;
  readonly version: number;
}

interface MenuResponse {
  readonly id: string;
}

interface SeededIds {
  readonly ownId: string;
  readonly deletedOwnId: string;
  readonly entryId: string;
  readonly recipeId: string;
  readonly recipeVersion: number;
  readonly mealId: string;
  readonly mealVersion: number;
  readonly menuId: string;
}

async function okJson<T>(response: Response): Promise<T> {
  expect(response.ok).toBe(true);
  return (await response.json()) as T;
}

function firstEntry(response: LogFoodResponse): string {
  const id = response.entries[0]?.id;
  if (id === undefined) throw new Error('The log answer had no entry.');
  return id;
}

async function seedWriteFixtures(app: SecurityApp): Promise<SeededIds> {
  const own = await okJson<FoodResponse>(
    await apiRequest(app, '/api/foods', {
      method: 'POST',
      token: app.writeToken,
      body: {name: 'Security Seed Food'},
    }),
  );
  const water = await okJson<WaterResponse>(
    await apiRequest(app, '/api/log/water', {
      method: 'POST',
      token: app.writeToken,
      body: {amount: 1, unit: 'glass', food_day: '2026-12-27'},
    }),
  );
  expect(water.entry.id).toMatch(/^water:/);
  const log = await okJson<LogFoodResponse>(
    await apiRequest(app, '/api/log/food', {
      method: 'POST',
      token: app.writeToken,
      body: {
        items: [{words: 'dal', amount: 1, unit: 'katori'}],
        food_day: '2026-12-27',
        meal: 'lunch',
      },
    }),
  );
  const recipe = await okJson<RecipeResponse>(
    await apiRequest(app, '/api/recipes', {
      method: 'POST',
      token: app.writeToken,
      body: {
        name: 'Security Seed Recipe',
        ingredients: [{name: 'Dal', amount: 100, unit: 'g'}],
      },
    }),
  );
  const meal = await okJson<MealResponse>(
    await apiRequest(app, '/api/meals', {
      method: 'POST',
      token: app.writeToken,
      body: {
        name: 'Security Seed Meal',
        items: [{name: 'Dal', amount: 100, unit: 'g'}],
      },
    }),
  );
  const menu = await okJson<MenuResponse>(
    await apiRequest(app, '/api/menu-items', {
      method: 'PUT',
      token: app.writeToken,
      body: {
        restaurant: {name: 'Security Seed Cafe'},
        name: 'Security Seed Latte',
        sizes: [{label: 'Regular', nutrients: {kcal: 120}}],
      },
    }),
  );
  const deletedOwn = await okJson<FoodResponse>(
    await apiRequest(app, '/api/foods', {
      method: 'POST',
      token: app.writeToken,
      body: {name: 'Security Deleted Food'},
    }),
  );
  const removed = await apiRequest(
    app,
    `/api/items/${encodeURIComponent(deletedOwn.food_key)}`,
    {method: 'DELETE', token: app.writeToken},
  );
  expect(removed.status).toBe(200);
  return {
    ownId: own.food_key,
    deletedOwnId: deletedOwn.food_key,
    entryId: firstEntry(log),
    recipeId: recipe.recipe.id,
    recipeVersion: recipe.recipe.version,
    mealId: meal.id,
    mealVersion: meal.version,
    menuId: menu.id,
  };
}

function databaseSnapshot(
  app: SecurityApp,
  ids?: SeededIds,
): Record<string, unknown> {
  const own = app.main.prepare('SELECT count(*) FROM own_foods').pluck().get();
  const water = app.main
    .prepare('SELECT count(*) FROM water_entries')
    .pluck()
    .get();
  const log = app.main
    .prepare('SELECT count(*) FROM log_entries')
    .pluck()
    .get();
  const recipes = app.main
    .prepare('SELECT count(*) FROM recipes')
    .pluck()
    .get();
  const meals = app.main
    .prepare('SELECT count(*) FROM saved_meals')
    .pluck()
    .get();
  const goals = app.main.prepare('SELECT count(*) FROM goals').pluck().get();
  const menu = app.restaurants
    .prepare('SELECT count(*) FROM menu_items')
    .pluck()
    .get();
  if (ids === undefined) return {own, water, log, recipes, meals, goals, menu};
  return {
    own,
    water,
    log,
    recipes,
    meals,
    goals,
    menu,
    ownDeletedAt: app.main
      .prepare('SELECT deleted_at FROM own_foods WHERE id = ?')
      .pluck()
      .get(ids.deletedOwnId),
    entryName: app.main
      .prepare('SELECT name FROM log_entries WHERE id = ?')
      .pluck()
      .get(ids.entryId),
    menuActive: app.restaurants
      .prepare('SELECT active FROM menu_items WHERE id = ?')
      .pluck()
      .get(ids.menuId),
  };
}

function eventToolText(event: McpEvent): string {
  if (typeof event.result !== 'object' || event.result === null) return '';
  if (!('content' in event.result)) return '';
  const content = event.result.content;
  if (!Array.isArray(content)) return '';
  for (const item of content) {
    if (
      typeof item === 'object' &&
      item !== null &&
      'text' in item &&
      typeof item.text === 'string'
    ) {
      return item.text;
    }
  }
  return '';
}

describe('token storage and verification', () => {
  it('stores only the SHA-256 hash and never exposes the token or hash in listings', () => {
    const app = testApp();
    const issued = app.tokens.issue('audit client', 'write');
    const row = app.main
      .prepare(
        'SELECT id, name, scope, hash, created_at, last_used_at, revoked_at FROM tokens WHERE id = ?',
      )
      .get(issued.info.id) as Record<string, unknown> | undefined;
    if (row === undefined) throw new Error('Issued token row is missing.');
    const expectedHash = createHash('sha256')
      .update(issued.token, 'utf8')
      .digest('hex');

    expect(issued.token).toMatch(/^crumb_[A-Za-z0-9_-]{43}$/);
    expect(row['hash']).toBe(expectedHash);
    expect(row['hash']).not.toBe(issued.token);
    for (const value of Object.values(row)) {
      expect(String(value)).not.toContain(issued.token);
    }
    expect(Object.keys(issued.info).sort()).toEqual([
      'created_at',
      'id',
      'last_used_at',
      'name',
      'revoked_at',
      'scope',
    ]);

    const listed = app.tokens.list().find(item => item.id === issued.info.id);
    expect(listed).toEqual(issued.info);
    expect(JSON.stringify(listed)).not.toContain(issued.token);
    expect(JSON.stringify(listed)).not.toContain(expectedHash);
  });

  it('looks up by hash and rejects malformed or changed tokens', () => {
    const app = testApp();
    const issued = app.tokens.issue('hash lookup', 'read');
    expect(app.tokens.verify(issued.token)?.id).toBe(issued.info.id);
    const changedLast = `${issued.token.slice(0, -1)}${
      issued.token.endsWith('A') ? 'B' : 'A'
    }`;
    expect(app.tokens.verify(changedLast)).toBeNull();
    expect(app.tokens.verify('crumb_short')).toBeNull();
    expect(app.tokens.verify('')).toBeNull();
  });

  it('revoked tokens stop at once over REST and MCP', async () => {
    const app = testApp();
    const issued = app.tokens.issue('revocable', 'read');
    const restBefore = await apiRequest(app, '/api/log', {token: issued.token});
    expect(restBefore.status).toBe(200);
    const mcpBefore = await mcpRequest(app, issued.token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    });
    expect(mcpBefore.status).toBe(200);

    expect(app.tokens.revoke('token:missing')).toBe(false);
    expect(app.tokens.revoke(issued.info.id)).toBe(true);
    expect(app.tokens.revoke(issued.info.id)).toBe(true);
    expect(app.tokens.verify(issued.token)).toBeNull();
    expect(
      app.tokens.list().find(item => item.id === issued.info.id)?.revoked_at,
    ).not.toBeNull();

    const restAfter = await apiRequest(app, '/api/log', {token: issued.token});
    expect(restAfter.status).toBe(401);
    expect(((await restAfter.json()) as ErrorBody).error.code).toBe(
      'unauthorized',
    );
    const mcpAfter = await mcpRequest(app, issued.token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    });
    expect(mcpAfter.status).toBe(401);
  });
});

describe('authentication coverage', () => {
  it('requires a token everywhere except /health', async () => {
    const app = testApp();
    const health = await apiRequest(app, '/health');
    expect(health.status).toBe(200);

    const cases: Array<{
      readonly path: string;
      readonly method?: string;
      readonly body?: unknown;
    }> = [
      {path: '/api/log'},
      {path: '/api/foods/search?query=dal'},
      {path: '/api/openapi.json'},
      {path: '/api/not-a-route'},
      {
        path: '/api/log/water',
        method: 'POST',
        body: {amount: 1, unit: 'glass', food_day: '2026-12-27'},
      },
      {path: '/api/items/own:abc123', method: 'DELETE'},
      {path: '/api/items/own:abc123/restore', method: 'POST'},
      {
        path: '/mcp',
        method: 'POST',
        body: mcpToolBody('search_food', {query: 'dal'}),
      },
    ];
    for (const item of cases) {
      const response = await apiRequest(app, item.path, {
        ...(item.method === undefined ? {} : {method: item.method}),
        ...(item.body === undefined ? {} : {body: item.body}),
      });
      expect(response.status, `${item.method ?? 'GET'} ${item.path}`).toBe(401);
      expect(response.headers.get('www-authenticate')).toBe('Bearer');
      const body = (await response.json()) as ErrorBody;
      expect(body.error.code).toBe('unauthorized');
    }
  });

  it('never echoes an invalid bearer token in an error body', async () => {
    const app = testApp();
    const token = `crumb_${'A'.repeat(43)}`;
    const response = await rawRequest(app, '/api/log', {
      headers: {authorization: `Bearer ${token}`},
    });
    expect(response.status).toBe(401);
    const text = await response.text();
    expect(text).not.toContain(token);
    expect(text).not.toContain('crumb_');
  });
});

describe('read token cannot write', () => {
  it('rejects every REST write route without changing the database', async () => {
    const app = testApp();
    const ids = await seedWriteFixtures(app);
    const before = databaseSnapshot(app, ids);
    const cases: Array<{
      readonly method: string;
      readonly path: string;
      readonly body?: unknown;
    }> = [
      {
        method: 'POST',
        path: '/api/log/food',
        body: {
          items: [{words: 'dal', amount: 1, unit: 'katori'}],
          food_day: '2026-12-27',
          meal: 'lunch',
        },
      },
      {
        method: 'POST',
        path: '/api/log/water',
        body: {amount: 1, unit: 'glass', food_day: '2026-12-27'},
      },
      {
        method: 'PATCH',
        path: `/api/log/${encodeURIComponent(ids.entryId)}`,
        body: {name: 'Hacked Entry'},
      },
      {
        method: 'POST',
        path: '/api/log/copy',
        body: {entry_id: ids.entryId, to_day: '2026-12-28'},
      },
      {
        method: 'POST',
        path: '/api/log/import',
        body: {entries: [{client_id: 'client-1'}]},
      },
      {method: 'POST', path: '/api/foods', body: {name: 'Hacked Food'}},
      {
        method: 'PATCH',
        path: `/api/foods/${encodeURIComponent(ids.ownId)}`,
        body: {name: 'Hacked Own'},
      },
      {
        method: 'POST',
        path: '/api/recipes',
        body: {
          name: 'Hacked Recipe',
          ingredients: [{name: 'Dal', amount: 100, unit: 'g'}],
        },
      },
      {
        method: 'PATCH',
        path: `/api/recipes/${encodeURIComponent(ids.recipeId)}`,
        body: {name: 'Hacked Recipe', version: ids.recipeVersion},
      },
      {
        method: 'POST',
        path: '/api/meals',
        body: {
          name: 'Hacked Meal',
          items: [{name: 'Dal', amount: 100, unit: 'g'}],
        },
      },
      {
        method: 'PATCH',
        path: `/api/meals/${encodeURIComponent(ids.mealId)}`,
        body: {name: 'Hacked Meal', version: ids.mealVersion},
      },
      {
        method: 'PUT',
        path: '/api/menu-items',
        body: {
          restaurant: {name: 'Hacked Cafe'},
          name: 'Hacked Latte',
          sizes: [{label: 'Regular', nutrients: {kcal: 1}}],
        },
      },
      {
        method: 'PUT',
        path: '/api/goals',
        body: {goals: [{metric: 'kcal', kind: 'target', amount: 1}]},
      },
      {
        method: 'PUT',
        path: '/api/settings',
        body: {day_start: '01:00'},
      },
      {
        method: 'DELETE',
        path: `/api/items/${encodeURIComponent(ids.ownId)}`,
      },
      {
        method: 'POST',
        path: `/api/items/${encodeURIComponent(ids.deletedOwnId)}/restore`,
      },
    ];

    for (const item of cases) {
      const response = await apiRequest(app, item.path, {
        method: item.method,
        token: app.readToken,
        ...(item.body === undefined ? {} : {body: item.body}),
      });
      expect(response.status, `${item.method} ${item.path}`).toBe(403);
      const body = (await response.json()) as ErrorBody;
      expect(body.error.code).toBe('forbidden');
    }
    expect(databaseSnapshot(app, ids)).toEqual(before);
  });

  it('rejects odd path spellings, encoded slashes, other methods and REST batches', async () => {
    const app = testApp();
    const ids = await seedWriteFixtures(app);
    const before = databaseSnapshot(app, ids);
    const waterBody = {amount: 1, unit: 'glass', food_day: '2026-12-27'};
    const spellings = [
      '/api/log/water',
      '/api/./log/water',
      '/api/../api/log/water',
      '/api/log/../log/water',
      '/%61pi/log/water',
      '/api/%6cog/water',
      '/api/log/%77ater',
      '/api//log/water',
      '//api/log/water',
      '/API/log/water',
    ];
    for (const requestPath of spellings) {
      const response = await apiRequest(app, requestPath, {
        method: 'POST',
        token: app.readToken,
        body: waterBody,
      });
      expect(response.status, requestPath).toBeGreaterThanOrEqual(400);
    }

    const encodedMenuId = encodeURIComponent(ids.menuId);
    for (const requestPath of [
      `/api/items/${encodedMenuId}`,
      `/api/items/${encodeURIComponent(encodedMenuId)}`,
    ]) {
      const response = await apiRequest(app, requestPath, {
        method: 'DELETE',
        token: app.readToken,
      });
      expect(response.status, requestPath).toBeGreaterThanOrEqual(400);
    }

    const methodOverride = await rawRequest(app, '/api/log/water', {
      method: 'GET',
      token: app.readToken,
      headers: {
        'content-type': 'application/json',
        'x-http-method-override': 'POST',
      },
    });
    expect(methodOverride.status).toBeGreaterThanOrEqual(400);

    const batchBody = JSON.stringify([
      {
        items: [{words: 'dal', amount: 1, unit: 'katori'}],
        food_day: '2026-12-27',
        meal: 'lunch',
      },
    ]);
    const batch = await rawRequest(app, '/api/log/food', {
      method: 'POST',
      token: app.readToken,
      body: batchBody,
      headers: {'content-type': 'application/json'},
    });
    expect(batch.status).toBe(403);
    expect(databaseSnapshot(app, ids)).toEqual(before);
  });

  it('rejects every MCP write tool and batched or notification calls without writing', async () => {
    const app = testApp();
    const ids = await seedWriteFixtures(app);
    const before = databaseSnapshot(app, ids);
    const calls: Array<{
      readonly name: string;
      readonly args: Record<string, unknown>;
    }> = [
      {
        name: 'log_food',
        args: {
          items: [{words: 'dal', amount: 1, unit: 'katori'}],
          food_day: '2026-12-27',
          meal: 'lunch',
        },
      },
      {
        name: 'log_water',
        args: {amount: 1, unit: 'glass', food_day: '2026-12-27'},
      },
      {name: 'update_entry', args: {id: ids.entryId, name: 'Hacked Entry'}},
      {
        name: 'copy_entries',
        args: {entry_id: ids.entryId, to_day: '2026-12-28'},
      },
      {name: 'save_food', args: {name: 'Hacked MCP Food'}},
      {
        name: 'save_recipe',
        args: {
          name: 'Hacked MCP Recipe',
          ingredients: [{name: 'Dal', amount: 100, unit: 'g'}],
        },
      },
      {
        name: 'save_meal',
        args: {
          name: 'Hacked MCP Meal',
          items: [{name: 'Dal', amount: 100, unit: 'g'}],
        },
      },
      {
        name: 'save_menu_item',
        args: {
          restaurant: {name: 'Hacked MCP Cafe'},
          name: 'Hacked MCP Latte',
          sizes: [{label: 'Regular', nutrients: {kcal: 1}}],
        },
      },
      {
        name: 'set_goal',
        args: {goals: [{metric: 'kcal', kind: 'target', amount: 1}]},
      },
      {
        name: 'save_settings',
        args: {day_start: '01:00'},
      },
      {name: 'delete_item', args: {id: ids.ownId}},
      {name: 'restore_item', args: {id: ids.deletedOwnId}},
    ];

    for (const call of calls) {
      const response = await mcpRequest(
        app,
        app.readToken,
        mcpToolBody(call.name, call.args),
      );
      expect(response.status, call.name).toBe(200);
      const answer = await readMcpToolResult(response);
      expect(answer.isError, call.name).toBe(true);
      expect(answer.text, call.name).toContain('write token');
    }

    const batch = [
      ...calls.map((call, index) =>
        mcpToolBody(call.name, call.args, index + 1),
      ),
      mcpToolBody('save_food', {name: 'Hacked MCP Notification'}, null),
    ];
    const batchResponse = await mcpRequest(app, app.readToken, batch);
    expect(batchResponse.status).toBe(200);
    const events = parseMcpEvents(await batchResponse.text());
    expect(events).toHaveLength(calls.length);
    for (const event of events) {
      expect(eventToolText(event)).toContain('write token');
    }
    expect(databaseSnapshot(app, ids)).toEqual(before);

    const readCall = await mcpRequest(
      app,
      app.readToken,
      mcpToolBody('search_food', {query: 'dal'}),
    );
    const readAnswer = await readMcpToolResult(readCall);
    expect(readAnswer.isError).toBe(false);
    expect(readAnswer.text).toContain('"sure"');
  });
});
