/** @fileoverview Guards, answers and OpenAPI helpers that all REST routes share. */
import type {OpenAPIHono} from '@hono/zod-openapi';
import type {Context, MiddlewareHandler} from 'hono';
import type {ZodType} from 'zod';
import {requireWrite} from '../auth/scope.ts';
import type {TokenInfo} from '../core/contracts/access.ts';
import {CrumbError, ERROR_STATUS} from '../core/contracts/errors.ts';
import {repeatKeySchema} from '../schemas/common.ts';
import type {AppEnv} from '../server/app.ts';

interface ErrorBody {
  error: {code: string; message: string; details: unknown};
}

interface ZodIssueLike {
  readonly path: ReadonlyArray<PropertyKey>;
  readonly message: string;
}

/** The body of each error answer. */
export function errorBody(
  code: string,
  message: string,
  details: unknown = null,
): ErrorBody {
  return {error: {code, message, details}};
}

function formatZodIssues(issues: readonly ZodIssueLike[]): string {
  return issues
    .map(issue => {
      const path = issue.path.map(String).join('.');
      return path === '' ? issue.message : `${path}: ${issue.message}`;
    })
    .join('; ');
}

/** The answer for a `CrumbError`. It throws every other error again. */
export function crumbErrorResponse(
  c: Context<AppEnv>,
  error: unknown,
): Response {
  if (!(error instanceof CrumbError)) throw error;
  return c.json(
    errorBody(error.code, error.message, error.details ?? null),
    ERROR_STATUS[error.code],
  );
}

/** Runs `action` and gives its result as JSON, or the error answer. */
export function runApi<T extends object>(
  c: Context<AppEnv>,
  action: () => T,
): Response {
  try {
    return c.json(action(), 200);
  } catch (error) {
    return crumbErrorResponse(c, error);
  }
}

/** Puts the Idempotency-Key header in `repeat_key`. A body value wins. */
export function withRepeatKey<T extends object>(
  c: Context<AppEnv>,
  input: T & {repeat_key?: string | undefined},
): T & {repeat_key?: string | undefined} {
  const header = c.req.header('idempotency-key');
  if (input.repeat_key !== undefined || header === undefined) return input;
  return {...input, repeat_key: header};
}

/** Refuses an Idempotency-Key header that is empty or too long. */
export const repeatKeyGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  const header = c.req.header('idempotency-key');
  if (header !== undefined && !repeatKeySchema.safeParse(header).success) {
    return c.json(
      errorBody(
        'invalid_input',
        'Send an Idempotency-Key header with 1 to 200 characters, or remove it.',
      ),
      400,
    );
  }
  await next();
};

/** Refuses a token without write scope. */
export const writeGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token: TokenInfo | undefined = c.get('token');
  if (token === undefined || !requireWrite(token)) {
    return c.json(
      errorBody(
        'forbidden',
        'A token with write scope is required for this route.',
        {required_scope: 'write'},
      ),
      403,
    );
  }
  await next();
};

/** Refuses a body that is not JSON. */
export const jsonBodyGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  const contentType = c.req.header('content-type') ?? '';
  if (!/^application\/(?:[\w.+-]+\+)?json\s*(?:;|$)/i.test(contentType)) {
    return c.json(
      errorBody(
        'invalid_input',
        'Send the body as JSON with the header Content-Type: application/json.',
      ),
      415,
    );
  }
  const raw = await c.req.text();
  try {
    JSON.parse(raw);
  } catch {
    return c.json(
      errorBody('invalid_input', 'Request body must be valid JSON.'),
      400,
    );
  }
  await next();
};

/** A JSON request body for the OpenAPI document. */
export function jsonBody<T extends ZodType>(schema: T) {
  return {required: true, content: {'application/json': {schema}}};
}

/** A JSON answer for the OpenAPI document. */
export function okResponse<T extends ZodType>(schema: T, description = 'OK') {
  return {description, content: {'application/json': {schema}}};
}

/** Sets the error answer for input that does not match a schema. */
export function useInputErrors(app: OpenAPIHono<AppEnv>): void {
  app.defaultHook = (result, c) => {
    if (result.success) return;
    return c.json(
      errorBody(
        'invalid_input',
        formatZodIssues(result.error.issues),
        result.error.issues,
      ),
      400,
    );
  };
}
