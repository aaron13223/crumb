import {Hono} from 'hono';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {betterAuth} from 'better-auth';

export const boundaryValues = [Hono, Server, betterAuth];
