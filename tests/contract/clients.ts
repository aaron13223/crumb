/** @fileoverview The same calls over REST and over MCP, on the real services. */
import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import {mountApi} from '../../src/api/routes.ts';
import {SqliteTokenService} from '../../src/auth/token_service.ts';
import {createCrumb} from '../../src/core/flow/create_crumb.ts';
import {mountMcp} from '../../src/mcp/mount_mcp.ts';
import {createApp} from '../../src/server/app.ts';
import {loadConfig} from '../../src/server/config.ts';
import {fixtureCatalog} from '../fixtures/catalog.ts';
import {FixedClock, memoryMain, memoryRestaurants} from '../fixtures/core.ts';

/** One answer: `data` when the call worked, else the text of the error. */
export interface Answer {
  readonly ok: boolean;
  readonly data: unknown;
  readonly error: string;
}

/** Calls a tool by its MCP name, over either transport. */
export interface ContractClient {
  call(tool: string, args: Record<string, unknown>): Promise<Answer>;
}

/** Ways to reach Crumb. */
export const TRANSPORTS = ['REST', 'MCP'] as const;

type App = ReturnType<typeof createApp>;

interface Route {
  readonly method: string;
  readonly path: string;
  /** Arguments that are in the path and so not in the query or body. */
  readonly inPath?: readonly string[];
}

function itemPath(args: Record<string, unknown>, end = ''): Route {
  return {
    method: 'GET',
    path: `/api/items/${encodeURIComponent(String(args['id']))}${end}`,
    inPath: ['id'],
  };
}

function saveRoute(base: string, args: Record<string, unknown>): Route {
  return args['id'] === undefined
    ? {method: 'POST', path: base}
    : {
        method: 'PATCH',
        path: `${base}/${encodeURIComponent(String(args['id']))}`,
        inPath: ['id'],
      };
}

function routeFor(tool: string, args: Record<string, unknown>): Route {
  switch (tool) {
    case 'search_food':
      return {method: 'GET', path: '/api/foods/search'};
    case 'get_item':
      return args['id'] === undefined
        ? {method: 'GET', path: '/api/items'}
        : itemPath(args);
    case 'log_food':
      return {method: 'POST', path: '/api/log/food'};
    case 'log_water':
      return {method: 'POST', path: '/api/log/water'};
    case 'update_entry':
      return saveRoute('/api/log', args);
    case 'copy_entries':
      return {method: 'POST', path: '/api/log/copy'};
    case 'get_log':
      return {method: 'GET', path: '/api/log'};
    case 'get_metrics':
      return {method: 'GET', path: '/api/metrics'};
    case 'set_day':
      return {
        method: 'PUT',
        path: `/api/days/${encodeURIComponent(String(args['food_day']))}`,
        inPath: ['food_day'],
      };
    case 'save_food':
      return saveRoute('/api/foods', args);
    case 'save_recipe':
      return saveRoute('/api/recipes', args);
    case 'save_meal':
      return saveRoute('/api/meals', args);
    case 'save_menu_item':
      return {method: 'PUT', path: '/api/menu-items'};
    case 'set_goal':
      return {method: 'PUT', path: '/api/goals'};
    case 'save_settings':
      return {method: 'PUT', path: '/api/settings'};
    case 'delete_item':
      return {...itemPath(args), method: 'DELETE'};
    case 'restore_item':
      return {...itemPath(args, '/restore'), method: 'POST'};
    default:
      throw new Error(`No route for ${tool}.`);
  }
}

function restClient(app: App, token: string): ContractClient {
  return {
    async call(tool, args) {
      const route = routeFor(tool, args);
      const rest = Object.entries(args).filter(
        ([key]) => route.inPath?.includes(key) !== true,
      );
      const headers = {
        host: 'localhost',
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      };
      let path = route.path;
      let body: string | undefined;
      if (route.method === 'GET') {
        const query = new URLSearchParams();
        for (const [key, value] of rest) {
          // REST has `servings` and `factor` where MCP has `scale`.
          if (key === 'scale' && typeof value === 'object' && value !== null) {
            for (const [name, by] of Object.entries(value)) {
              query.set(name, String(by));
            }
          } else {
            query.set(key, String(value));
          }
        }
        path = `${path}?${query.toString()}`;
      } else {
        body = JSON.stringify(Object.fromEntries(rest));
      }
      const response = await app.request(path, {
        method: route.method,
        headers,
        ...(body === undefined ? {} : {body}),
      });
      const data: unknown = await response.json();
      return {
        ok: response.ok,
        data,
        error: response.ok ? '' : JSON.stringify(data),
      };
    },
  };
}

async function mcpClient(app: App, token: string): Promise<ContractClient> {
  const client = new Client({name: 'crumb-contract', version: '1.0.0'});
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

/** Starts one Crumb with empty databases. The clock can be moved. */
export async function startCrumb(
  transport: (typeof TRANSPORTS)[number],
  now?: string,
): Promise<{
  write: ContractClient;
  read: ContractClient;
  clock: FixedClock;
  close: () => void;
}> {
  const main = memoryMain();
  const restaurants = memoryRestaurants();
  const clock = new FixedClock(now);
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
  const connect = transport === 'REST' ? restClient : mcpClient;
  return {
    write: await connect(app, tokens.issue('writer', 'write').token),
    read: await connect(app, tokens.issue('reader', 'read').token),
    clock,
    close: () => {
      main.close();
      restaurants.close();
    },
  };
}
