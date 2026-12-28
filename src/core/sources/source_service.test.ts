import Database from 'better-sqlite3';
import {describe, expect, it} from 'vitest';
import {listSourcesOutputSchema} from '../../schemas/sources.ts';
import type {CatalogStore} from '../contracts/catalog.ts';
import {migrate} from '../db/migrate.ts';
import {CatalogSourceService} from './source_service.ts';

interface SourceSeed {
  readonly position: number;
  readonly prefix: string;
  readonly type: string;
  readonly name: string;
  readonly version: string | null;
  readonly license: string | null;
  readonly attribution: string | null;
  readonly url: string | null;
  readonly sha256: string;
  readonly food_count: number;
}

function storeWith(
  seeds: readonly SourceSeed[] = [],
  builtAt: string | null = null,
): CatalogStore {
  const db = new Database(':memory:');
  migrate(db, 'catalog');
  const insert = db.prepare(
    `INSERT INTO sources (position, prefix, type, name, version, license,
       attribution, url, sha256, food_count)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const seed of seeds) {
    insert.run(
      seed.position,
      seed.prefix,
      seed.type,
      seed.name,
      seed.version,
      seed.license,
      seed.attribution,
      seed.url,
      seed.sha256,
      seed.food_count,
    );
  }
  if (builtAt !== null) {
    db.prepare(
      "INSERT INTO catalog_info (key, value) VALUES ('built_at', ?)",
    ).run(builtAt);
  }
  return {
    current: () => db,
    reload: () => {},
    close: () => db.close(),
  };
}

const FIRST = {
  position: 0,
  prefix: 'demo',
  type: 'food_file',
  name: 'Invented Food File',
  version: '1.2',
  license: 'CC0 1.0',
  attribution: 'Test Kitchen',
  url: 'https://example.test/demo',
  sha256: 'a'.repeat(64),
  food_count: 12,
} satisfies SourceSeed;

const SECOND = {
  position: 1,
  prefix: 'sample',
  type: 'usda',
  name: 'Invented Sample Table',
  version: null,
  license: null,
  attribution: null,
  url: null,
  sha256: 'b'.repeat(64),
  food_count: 0,
} satisfies SourceSeed;

describe('CatalogSourceService', () => {
  it('gives an empty answer without a catalog', () => {
    const store: CatalogStore = {
      current: () => null,
      reload: () => {},
      close: () => {},
    };
    const service = new CatalogSourceService(store);
    const result = service.list();
    expect(result).toEqual({built_at: null, sources: []});
    expect(listSourcesOutputSchema.parse(result)).toEqual(result);
  });

  it('reads built_at and orders the sources by position', () => {
    const store = storeWith(
      [
        {...SECOND, position: 2, prefix: 'last', name: 'Last Source'},
        FIRST,
        {...SECOND, position: 1, prefix: 'middle', name: 'Middle Source'},
      ],
      '2026-12-27T13:05:00.000Z',
    );
    const service = new CatalogSourceService(store);
    const result = service.list();
    expect(result).toEqual({
      built_at: '2026-12-27T13:05:00.000Z',
      sources: [
        {
          prefix: 'demo',
          type: 'food_file',
          name: 'Invented Food File',
          version: '1.2',
          license: 'CC0 1.0',
          attribution: 'Test Kitchen',
          url: 'https://example.test/demo',
          sha256: 'a'.repeat(64),
          food_count: 12,
        },
        {
          prefix: 'middle',
          type: 'usda',
          name: 'Middle Source',
          version: null,
          license: null,
          attribution: null,
          url: null,
          sha256: 'b'.repeat(64),
          food_count: 0,
        },
        {
          prefix: 'last',
          type: 'usda',
          name: 'Last Source',
          version: null,
          license: null,
          attribution: null,
          url: null,
          sha256: 'b'.repeat(64),
          food_count: 0,
        },
      ],
    });
    expect(listSourcesOutputSchema.parse(result)).toEqual(result);
    store.close();
  });

  it('gives null for built_at when the catalog has no build time', () => {
    const store = storeWith([FIRST]);
    const result = new CatalogSourceService(store).list();
    expect(result.built_at).toBeNull();
    expect(result.sources).toHaveLength(1);
    store.close();
  });
});
