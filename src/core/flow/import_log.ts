/** @fileoverview Import entries from another food log. */
import {createHash} from 'node:crypto';
import type {
  ImportEntry,
  ImportLogInput,
  ImportLogOutput,
  ImportResult,
} from '../../schemas/import_log.ts';
import type {SearchResult} from '../contracts/food_lookup.ts';
import type {LogItem} from '../../schemas/log.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {ErrorCode} from '../contracts/errors.ts';
import type {NewLogEntry, NewWaterEntry, WhenInput} from '../contracts/log.ts';
import {newId} from '../db/ids.ts';
import {duplicateNote} from './food_entries.ts';
import type {EntryWhen} from './food_entries.ts';
import type {CrumbDeps} from './flow_types.ts';
import type {ItemPlan} from './log_food.ts';
import {planItem} from './log_food.ts';

interface EntryState {
  readonly index: number;
  readonly entry: ImportEntry;
  readonly hash: string;
  result: ImportResult | null;
}

interface PlannedFood {
  readonly kind: 'food';
  readonly state: EntryState;
  readonly result: ImportResult;
  readonly plan: ItemPlan;
  readonly foodDay: string;
  rowIds: string[];
}

interface PlannedWater {
  readonly kind: 'water';
  readonly state: EntryState;
  readonly result: ImportResult;
  readonly water: NewWaterEntry;
  readonly foodDay: string;
  rowIds: string[];
}

type PlannedWrite = PlannedFood | PlannedWater;

