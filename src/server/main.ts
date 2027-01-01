/** @fileoverview Starts the Crumb HTTP server. */
import fs from 'node:fs';
import {serve} from '@hono/node-server';
import {mountImageRoutes} from '../api/image_routes.ts';
import {mountApi} from '../api/routes.ts';
import {SqliteTokenService} from '../auth/token_service.ts';
import {FileCatalogStore} from '../catalog/catalog_store.ts';
import {openDatabase} from '../core/db/open.ts';
import {fillEntryTimes} from '../core/day/fill_times.ts';
import {createCrumb} from '../core/flow/create_crumb.ts';
import {cleanUpImages} from '../images/cleanup.ts';
import {SharpImageFiles} from '../images/image_files.ts';
import {mountMcp} from '../mcp/mount_mcp.ts';
import {createApp} from './app.ts';
import {loadConfig} from './config.ts';

const config = loadConfig(process.env);
fs.mkdirSync(config.dataDir, {recursive: true, mode: 0o700});

const mainDb = openDatabase(config.mainDb, 'main');
const restaurantsDb = openDatabase(config.restaurantsDb, 'restaurants');
const catalog = new FileCatalogStore(config.catalogDir);
const clock = {now: () => new Date()};
// Entries of older versions can have no time. This runs before all edits.
fillEntryTimes(mainDb, config.settings.timezone, clock);
const tokens = new SqliteTokenService(mainDb, clock);
const crumb = createCrumb({
  main: mainDb,
  restaurants: restaurantsDb,
  catalog,
  settings: config.settings,
  clock,
});
const imageFiles = new SharpImageFiles(config.imagesDir);

const app = createApp({
  config,
  tokens,
  health: () => ({ok: true, catalog: catalog.current() !== null}),
  mount: routes => {
    mountApi(routes, crumb);
    mountImageRoutes(routes, {crumb, files: imageFiles});
    mountMcp(routes, crumb);
  },
});

void cleanUpImages({crumb, files: imageFiles, now: clock.now()}).catch(
  error => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Image cleanup failed: ${message}`);
  },
);

const server = serve(
  {fetch: app.fetch, port: config.port, hostname: config.host},
  info => {
    console.log(`Crumb listens on port ${info.port}`);
  },
);

let closing = false;

function shutDown(): void {
  if (closing) return;
  closing = true;
  server.close(() => {
    mainDb.close();
    restaurantsDb.close();
    catalog.close();
    process.exit(0);
  });
}

process.on('SIGTERM', shutDown);
process.on('SIGINT', shutDown);
