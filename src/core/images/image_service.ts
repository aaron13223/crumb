/** @fileoverview SQLite image rows and links. */
import type Database from 'better-sqlite3';
import type {ImageService, NewImage} from '../contracts/images.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {Clock} from '../contracts/platform.ts';
import type {Image, ImageRef} from '../../schemas/images.ts';

const NOT_READY =
  'Images are not ready. Send no images until the server has the image feature.';

/** Image rows and links in `main.db`. */
export class SqliteImageService implements ImageService {
  private readonly db: Database.Database;
  private readonly clock: Clock;

  constructor(db: Database.Database, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  add(image: NewImage): Image {
    void image;
    throw new CrumbError('invalid_input', NOT_READY);
  }

  get(id: string): Image {
    void id;
    throw new CrumbError('invalid_input', NOT_READY);
  }

  setCaption(id: string, caption: string | null): Image {
    void id;
    void caption;
    throw new CrumbError('invalid_input', NOT_READY);
  }

  remove(id: string): boolean {
    void id;
    throw new CrumbError('invalid_input', NOT_READY);
  }

  restore(id: string): boolean {
    void id;
    throw new CrumbError('invalid_input', NOT_READY);
  }

  setLinks(targetId: string, imageIds: readonly string[]): void {
    void targetId;
    void imageIds;
    throw new CrumbError('invalid_input', NOT_READY);
  }

  forTargets(targetIds: readonly string[]): Map<string, ImageRef[]> {
    return new Map(targetIds.map(id => [id, []]));
  }

  copyLinks(fromId: string, toId: string): void {
    void fromId;
    void toId;
    throw new CrumbError('invalid_input', NOT_READY);
  }

  expired(now: Date): string[] {
    void now;
    throw new CrumbError('invalid_input', NOT_READY);
  }

  purge(ids: readonly string[]): void {
    void ids;
    throw new CrumbError('invalid_input', NOT_READY);
  }

  ids(): string[] {
    throw new CrumbError('invalid_input', NOT_READY);
  }
}
