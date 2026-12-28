/** @fileoverview Security tests for Host/Origin checks, body limits and JSON inputs. */
import {afterEach, describe, expect, it} from 'vitest';
import {loadConfig} from '../../src/server/config.ts';
import {
  apiRequest,
  mcpRequest,
  mcpToolBody,
  rawRequest,
  readMcpToolResult,
  startSecurityApp,
} from './helpers.ts';
import type {SecurityApp} from './helpers.ts';

const ONE_MB = 1024 * 1024;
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

function hasPrototypePollution(): boolean {
  const probe: Record<string, unknown> = {};
  return probe['polluted'] !== undefined;
}

function jsonOfLength(total: number): string {
  const prefix = '{"name":"';
  const suffix = '"}';
  return `${prefix}${'a'.repeat(total - prefix.length - suffix.length)}${suffix}`;
}

function streamRequest(
  app: SecurityApp,
  bodyText: string,
  extraHeaders: Readonly<Record<string, string>> = {},
): Request {
  const text = new TextEncoder().encode(bodyText);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(text);
      controller.close();
    },
  });
  const headers: Record<string, string> = {
    host: 'localhost',
    authorization: `Bearer ${app.writeToken}`,
    'content-type': 'application/json',
    ...extraHeaders,
  };
  const init: RequestInit & {duplex: 'half'} = {
    method: 'POST',
    headers,
    body: stream,
    duplex: 'half',
  };
  return new Request('http://localhost/api/foods', init);
}

async function errorCode(response: Response): Promise<string> {
  return ((await response.json()) as ErrorBody).error.code;
}

describe('Host and Origin checks', () => {
  it('defaults to loopback and rejects unlisted Host headers everywhere', async () => {
    const defaults = loadConfig({});
    expect(defaults.host).toBe('127.0.0.1');
    expect(defaults.allowedHosts).toEqual(['localhost', '127.0.0.1', '[::1]']);

    const app = testApp({CRUMB_ALLOWED_HOSTS: 'crumb.local,crumb'});
    const badHosts = [
      'evil.example',
      'localhost.evil.example',
      'localhost, evil',
      '',
      '127.0.0.1.nip.io',
      'crumb.local.evil.example',
    ];
    for (const host of badHosts) {
      const response = await rawRequest(app, '/health', {headers: {host}});
      expect(response.status, host).toBe(403);
      expect(await errorCode(response)).toBe('invalid_host');
    }

    const withToken = await rawRequest(app, '/api/log', {
      token: app.readToken,
      headers: {host: 'evil.example'},
    });
    expect(withToken.status).toBe(403);
    expect(await errorCode(withToken)).toBe('invalid_host');

    for (const host of [
      'localhost',
      'localhost:8484',
      '127.0.0.1',
      '[::1]',
      '[::1]:8484',
      'crumb.local',
      'crumb',
    ]) {
      const response = await rawRequest(app, '/health', {headers: {host}});
      expect(response.status, host).toBe(200);
    }
  });

  it('rejects unlisted and null Origins, and accepts allowed or absent ones', async () => {
    const app = testApp({CRUMB_ALLOWED_HOSTS: 'crumb.local'});
    const badOrigins = [
      'http://evil.example',
      'https://evil.example',
      'http://localhost.evil.example',
      'http://127.0.0.1.nip.io',
      'null',
      'not-an-origin',
      'http://localhost http://evil.example',
      'http://localhost, http://evil.example',
    ];
    for (const origin of badOrigins) {
      const response = await rawRequest(app, '/health', {
        headers: {host: 'localhost', origin},
      });
      expect(response.status, origin).toBe(403);
      const text = await response.text();
      expect((JSON.parse(text) as ErrorBody).error.code).toBe('invalid_origin');
      expect(text).not.toContain('evil.example');
    }

    const withToken = await apiRequest(app, '/api/log', {
      token: app.readToken,
      headers: {origin: 'http://evil.example'},
    });
    expect(withToken.status).toBe(403);
    expect(await errorCode(withToken)).toBe('invalid_origin');

    for (const origin of [
      'http://localhost',
      'http://localhost:8484',
      'https://localhost',
      'http://127.0.0.1:8484',
      'http://[::1]:8484',
      'http://crumb.local',
      'https://crumb.local',
    ]) {
      const response = await rawRequest(app, '/health', {
        headers: {host: 'localhost', origin},
      });
      expect(response.status, origin).toBe(200);
    }
    const absent = await rawRequest(app, '/health', {
      headers: {host: 'localhost'},
    });
    expect(absent.status).toBe(200);
  });
});

