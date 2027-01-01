/** @fileoverview SQLite image rows and links. */
import type Database from 'better-sqlite3';
import type {ImageService, NewImage} from '../contracts/images.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {Clock} from '../contracts/platform.ts';
import type {Image, ImageRef} from '../../schemas/images.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const DELETE_RETENTION_MS = 30 * DAY_MS;
const QUERY_CHUNK = 500;
const IMAGE_ID = /^image:[a-z0-9]+$/;
const TARGET_ID = /^(?:entry|own|recipe|meal):[a-z0-9]+$/;

const SELECT_IMAGE = `
  SELECT id, width, height, bytes, caption, created_at, updated_at, deleted_at
  FROM images
`;

interface ImageRow {
  readonly id: string;
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
  readonly caption: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly deleted_at: string | null;
}

interface LinkRow {
  readonly target_id: string;
  readonly image_id: string;
  readonly caption: string | null;
}

interface IdRow {
  readonly id: string;
}

interface ImageIdRow {
  readonly image_id: string;
}

function rowToImage(row: ImageRow): Image {
  return {
    id: row.id,
    width: row.width,
    height: row.height,
    bytes: row.bytes,
    caption: row.caption,
    deleted: row.deleted_at !== null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function chunks<T>(values: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

function placeholders(count: number): string {
  return Array.from({length: count}, () => '?').join(', ');
}

function requireImageId(id: string): void {
  if (!IMAGE_ID.test(id)) {
    throw new CrumbError(
      'invalid_input',
      `Image ID "${id}" is not valid. Use image:<lowercase letters and digits>.`,
    );
  }
}

function requireTargetId(targetId: string): void {
  if (!TARGET_ID.test(targetId)) {
    throw new CrumbError(
      'invalid_input',
      `Target ID "${targetId}" is not valid. Use entry:, own:, recipe: or meal:.`,
    );
  }
}

function notFound(id: string): CrumbError {
  return new CrumbError('not_found', `Image ${id} was not found.`);
}

function deleted(id: string): CrumbError {
  return new CrumbError(
    'deleted',
    `Image ${id} is deleted. Restore it before you use it.`,
  );
}

/** Image rows and links in `main.db`. */
export class SqliteImageService implements ImageService {
  private readonly db: Database.Database;
  private readonly clock: Clock;

  constructor(db: Database.Database, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  add(image: NewImage): Image {
    requireImageId(image.id);
    for (const value of [image.width, image.height, image.bytes]) {
      if (!Number.isSafeInteger(value) || value <= 0) {
        throw new CrumbError(
          'invalid_input',
          'Image width, height and bytes must be positive whole numbers.',
        );
      }
    }
    if (this.row(image.id) !== undefined) {
      throw new CrumbError(
        'invalid_input',
        `Image ${image.id} already exists. Use a new image ID.`,
      );
    }
    const now = this.now();
    this.db
      .prepare(
        `INSERT INTO images
           (id, width, height, bytes, caption, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        image.id,
        image.width,
        image.height,
        image.bytes,
        image.caption,
        now,
        now,
      );
    return {
      id: image.id,
      width: image.width,
      height: image.height,
      bytes: image.bytes,
      caption: image.caption,
      deleted: false,
      created_at: now,
      updated_at: now,
    };
  }

  get(id: string): Image {
    requireImageId(id);
    const row = this.row(id);
    if (row === undefined) throw notFound(id);
    return rowToImage(row);
  }

  setCaption(id: string, caption: string | null): Image {
    requireImageId(id);
    return this.db.transaction(() => {
      const row = this.row(id);
      if (row === undefined) throw notFound(id);
      if (row.deleted_at !== null) throw deleted(id);
      const now = this.now();
      this.db
        .prepare('UPDATE images SET caption = ?, updated_at = ? WHERE id = ?')
        .run(caption, now, id);
      return {
        ...rowToImage(row),
        caption,
        updated_at: now,
      };
    })();
  }

  remove(id: string): boolean {
    requireImageId(id);
    return this.db.transaction(() => {
      const row = this.row(id);
      if (row === undefined) throw notFound(id);
      if (row.deleted_at !== null) return false;
      const now = this.now();
      this.db
        .prepare(
          'UPDATE images SET deleted_at = ?, updated_at = ? WHERE id = ?',
        )
        .run(now, now, id);
      return true;
    })();
  }

  restore(id: string): boolean {
    requireImageId(id);
    return this.db.transaction(() => {
      const row = this.row(id);
      if (row === undefined) throw notFound(id);
      if (row.deleted_at === null) return false;
      this.db
        .prepare(
          `UPDATE images
           SET deleted_at = NULL, updated_at = ?
           WHERE id = ?`,
        )
        .run(this.now(), id);
      return true;
    })();
  }

  keep(id: string): void {
    requireImageId(id);
    this.db
      .prepare(
        `UPDATE images SET updated_at = ?
         WHERE id = ? AND deleted_at IS NULL`,
      )
      .run(this.now(), id);
  }

  setLinks(targetId: string, imageIds: readonly string[]): void {
    requireTargetId(targetId);
    if (new Set(imageIds).size !== imageIds.length) {
      throw new CrumbError(
        'invalid_input',
        'Do not send the same image ID two times.',
      );
    }
    for (const imageId of imageIds) requireImageId(imageId);
    this.db.transaction(() => {
      const linked = new Set(
        (
          this.db
            .prepare('SELECT image_id FROM image_links WHERE target_id = ?')
            .all(targetId) as ImageIdRow[]
        ).map(row => row.image_id),
      );
      const rows = this.loadRows(imageIds);
      for (const imageId of imageIds) {
        const row = rows.get(imageId);
        if (row === undefined) throw notFound(imageId);
        if (row.deleted_at !== null && !linked.has(imageId)) {
          throw deleted(imageId);
        }
      }
      this.db
        .prepare('DELETE FROM image_links WHERE target_id = ?')
        .run(targetId);
      const insert = this.db.prepare(
        'INSERT INTO image_links (target_id, image_id, position) VALUES (?, ?, ?)',
      );
      imageIds.forEach((imageId, position) => {
        insert.run(targetId, imageId, position);
      });
    })();
  }

  relink(
    targetId: string,
    imageIds: readonly string[],
  ): {deleted: string[]; gone: string[]} {
    requireTargetId(targetId);
    return this.db.transaction(() => {
      const rows = this.loadRows(imageIds);
      const stored = imageIds.filter(id => rows.has(id));
      this.db
        .prepare('DELETE FROM image_links WHERE target_id = ?')
        .run(targetId);
      const insert = this.db.prepare(
        'INSERT INTO image_links (target_id, image_id, position) VALUES (?, ?, ?)',
      );
      stored.forEach((imageId, position) => {
        insert.run(targetId, imageId, position);
      });
      return {
        deleted: stored.filter(id => rows.get(id)?.deleted_at !== null),
        gone: imageIds.filter(id => !rows.has(id)),
      };
    })();
  }

  forTargets(targetIds: readonly string[]): Map<string, ImageRef[]> {
    const result = new Map<string, ImageRef[]>();
    const unique = [...new Set(targetIds)];
    for (const targetId of unique) result.set(targetId, []);
    for (const group of chunks(unique, QUERY_CHUNK)) {
      if (group.length === 0) continue;
      const rows = this.db
        .prepare(
          `SELECT l.target_id, l.image_id, i.caption
           FROM image_links l
           JOIN images i ON i.id = l.image_id
           WHERE l.target_id IN (${placeholders(group.length)})
             AND i.deleted_at IS NULL
           ORDER BY l.target_id ASC, l.position ASC`,
        )
        .all(...group) as LinkRow[];
      for (const row of rows) {
        const list = result.get(row.target_id);
        if (list !== undefined) {
          list.push({id: row.image_id, caption: row.caption});
        }
      }
    }
    return result;
  }

  copyLinks(fromId: string, toId: string): void {
    requireTargetId(fromId);
    requireTargetId(toId);
    this.db.transaction(() => {
      const source = this.db
        .prepare(
          `SELECT image_id
           FROM image_links
           WHERE target_id = ?
           ORDER BY position ASC`,
        )
        .all(fromId) as ImageIdRow[];
      this.db.prepare('DELETE FROM image_links WHERE target_id = ?').run(toId);
      const insert = this.db.prepare(
        'INSERT INTO image_links (target_id, image_id, position) VALUES (?, ?, ?)',
      );
      source.forEach((row, position) => {
        insert.run(toId, row.image_id, position);
      });
    })();
  }

  expired(now: Date): string[] {
    const cutoff24 = new Date(now.getTime() - DAY_MS).toISOString();
    const cutoff30 = new Date(
      now.getTime() - DELETE_RETENTION_MS,
    ).toISOString();
    const rows = this.db
      .prepare(
        `SELECT id
         FROM images i
         WHERE (
             i.deleted_at IS NULL
             AND i.updated_at < ?
             AND NOT EXISTS (
               SELECT 1 FROM image_links l WHERE l.image_id = i.id
             )
             AND NOT EXISTS (
               SELECT 1 FROM entry_version_images v WHERE v.image_id = i.id
             )
           )
           OR (i.deleted_at IS NOT NULL AND i.deleted_at < ?)
         ORDER BY i.rowid ASC`,
      )
      .all(cutoff24, cutoff30) as IdRow[];
    return rows.map(row => row.id);
  }

  purge(ids: readonly string[]): void {
    if (ids.length === 0) return;
    this.db.transaction(() => {
      for (const group of chunks(ids, QUERY_CHUNK)) {
        const marks = placeholders(group.length);
        this.db
          .prepare(`DELETE FROM image_links WHERE image_id IN (${marks})`)
          .run(...group);
        this.db
          .prepare(`DELETE FROM images WHERE id IN (${marks})`)
          .run(...group);
        // A late repeat of the upload must then add the image again.
        this.db
          .prepare(
            `DELETE FROM repeat_keys
             WHERE call = 'add_image'
               AND json_extract(answer_json, '$.id') IN (${marks})`,
          )
          .run(...group);
      }
    })();
  }

  ids(): string[] {
    const rows = this.db
      .prepare('SELECT id FROM images ORDER BY rowid ASC')
      .all() as IdRow[];
    return rows.map(row => row.id);
  }

  private row(id: string): ImageRow | undefined {
    return this.db.prepare(`${SELECT_IMAGE} WHERE id = ?`).get(id) as
      ImageRow | undefined;
  }

  private loadRows(ids: readonly string[]): Map<string, ImageRow> {
    const result = new Map<string, ImageRow>();
    for (const group of chunks(ids, QUERY_CHUNK)) {
      if (group.length === 0) continue;
      const rows = this.db
        .prepare(`${SELECT_IMAGE} WHERE id IN (${placeholders(group.length)})`)
        .all(...group) as ImageRow[];
      for (const row of rows) result.set(row.id, row);
    }
    return result;
  }

  private now(): string {
    return this.clock.now().toISOString();
  }
}
