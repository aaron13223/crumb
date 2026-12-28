import {afterEach, describe, expect, it, vi} from 'vitest';
import {FixedClock, memoryMain} from '../../tests/fixtures/core.ts';
import {writeGuard} from '../api/http_helpers.ts';
import {SqliteTokenService} from '../auth/token_service.ts';
import {createApp} from './app.ts';
import {loadConfig} from './config.ts';

const ONE_MB = 1024 * 1024;
const dbs: ReturnType<typeof memoryMain>[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
});

function requestHeaders(
  host: string,
  extra: Record<string, string> = {},
): Headers {
  const headers = new Headers();
  headers.set('Host', host);
  for (const [name, value] of Object.entries(extra)) {
    headers.set(name, value);
  }
  return headers;
}

function auth(token: string): Record<string, string> {
  return {Authorization: `Bearer ${token}`};
}

function makeApp() {
  const db = memoryMain();
  dbs.push(db);
  const tokens = new SqliteTokenService(db, new FixedClock());
  const config = loadConfig({CRUMB_ALLOWED_HOSTS: 'crumb.local'});
  const app = createApp({
    config,
    tokens,
    health: () => ({ok: true}),
    mount: app => {
      app.get('/api/who', c => c.json({token: c.get('token')}));
      app.post('/api/body', c => c.json({ok: true}));
      app.post('/api/images', writeGuard, c => c.json({ok: true}));
      app.get('/api/boom', () => {
        throw new Error('secret internal detail');
      });
      app.post('/api/boom', () => {
        throw new Error('secret internal detail');
      });
      app.all('/mcp', c => c.json({mcp: c.get('token').id}));
    },
  });
  return {app, tokens};
}

interface ErrorResponse {
  error: {
    code: string;
    message: string;
  };
}

