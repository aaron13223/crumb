/** @fileoverview Static security checks for the Dockerfile and deployment files. */
import fs from 'node:fs';
import path from 'node:path';
import {parse} from 'yaml';
import {describe, expect, it} from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../..');
const DOCKERFILE = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8');
const COMPOSE_TEXT = fs.readFileSync(
  path.join(ROOT, 'deploy/compose.yaml'),
  'utf8',
);
const DOCKERIGNORE = fs
  .readFileSync(path.join(ROOT, '.dockerignore'), 'utf8')
  .split('\n')
  .map(line => line.trim())
  .filter(line => line !== '');

interface ComposeService {
  readonly ports?: unknown;
  readonly read_only?: unknown;
  readonly cap_drop?: unknown;
  readonly cap_add?: unknown;
  readonly security_opt?: unknown;
  readonly privileged?: unknown;
  readonly user?: unknown;
  readonly tmpfs?: unknown;
  readonly volumes?: unknown;
  readonly environment?: unknown;
}

function crumbService(): ComposeService {
  const parsed: unknown = parse(COMPOSE_TEXT);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('compose.yaml is not an object.');
  }
  const services = (parsed as Record<string, unknown>)['services'];
  if (typeof services !== 'object' || services === null) {
    throw new Error('compose.yaml has no services.');
  }
  const crumb = (services as Record<string, unknown>)['crumb'];
  if (typeof crumb !== 'object' || crumb === null) {
    throw new Error('compose.yaml has no crumb service.');
  }
  return crumb as ComposeService;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(item => String(item));
}

describe('container configuration', () => {
  it('runs as the non-root node user with production dependencies only', () => {
    const userLines = DOCKERFILE.split('\n')
      .map(line => line.trim())
      .filter(line => line.startsWith('USER '));
    expect(userLines).toEqual(['USER node']);
    expect(DOCKERFILE).toContain('npm ci --omit=dev --ignore-scripts');
    expect(DOCKERFILE).toContain('CMD ["node", "src/server/main.ts"]');
    expect(DOCKERFILE).toContain('http://127.0.0.1:8484/health');
  });

  it('publishes only on loopback, drops capabilities and uses a read-only root', () => {
    const service = crumbService();
    expect(stringList(service.ports)).toEqual(['127.0.0.1:8484:8484']);
    expect(service.read_only).toBe(true);
    expect(stringList(service.cap_drop)).toContain('ALL');
    expect(stringList(service.cap_add)).toEqual([]);
    expect(stringList(service.security_opt)).toContain(
      'no-new-privileges:true',
    );
    expect(service.privileged).toBeUndefined();
    expect(service.user).toBeUndefined();
    expect(stringList(service.tmpfs)).toContain('/tmp');
    expect(
      stringList(service.volumes).some(volume => volume.endsWith(':/data')),
    ).toBe(true);
    const environment = service.environment;
    if (typeof environment !== 'object' || environment === null) {
      throw new Error('compose crumb service has no environment.');
    }
    for (const key of Object.keys(environment)) {
      expect(key).not.toMatch(
        /TOKEN|SECRET|PASSWORD|PASSWD|API[_-]?KEY|PRIVATE/i,
      );
    }
  });

  it('excludes secrets, databases, tests and plans from the build context', () => {
    for (const pattern of [
      '**/.env',
      '.git',
      'node_modules',
      'plans',
      'tests',
      'var',
      '*.db',
      '*.sqlite',
      '**/*.test.ts',
    ]) {
      expect(DOCKERIGNORE).toContain(pattern);
    }
    const copyLines = DOCKERFILE.split('\n')
      .map(line => line.trim())
      .filter(line => line.startsWith('COPY '));
    for (const line of copyLines) {
      expect(line).not.toMatch(/COPY\s+\.\s/);
      const parts = line.split(/\s+/);
      for (const source of parts.slice(1, -1)) {
        expect(source).not.toMatch(
          /^(\.env|\.git|plans|tests|var|node_modules)(\/|$)/,
        );
      }
    }
    expect(DOCKERFILE).not.toMatch(
      /BEGIN [A-Z ]*PRIVATE KEY|crumb_[A-Za-z0-9_-]{43}|(?:password|secret|api[_-]?key)\s*[:=]/i,
    );
    expect(COMPOSE_TEXT).not.toMatch(
      /BEGIN [A-Z ]*PRIVATE KEY|crumb_[A-Za-z0-9_-]{43}|(?:password|secret|api[_-]?key)\s*[:=]/i,
    );
  });

  it('creates the writable data folder with owner-only permissions', () => {
    expect(DOCKERFILE).toMatch(
      /install -d -m 0700|mkdir\s+-p?\s*-m\s+0700\s+\/data|chmod\s+700\s+\/data/,
    );
  });
});
