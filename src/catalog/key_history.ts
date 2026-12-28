/** @fileoverview Keeps all known keys of each food with a stable ID. */
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CatalogFood,
  KeyHistory,
  KeyHistoryResult,
  NameChange,
} from '../core/contracts/catalog.ts';
import {normalizeText} from '../core/text/normalize.ts';

const FILE_VERSION = 1;

interface KeyRecord {
  readonly key: string;
  readonly name: string;
}

interface PresentFood {
  readonly key: string;
  readonly name: string;
}

type FoodMap = Map<string, KeyRecord[]>;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'ENOENT'
  );
}

function damagedError(file: string, cause?: unknown): Error {
  return new Error(
    `The key history file ${file} is damaged. Correct the file or move it away before the build.`,
    cause === undefined ? undefined : {cause},
  );
}

function versionError(file: string, version: unknown): Error {
  return new Error(
    `The key history file ${file} has version ${JSON.stringify(version)}. ` +
      `This Crumb version reads only version ${FILE_VERSION}. ` +
      'Use a newer Crumb version or move the file away.',
  );
}

function readHistory(file: string): {foods: FoodMap; exists: boolean} {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (isMissingFile(error)) return {foods: new Map(), exists: false};
    throw new Error(
      `Crumb cannot read the key history file ${file}. Check its permissions or move it away before the build.`,
      {cause: error},
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw damagedError(file, error);
  }
  if (!isObject(parsed)) throw damagedError(file);
  if (!('version' in parsed)) throw damagedError(file);
  const version = parsed['version'];
  if (version !== FILE_VERSION) throw versionError(file, version);
  if (!('foods' in parsed) || !isObject(parsed['foods'])) {
    throw damagedError(file);
  }

  const foods: FoodMap = new Map();
  for (const [stableId, rawRecords] of Object.entries(parsed['foods'])) {
    if (stableId.trim() === '' || !Array.isArray(rawRecords)) {
      throw damagedError(file);
    }
    const records: KeyRecord[] = [];
    for (const raw of rawRecords) {
      if (!isObject(raw)) throw damagedError(file);
      const key = raw['key'];
      const name = raw['name'];
      if (
        typeof key !== 'string' ||
        key === '' ||
        typeof name !== 'string' ||
        name === ''
      ) {
        throw damagedError(file);
      }
      records.push({key, name});
    }
    foods.set(stableId, records);
  }
  return {foods, exists: true};
}

function serialize(foods: ReadonlyMap<string, readonly KeyRecord[]>): string {
  const entries = [...foods.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([stableId, records]) => [
      stableId,
      records.map(record => ({key: record.key, name: record.name})),
    ]);
  return `${JSON.stringify(
    {version: FILE_VERSION, foods: Object.fromEntries(entries)},
    null,
    2,
  )}\n`;
}

function fsyncDirectory(dir: string): void {
  const handle = fs.openSync(dir, 'r');
  try {
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
}

function writeAtomic(file: string, content: string): void {
  const dir = path.dirname(file);
  const temporary = path.join(
    dir,
    `.${path.basename(file)}.${randomUUID()}.tmp`,
  );
  let handle: number | null = null;
  try {
    handle = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(handle, content, 'utf8');
    fs.fchmodSync(handle, 0o600);
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    handle = null;
    fs.renameSync(temporary, file);
  } finally {
    if (handle !== null) {
      try {
        fs.closeSync(handle);
      } catch {
        // The first error is more useful than a close error.
      }
    }
    fs.rmSync(temporary, {force: true});
  }
  fsyncDirectory(dir);
}

/** The key history in `food_keys.json`. A missing file is an empty history. */
export class FileKeyHistory implements KeyHistory {
  readonly file: string;
  private foods: FoodMap;
  private readonly present = new Map<string, PresentFood>();
  private readonly presentKeys = new Set<string>();
  private savedContent: string;
  private hasFile: boolean;

  constructor(file: string) {
    this.file = file;
    const loaded = readHistory(file);
    this.foods = loaded.foods;
    this.hasFile = loaded.exists;
    this.savedContent = serialize(this.foods);
  }

  add(food: CatalogFood): void {
    this.presentKeys.add(food.food_key);
    const stableId = food.stable_id;
    if (stableId === undefined || stableId === '') return;
    if (this.present.has(stableId)) {
      throw new Error(
        `Two foods in this build have the stable ID "${stableId}". Give each food its own stable ID.`,
      );
    }
    this.present.set(stableId, {key: food.food_key, name: food.name});
  }

  result(): KeyHistoryResult {
    const claims = new Map<string, Set<string>>();
    for (const [stableId, records] of this.foods) {
      for (const record of records) {
        let owners = claims.get(record.key);
        if (owners === undefined) {
          owners = new Set<string>();
          claims.set(record.key, owners);
        }
        owners.add(stableId);
      }
    }

    const oldKeys = new Map<string, string>();
    const nameChanged: NameChange[] = [];
    const reported = new Set<string>();
    for (const [stableId, present] of this.present) {
      for (const earlier of this.foods.get(stableId) ?? []) {
        if (earlier.key === present.key || this.presentKeys.has(earlier.key)) {
          continue;
        }
        const claim = `${stableId}\u0000${earlier.key}`;
        if (reported.has(claim)) continue;
        reported.add(claim);
        if (normalizeText(earlier.name) !== normalizeText(present.name)) {
          nameChanged.push({
            stable_id: stableId,
            old_key: earlier.key,
            old_name: earlier.name,
            new_key: present.key,
            new_name: present.name,
          });
          continue;
        }
        if ((claims.get(earlier.key)?.size ?? 0) === 1) {
          oldKeys.set(earlier.key, present.key);
        }
      }
    }
    return {old_keys: oldKeys, name_changed: nameChanged};
  }

  save(): void {
    const next = new Map<string, KeyRecord[]>();
    for (const [stableId, records] of this.foods) {
      next.set(
        stableId,
        records.map(record => ({...record})),
      );
    }
    for (const [stableId, present] of this.present) {
      let records = next.get(stableId);
      if (records === undefined) {
        records = [];
        next.set(stableId, records);
      }
      const index = records.findIndex(record => record.key === present.key);
      if (index === -1) {
        records.push({key: present.key, name: present.name});
      } else {
        const existing = records[index];
        if (existing !== undefined) {
          records[index] = {key: existing.key, name: present.name};
        }
      }
    }

    const content = serialize(next);
    if (this.hasFile && content === this.savedContent) {
      this.ensureFileMode();
      return;
    }
    writeAtomic(this.file, content);
    this.foods = next;
    this.hasFile = true;
    this.savedContent = content;
  }

  private ensureFileMode(): void {
    const mode = fs.statSync(this.file).mode & 0o777;
    if (mode !== 0o600) fs.chmodSync(this.file, 0o600);
  }
}
