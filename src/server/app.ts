/** @fileoverview Builds the HTTP app with host, Origin, token and body checks. */
import {OpenAPIHono} from '@hono/zod-openapi';
import {bodyLimit} from 'hono/body-limit';
import type {MiddlewareHandler} from 'hono';
import {
  hostHeaderValidationResponse,
  originValidationResponse,
} from '@modelcontextprotocol/server';
import type {TokenInfo, TokenService} from '../core/contracts/access.ts';
import type {ServerConfig} from './config.ts';

const ONE_MB = 1024 * 1024;

/** Hono variables that the API and MCP routes can read. */
export interface AppEnv {
  Variables: {
    token: TokenInfo;
  };
}

function errorBody(
  code: string,
  message: string,
): {
  error: {code: string; message: string};
} {
  return {error: {code, message}};
}

function bearerToken(header: string | undefined): string | null {
  if (header === undefined) return null;
  const match = /^Bearer[ \t]+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

/**
 * Builds the app: host and Origin checks, bearer auth, body limits, then the
 * routes supplied by `mount`.
 */
export function createApp(options: {
  config: ServerConfig;
  tokens: TokenService;
  health: () => Record<string, unknown>;
  mount: (app: OpenAPIHono<AppEnv>) => void;
}): OpenAPIHono<AppEnv> {
  const app = new OpenAPIHono<AppEnv>();
  const allowedHosts = [...options.config.allowedHosts];

  app.use('*', async (c, next) => {
    if (hostHeaderValidationResponse(c.req.raw, allowedHosts) !== undefined) {
      return c.json(errorBody('invalid_host', 'Host is not allowed.'), 403);
    }
    if (originValidationResponse(c.req.raw, allowedHosts) !== undefined) {
      return c.json(errorBody('invalid_origin', 'Origin is not allowed.'), 403);
    }
    await next();
  });

  const bearerAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
    const token = bearerToken(c.req.header('authorization'));
    const info = token === null ? null : options.tokens.verify(token);
    if (info === null) {
      c.header('WWW-Authenticate', 'Bearer');
      return c.json(
        errorBody('unauthorized', 'Missing or invalid bearer token.'),
        401,
      );
    }
    c.set('token', info);
    await next();
  };
  app.use('/api/*', bearerAuth);
  app.use('/mcp', bearerAuth);

  const oneMbBodyLimit = bodyLimit({
    maxSize: ONE_MB,
    onError: c =>
      c.json(
        errorBody('payload_too_large', 'Request body must be at most 1 MB.'),
        413,
      ),
  });
  app.use('*', async (c, next) => {
    // The upload route has its own limit, after its check of the write scope.
    if (c.req.method === 'POST' && c.req.path === '/api/images') return next();
    return oneMbBodyLimit(c, next);
  });

  app.get('/health', c => c.json(options.health()));
  options.mount(app);
  app.notFound(c =>
    c.json(errorBody('not_found', 'No route matches this request.'), 404),
  );
  app.onError((error, c) => {
    const detail =
      error instanceof Error ? (error.stack ?? error.message) : String(error);
    console.error(`Unhandled request error: ${detail}`);
    return c.json(
      errorBody('internal_error', 'An unexpected error occurred.'),
      500,
    );
  });

  return app;
}
