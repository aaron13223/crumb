import {spawn} from 'node:child_process';
import type {ChildProcess} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {describe, expect, it} from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../..');
const MAIN = path.join(import.meta.dirname, 'main.ts');
interface Started {
  readonly child: ChildProcess;
  readonly port: number;
}

function makeWorkDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'server-main-'));
}

function startServer(dataDir: string): Promise<Started> {
  const child = spawn(process.execPath, [MAIN], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: '0',
      HOST: '127.0.0.1',
      CRUMB_DATA_DIR: dataDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`server did not start: ${stdout}${stderr}`));
    }, 5_000);
    child.stdout.on('data', chunk => {
      stdout += String(chunk);
      const match = /Crumb listens on port (\d+)/.exec(stdout);
      if (match?.[1] !== undefined) {
        clearTimeout(timer);
        resolve({child, port: Number(match[1])});
      }
    });
    child.stderr.on('data', chunk => {
      stderr += String(chunk);
    });
    child.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      if (!stdout.includes('listens on port')) {
        clearTimeout(timer);
        reject(new Error(`server exited early (${code}/${signal}): ${stderr}`));
      }
    });
  });
}

function waitForExit(
  child: ChildProcess,
): Promise<{code: number | null; signal: NodeJS.Signals | null}> {
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({code: null, signal: 'SIGKILL'});
    }, 5_000);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({code, signal});
    });
  });
}

async function stop(
  child: ChildProcess,
  signal: NodeJS.Signals,
): Promise<{code: number | null; signal: NodeJS.Signals | null}> {
  const exited = waitForExit(child);
  child.kill(signal);
  return exited;
}

describe('server main', () => {
  it('starts, creates the data folder and databases, serves /health, and exits 0 on SIGTERM', async () => {
    const work = makeWorkDir();
    const dataDir = path.join(work, 'data');
    let child: ChildProcess | undefined;
    try {
      const started = await startServer(dataDir);
      child = started.child;

      expect(fs.statSync(dataDir).mode & 0o777).toBe(0o700);
      expect(fs.existsSync(path.join(dataDir, 'main.db'))).toBe(true);
      expect(fs.existsSync(path.join(dataDir, 'restaurants.db'))).toBe(true);

      const health = await fetch(`http://127.0.0.1:${started.port}/health`);
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({ok: true, catalog: false});

      const noToken = await fetch(
        `http://127.0.0.1:${started.port}/api/whatever`,
      );
      expect(noToken.status).toBe(401);
      expect(noToken.headers.get('www-authenticate')).toBe('Bearer');

      const exit = await stop(started.child, 'SIGTERM');
      expect(exit).toEqual({code: 0, signal: null});
      child = undefined;
    } finally {
      if (child !== undefined && child.exitCode === null) child.kill('SIGKILL');
      fs.rmSync(work, {recursive: true, force: true});
    }
  });

  it('exits 0 on SIGINT', async () => {
    const work = makeWorkDir();
    const dataDir = path.join(work, 'data');
    let child: ChildProcess | undefined;
    try {
      const started = await startServer(dataDir);
      child = started.child;
      const exit = await stop(started.child, 'SIGINT');
      expect(exit).toEqual({code: 0, signal: null});
      child = undefined;
    } finally {
      if (child !== undefined && child.exitCode === null) child.kill('SIGKILL');
      fs.rmSync(work, {recursive: true, force: true});
    }
  });
});
