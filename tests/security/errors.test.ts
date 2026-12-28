/** @fileoverview Security tests for error answers and token logging. */
import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  apiRequest,
  mcpRequest,
  mcpToolBody,
  rawRequest,
  readMcpToolResult,
  startSecurityApp,
} from './helpers.ts';
import type {SecurityApp} from './helpers.ts';

const apps: SecurityApp[] = [];

function testApp(): SecurityApp {
  const app = startSecurityApp();
  apps.push(app);
  return app;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const app of apps.splice(0)) app.close();
});

interface ErrorBody {
  readonly error: {readonly code: string; readonly message: string};
}

function hasInternalDetail(text: string, token: string): boolean {
  return (
    text.includes(token) ||
    text.includes('SQL SECRET') ||
    text.includes('SELECT ') ||
    text.includes('SqliteError') ||
    text.includes('/home/') ||
    text.includes('src/core') ||
    text.includes(' at ') ||
    text.includes('.ts:')
  );
}

function addFailingTrigger(app: SecurityApp): void {
  app.main.exec(
    'CREATE TRIGGER fail_own_foods BEFORE INSERT ON own_foods ' +
      "BEGIN SELECT RAISE(ABORT, 'SQL SECRET SELECT * FROM tokens /home/secret/main.db'); END",
  );
}

function loggedText(calls: readonly (readonly unknown[])[]): string {
  return calls
    .flat()
    .map(value =>
      value instanceof Error ? (value.stack ?? value.message) : String(value),
    )
    .join(' ');
}

describe('error answers', () => {
  it('hides unexpected REST errors behind a generic 500 and never logs the token', async () => {
    const app = testApp();
    addFailingTrigger(app);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await rawRequest(app, '/api/foods', {
      method: 'POST',
      token: app.writeToken,
      body: JSON.stringify({name: 'Boom'}),
      headers: {'content-type': 'application/json'},
    });
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      error: {
        code: 'internal_error',
        message: 'An unexpected error occurred.',
      },
    });
    expect(hasInternalDetail(text, app.writeToken)).toBe(false);
    expect(errorSpy).toHaveBeenCalled();
    expect(loggedText(errorSpy.mock.calls)).not.toContain(app.writeToken);
  });

  it('hides unexpected MCP errors and never logs the token', async () => {
    const app = testApp();
    addFailingTrigger(app);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await mcpRequest(
      app,
      app.writeToken,
      mcpToolBody('save_food', {name: 'Boom'}),
    );
    expect(response.status).toBe(200);
    const answer = await readMcpToolResult(response);
    expect(answer.isError).toBe(true);
    expect(answer.text).toBe(
      'An unexpected error occurred. Check the server log.',
    );
    expect(hasInternalDetail(answer.text, app.writeToken)).toBe(false);
    expect(errorSpy).toHaveBeenCalled();
    expect(loggedText(errorSpy.mock.calls)).not.toContain(app.writeToken);
  });

  it('keeps REST validation and not-found errors free of internals', async () => {
    const app = testApp();
    const secret = 'crumb_' + 'Z'.repeat(43);
    const badJson = await rawRequest(app, '/api/foods', {
      method: 'POST',
      token: app.writeToken,
      body: `{"name":"${secret}"`,
      headers: {'content-type': 'application/json'},
    });
    expect(badJson.status).toBe(400);
    const badJsonText = await badJson.text();
    expect(hasInternalDetail(badJsonText, secret)).toBe(false);

    const missing = await apiRequest(app, '/api/items/own%3Amissing000', {
      token: app.readToken,
    });
    expect(missing.status).toBe(404);
    const missingText = await missing.text();
    expect((JSON.parse(missingText) as ErrorBody).error.code).toBe('not_found');
    expect(hasInternalDetail(missingText, app.writeToken)).toBe(false);

    const invalid = await apiRequest(app, '/api/items?list=own&sort=name', {
      token: app.readToken,
    });
    expect(invalid.status).toBe(400);
    const invalidText = await invalid.text();
    expect((JSON.parse(invalidText) as ErrorBody).error.code).toBe(
      'invalid_input',
    );
    expect(hasInternalDetail(invalidText, app.writeToken)).toBe(false);
  });

  it('does not echo a token supplied inside MCP arguments in validation errors', async () => {
    const app = testApp();
    const secret = 'crumb_' + 'Y'.repeat(43);
    const response = await mcpRequest(
      app,
      app.writeToken,
      mcpToolBody('save_food', {name: {inner: secret}}),
    );
    const answer = await readMcpToolResult(response);
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain('expected string');
    expect(answer.text).not.toContain(secret);
    expect(hasInternalDetail(answer.text, secret)).toBe(false);
  });

  it('returns a bounded generic response for malformed MCP JSON', async () => {
    const app = testApp();
    const secret = 'crumb_' + 'X'.repeat(43);
    const response = await rawRequest(app, '/mcp', {
      method: 'POST',
      token: app.writeToken,
      body: `{"jsonrpc":"2.0","id":1,"params":"${secret}"`,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-11-25',
      },
    });
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(text).toContain('Parse error');
    expect(hasInternalDetail(text, secret)).toBe(false);
  });
});