describe('body size limits', () => {
  it('enforces exactly 1 MB with a Content-Length body', async () => {
    const app = testApp();
    const exact = jsonOfLength(ONE_MB);
    expect(exact.length).toBe(ONE_MB);
    const acceptedByLimit = await rawRequest(app, '/api/foods', {
      method: 'POST',
      token: app.writeToken,
      body: exact,
      headers: {'content-type': 'application/json'},
    });
    expect(acceptedByLimit.status).toBe(400);
    expect(await errorCode(acceptedByLimit)).toBe('invalid_input');

    const tooLarge = await rawRequest(app, '/api/foods', {
      method: 'POST',
      token: app.writeToken,
      body: jsonOfLength(ONE_MB + 1),
      headers: {'content-type': 'application/json'},
    });
    expect(tooLarge.status).toBe(413);
    expect(await errorCode(tooLarge)).toBe('payload_too_large');
  });

  it('enforces 1 MB on streamed bodies without Content-Length and with chunked encoding', async () => {
    const app = testApp();
    const smallText = JSON.stringify({name: 'Streamed Food'});
    const bigText = JSON.stringify({name: 'b'.repeat(ONE_MB + 10)});

    const plainSmall = streamRequest(app, smallText);
    expect(plainSmall.headers.get('content-length')).toBeNull();
    expect((await app.app.request(plainSmall)).status).toBe(200);

    const plainBig = streamRequest(app, bigText);
    expect(plainBig.headers.get('content-length')).toBeNull();
    const plainBigResponse = await app.app.request(plainBig);
    expect(plainBigResponse.status).toBe(413);
    expect(await errorCode(plainBigResponse)).toBe('payload_too_large');

    const chunkedSmall = streamRequest(app, smallText, {
      'transfer-encoding': 'chunked',
    });
    expect(chunkedSmall.headers.get('content-length')).toBeNull();
    expect(chunkedSmall.headers.get('transfer-encoding')).toBe('chunked');
    expect((await app.app.request(chunkedSmall)).status).toBe(200);

    const chunkedBig = streamRequest(app, bigText, {
      'transfer-encoding': 'chunked',
    });
    const chunkedBigResponse = await app.app.request(chunkedBig);
    expect(chunkedBigResponse.status).toBe(413);
    expect(await errorCode(chunkedBigResponse)).toBe('payload_too_large');
  });
});

