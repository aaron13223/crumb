/** @fileoverview The version of Crumb, from `package.json`. */
import fs from 'node:fs';
import path from 'node:path';

function readVersion(): string {
  const file = path.resolve(import.meta.dirname, '../package.json');
  const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (typeof parsed === 'object' && parsed !== null && 'version' in parsed) {
    if (typeof parsed.version === 'string') return parsed.version;
  }
  throw new Error('package.json has no version.');
}

/** The version that the REST and MCP servers show. */
export const VERSION: string = readVersion();
