import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {FIXED_NOW, memoryMain} from '../../tests/fixtures/core.ts';
import {SqliteTokenService} from '../auth/token_service.ts';
import type {Crumb} from '../core/contracts/crumb.ts';
import {CrumbError} from '../core/contracts/errors.ts';
import {setupFlow, type FlowTestContext} from '../core/flow/test_helpers.ts';
import {cleanUpImages} from '../images/cleanup.ts';
import {SharpImageFiles} from '../images/image_files.ts';
import {imageSchema, type Image} from '../schemas/images.ts';
import {logFoodInputSchema, logWaterInputSchema} from '../schemas/log.ts';
import {createApp} from '../server/app.ts';
import {loadConfig} from '../server/config.ts';
import {mountImageRoutes} from './image_routes.ts';

const FIXED = new Date(FIXED_NOW);
const HOUR = 60 * 60 * 1000;
const MB = 1024 * 1024;

interface ErrorBody {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly details: unknown;
  };
}

interface TestServer {
  readonly app: ReturnType<typeof createApp>;
  readonly flow: FlowTestContext;
  readonly crumb: Crumb;
  readonly files: SharpImageFiles;
  readonly dir: string;
  readonly root: string;
  readonly writeToken: string;
  readonly readToken: string;
}

const servers: TestServer[] = [];
const tokenDbs: ReturnType<typeof memoryMain>[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) {
    server.flow.main.close();
    server.flow.restaurants.close();
    fs.rmSync(server.root, {recursive: true, force: true});
  }
  for (const db of tokenDbs.splice(0)) db.close();
});

function makeServer(): TestServer {
  const flow = setupFlow();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crumb-image-route-'));
  const dir = path.join(root, 'images');
  const files = new SharpImageFiles(dir);
  const tokenDb = memoryMain();
  tokenDbs.push(tokenDb);
  const tokens = new SqliteTokenService(tokenDb, flow.clock);
  const config = loadConfig({CRUMB_ALLOWED_HOSTS: 'crumb.local'});
  const app = createApp({
    config,
    tokens,
    health: () => ({ok: true}),
    mount: mounted => {
      mounted.post('/api/other', c => c.json({ok: true}));
      mountImageRoutes(mounted, {crumb: flow.app, files});
    },
  });
  const server: TestServer = {
    app,
    flow,
    crumb: flow.app,
    files,
    dir,
    root,
    writeToken: tokens.issue('writer', 'write').token,
    readToken: tokens.issue('reader', 'read').token,
  };
  servers.push(server);
  return server;
}

async function jpeg(
  width = 120,
  height = 80,
  color: {r: number; g: number; b: number} = {r: 20, g: 120, b: 200},
): Promise<Buffer> {
  return sharp({
    create: {width, height, channels: 3, background: color},
  })
    .jpeg({quality: 88})
    .toBuffer();
}

function authHeaders(token: string | null, contentType?: string): Headers {
  const headers = new Headers({Host: 'localhost'});
  if (token !== null) headers.set('Authorization', `Bearer ${token}`);
  if (contentType !== undefined) headers.set('Content-Type', contentType);
  return headers;
}

async function upload(
  server: TestServer,
  bytes: Uint8Array,
  contentType = 'image/jpeg',
  token: string | null = server.writeToken,
): Promise<Response> {
  return server.app.request('/api/images', {
    method: 'POST',
    headers: authHeaders(token, contentType),
    body: new Uint8Array(bytes),
  });
}

async function errorBody(response: Response): Promise<ErrorBody> {
  return (await response.json()) as ErrorBody;
}

async function uploadImage(server: TestServer): Promise<Image> {
  const response = await upload(server, await jpeg());
  expect(response.status).toBe(200);
  return imageSchema.parse(await response.json());
}

function imagePath(dir: string, id: string, preview = false): string {
  const suffix = id.slice('image:'.length);
  return path.join(dir, preview ? `${suffix}.preview.webp` : `${suffix}.webp`);
}

interface StreamCounter {
  readonly stream: ReadableStream<Uint8Array>;
  readonly pulls: () => number;
}

function byteStream(total: number): StreamCounter {
  let pulls = 0;
  let sent = 0;
  const chunkSize = MB;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        pulls++;
        if (sent >= total) {
          controller.close();
          return;
        }
        const size = Math.min(chunkSize, total - sent);
        sent += size;
        controller.enqueue(new Uint8Array(size));
      },
    },
    {highWaterMark: 0},
  );
  return {stream, pulls: () => pulls};
}

function dataStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    },
    {highWaterMark: 0},
  );
}

function streamRequest(
  token: string | null,
  stream: ReadableStream<Uint8Array>,
): Request {
  const headers = authHeaders(token, 'image/jpeg');
  const init: RequestInit & {duplex: 'half'} = {
    method: 'POST',
    headers,
    body: stream,
    duplex: 'half',
  };
  return new Request('http://localhost/api/images', init);
}

async function waitFor(check: () => boolean, timeoutMs = 1000): Promise<void> {
  const start = Date.now();
  while (!check() && Date.now() - start < timeoutMs) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

describe('image upload route', () => {
  it('uploads an image and serves the full and preview WebP files', async () => {
    const server = makeServer();
    const source = await sharp({
      create: {width: 120, height: 80, channels: 3, background: '#2277bb'},
    })
      .withMetadata({orientation: 6})
      .jpeg()
      .toBuffer();
    const response = await upload(server, source);
    expect(response.status).toBe(200);
    const image = imageSchema.parse(await response.json());
    expect(image.id).toMatch(/^image:[a-z0-9]+$/);
    expect(image.width).toBe(80);
    expect(image.height).toBe(120);
    expect(image.caption).toBeNull();
    expect(image.deleted).toBe(false);
    expect(server.crumb.getImage(image.id)).toEqual(image);

    const fullResponse = await server.app.request(
      `/api/images/${encodeURIComponent(image.id)}`,
      {headers: authHeaders(server.readToken)},
    );
    expect(fullResponse.status).toBe(200);
    expect(fullResponse.headers.get('content-type')).toBe('image/webp');
    expect(fullResponse.headers.get('x-content-type-options')).toBe('nosniff');
    const cache = fullResponse.headers.get('cache-control') ?? '';
    expect(cache).toContain('private');
    expect(cache).toContain('immutable');
    expect(cache).toMatch(/max-age=\d+/);
    const fullBytes = new Uint8Array(await fullResponse.arrayBuffer());
    const fullMeta = await sharp(fullBytes).metadata();
    expect(fullMeta.format).toBe('webp');
    expect(fullMeta.width).toBe(80);
    expect(fullMeta.height).toBe(120);

    const previewResponse = await server.app.request(
      `/api/images/${encodeURIComponent(image.id)}?size=preview`,
      {headers: authHeaders(server.readToken)},
    );
    expect(previewResponse.status).toBe(200);
    expect(previewResponse.headers.get('content-type')).toBe('image/webp');

    const missingToken = await server.app.request(
      `/api/images/${encodeURIComponent(image.id)}`,
      {headers: authHeaders(null)},
    );
    expect(missingToken.status).toBe(401);

    const unknown = await server.app.request('/api/images/image%3Amissing001', {
      headers: authHeaders(server.readToken),
    });
    expect(unknown.status).toBe(404);
    expect((await errorBody(unknown)).error.code).toBe('not_found');

    const badSize = await server.app.request(
      `/api/images/${encodeURIComponent(image.id)}?size=thumb`,
      {headers: authHeaders(server.readToken)},
    );
    expect(badSize.status).toBe(400);
  });

  it('returns 404 for a deleted image and logs a missing file', async () => {
    const server = makeServer();
    const deleted = await uploadImage(server);
    server.crumb.deleteItem({id: deleted.id});
    const deletedResponse = await server.app.request(
      `/api/images/${encodeURIComponent(deleted.id)}`,
      {headers: authHeaders(server.readToken)},
    );
    expect(deletedResponse.status).toBe(404);
    const deletedError = await errorBody(deletedResponse);
    expect(deletedError.error.code).toBe('not_found');
    expect(deletedError.error.message).toMatch(/deleted|Restore/);

    const missing = await uploadImage(server);
    fs.rmSync(imagePath(server.dir, missing.id));
    fs.rmSync(imagePath(server.dir, missing.id, true));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const missingResponse = await server.app.request(
      `/api/images/${encodeURIComponent(missing.id)}`,
      {headers: authHeaders(server.readToken)},
    );
    expect(missingResponse.status).toBe(404);
    const missingError = await errorBody(missingResponse);
    expect(missingError.error.code).toBe('not_found');
    expect(missingError.error.message).toMatch(/missing/i);
    expect(errorSpy).toHaveBeenCalled();
  });

  it('refuses other content types and an empty body', async () => {
    const server = makeServer();
    const bytes = await jpeg();
    const gifType = await upload(server, bytes, 'image/gif');
    expect(gifType.status).toBe(415);
    expect((await errorBody(gifType)).error.code).toBe('invalid_input');

    const textType = await upload(server, bytes, 'text/plain');
    expect(textType.status).toBe(415);
    expect((await errorBody(textType)).error.code).toBe('invalid_input');

    const empty = await server.app.request('/api/images', {
      method: 'POST',
      headers: authHeaders(server.writeToken, 'image/png'),
    });
    expect(empty.status).toBe(400);
    expect((await errorBody(empty)).error.code).toBe('invalid_input');
  });

  it('uses the real decoded format and refuses a text file with a JPEG name', async () => {
    const server = makeServer();
    const actualJpeg = await jpeg();
    const accepted = await upload(server, actualJpeg, 'image/png');
    expect(accepted.status).toBe(200);

    const fakeFile = path.join(server.root, 'photo.jpg');
    fs.writeFileSync(fakeFile, 'This file contains only text.');
    const refused = await upload(
      server,
      fs.readFileSync(fakeFile),
      'image/jpeg',
    );
    expect(refused.status).toBe(400);
    const error = await errorBody(refused);
    expect(error.error.code).toBe('invalid_input');
    expect(error.error.message).toMatch(/JPEG|PNG|WebP/);
  });

  it('limits POST /api/images to 10 MB and other routes to 1 MB', async () => {
    const server = makeServer();
    const tooLarge = byteStream(10 * MB + 1);
    const largeResponse = await server.app.fetch(
      streamRequest(server.writeToken, tooLarge.stream),
    );
    expect(largeResponse.status).toBe(413);
    const largeError = await errorBody(largeResponse);
    expect(largeError.error.code).toBe('payload_too_large');
    expect(largeError.error.message).toContain('10 MB');

    const exact = await upload(server, new Uint8Array(10 * MB), 'image/jpeg');
    expect(exact.status).toBe(400);
    expect((await errorBody(exact)).error.code).toBe('invalid_input');

    const otherExact = await server.app.request('/api/other', {
      method: 'POST',
      headers: authHeaders(server.writeToken, 'application/json'),
      body: 'x'.repeat(MB),
    });
    expect(otherExact.status).toBe(200);

    const otherLarge = await server.app.request('/api/other', {
      method: 'POST',
      headers: authHeaders(server.writeToken, 'application/json'),
      body: 'x'.repeat(MB + 1),
    });
    expect(otherLarge.status).toBe(413);
    const otherError = await errorBody(otherLarge);
    expect(otherError.error.message).toContain('1 MB');
  });

  it('accepts a valid chunked upload with no Content-Length header', async () => {
    const server = makeServer();
    const bytes = await jpeg(50, 40);
    const request = streamRequest(server.writeToken, dataStream(bytes));
    const response = await server.app.fetch(request);
    expect(response.status).toBe(200);
    const image = imageSchema.parse(await response.json());
    expect(image.width).toBe(50);
    expect(image.height).toBe(40);
  });

  it('checks the token and write scope before reading a chunked body', async () => {
    const server = makeServer();
    const noTokenStream = byteStream(10 * MB + 1);
    const noToken = await server.app.fetch(
      streamRequest(null, noTokenStream.stream),
    );
    expect(noToken.status).toBe(401);
    expect(noTokenStream.pulls()).toBe(0);

    const readTokenStream = byteStream(10 * MB + 1);
    const readToken = await server.app.fetch(
      streamRequest(server.readToken, readTokenStream.stream),
    );
    expect(readToken.status).toBe(403);
    const error = await errorBody(readToken);
    expect(error.error.code).toBe('forbidden');
    expect(readTokenStream.pulls()).toBe(0);
  });

  it('removes both files when the image row cannot be added', async () => {
    const server = makeServer();
    const holder = server.crumb as unknown as {addImage: Crumb['addImage']};
    holder.addImage = () => {
      throw new CrumbError('invalid_input', 'The image row was refused.');
    };
    const response = await upload(server, await jpeg());
    expect(response.status).toBe(400);
    expect((await errorBody(response)).error.code).toBe('invalid_input');
    expect(fs.readdirSync(server.dir)).toEqual([]);
  });

  it('runs cleanup after an upload without waiting for it', async () => {
    const server = makeServer();
    const old = await uploadImage(server);
    server.flow.main
      .prepare('UPDATE images SET created_at = ?, updated_at = ? WHERE id = ?')
      .run(
        new Date(FIXED.getTime() - 25 * HOUR).toISOString(),
        new Date(FIXED.getTime() - 25 * HOUR).toISOString(),
        old.id,
      );

    const fresh = await uploadImage(server);
    expect(server.crumb.imageIds()).toContain(fresh.id);
    expect(server.crumb.imageIds()).not.toContain(old.id);
    await waitFor(
      () =>
        !fs.existsSync(imagePath(server.dir, old.id)) &&
        !fs.existsSync(imagePath(server.dir, old.id, true)),
    );
    expect(fs.existsSync(imagePath(server.dir, old.id))).toBe(false);
    expect(fs.existsSync(imagePath(server.dir, old.id, true))).toBe(false);
  });

  it('logs a cleanup error and still answers 200', async () => {
    const server = makeServer();
    const holder = server.crumb as unknown as {
      expiredImages: Crumb['expiredImages'];
    };
    holder.expiredImages = () => {
      throw new Error('Simulated cleanup error');
    };
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await upload(server, await jpeg());
    expect(response.status).toBe(200);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(errorSpy).toHaveBeenCalled();
  });

  it('handles two uploads at the same time', async () => {
    const server = makeServer();
    const first = await jpeg(80, 60, {r: 255, g: 0, b: 0});
    const second = await jpeg(60, 80, {r: 0, g: 255, b: 0});
    const [firstResponse, secondResponse] = await Promise.all([
      upload(server, first),
      upload(server, second),
    ]);
    expect(firstResponse.status).toBe(200);
    expect(secondResponse.status).toBe(200);
    const firstImage = imageSchema.parse(await firstResponse.json());
    const secondImage = imageSchema.parse(await secondResponse.json());
    expect(firstImage.id).not.toBe(secondImage.id);
    expect(server.crumb.imageIds().sort()).toEqual(
      [firstImage.id, secondImage.id].sort(),
    );
    expect((await server.files.list()).length).toBe(2);
  });
});

const DAY = 24 * HOUR;
const RED = {r: 255, g: 0, b: 0};

async function keyUpload(
  server: TestServer,
  key: string,
  bytes: Uint8Array,
): Promise<Response> {
  const headers = authHeaders(server.writeToken, 'image/jpeg');
  headers.set('Idempotency-Key', key);
  return server.app.request('/api/images', {
    method: 'POST',
    headers,
    body: new Uint8Array(bytes),
  });
}

async function keyImage(
  server: TestServer,
  key: string,
  bytes: Uint8Array,
): Promise<Image> {
  const response = await keyUpload(server, key, bytes);
  expect(response.status).toBe(200);
  return imageSchema.parse(await response.json());
}

function later(server: TestServer, ms: number): Date {
  const now = new Date(FIXED.getTime() + ms);
  server.flow.clock.set(now.toISOString());
  return now;
}

function storedFiles(server: TestServer): string[] {
  return fs.readdirSync(server.dir).sort();
}

/** Makes sure that the client can read the image and link it to an entry. */
async function readAndLink(server: TestServer, id: string): Promise<void> {
  const response = await server.app.request(
    `/api/images/${encodeURIComponent(id)}`,
    {headers: authHeaders(server.readToken)},
  );
  expect(response.status).toBe(200);
  const output = server.crumb.logFood(
    logFoodInputSchema.parse({
      items: [{name: 'Invented soup', nutrients: {kcal: 100}}],
      meal: 'lunch',
      image_ids: [id],
    }),
  );
  expect(output.entries[0]?.images.map(image => image.id)).toEqual([id]);
}

describe('image upload with an Idempotency-Key', () => {
  it('gives the same image for a repeat and does not convert again', async () => {
    const server = makeServer();
    const bytes = await jpeg();
    const first = await keyImage(server, 'photo-1', bytes);
    const files = storedFiles(server);
    const save = vi.spyOn(server.files, 'save');

    const repeat = await keyImage(server, 'photo-1', bytes);
    expect(repeat).toEqual(first);
    expect(save).not.toHaveBeenCalled();
    expect(server.crumb.imageIds()).toEqual([first.id]);
    expect(storedFiles(server)).toEqual(files);
  });

  it('refuses other bytes with the same key', async () => {
    const server = makeServer();
    await keyImage(server, 'photo-1', await jpeg());
    const files = storedFiles(server);

    const response = await keyUpload(
      server,
      'photo-1',
      await jpeg(60, 40, RED),
    );
    expect(response.status).toBe(409);
    expect((await errorBody(response)).error.code).toBe('repeat_conflict');
    expect(server.crumb.imageIds()).toHaveLength(1);
    expect(storedFiles(server)).toEqual(files);
  });

  it('refuses a key that a different call used', async () => {
    const server = makeServer();
    server.crumb.logWater(
      logWaterInputSchema.parse({
        amount: 1,
        unit: 'glass',
        repeat_key: 'shared-key',
      }),
    );

    const response = await keyUpload(server, 'shared-key', await jpeg());
    expect(response.status).toBe(409);
    expect((await errorBody(response)).error.code).toBe('repeat_conflict');
    expect(server.crumb.imageIds()).toEqual([]);
    expect(await server.files.list()).toEqual([]);
  });

  it('refuses an empty key and a long key', async () => {
    const server = makeServer();
    for (const key of ['', 'k'.repeat(201)]) {
      const response = await keyUpload(server, key, await jpeg());
      expect(response.status).toBe(400);
      expect((await errorBody(response)).error.code).toBe('invalid_input');
    }
    expect(server.crumb.imageIds()).toEqual([]);
    expect(
      (await keyUpload(server, 'k'.repeat(200), await jpeg())).status,
    ).toBe(200);
  });

  it('keeps one image for two equal uploads at the same time', async () => {
    const server = makeServer();
    const bytes = await jpeg();
    const save = vi.spyOn(server.files, 'save');

    const [first, second] = await Promise.all([
      keyImage(server, 'photo-1', bytes),
      keyImage(server, 'photo-1', bytes),
    ]);
    expect(save).toHaveBeenCalledTimes(2);
    expect(second.id).toBe(first.id);
    expect(server.crumb.imageIds()).toEqual([first.id]);
    expect((await server.files.list()).map(file => file.id)).toEqual([
      first.id,
    ]);
    expect(storedFiles(server)).toHaveLength(2);
  });

  it('gives the present caption and deleted mark, and does not restore', async () => {
    const server = makeServer();
    const bytes = await jpeg();
    const first = await keyImage(server, 'photo-1', bytes);
    server.crumb.updateImage({id: first.id, caption: 'Dinner'});
    expect((await keyImage(server, 'photo-1', bytes)).caption).toBe('Dinner');

    server.crumb.deleteItem({id: first.id});
    const repeat = await keyImage(server, 'photo-1', bytes);
    expect(repeat.id).toBe(first.id);
    expect(repeat.deleted).toBe(true);
    expect(server.crumb.getImage(first.id).deleted).toBe(true);
    expect(server.crumb.imageIds()).toEqual([first.id]);
  });

  it('keeps the image of a repeat after 2 days, before a cleanup', async () => {
    const server = makeServer();
    const bytes = await jpeg();
    const first = await keyImage(server, 'photo-1', bytes);
    const now = later(server, 2 * DAY);

    const repeat = await keyImage(server, 'photo-1', bytes);
    expect(repeat.id).toBe(first.id);
    // The cleanup can run between the repeat and the link.
    await cleanUpImages({crumb: server.crumb, files: server.files, now});
    await readAndLink(server, repeat.id);
  });

  it('adds the image again for a repeat after a cleanup removed it', async () => {
    const server = makeServer();
    const bytes = await jpeg();
    const first = await keyImage(server, 'photo-1', bytes);
    const now = later(server, 2 * DAY);
    await cleanUpImages({crumb: server.crumb, files: server.files, now});
    expect(server.crumb.imageIds()).toEqual([]);

    const repeat = await keyImage(server, 'photo-1', bytes);
    expect(repeat.id).not.toBe(first.id);
    // The cleanup that the same request started completes before the link.
    await cleanUpImages({crumb: server.crumb, files: server.files, now});
    await readAndLink(server, repeat.id);
    expect((await keyImage(server, 'photo-1', bytes)).id).toBe(repeat.id);
  });

  it('keeps the image of a repeat when a later upload runs the cleanup', async () => {
    const server = makeServer();
    const bytes = await jpeg();
    const first = await keyImage(server, 'photo-1', bytes);
    later(server, 2 * DAY);
    await keyImage(server, 'photo-1', bytes);

    const other = await keyImage(server, 'photo-2', await jpeg(60, 40, RED));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(server.crumb.imageIds().sort()).toEqual([first.id, other.id].sort());
    await readAndLink(server, first.id);
  });
});
