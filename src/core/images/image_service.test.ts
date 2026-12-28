import {afterEach, describe, expect, it, vi} from 'vitest';
import {FixedClock, memoryMain} from '../../../tests/fixtures/core.ts';
import type {NewImage} from '../contracts/images.ts';
import {CrumbError} from '../contracts/errors.ts';
import {SqliteImageService} from './image_service.ts';

const NOW = new Date('2026-12-28T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const dbs: ReturnType<typeof memoryMain>[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const db of dbs.splice(0)) db.close();
});

function setup(now: Date = NOW) {
  const db = memoryMain();
  dbs.push(db);
  const clock = new FixedClock(now.toISOString());
  const service = new SqliteImageService(db, clock);
  return {db, clock, service};
}

function newImage(id: string, changes: Partial<NewImage> = {}): NewImage {
  return {
    id,
    width: 120,
    height: 80,
    bytes: 2400,
    caption: null,
    ...changes,
  };
}

function errorCode(action: () => unknown): string | null {
  try {
    action();
    return null;
  } catch (error) {
    return error instanceof CrumbError ? error.code : 'unknown';
  }
}

describe('SqliteImageService rows', () => {
  it('adds, reads, edits, deletes and restores an image', () => {
    const {clock, service} = setup();
    const created = service.add(
      newImage('image:first00001', {caption: 'Cover'}),
    );
    expect(created).toEqual({
      id: 'image:first00001',
      width: 120,
      height: 80,
      bytes: 2400,
      caption: 'Cover',
      deleted: false,
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    });
    expect(service.get('image:first00001')).toEqual(created);
    expect(service.ids()).toEqual(['image:first00001']);

    clock.set(new Date(NOW.getTime() + HOUR).toISOString());
    const edited = service.setCaption('image:first00001', 'New caption');
    expect(edited.caption).toBe('New caption');
    expect(edited.updated_at).toBe(
      new Date(NOW.getTime() + HOUR).toISOString(),
    );

    expect(service.remove('image:first00001')).toBe(true);
    expect(service.remove('image:first00001')).toBe(false);
    expect(service.get('image:first00001').deleted).toBe(true);
    expect(service.ids()).toEqual(['image:first00001']);
    expect(errorCode(() => service.setCaption('image:first00001', null))).toBe(
      'deleted',
    );

    expect(service.restore('image:first00001')).toBe(true);
    expect(service.restore('image:first00001')).toBe(false);
    expect(service.get('image:first00001').deleted).toBe(false);
  });

  it('reports unknown and invalid IDs', () => {
    const {service} = setup();
    expect(errorCode(() => service.get('image:missing001'))).toBe('not_found');
    expect(errorCode(() => service.setCaption('image:missing001', null))).toBe(
      'not_found',
    );
    expect(errorCode(() => service.remove('image:missing001'))).toBe(
      'not_found',
    );
    expect(errorCode(() => service.restore('image:missing001'))).toBe(
      'not_found',
    );
    expect(errorCode(() => service.get('image:../escape'))).toBe(
      'invalid_input',
    );
    expect(
      errorCode(() => service.add(newImage('image:zero000001', {width: 0}))),
    ).toBe('invalid_input');
    expect(
      errorCode(() => service.add(newImage('image:first00001'))),
    ).toBeNull();
    expect(errorCode(() => service.add(newImage('image:first00001')))).toBe(
      'invalid_input',
    );
  });
});

