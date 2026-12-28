/** @fileoverview Shared app wiring, request helpers and temp folders for security tests. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import {mountApi} from '../../src/api/routes.ts';
import {SqliteTokenService} from '../../src/auth/token_service.ts';
import {createCrumb} from '../../src/core/flow/create_crumb.ts';
import {mountMcp} from '../../src/mcp/mount_mcp.ts';
import {createApp} from '../../src/server/app.ts';
import {loadConfig} from '../../src/server/config.ts';
import type {ServerConfig} from '../../src/server/config.ts';
import {fixtureCatalog} from '../fixtures/catalog.ts';
import {FixedClock, memoryMain, memoryRestaurants} from '../fixtures/core.ts';

/** One real Crumb app over in-memory databases and the fixture catalog. */
export interface SecurityApp {
  readonly app: ReturnType<typeof createApp>;
  readonly main: Database.Database;
  readonly restaurants: Database.Database;
  readonly tokens: SqliteTokenService;
  readonly clock: FixedClock;
  readonly config: ServerConfig;
  readonly writeToken: string;
  readonly readToken: string;
  close(): void;
}

/** Options for one JSON request. */
export interface ApiRequestOptions {
  readonly method?: string;
  readonly token?: string;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

/** JSON-RPC event returned by the MCP endpoint. */
export interface McpEvent {
  readonly jsonrpc?: unknown;
  readonly id?: unknown;
  readonly result?: unknown;
  readonly error?: unknown;
}

/** Starts Crumb with invented data and one read and one write token. */
export function startSecurityApp(env: NodeJS.ProcessEnv = {}): SecurityApp {
  const main = memoryMain();
  const restaurants = memoryRestaurants();
  const catalog = fixtureCatalog();
  const clock = new FixedClock();
  const config = loadConfig(env);
  const crumb = createCrumb({
    main,
    restaurants,
    catalog,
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
  return {
    app,
    main,
    restaurants,
    tokens,
    clock,
    config,
    writeToken: tokens.issue('security-writer', 'write').token,
    readToken: tokens.issue('security-reader', 'read').token,
    close() {
      main.close();
      restaurants.close();
      catalog.close();
    },
  };
}

/** Sends one JSON request to the app with Host set to localhost. */
export async function apiRequest(
  app: SecurityApp,
  requestPath: string,
  options: ApiRequestOptions = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    host: 'localhost',
    ...options.headers,
  };
  if (options.token !== undefined) {
    headers['authorization'] = `Bearer ${options.token}`;
  }
  let body: string | undefined;
  if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    if (headers['content-type'] === undefined) {
      headers['content-type'] = 'application/json';
    }
  }
  return await app.app.request(requestPath, {
    method: options.method ?? 'GET',
    headers,
    ...(body === undefined ? {} : {body}),
  });
}

/** Sends one raw request to the app. */
export async function rawRequest(
  app: SecurityApp,
  requestPath: string,
  options: {
    readonly method?: string;
    readonly token?: string;
    readonly body?: string;
    readonly headers?: Readonly<Record<string, string>>;
  } = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    host: 'localhost',
    ...options.headers,
  };
  if (options.token !== undefined) {
    headers['authorization'] = `Bearer ${options.token}`;
  }
  return await app.app.request(requestPath, {
    method: options.method ?? 'GET',
    headers,
    ...(options.body === undefined ? {} : {body: options.body}),
  });
}

/** Sends one JSON-RPC body to the MCP endpoint. */
export async function mcpRequest(
  app: SecurityApp,
  token: string | undefined,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): Promise<Response> {
  const requestHeaders: Record<string, string> = {
    host: 'localhost',
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': '2025-11-25',
    ...headers,
  };
  if (token !== undefined) {
    requestHeaders['authorization'] = `Bearer ${token}`;
  }
  return await app.app.request('/mcp', {
    method: 'POST',
    headers: requestHeaders,
    body: JSON.stringify(body),
  });
}

/** Builds one JSON-RPC tools/call request body. */
export function mcpToolBody(
  name: string,
  args: Record<string, unknown>,
  id: number | null = 1,
): Record<string, unknown> {
  return {
    jsonrpc: '2.0',
    ...(id === null ? {} : {id}),
    method: 'tools/call',
    params: {name, arguments: args},
  };
}

/** Parses the `data:` lines of an MCP event-stream answer. */
export function parseMcpEvents(text: string): McpEvent[] {
  const events: McpEvent[] = [];
  for (const line of text.split('\n')) {
    if (!line.startsWith('data: ')) continue;
    const parsed: unknown = JSON.parse(line.slice('data: '.length));
    if (typeof parsed === 'object' && parsed !== null) {
      events.push(parsed as McpEvent);
    }
  }
  return events;
}

function firstText(content: unknown): string {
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

/** Reads the first text result and error flag from an MCP tools/call response. */
export async function readMcpToolResult(
  response: Response,
): Promise<{readonly isError: boolean; readonly text: string}> {
  const event = parseMcpEvents(await response.text())[0];
  if (
    event === undefined ||
    typeof event.result !== 'object' ||
    event.result === null
  ) {
    return {isError: false, text: ''};
  }
  const result = event.result;
  const isError = 'isError' in result && result.isError === true;
  const text = 'content' in result ? firstText(result.content) : '';
  return {isError, text};
}

/** Creates a fresh temp folder in the system temp folder. */
export function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Removes temp folders created by a test file. */
export function removeTempDirs(dirs: string[]): void {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, {recursive: true, force: true});
  }
}
