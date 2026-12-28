import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {openDatabase} from '../core/db/open.ts';
import {SqliteTokenService} from './token_service.ts';

const ROOT = path.resolve(import.meta.dirname, '../..');
const COMMAND = path.join(import.meta.dirname, 'token_command.ts');
function makeWorkDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'token-command-'));
}

function runToken(
  env: NodeJS.ProcessEnv,
  args: readonly string[],
): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [COMMAND, ...args], {
    cwd: ROOT,
    env: {...process.env, ...env},
    encoding: 'utf8',
  });
}

describe('token command', () => {
  it('creates, lists and revokes a token in main.db', () => {
    const work = makeWorkDir();
    const dataDir = path.join(work, 'data');
    const env = {CRUMB_DATA_DIR: dataDir};
    try {
      const created = runToken(env, ['create', 'cli client', 'write']);
      expect(created.status).toBe(0);
      const stdout = String(created.stdout);
      const stderr = String(created.stderr);
      const id = /^id: (.+)$/m.exec(stdout)?.[1];
      const token = /crumb_[A-Za-z0-9_-]{43}/.exec(stdout)?.[0];
      if (id === undefined || token === undefined) {
        throw new Error(`create printed no id or token: ${stdout}`);
      }
      expect(stdout.match(/crumb_/g)).toHaveLength(1);
      expect(stderr).toMatch(/cannot be shown again/i);
      expect(fs.statSync(dataDir).mode & 0o777).toBe(0o700);

      const listed = runToken(env, ['list']);
      expect(listed.status).toBe(0);
      const listOut = String(listed.stdout);
      expect(listOut).toContain(
        `ID\tNAME\tSCOPE\tLAST_USED\tREVOKED\n${id}\tcli client\twrite\tnever\tno`,
      );
      expect(listOut).not.toContain(token);

      const db = openDatabase(path.join(dataDir, 'main.db'), 'main');
      try {
        const service = new SqliteTokenService(db, {now: () => new Date()});
        expect(service.verify(token)?.id).toBe(id);
      } finally {
        db.close();
      }

      const revoked = runToken(env, ['revoke', id]);
      expect(revoked.status).toBe(0);
      expect(String(revoked.stdout).trim()).toBe(`revoked ${id}`);
      expect(String(revoked.stderr)).toBe('');

      const after = runToken(env, ['list']);
      expect(after.status).toBe(0);
      const afterOut = String(after.stdout);
      expect(afterOut).not.toContain(token);
      expect(afterOut).toMatch(
        new RegExp(`^${id}\\tcli client\\twrite\\t.*\\tyes$`, 'm'),
      );

      const reopen = openDatabase(path.join(dataDir, 'main.db'), 'main');
      try {
        const service = new SqliteTokenService(reopen, {
          now: () => new Date(),
        });
        expect(service.verify(token)).toBeNull();
      } finally {
        reopen.close();
      }
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('exits with code 2 for wrong usage', () => {
    const work = makeWorkDir();
    const cases: readonly (readonly string[])[] = [
      [],
      ['create'],
      ['create', 'name'],
      ['create', 'name', 'admin'],
      ['create', 'name', 'read', 'extra'],
      ['list', 'extra'],
      ['revoke'],
      ['revoke', 'a', 'b'],
      ['unknown'],
    ];
    try {
      for (const args of cases) {
        const result = runToken(
          {CRUMB_DATA_DIR: path.join(work, 'data')},
          args,
        );
        expect(result.status).toBe(2);
        expect(String(result.stderr)).toContain('Usage:');
      }
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('exits with code 1 when revoking an unknown token', () => {
    const work = makeWorkDir();
    try {
      const result = runToken({CRUMB_DATA_DIR: path.join(work, 'data')}, [
        'revoke',
        'token:missing000',
      ]);
      expect(result.status).toBe(1);
      expect(String(result.stderr)).toContain('token not found');
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });
});