describe('content types and JSON shape', () => {
  it('accepts valid JSON content types', async () => {
    const app = testApp();
    for (const contentType of [
      'application/json',
      'application/json; charset=utf-8',
    ]) {
      const response = await rawRequest(app, '/api/log/water', {
        method: 'POST',
        token: app.writeToken,
        body: JSON.stringify({
          amount: 1,
          unit: 'glass',
          food_day: '2026-12-27',
        }),
        headers: {'content-type': contentType},
      });
      expect(response.status, contentType).toBe(200);
    }
  });

  it('rejects non-JSON Content-Type on JSON routes', async () => {
    const app = testApp();
    const body = JSON.stringify({
      amount: 1,
      unit: 'glass',
      food_day: '2026-12-27',
    });
    for (const contentType of [
      'text/plain',
      'application/x-www-form-urlencoded',
      'application/xml',
      '',
    ]) {
      const response = await rawRequest(app, '/api/log/water', {
        method: 'POST',
        token: app.writeToken,
        body,
        headers: {'content-type': contentType},
      });
      expect(response.status, contentType).toBe(415);
    }
    const missing = await rawRequest(app, '/api/log/water', {
      method: 'POST',
      token: app.writeToken,
      body,
    });
    expect(missing.status).toBe(415);
    const count = app.main
      .prepare('SELECT count(*) FROM water_entries')
      .pluck()
      .get();
    expect(count).toBe(0);
  });

  it('rejects malformed JSON without echoing the body or a stack', async () => {
    const app = testApp();
    const secret = 'body-secret-should-not-return';
    const response = await rawRequest(app, '/api/foods', {
      method: 'POST',
      token: app.writeToken,
      body: `{"name":"${secret}"`,
      headers: {'content-type': 'application/json'},
    });
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(text).not.toContain(secret);
    expect(text).not.toContain('at ');
    expect((JSON.parse(text) as ErrorBody).error.code).toBe('invalid_input');
  });

  it('rejects very deep JSON and huge arrays and strings without a 500', async () => {
    const app = testApp();
    const deepArray = `${'['.repeat(100_000)}${']'.repeat(100_000)}`;
    const deepObject = `${'{"a":'.repeat(100_000)}1${'}'.repeat(100_000)}`;
    const hugeArray = JSON.stringify({
      name: 'Many Aliases',
      aliases: Array.from({length: 100_000}, () => 'alias'),
    });
    const hugeString = JSON.stringify({name: 'a'.repeat(300_000)});

    for (const body of [deepArray, deepObject, hugeArray, hugeString]) {
      const response = await rawRequest(app, '/api/foods', {
        method: 'POST',
        token: app.writeToken,
        body,
        headers: {'content-type': 'application/json'},
      });
      expect(response.status).toBe(400);
      expect(await errorCode(response)).toBe('invalid_input');
    }
  });

  it('handles prototype-looking keys without polluting Object.prototype', async () => {
    const app = testApp();
    expect(hasPrototypePollution()).toBe(false);

    for (const body of [
      '{"__proto__":{"polluted":true},"name":"Proto Food"}',
      '{"constructor":{"prototype":{"polluted":true}},"name":"Ctor Food"}',
    ]) {
      const response = await rawRequest(app, '/api/foods', {
        method: 'POST',
        token: app.writeToken,
        body,
        headers: {'content-type': 'application/json'},
      });
      expect(response.status).toBe(400);
      expect(await errorCode(response)).toBe('invalid_input');
    }

    const query = await apiRequest(
      app,
      '/api/foods/search?query=dal&__proto__=polluted',
      {token: app.readToken},
    );
    expect(query.status).toBe(400);

    const microsBody =
      '{"name":"Micro Keys","nutrients":{"micros":{"__proto__":5,"constructor":7}}}';
    const microsResponse = await rawRequest(app, '/api/foods', {
      method: 'POST',
      token: app.writeToken,
      body: microsBody,
      headers: {'content-type': 'application/json'},
    });
    expect(microsResponse.status).toBe(200);
    const saved = (await microsResponse.json()) as {
      readonly nutrients: {readonly micros: Record<string, unknown>};
    };
    expect(Object.hasOwn(saved.nutrients.micros, '__proto__')).toBe(false);
    expect(saved.nutrients.micros['constructor']).toBe(7);
    expect(hasPrototypePollution()).toBe(false);

    const mcpProto = await mcpRequest(
      app,
      app.writeToken,
      mcpToolBody('save_food', {
        ['__proto__']: {polluted: true},
        name: 'MCP Proto Food',
      }),
    );
    expect(mcpProto.status).toBe(200);
    const mcpProtoText = await mcpProto.text();
    expect(mcpProtoText).not.toContain('polluted');
    expect(hasPrototypePollution()).toBe(false);

    const mcpCtor = await mcpRequest(
      app,
      app.writeToken,
      mcpToolBody('save_food', {
        constructor: {prototype: {polluted: true}},
        name: 'MCP Ctor Food',
      }),
    );
    const mcpCtorAnswer = await readMcpToolResult(mcpCtor);
    expect(mcpCtorAnswer.isError).toBe(true);
    expect(hasPrototypePollution()).toBe(false);
  });
});