function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    return `[${value
      .map(item => (item === undefined ? 'null' : canonicalJson(item)))
      .join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter(key => record[key] !== undefined)
      .sort();
    const pairs = keys.map(
      key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`,
    );
    return `{${pairs.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function entryHash(entry: ImportEntry): string {
  const content: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entry)) {
    if (key !== 'client_id') content[key] = value;
  }
  return createHash('sha256').update(canonicalJson(content)).digest('hex');
}

function errorResult(
  index: number,
  clientId: string,
  code: ErrorCode,
  message: string,
): ImportResult {
  return {
    index,
    client_id: clientId,
    status: 'error',
    row_ids: [],
    error: {code, message},
    not_sure_because: [],
    candidates: [],
    notes: [],
  };
}

function alreadyThereResult(
  index: number,
  clientId: string,
  rowIds: readonly string[],
): ImportResult {
  return {
    index,
    client_id: clientId,
    status: 'already_there',
    row_ids: [...rowIds],
    error: null,
    not_sure_because: [],
    candidates: [],
    notes: [],
  };
}

function addedResult(
  index: number,
  clientId: string,
  notes: readonly string[],
): ImportResult {
  return {
    index,
    client_id: clientId,
    status: 'added',
    row_ids: [],
    error: null,
    not_sure_because: [],
    candidates: [],
    notes: [...notes],
  };
}

function unsureResult(
  index: number,
  clientId: string,
  result: SearchResult,
): ImportResult {
  return {
    index,
    client_id: clientId,
    status: 'unsure',
    row_ids: [],
    error: null,
    not_sure_because: [...result.not_sure_because],
    candidates: result.candidates.slice(0, 3),
    notes: [],
  };
}

function whenInputOf(entry: ImportEntry): WhenInput {
  return {
    ...(entry.food_day === undefined ? {} : {food_day: entry.food_day}),
    ...(entry.eaten_at === undefined ? {} : {eaten_at: entry.eaten_at}),
    ...(entry.meal === undefined ? {} : {meal: entry.meal}),
  };
}

function resolveFoodWhen(deps: CrumbDeps, entry: ImportEntry): EntryWhen {
  if (entry.eaten_at !== undefined) {
    const resolved = deps.rules.resolve(whenInputOf(entry));
    return {
      food_day: resolved.food_day,
      eaten_at: resolved.eaten_at,
      meal: resolved.meal,
    };
  }
  if (entry.food_day === undefined || entry.meal === undefined) {
    throw new CrumbError(
      'invalid_input',
      'The food entry must have food_day and meal when eaten_at is absent.',
    );
  }
  // An import is old history, also for today. It is not logged now.
  return {
    food_day: entry.food_day,
    eaten_at: deps.rules.usualTime(entry.food_day, entry.meal),
    time_assumed: true,
    meal: entry.meal,
  };
}

function resolveWaterWhen(
  deps: CrumbDeps,
  entry: ImportEntry,
): Pick<NewWaterEntry, 'food_day' | 'eaten_at' | 'time_assumed'> {
  if (entry.eaten_at !== undefined) {
    const resolved = deps.rules.resolveDay(whenInputOf(entry));
    return {food_day: resolved.food_day, eaten_at: resolved.eaten_at};
  }
  if (entry.food_day === undefined) {
    throw new CrumbError(
      'invalid_input',
      'The water entry must have food_day when eaten_at is absent.',
    );
  }
  return {
    food_day: entry.food_day,
    eaten_at: deps.rules.usualTime(entry.food_day, null),
    time_assumed: true,
  };
}

function validateEntry(
  entry: ImportEntry,
  today: string,
  nowText: string | null,
): void {
  if (entry.food_day === undefined && entry.eaten_at === undefined) {
    throw new CrumbError(
      'invalid_input',
      'Each entry must have food_day or eaten_at. Send at least one.',
    );
  }
  const hasWater = entry.water !== undefined;
  const hasFoodField =
    entry.words !== undefined ||
    entry.food_key !== undefined ||
    entry.name !== undefined ||
    entry.amount !== undefined ||
    entry.unit !== undefined ||
    entry.grams !== undefined ||
    entry.nutrients !== undefined ||
    entry.changes !== undefined ||
    entry.meal !== undefined;
  if (hasWater) {
    if (entry.estimate !== undefined) {
      throw new CrumbError(
        'invalid_input',
        'A water entry has no estimate mark. Remove estimate from the entry.',
      );
    }
    if (hasFoodField) {
      throw new CrumbError(
        'invalid_input',
        'An entry cannot have water with food fields or meal. Send water alone or send food.',
      );
    }
  } else {
    const hasFoodKind =
      entry.words !== undefined ||
      entry.food_key !== undefined ||
      (entry.name !== undefined && entry.nutrients !== undefined);
    if (!hasFoodKind) {
      throw new CrumbError(
        'invalid_input',
        'Each entry must be water or food. Send water, words, a food_key, or a name with nutrients.',
      );
    }
    if (entry.eaten_at === undefined && entry.meal === undefined) {
      throw new CrumbError(
        'meal_required',
        'The food has no eaten_at. Send meal (breakfast, lunch, snack or dinner) or eaten_at.',
      );
    }
  }
  if (entry.food_day !== undefined && entry.food_day > today) {
    throw new CrumbError(
      'invalid_input',
      'The food_day is after today. Send a food day that is today or earlier.',
    );
  }
  if (entry.eaten_at !== undefined && nowText !== null) {
    if (Date.parse(entry.eaten_at) > Date.parse(nowText)) {
      throw new CrumbError(
        'invalid_input',
        'The eaten_at time is later than now. Send a time that is not later than now.',
      );
    }
  }
}

function duplicateNotes(
  deps: CrumbDeps,
  entries: readonly NewLogEntry[],
): string[] {
  const notes: string[] = [];
  for (const entry of entries) {
    for (const duplicate of deps.log.findEqual(entry)) {
      notes.push(duplicateNote(duplicate.id));
    }
  }
  return notes;
}

function finalResults(states: readonly EntryState[]): ImportResult[] {
  return states.map(state => {
    if (state.result === null) {
      throw new Error('Import result is missing.');
    }
    return state.result;
  });
}

/** Imports entries from another food log. */
export function importLog(
  deps: CrumbDeps,
  input: ImportLogInput,
): ImportLogOutput {
  const known = deps.importIds.find(
    input.entries.map(entry => entry.client_id),
  );
  const states: EntryState[] = input.entries.map((entry, index) => ({
    index,
    entry,
    hash: entryHash(entry),
    result: null,
  }));
  const seenClientIds = new Set<string>();
  for (const state of states) {
    const clientId = state.entry.client_id;
    if (seenClientIds.has(clientId)) {
      state.result = errorResult(
        state.index,
        clientId,
        'invalid_input',
        `client_id "${clientId}" is repeated in this call. Use one entry for each client_id.`,
      );
      continue;
    }
    seenClientIds.add(clientId);
    const previous = known.get(clientId);
    if (previous !== undefined) {
      if (previous.entry_hash === state.hash) {
        state.result = alreadyThereResult(
          state.index,
          clientId,
          previous.row_ids,
        );
      } else {
        state.result = errorResult(
          state.index,
          clientId,
          'invalid_input',
          `client_id "${clientId}" was imported before with other contents. Use a new client_id or update the entry.`,
        );
      }
    }
  }

  const pending = states.filter(state => state.result === null);
  const today = deps.rules.today();
  const needsNow = pending.some(state => state.entry.eaten_at !== undefined);
  // An empty day gives the current time without a fallback for an entry.
  const nowText = needsNow ? deps.rules.resolveDay({}).eaten_at : null;
  for (const state of pending) {
    try {
      validateEntry(state.entry, today, nowText);
    } catch (error) {
      if (error instanceof CrumbError) {
        state.result = errorResult(
          state.index,
          state.entry.client_id,
          error.code,
          error.message,
        );
        continue;
      }
      throw error;
    }
  }

  const valid = states.filter(state => state.result === null);
  const wordCount = valid.filter(
    state =>
      state.entry.words !== undefined && state.entry.food_key === undefined,
  ).length;
  if (wordCount > 50) {
    throw new CrumbError(
      'invalid_input',
      `Import has ${wordCount} entries with words. Split the entries into calls with at most 50 entries with words.`,
    );
  }

  const planned: PlannedWrite[] = [];
  for (const state of valid) {
    const {water: sentWater} = state.entry;
    try {
      if (sentWater !== undefined) {
        const when = resolveWaterWhen(deps, state.entry);
        const water: NewWaterEntry = {
          ...when,
          ml: deps.water.toMl(sentWater.amount, sentWater.unit),
          exact_words: state.entry.exact_words ?? null,
        };
        const result = addedResult(state.index, state.entry.client_id, []);
        state.result = result;
        planned.push({
          kind: 'water',
          state,
          result,
          water,
          foodDay: when.food_day,
          rowIds: [],
        });
        continue;
      }
      const when = resolveFoodWhen(deps, state.entry);
      const item: LogItem = state.entry;
      const plan = planItem(deps, when, item, state.index);
      if (plan.search?.kind === 'unsure') {
        state.result = unsureResult(
          state.index,
          state.entry.client_id,
          plan.search.result,
        );
        continue;
      }
      const notes = duplicateNotes(deps, plan.entries);
      const result = addedResult(state.index, state.entry.client_id, notes);
      state.result = result;
      planned.push({
        kind: 'food',
        state,
        result,
        plan,
        foodDay: when.food_day,
        rowIds: [],
      });
    } catch (error) {
      if (error instanceof CrumbError) {
        state.result = errorResult(
          state.index,
          state.entry.client_id,
          error.code,
          error.message,
        );
        continue;
      }
      throw error;
    }
  }

  const results = finalResults(states);
  const added = results.filter(result => result.status === 'added').length;
  const alreadyThere = results.filter(
    result => result.status === 'already_there',
  ).length;
  const problems = results.filter(
    result => result.status === 'error' || result.status === 'unsure',
  ).length;
  const foodDays = [...new Set(planned.map(work => work.foodDay))].sort();

  let written = false;
  if (!input.dry_run && problems === 0 && added > 0) {
    deps.atomic(() => {
      for (const work of planned) {
        if (work.kind === 'water') {
          work.rowIds = [deps.water.add(work.water).id];
        } else {
          // One group connects all rows of one imported entry.
          const group = newId('group');
          const entries = work.plan.entries.map(entry => ({
            ...entry,
            log_group: group,
          }));
          work.rowIds = deps.log.add(entries).map(entry => entry.id);
        }
      }
      for (const work of planned) {
        deps.importIds.record(
          work.state.entry.client_id,
          work.state.hash,
          work.rowIds,
        );
      }
      if (input.learn) {
        for (const work of planned) {
          if (work.kind === 'food' && work.plan.learn !== null) {
            deps.learned.learn(work.plan.learn);
          }
        }
      }
    });
    for (const work of planned) {
      work.result.row_ids = [...work.rowIds];
    }
    written = true;
  }

  return {
    written,
    dry_run: input.dry_run,
    added,
    already_there: alreadyThere,
    problems,
    results,
    food_days: foodDays,
  };
}
