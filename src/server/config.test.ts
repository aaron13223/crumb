import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {DEFAULT_SETTINGS} from '../core/contracts/platform.ts';
import {loadConfig} from './config.ts';

const DATA = '/srv/crumb-data';

describe('loadConfig defaults', () => {
  it('uses the documented defaults and localhost hosts', () => {
    const config = loadConfig({});

    expect(config.port).toBe(8484);
    expect(config.host).toBe('127.0.0.1');
    expect(config.allowedHosts).toEqual(['localhost', '127.0.0.1', '[::1]']);
    expect(config.settings).toEqual(DEFAULT_SETTINGS);
    expect(config.dataDir).toBe(path.resolve('./var'));
    expect(config.mainDb).toBe(path.join(path.resolve('./var'), 'main.db'));
    expect(config.restaurantsDb).toBe(
      path.join(path.resolve('./var'), 'restaurants.db'),
    );
    expect(config.catalogDir).toBe(path.join(path.resolve('./var'), 'catalog'));
    expect(config.imagesDir).toBe(path.join(path.resolve('./var'), 'images'));
  });

  it('treats explicitly missing values as absent', () => {
    const config = loadConfig({
      PORT: undefined,
      HOST: undefined,
      CRUMB_DATA_DIR: undefined,
      CRUMB_ALLOWED_HOSTS: undefined,
      CRUMB_TIMEZONE: undefined,
      CRUMB_GLASS_ML: undefined,
      CRUMB_BOTTLE_ML: undefined,
    });
    expect(config).toEqual(loadConfig({}));
  });
});

describe('loadConfig values', () => {
  it('reads every setting and adds allowed hosts to the localhost ones', () => {
    const config = loadConfig({
      PORT: '0',
      HOST: '0.0.0.0',
      CRUMB_DATA_DIR: DATA,
      CRUMB_ALLOWED_HOSTS: ' crumb , crumb.local ,, localhost ',
      CRUMB_TIMEZONE: 'UTC',
      CRUMB_GLASS_ML: '300.5',
      CRUMB_BOTTLE_ML: '900',
    });

    expect(config.port).toBe(0);
    expect(config.host).toBe('0.0.0.0');
    expect(config.allowedHosts).toEqual([
      'localhost',
      '127.0.0.1',
      '[::1]',
      'crumb',
      'crumb.local',
    ]);
    expect(config.settings).toEqual({
      timezone: 'UTC',
      glassMl: 300.5,
      bottleMl: 900,
    });
    expect(config.dataDir).toBe(DATA);
    expect(config.mainDb).toBe(path.join(DATA, 'main.db'));
    expect(config.restaurantsDb).toBe(path.join(DATA, 'restaurants.db'));
    expect(config.catalogDir).toBe(path.join(DATA, 'catalog'));
    expect(config.imagesDir).toBe(path.join(DATA, 'images'));
  });

  it('accepts the top of the port range', () => {
    expect(loadConfig({PORT: '65535'}).port).toBe(65535);
  });

  it('resolves a relative data folder from the current working directory', () => {
    const config = loadConfig({CRUMB_DATA_DIR: './my-data'});
    expect(config.dataDir).toBe(path.resolve('./my-data'));
    expect(config.mainDb).toBe(path.join(path.resolve('./my-data'), 'main.db'));
  });
});

describe('loadConfig errors', () => {
  it.each(['abc', '-1', '1.5', '65536', ''])(
    'rejects invalid PORT %j',
    value => {
      expect(() => loadConfig({PORT: value})).toThrow(/PORT/);
    },
  );

  it('rejects an empty HOST', () => {
    expect(() => loadConfig({HOST: '  '})).toThrow(/HOST/);
  });

  it('rejects an empty data folder', () => {
    expect(() => loadConfig({CRUMB_DATA_DIR: ' '})).toThrow(/CRUMB_DATA_DIR/);
  });

  it('rejects a timezone that Intl does not know', () => {
    expect(() => loadConfig({CRUMB_TIMEZONE: 'Mars/Olympus'})).toThrow(
      /CRUMB_TIMEZONE/,
    );
    expect(() => loadConfig({CRUMB_TIMEZONE: ''})).toThrow(/CRUMB_TIMEZONE/);
  });

  it.each(['abc', '0', '-5', '', 'Infinity'])(
    'rejects invalid CRUMB_GLASS_ML %j',
    value => {
      expect(() => loadConfig({CRUMB_GLASS_ML: value})).toThrow(
        /CRUMB_GLASS_ML/,
      );
    },
  );

  it.each(['abc', '0', '-5', '', 'Infinity'])(
    'rejects invalid CRUMB_BOTTLE_ML %j',
    value => {
      expect(() => loadConfig({CRUMB_BOTTLE_ML: value})).toThrow(
        /CRUMB_BOTTLE_ML/,
      );
    },
  );

  it('rejects an allowed host that is a URL or path', () => {
    expect(() =>
      loadConfig({CRUMB_ALLOWED_HOSTS: 'crumb,http://crumb.local'}),
    ).toThrow(/CRUMB_ALLOWED_HOSTS/);
    expect(() => loadConfig({CRUMB_ALLOWED_HOSTS: 'crumb/extra'})).toThrow(
      /CRUMB_ALLOWED_HOSTS/,
    );
  });
});
