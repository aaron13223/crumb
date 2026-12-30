/**
 * @fileoverview One Crumb that REST and MCP share, for the metrics tests. It
 * gives access to the app and the database, which `clients.ts` does not.
 */
import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import {mountApi} from '../../src/api/routes.ts';
import {SqliteTokenService} from '../../src/auth/token_service.ts';
import type {NewLogEntry} from '../../src/core/contracts/log.ts';
import {addDays} from '../../src/core/day/calendar.ts';
import {createCrumb} from '../../src/core/flow/create_crumb.ts';
import {SqliteLogService} from '../../src/core/log/log_service.ts';
import {mountMcp} from '../../src/mcp/mount_mcp.ts';
import type {Meal, NutrientsInput} from '../../src/schemas/common.ts';
import {createApp} from '../../src/server/app.ts';
import {loadConfig} from '../../src/server/config.ts';
import type {Answer, ContractClient} from '../contract/clients.ts';
import {fixtureCatalog} from './catalog.ts';
import {FixedClock, memoryMain, memoryRestaurants, nutrients} from './core.ts';

/** The food day of `FIXED_NOW`, a Sunday. */
export const TODAY = '2026-12-27';

/** The last finished day. */
export const YESTERDAY = '2026-12-26';

/** An invented dish with stated values. A value that is absent is not known. */
export interface Dish {
  readonly meal?: Meal;
  readonly name?: string;
  readonly nutrients: NutrientsInput;
}

/** A lunch with the given values. */
export function dish(
  values: NutrientsInput,
  meal: Meal = 'lunch',
  name = 'Test Dish',
): Dish {
  return {meal, name, nutrients: values};
}

type App = ReturnType<typeof createApp>;

interface Route {
  readonly method: string;
  readonly path: string;
}

function routeFor(tool: string, args: Record<string, unknown>): Route {
  switch (tool) {
    case 'log_food':
      return {method: 'POST', path: '/api/log/food'};
    case 'log_water':
      return {method: 'POST', path: '/api/log/water'};
    case 'set_day':
      return {method: 'PUT', path: `/api/days/${String(args['food_day'])}`};
    case 'set_goal':
      return {method: 'PUT', path: '/api/goals'};
    case 'delete_item':
      return {
        method: 'DELETE',
        path: `/api/items/${encodeURIComponent(String(args['id']))}`,
      };
    case 'get_log':
      return {method: 'GET', path: '/api/log'};
    case 'get_metrics':
      return {method: 'GET', path: '/api/metrics'};
    default:
      throw new Error(`No route for ${tool}.`);
  }
}

async function restRequest(
  app: App,
  token: string,
  method: string,
  path: string,
  body?: Record<string, unknown>,
): Promise<Answer> {
  const response = await app.request(path, {
    method,
    headers: {
      host: 'localhost',
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    ...(body === undefined ? {} : {body: JSON.stringify(body)}),
  });
  const data: unknown = await response.json();
  return {
    ok: response.ok,
    data,
    error: response.ok ? '' : JSON.stringify(data),
  };
}

function restClient(app: App, token: string): ContractClient {
  return {
    call(tool, args) {
      const {method, path} = routeFor(tool, args);
      if (method === 'DELETE') return restRequest(app, token, method, path);
      if (method === 'GET') {
        const query = new URLSearchParams();
        // A list becomes a comma list, which REST reads.
        for (const [key, value] of Object.entries(args)) {
          query.set(key, String(value));
        }
        return restRequest(app, token, method, `${path}?${query.toString()}`);
      }
      const body = {...args};
      if (tool === 'set_day') delete body['food_day'];
      return restRequest(app, token, method, path, body);
    },
  };
}

async function mcpClient(app: App, token: string): Promise<ContractClient> {
  const client = new Client({name: 'crumb-metrics', version: '1.0.0'});
  await client.connect(
    new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
      fetch: async (input, init) => {
        const request =
          input instanceof Request ? input : new Request(input, init);
        request.headers.set('host', 'localhost');
        return app.request(request);
      },
      requestInit: {headers: {Authorization: `Bearer ${token}`}},
    }),
  );
  // After this, the client examines each answer against its output schema.
  await client.listTools();
  return {
    async call(tool, args) {
      const result = await client.callTool({name: tool, arguments: args});
      const isError = result.isError === true;
      return {
        ok: !isError,
        data: result.structuredContent,
        error: isError ? JSON.stringify(result.content) : '',
      };
    },
  };
}

/** One Crumb with empty databases and both transports. */
export interface MetricsCrumb {
  readonly REST: ContractClient;
  readonly MCP: ContractClient;
  /** `GET /api/goals`, which only REST has. */
  getGoals(): Promise<Answer>;
  /**
   * Writes the same dishes on each day, in one transaction and without the
   * app. This is for tests with many entries.
   */
  seed(days: readonly string[], dishes: readonly Dish[]): void;
  close(): void;
}

/** `count` days that end on `last`, the oldest first. */
export function daysUntil(last: string, count: number): string[] {
  return Array.from({length: count}, (unused, i) =>
    addDays(last, i - count + 1),
  );
}

/** Starts Crumb at `FIXED_NOW`. */
export async function startMetrics(): Promise<MetricsCrumb> {
  const main = memoryMain();
  const restaurants = memoryRestaurants();
  const clock = new FixedClock();
  const config = loadConfig({});
  const crumb = createCrumb({
    main,
    restaurants,
    catalog: fixtureCatalog(),
    settings: config.settings,
    clock,
  });
  const tokens = new SqliteTokenService(main, clock);
  const app = createApp({
    config,
    tokens,
    health: () => ({ok: true}),
    mount: routes => {
      mountApi(routes, crumb);
      mountMcp(routes, crumb);
    },
  });
  const token = tokens.issue('writer', 'write').token;
  const log = new SqliteLogService(main, clock);
  return {
    REST: restClient(app, token),
    MCP: await mcpClient(app, token),
    getGoals: () => restRequest(app, token, 'GET', '/api/goals'),
    seed(days, dishes) {
      const entries = days.flatMap(day =>
        dishes.map((item): NewLogEntry => ({
          food_day: day,
          eaten_at: null,
          meal: item.meal ?? 'lunch',
          name: item.name ?? 'Test Dish',
          amount: null,
          unit: null,
          grams: null,
          nutrients: nutrients(item.nutrients),
          food_key: null,
          source: 'stated',
          exact_words: null,
          flags: [],
        })),
      );
      log.add(entries);
    },
    close: () => {
      main.close();
      restaurants.close();
    },
  };
}