describe('SqliteImageService links', () => {
  it('replaces links in order and keeps positions', () => {
    const {service} = setup();
    service.add(newImage('image:alpha00001'));
    service.add(newImage('image:beta000002'));
    service.add(newImage('image:gamma00003'));

    service.setLinks('entry:target0001', [
      'image:gamma00003',
      'image:alpha00001',
      'image:beta000002',
    ]);
    expect(
      service
        .forTargets(['entry:target0001'])
        .get('entry:target0001')
        ?.map(image => image.id),
    ).toEqual(['image:gamma00003', 'image:alpha00001', 'image:beta000002']);

    service.setLinks('entry:target0001', ['image:beta000002']);
    expect(
      service.forTargets(['entry:target0001']).get('entry:target0001'),
    ).toEqual([{id: 'image:beta000002', caption: null}]);

    service.setLinks('entry:target0001', []);
    expect(
      service.forTargets(['entry:target0001']).get('entry:target0001'),
    ).toEqual([]);
  });

  it('accepts a deleted image that is already linked to the target', () => {
    const {service} = setup();
    service.add(newImage('image:alpha00001'));
    service.add(newImage('image:beta000002'));
    service.setLinks('entry:target0001', [
      'image:alpha00001',
      'image:beta000002',
    ]);
    service.remove('image:alpha00001');
    expect(
      service.forTargets(['entry:target0001']).get('entry:target0001'),
    ).toEqual([{id: 'image:beta000002', caption: null}]);

    service.setLinks('entry:target0001', [
      'image:alpha00001',
      'image:beta000002',
    ]);
    service.restore('image:alpha00001');
    expect(
      service
        .forTargets(['entry:target0001'])
        .get('entry:target0001')
        ?.map(image => image.id),
    ).toEqual(['image:alpha00001', 'image:beta000002']);
  });

  it('refuses a deleted image that is not linked to the target', () => {
    const {service} = setup();
    service.add(newImage('image:alpha00001'));
    service.add(newImage('image:beta000002'));
    service.setLinks('entry:other00001', ['image:alpha00001']);
    service.remove('image:alpha00001');

    expect(
      errorCode(() =>
        service.setLinks('entry:target0001', ['image:alpha00001']),
      ),
    ).toBe('deleted');
    expect(
      service.forTargets(['entry:target0001']).get('entry:target0001'),
    ).toEqual([]);
    expect(
      service.forTargets(['entry:other00001']).get('entry:other00001'),
    ).toEqual([]);
  });

  it('rolls back the full link list when a replacement fails', () => {
    const {service} = setup();
    service.add(newImage('image:alpha00001'));
    service.add(newImage('image:beta000002'));
    service.setLinks('entry:target0001', ['image:alpha00001']);

    expect(
      errorCode(() =>
        service.setLinks('entry:target0001', [
          'image:beta000002',
          'image:missing001',
        ]),
      ),
    ).toBe('not_found');
    expect(
      service.forTargets(['entry:target0001']).get('entry:target0001'),
    ).toEqual([{id: 'image:alpha00001', caption: null}]);

    expect(
      errorCode(() =>
        service.setLinks('entry:target0001', [
          'image:alpha00001',
          'image:alpha00001',
        ]),
      ),
    ).toBe('invalid_input');
    expect(errorCode(() => service.setLinks('water:target0001', []))).toBe(
      'invalid_input',
    );
  });

  it('copies links in order and replaces the destination links', () => {
    const {service} = setup();
    service.add(newImage('image:alpha00001', {caption: 'Alpha'}));
    service.add(newImage('image:beta000002'));
    service.add(newImage('image:gamma00003'));
    service.setLinks('recipe:source0001', [
      'image:beta000002',
      'image:alpha00001',
    ]);
    service.setLinks('recipe:destination1', ['image:gamma00003']);
    service.copyLinks('recipe:source0001', 'recipe:destination1');
    expect(
      service.forTargets(['recipe:destination1']).get('recipe:destination1'),
    ).toEqual([
      {id: 'image:beta000002', caption: null},
      {id: 'image:alpha00001', caption: 'Alpha'},
    ]);

    service.copyLinks('recipe:empty00001', 'recipe:destination1');
    expect(
      service.forTargets(['recipe:destination1']).get('recipe:destination1'),
    ).toEqual([]);
  });

  it('reads hundreds of targets with few queries', () => {
    const {db, service} = setup();
    service.add(newImage('image:alpha00001'));
    service.add(newImage('image:beta000002'));
    const targets = Array.from({length: 300}, (unused, index) => {
      void unused;
      return `entry:target${String(index).padStart(6, '0')}`;
    });
    for (const target of targets) {
      service.setLinks(target, ['image:alpha00001', 'image:beta000002']);
    }
    const spy = vi.spyOn(db, 'prepare');
    const result = service.forTargets(targets);
    expect(spy.mock.calls.length).toBeLessThan(5);
    expect(result.size).toBe(300);
    expect(result.get(targets[0] ?? '')).toEqual([
      {id: 'image:alpha00001', caption: null},
      {id: 'image:beta000002', caption: null},
    ]);

    service.remove('image:alpha00001');
    expect(
      service.forTargets([targets[0] ?? '']).get(targets[0] ?? ''),
    ).toEqual([{id: 'image:beta000002', caption: null}]);
  });
});

describe('SqliteImageService expiration', () => {
  function addAt(
    service: SqliteImageService,
    clock: FixedClock,
    id: string,
    createdAt: Date,
  ): void {
    clock.set(createdAt.toISOString());
    service.add(newImage(id));
  }

  it('finds images at the 24 hour and 30 day limits', () => {
    const {clock, service} = setup();
    addAt(
      service,
      clock,
      'image:new23hours',
      new Date(NOW.getTime() - 23 * HOUR),
    );
    addAt(
      service,
      clock,
      'image:old25hours',
      new Date(NOW.getTime() - 25 * HOUR),
    );
    addAt(
      service,
      clock,
      'image:linkedold01',
      new Date(NOW.getTime() - 40 * DAY),
    );
    service.setLinks('recipe:deleted001', ['image:linkedold01']);

    addAt(
      service,
      clock,
      'image:deleted29d',
      new Date(NOW.getTime() - 40 * DAY),
    );
    service.setLinks('recipe:deleted002', ['image:deleted29d']);
    clock.set(new Date(NOW.getTime() - 29 * DAY).toISOString());
    service.remove('image:deleted29d');

    addAt(
      service,
      clock,
      'image:deleted31d',
      new Date(NOW.getTime() - 40 * DAY),
    );
    service.setLinks('recipe:deleted003', ['image:deleted31d']);
    clock.set(new Date(NOW.getTime() - 31 * DAY).toISOString());
    service.remove('image:deleted31d');

    addAt(
      service,
      clock,
      'image:deleted29nl',
      new Date(NOW.getTime() - 40 * DAY),
    );
    clock.set(new Date(NOW.getTime() - 29 * DAY).toISOString());
    service.remove('image:deleted29nl');

    const expired = service.expired(NOW);
    expect(expired).toContain('image:old25hours');
    expect(expired).toContain('image:deleted31d');
    expect(expired).not.toContain('image:new23hours');
    expect(expired).not.toContain('image:linkedold01');
    expect(expired).not.toContain('image:deleted29d');
    expect(expired).not.toContain('image:deleted29nl');
  });

  it('purges rows and links for the given IDs', () => {
    const {service} = setup();
    service.add(newImage('image:alpha00001'));
    service.add(newImage('image:beta000002'));
    service.setLinks('entry:target0001', [
      'image:alpha00001',
      'image:beta000002',
    ]);

    service.purge(['image:alpha00001']);
    expect(service.ids()).toEqual(['image:beta000002']);
    expect(
      service.forTargets(['entry:target0001']).get('entry:target0001'),
    ).toEqual([{id: 'image:beta000002', caption: null}]);
    expect(() => service.purge([])).not.toThrow();
  });
});
