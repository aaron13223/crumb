/** @fileoverview Command to create, list and revoke client tokens. */
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import {openDatabase} from '../core/db/open.ts';
import {loadConfig} from '../server/config.ts';
import {SqliteTokenService} from './token_service.ts';

const USAGE =
  'Usage: npm run token -- create <name> <read|write> | list | revoke <id>';

function printUsage(): void {
  console.error(USAGE);
  process.exitCode = 2;
}

function run(args: readonly string[]): void {
  const [command, ...rest] = args;
  if (command !== 'create' && command !== 'list' && command !== 'revoke') {
    printUsage();
    return;
  }
  if (command === 'list' && rest.length !== 0) {
    printUsage();
    return;
  }
  if (command === 'revoke' && rest.length !== 1) {
    printUsage();
    return;
  }
  if (
    command === 'create' &&
    (rest.length !== 2 ||
      (rest[0] ?? '').trim() === '' ||
      (rest[1] !== 'read' && rest[1] !== 'write'))
  ) {
    printUsage();
    return;
  }

  const config = loadConfig(process.env);
  fs.mkdirSync(config.dataDir, {recursive: true, mode: 0o700});
  const db = openDatabase(config.mainDb, 'main');
  try {
    const service = new SqliteTokenService(db, {now: () => new Date()});
    if (command === 'create') {
      const [name, scope] = rest;
      const issued = service.issue(
        name ?? '',
        scope === 'write' ? 'write' : 'read',
      );
      console.log(`id: ${issued.info.id}`);
      console.log(`name: ${issued.info.name}`);
      console.log(`scope: ${issued.info.scope}`);
      console.log(`token: ${issued.token}`);
      console.error(
        'Save this token now: it cannot be shown again (only its hash is stored).',
      );
      return;
    }
    if (command === 'list') {
      console.log(['ID', 'NAME', 'SCOPE', 'LAST_USED', 'REVOKED'].join('\t'));
      for (const token of service.list()) {
        console.log(
          [
            token.id,
            token.name,
            token.scope,
            token.last_used_at ?? 'never',
            token.revoked_at === null ? 'no' : 'yes',
          ].join('\t'),
        );
      }
      return;
    }
    const id = rest[0] ?? '';
    if (service.revoke(id)) {
      console.log(`revoked ${id}`);
    } else {
      console.error(`token not found: ${id}`);
      process.exitCode = 1;
    }
  } finally {
    db.close();
  }
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    run(process.argv.slice(2));
  } catch (error) {
    console.error(
      `error: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}
