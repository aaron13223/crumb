/** @fileoverview Server settings and data paths from the environment. */
import path from 'node:path';
import {DEFAULT_SETTINGS} from '../core/contracts/platform.ts';
import type {Settings} from '../core/contracts/platform.ts';

const LOCALHOST_HOSTS = ['localhost', '127.0.0.1', '[::1]'] as const;
const DEFAULT_PORT = 8484;
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_DATA_DIR = './var';

/** The settings and file paths that the server uses at start-up. */
export interface ServerConfig {
  readonly port: number;
  readonly host: string;
  readonly allowedHosts: readonly string[];
  readonly settings: Settings;
  readonly dataDir: string;
  readonly mainDb: string;
  readonly restaurantsDb: string;
  readonly catalogDir: string;
  readonly imagesDir: string;
}

function invalid(name: string, expected: string, value: string): Error {
  return new Error(
    `${name} must be ${expected}, got ${JSON.stringify(value)}.`,
  );
}

function parsePort(value: string | undefined): number {
  if (value === undefined) return DEFAULT_PORT;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw invalid('PORT', 'a whole number from 0 to 65535', value);
  }
  const port = Number(trimmed);
  if (port > 65_535) {
    throw invalid('PORT', 'a whole number from 0 to 65535', value);
  }
  return port;
}

function parseHost(value: string | undefined): string {
  if (value === undefined) return DEFAULT_HOST;
  const host = value.trim();
  if (host === '' || /\s/.test(host)) {
    throw invalid('HOST', 'a non-empty host name or address', value);
  }
  return host;
}

function parseDataDir(value: string | undefined): string {
  if (value === undefined) return path.resolve(DEFAULT_DATA_DIR);
  const dir = value.trim();
  if (dir === '') {
    throw invalid('CRUMB_DATA_DIR', 'a non-empty folder path', value);
  }
  return path.resolve(dir);
}

function parseAllowedHosts(value: string | undefined): string[] {
  const hosts: string[] = [...LOCALHOST_HOSTS];
  if (value === undefined) return hosts;
  const seen = new Set(hosts.map(host => host.toLowerCase()));
  for (const part of value.split(',')) {
    const host = part.trim();
    if (host === '') continue;
    if (/[\s/?#@]/.test(host) || host.includes('://')) {
      throw invalid('CRUMB_ALLOWED_HOSTS', 'a comma list of host names', value);
    }
    const key = host.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      hosts.push(host);
    }
  }
  return hosts;
}

function parseTimezone(value: string | undefined): string {
  const timezone = (value ?? DEFAULT_SETTINGS.timezone).trim();
  if (timezone === '') {
    throw invalid('CRUMB_TIMEZONE', 'a known IANA timezone', value ?? '');
  }
  try {
    new Intl.DateTimeFormat('en-US', {timeZone: timezone});
  } catch {
    throw invalid('CRUMB_TIMEZONE', 'a known IANA timezone', timezone);
  }
  return timezone;
}

function parsePositiveNumber(
  name: string,
  value: string | undefined,
  fallback: number,
): number {
  if (value === undefined) return fallback;
  const trimmed = value.trim();
  const number = Number(trimmed);
  if (trimmed === '' || !Number.isFinite(number) || number <= 0) {
    throw invalid(name, 'a positive number', value);
  }
  return number;
}

/** Reads and validates the server configuration from environment variables. */
export function loadConfig(env: NodeJS.ProcessEnv): ServerConfig {
  const dataDir = parseDataDir(env['CRUMB_DATA_DIR']);
  return {
    port: parsePort(env['PORT']),
    host: parseHost(env['HOST']),
    allowedHosts: parseAllowedHosts(env['CRUMB_ALLOWED_HOSTS']),
    settings: {
      timezone: parseTimezone(env['CRUMB_TIMEZONE']),
      glassMl: parsePositiveNumber(
        'CRUMB_GLASS_ML',
        env['CRUMB_GLASS_ML'],
        DEFAULT_SETTINGS.glassMl,
      ),
      bottleMl: parsePositiveNumber(
        'CRUMB_BOTTLE_ML',
        env['CRUMB_BOTTLE_ML'],
        DEFAULT_SETTINGS.bottleMl,
      ),
    },
    dataDir,
    mainDb: path.join(dataDir, 'main.db'),
    restaurantsDb: path.join(dataDir, 'restaurants.db'),
    catalogDir: path.join(dataDir, 'catalog'),
    imagesDir: path.join(dataDir, 'images'),
  };
}
