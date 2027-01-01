/** @fileoverview Mounts the stateless MCP endpoint on the Hono app. */
import type {OpenAPIHono} from '@hono/zod-openapi';
import {McpServer, createMcpHandler} from '@modelcontextprotocol/server';
import type {AuthInfo, CallToolResult} from '@modelcontextprotocol/server';
import {requireWrite} from '../auth/scope.ts';
import type {TokenInfo} from '../core/contracts/access.ts';
import type {Crumb} from '../core/contracts/crumb.ts';
import {CrumbError} from '../core/contracts/errors.ts';
import type {AppEnv} from '../server/app.ts';
import {
  advertisedInputSchema,
  advertisedOutputSchema,
} from './output_schema.ts';
import {TOOLS} from './tools.ts';
import type {ToolDefinition} from './tools.ts';
import {VERSION} from '../version.ts';

const SERVER_INSTRUCTIONS =
  'Crumb is a self-hosted food log. Find foods with search_food, log them with log_food, and log plain water only with log_water. ' +
  'Read days with get_log, and use get_metrics for a period. Send food_day, eaten_at and meal if you know them. The answer shows the values that Crumb assumed. null means not known. ' +
  'A tool error explains how to correct the call.';

function isTokenInfo(value: unknown): value is TokenInfo {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    'name' in value &&
    'scope' in value
  );
}

function tokenInfoFrom(authInfo: AuthInfo | undefined): TokenInfo | undefined {
  const candidate = authInfo?.extra?.['token'];
  return isTokenInfo(candidate) ? candidate : undefined;
}

function authInfoFor(token: TokenInfo): AuthInfo {
  return {
    token: token.id,
    clientId: token.name,
    scopes: [token.scope],
    extra: {token},
  };
}

function errorResult(text: string): CallToolResult {
  return {content: [{type: 'text', text}], isError: true};
}

function crumbErrorResult(error: CrumbError): CallToolResult {
  const base = `${error.code}: ${error.message}`;
  const text =
    error.details === null || error.details === undefined
      ? base
      : `${base}\n${JSON.stringify(error.details)}`;
  return errorResult(text);
}

function executeTool(
  crumb: Crumb,
  token: TokenInfo | undefined,
  tool: ToolDefinition,
  input: unknown,
): CallToolResult {
  if (!tool.annotations.readOnlyHint && !(token && requireWrite(token))) {
    return errorResult(
      'This tool must have a write token. The token in this call can only read.',
    );
  }
  try {
    const output = tool.invoke(crumb, input as never);
    return {
      content: [{type: 'text', text: JSON.stringify(output)}],
      structuredContent: output,
    };
  } catch (error) {
    if (error instanceof CrumbError) return crumbErrorResult(error);
    console.error(`MCP tool ${tool.name} failed unexpectedly:`, error);
    return errorResult('An unexpected error occurred. Check the server log.');
  }
}

function buildServer(crumb: Crumb, token: TokenInfo | undefined): McpServer {
  const server = new McpServer(
    {name: 'crumb', version: VERSION},
    {instructions: SERVER_INSTRUCTIONS},
  );
  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: advertisedInputSchema(tool.inputSchema),
        // Full output schemas push tools/list over 60 KB. Show a compact
        // summary while the wrapper still validates the result in full.
        outputSchema: advertisedOutputSchema(tool.outputSchema),
        annotations: tool.annotations,
      },
      input => executeTool(crumb, token, tool, input),
    );
  }
  return server;
}

/** Mounts `/mcp` on `app`, with one fresh stateless server for each request. */
export function mountMcp(app: OpenAPIHono<AppEnv>, crumb: Crumb): void {
  const handler = createMcpHandler(({authInfo}) =>
    buildServer(crumb, tokenInfoFrom(authInfo)),
  );
  app.all('/mcp', c =>
    handler.fetch(c.req.raw, {authInfo: authInfoFor(c.get('token'))}),
  );
}
