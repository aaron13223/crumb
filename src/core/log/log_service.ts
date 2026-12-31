/** @fileoverview SQLite food log entries. */
import type Database from 'better-sqlite3';
import type {Meal} from '../../schemas/common.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {
  CopyLogRequest,
  LogEntryPatch,
  LogService,
  NewLogEntry,
} from '../contracts/log.ts';
import type {LogEntry} from '../../schemas/log.ts';
import type {Clock} from '../contracts/platform.ts';
import {newId} from '../db/ids.ts';
import {LOG_SELECT, compareLogRows, toLogEntry} from './log_rows.ts';
import type {LogRow} from './log_rows.ts';
import {normalizeText} from '../text/normalize.ts';

const INSERT_SQL = `
  INSERT INTO log_entries (
    id, food_day, eaten_at, meal, name, amount, unit, grams,
    kcal, protein_g, carbs_g, fat_g, fibre_g, sugar_g, sodium_mg,
    micros_json, food_key, source, exact_words, flags_json, logged_from,
    log_group, created_at, updated_at, partial_json
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

/** Food log entries stored in `main.db`. */
export class SqliteLogService implements LogService {
  private readonly db: Database.Database;
  private readonly clock: Clock;

  constructor(db: Database.Database, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  add(entries: readonly NewLogEntry[]): LogEntry[] {
    const now = this.clock.now().toISOString();
    const insert = (entry: NewLogEntry): LogEntry => {
      const id = newId('entry');
      this.db
        .prepare(INSERT_SQL)
        .run(
          id,
          entry.food_day,
          entry.eaten_at,
          entry.meal,
          entry.name,
          entry.amount,
          entry.unit,
          entry.grams,
          entry.nutrients.kcal,
          entry.nutrients.protein_g,
          entry.nutrients.carbs_g,
          entry.nutrients.fat_g,
          entry.nutrients.fibre_g,
          entry.nutrients.sugar_g,
          entry.nutrients.sodium_mg,
          JSON.stringify(entry.nutrients.micros),
          entry.food_key,
          entry.source,
          entry.exact_words,
          JSON.stringify(entry.flags),
          entry.logged_from ?? null,
          entry.log_group ?? null,
          now,
          now,
          JSON.stringify(entry.nutrients.partial ?? []),
        );
      return this.get(id);
    };
    return this.db.transaction(() => entries.map(insert))();
  }

  get(id: string): LogEntry {
    const row = this.findRow(id);
    if (row === undefined) {
      throw new CrumbError(
        'not_found',
        `Log entry ${id} was not found. Check the ID and try again.`,
      );
    }
    return toLogEntry(row);
  }

  update(id: string, patch: LogEntryPatch): LogEntry {
    const row = this.findRow(id);
    if (row === undefined) {
      throw new CrumbError(
        'not_found',
        `Log entry ${id} was not found. Check the ID and try again.`,
      );
    }
    if (row.deleted_at !== null) {
      throw new CrumbError(
        'deleted',
        `Log entry ${id} is deleted. Restore it before changing it.`,
      );
    }
    const sets: string[] = [];
    const values: unknown[] = [];
    const setField = (column: string, value: unknown): void => {
      if (value === undefined) return;
      sets.push(`${column} = ?`);
      values.push(value);
    };
    setField('food_day', patch.food_day);
    setField('eaten_at', patch.eaten_at);
    setField('meal', patch.meal);
    setField('name', patch.name);
    setField('amount', patch.amount);
    setField('unit', patch.unit);
    setField('grams', patch.grams);
    setField('food_key', patch.food_key);
    setField('source', patch.source);
    setField('exact_words', patch.exact_words);
    if (patch.nutrients !== undefined) {
      setField('kcal', patch.nutrients.kcal);
      setField('protein_g', patch.nutrients.protein_g);
      setField('carbs_g', patch.nutrients.carbs_g);
      setField('fat_g', patch.nutrients.fat_g);
      setField('fibre_g', patch.nutrients.fibre_g);
      setField('sugar_g', patch.nutrients.sugar_g);
      setField('sodium_mg', patch.nutrients.sodium_mg);
      setField('micros_json', JSON.stringify(patch.nutrients.micros));
      setField('partial_json', JSON.stringify(patch.nutrients.partial ?? []));
    }
    if (patch.flags !== undefined) {
      setField('flags_json', JSON.stringify(patch.flags));
    }
    sets.push('updated_at = ?');
    values.push(this.clock.now().toISOString());
    values.push(id);
    this.db
      .prepare(`UPDATE log_entries SET ${sets.join(', ')} WHERE id = ?`)
      .run(...values);
    return this.get(id);
  }

  copy(request: CopyLogRequest): LogEntry[] {
    return this.db.transaction(() => {
      const now = this.clock.now().toISOString();
      const groups = new Map<string, string>();
      const newGroup = (group: string | null): string => {
        if (group === null) return newId('group');
        const made = groups.get(group);
        if (made !== undefined) return made;
        const id = newId('group');
        groups.set(group, id);
        return id;
      };
      const newTime = (row: LogRow): string | null => {
        if (request.eaten_at !== null) return request.eaten_at;
        if (
          request.entry_id === undefined &&
          request.from_meal === undefined &&
          request.move_time !== undefined &&
          row.eaten_at !== null
        ) {
          return request.move_time(row.eaten_at);
        }
        return null;
      };
      if (request.entry_id !== undefined) {
        const row = this.findRow(request.entry_id);
        if (row === undefined) {
          throw new CrumbError(
            'not_found',
            `Log entry ${request.entry_id} was not found. Check the ID and try again.`,
          );
        }
        if (row.deleted_at !== null) {
          throw new CrumbError(
            'deleted',
            `Log entry ${request.entry_id} is deleted. Restore it before copying it.`,
          );
        }
        return [
          this.copyRow(
            row,
            request.to_day,
            request.to_meal ?? row.meal,
            newTime(row),
            now,
            newGroup(row.log_group),
          ),
        ];
      }
      if (request.from_day === undefined) {
        throw new CrumbError(
          'invalid_input',
          'Send entry_id or from_day to choose what to copy.',
        );
      }
      const mealClause = request.from_meal === undefined ? '' : ' AND meal = ?';
      const params: unknown[] = [request.from_day];
      if (request.from_meal !== undefined) params.push(request.from_meal);
      const rows = this.db
        .prepare(
          `SELECT ${LOG_SELECT}
           FROM log_entries
           WHERE food_day = ?${mealClause} AND deleted_at IS NULL`,
        )
        .all(...params) as LogRow[];
      if (rows.length === 0) {
        const mealText =
          request.from_meal === undefined ? '' : ` for ${request.from_meal}`;
        throw new CrumbError(
          'not_found',
          `No live entries to copy from ${request.from_day}${mealText}. Choose another day or meal.`,
        );
      }
      return rows
        .sort(compareLogRows)
        .map(row =>
          this.copyRow(
            row,
            request.to_day,
            request.to_meal ?? row.meal,
            newTime(row),
            now,
            newGroup(row.log_group),
          ),
        );
    })();
  }

  remove(id: string): boolean {
    const now = this.clock.now().toISOString();
    const result = this.db
      .prepare(
        'UPDATE log_entries SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
      )
      .run(now, now, id);
    return result.changes > 0;
  }

  restore(id: string): boolean {
    const result = this.db
      .prepare(
        'UPDATE log_entries SET deleted_at = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NOT NULL',
      )
      .run(this.clock.now().toISOString(), id);
    return result.changes > 0;
  }

  day(foodDay: string): LogEntry[] {
    const rows = this.db
      .prepare(
        `SELECT ${LOG_SELECT}
         FROM log_entries
         WHERE food_day = ? AND deleted_at IS NULL`,
      )
      .all(foodDay) as LogRow[];
    return rows.sort(compareLogRows).map(row => toLogEntry(row));
  }

  findEqual(entry: NewLogEntry): LogEntry[] {
    const rows = this.db
      .prepare(
        `SELECT ${LOG_SELECT}
         FROM log_entries
         WHERE food_day = ? AND meal = ? AND deleted_at IS NULL`,
      )
      .all(entry.food_day, entry.meal) as LogRow[];
    const wantedName = normalizeText(entry.name);
    return rows
      .filter(
        row =>
          normalizeText(row.name) === wantedName &&
          row.amount === entry.amount &&
          row.unit === entry.unit &&
          row.kcal === entry.nutrients.kcal,
      )
      .sort(compareLogRows)
      .map(row => toLogEntry(row));
  }

  private findRow(id: string): LogRow | undefined {
    return this.db
      .prepare(`SELECT ${LOG_SELECT} FROM log_entries WHERE id = ?`)
      .get(id) as LogRow | undefined;
  }

  private copyRow(
    row: LogRow,
    toDay: string,
    toMeal: Meal,
    eatenAt: string | null,
    now: string,
    logGroup: string,
  ): LogEntry {
    const id = newId('entry');
    this.db
      .prepare(INSERT_SQL)
      .run(
        id,
        toDay,
        eatenAt,
        toMeal,
        row.name,
        row.amount,
        row.unit,
        row.grams,
        row.kcal,
        row.protein_g,
        row.carbs_g,
        row.fat_g,
        row.fibre_g,
        row.sugar_g,
        row.sodium_mg,
        row.micros_json,
        row.food_key,
        row.source,
        row.exact_words,
        row.flags_json,
        row.logged_from,
        logGroup,
        now,
        now,
        row.partial_json,
      );
    return this.get(id);
  }
}