describe('host and Origin checks', () => {
  it('rejects a bad Host with 403', async () => {
    const {app} = makeApp();
    const res = await app.request('/health', {
      headers: requestHeaders('evil.example'),
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as ErrorResponse;
    expect(body.error.code).toBe('invalid_host');
    expect(typeof body.error.message).toBe('string');
  });

  it('accepts localhost and an extra allowed host', async () => {
    const {app} = makeApp();
    for (const host of ['localhost', '127.0.0.1', '[::1]', 'crumb.local']) {
      const res = await app.request('/health', {
        headers: requestHeaders(host),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ok: true});
    }
  });

  it('rejects a bad Origin with 403', async () => {
    const {app} = makeApp();
    const res = await app.request('/health', {
      headers: requestHeaders('localhost', {Origin: 'http://evil.example'}),
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as ErrorResponse;
    expect(body.error.code).toBe('invalid_origin');
  });

  it('accepts an allowed Origin and a request with no Origin', async () => {
    const {app} = makeApp();
    const allowed = await app.request('/health', {
      headers: requestHeaders('localhost', {Origin: 'http://crumb.local'}),
    });
    expect(allowed.status).toBe(200);
    const none = await app.request('/health', {
      headers: requestHeaders('localhost'),
    });
    expect(none.status).toBe(200);
  });

  it('applies the host check before auth and unknown-route handling', async () => {
    const {app, tokens} = makeApp();
    const issued = tokens.issue('client', 'read');
    const badHost = await app.request('/api/who', {
      headers: requestHeaders('evil.example', auth(issued.token)),
    });
    expect(badHost.status).toBe(403);
    const badOrigin = await app.request('/nope', {
      headers: requestHeaders('localhost', {Origin: 'http://evil.example'}),
    });
    expect(badOrigin.status).toBe(403);
  });
});

describe('bearer auth', () => {
  it('rejects a missing token on /api/* with 401 and WWW-Authenticate', async () => {
    const {app} = makeApp();
    const res = await app.request('/api/who', {
      headers: requestHeaders('localhost'),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe('Bearer');
    const body = (await res.json()) as ErrorResponse;
    expect(body.error.code).toBe('unauthorized');
    expect(body.error.message).toMatch(/bearer token/i);
  });

  it('rejects a malformed Authorization header and an unknown token', async () => {
    const {app} = makeApp();
    const malformed = await app.request('/api/who', {
      headers: requestHeaders('localhost', {Authorization: 'Basic abc'}),
    });
    expect(malformed.status).toBe(401);
    const unknown = await app.request('/api/who', {
      headers: requestHeaders('localhost', auth(`crumb_${'A'.repeat(43)}`)),
    });
    expect(unknown.status).toBe(401);
  });

  it('rejects a revoked token with 401', async () => {
    const {app, tokens} = makeApp();
    const issued = tokens.issue('old client', 'write');
    expect(tokens.revoke(issued.info.id)).toBe(true);
    const res = await app.request('/api/who', {
      headers: requestHeaders('localhost', auth(issued.token)),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe('Bearer');
  });

  it('passes a good token to a mounted route as the token variable', async () => {
    const {app, tokens} = makeApp();
    const issued = tokens.issue('laptop', 'read');
    const res = await app.request('/api/who', {
      headers: requestHeaders('localhost', auth(issued.token)),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      token: {
        id: string;
        name: string;
        scope: string;
        last_used_at: string | null;
      };
    };
    expect(body.token.id).toBe(issued.info.id);
    expect(body.token.name).toBe('laptop');
    expect(body.token.scope).toBe('read');
    expect(body.token.last_used_at).not.toBeNull();
  });

  it('protects /mcp as well', async () => {
    const {app, tokens} = makeApp();
    const missing = await app.request('/mcp', {
      headers: requestHeaders('localhost'),
    });
    expect(missing.status).toBe(401);

    const issued = tokens.issue('mcp client', 'read');
    const res = await app.request('/mcp', {
      headers: requestHeaders('localhost', auth(issued.token)),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({mcp: issued.info.id});
  });

  it('runs before the body limit', async () => {
    const {app} = makeApp();
    const res = await app.request('/api/body', {
      method: 'POST',
      headers: requestHeaders('localhost', {
        'content-type': 'application/json',
      }),
      body: 'x'.repeat(ONE_MB + 1),
    });
    expect(res.status).toBe(401);
  });

  it('refuses a read token before the upload route reads its chunked body', async () => {
    const {app, tokens} = makeApp();
    const issued = tokens.issue('reader', 'read');
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls++;
          controller.enqueue(new Uint8Array(ONE_MB + 1));
          controller.close();
        },
      },
      {highWaterMark: 0},
    );
    const init: RequestInit & {duplex: 'half'} = {
      method: 'POST',
      headers: requestHeaders('localhost', {
        ...auth(issued.token),
        'content-type': 'application/json',
      }),
      body: stream,
      duplex: 'half',
    };
    const res = await app.fetch(
      new Request('http://localhost/api/images', init),
    );
    expect(res.status).toBe(403);
    expect(pulls).toBe(0);
  });

  it('runs before a chunked body is read', async () => {
    const {app} = makeApp();
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls++;
          controller.enqueue(new Uint8Array(ONE_MB + 1));
          controller.close();
        },
      },
      {highWaterMark: 0},
    );
    const init: RequestInit & {duplex: 'half'} = {
      method: 'POST',
      headers: requestHeaders('localhost', {
        'content-type': 'application/json',
      }),
      body: stream,
      duplex: 'half',
    };
    const res = await app.fetch(new Request('http://localhost/api/body', init));
    expect(res.status).toBe(401);
    expect(pulls).toBe(0);
  });
});

describe('body limit', () => {
  it('accepts a body of exactly 1 MB and rejects a larger one with 413', async () => {
    const {app, tokens} = makeApp();
    const issued = tokens.issue('writer', 'write');
    const headers = () =>
      requestHeaders('localhost', {
        ...auth(issued.token),
        'content-type': 'application/json',
      });

    const exact = await app.request('/api/body', {
      method: 'POST',
      headers: headers(),
      body: 'x'.repeat(ONE_MB),
    });
    expect(exact.status).toBe(200);

    const tooBig = await app.request('/api/body', {
      method: 'POST',
      headers: headers(),
      body: 'x'.repeat(ONE_MB + 1),
    });
    expect(tooBig.status).toBe(413);
    const body = (await tooBig.json()) as ErrorResponse;
    expect(body.error.code).toBe('payload_too_large');
    expect(body.error.message).toContain('1 MB');
  });

  it('rejects a large chunked body with a 413 message for the 1 MB limit', async () => {
    const {app, tokens} = makeApp();
    const issued = tokens.issue('writer', 'write');
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          controller.enqueue(new Uint8Array(ONE_MB + 1));
          controller.close();
        },
      },
      {highWaterMark: 0},
    );
    const init: RequestInit & {duplex: 'half'} = {
      method: 'POST',
      headers: requestHeaders('localhost', {
        ...auth(issued.token),
        'content-type': 'application/json',
      }),
      body: stream,
      duplex: 'half',
    };
    const res = await app.fetch(new Request('http://localhost/api/body', init));
    expect(res.status).toBe(413);
    const body = (await res.json()) as ErrorResponse;
    expect(body.error.code).toBe('payload_too_large');
    expect(body.error.message).toContain('1 MB');
  });
});

describe('health', () => {
  it('needs no token and returns the health payload', async () => {
    const {app} = makeApp();
    const res = await app.request('/health', {
      headers: requestHeaders('localhost'),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ok: true});
  });
});

describe('error responses', () => {
  it('returns an unknown route as a JSON 404', async () => {
    const {app} = makeApp();
    const res = await app.request('/not-a-route', {
      headers: requestHeaders('localhost'),
    });
    expect(res.status).toBe(404);
    const body = (await res.json()) as ErrorResponse;
    expect(body.error).toEqual({
      code: 'not_found',
      message: expect.any(String),
    });
  });

  it('returns 401 before 404 for an unknown /api route without a token', async () => {
    const {app, tokens} = makeApp();
    const missing = await app.request('/api/not-a-route', {
      headers: requestHeaders('localhost'),
    });
    expect(missing.status).toBe(401);

    const issued = tokens.issue('client', 'read');
    const withToken = await app.request('/api/not-a-route', {
      headers: requestHeaders('localhost', auth(issued.token)),
    });
    expect(withToken.status).toBe(404);
    expect(((await withToken.json()) as ErrorResponse).error.code).toBe(
      'not_found',
    );
  });

  it('hides an unexpected error behind a generic 500 and logs no token or body', async () => {
    const {app, tokens} = makeApp();
    const issued = tokens.issue('client', 'read');
    const bodySecret = 'request-body-secret';
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await app.request('/api/boom', {
        method: 'POST',
        headers: requestHeaders('localhost', {
          ...auth(issued.token),
          'content-type': 'application/json',
        }),
        body: JSON.stringify({secret: bodySecret}),
      });
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(text).not.toContain('secret internal detail');
      expect(text).not.toContain(bodySecret);
      const body = JSON.parse(text) as ErrorResponse;
      expect(body.error).toEqual({
        code: 'internal_error',
        message: expect.any(String),
      });

      expect(errorSpy).toHaveBeenCalled();
      const logged = errorSpy.mock.calls
        .flat()
        .map(value => String(value))
        .join(' ');
      expect(logged).not.toContain(issued.token);
      expect(logged).not.toContain(bodySecret);
    } finally {
      errorSpy.mockRestore();
    }
  });
});
