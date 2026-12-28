/** @fileoverview Reads `sources.yaml`, the list of food sources. */
import fs from 'node:fs';
import path from 'node:path';
import {parse as parseYaml} from 'yaml';
import {z} from 'zod';
import type {
  CatalogImporter,
  CatalogSource,
  SourceInfo,
} from '../core/contracts/catalog.ts';
import {CrumbError} from '../core/contracts/errors.ts';
import {SOURCE_TYPES} from '../schemas/sources.ts';
import type {SourceType} from '../schemas/sources.ts';
import {
  DEFAULT_SOURCE_IMPORTER_FACTORIES,
  requireOwnPrefixes,
} from './importers.ts';
import type {SourceImporterFactories} from './importers.ts';

/** Name of the source list in the data folder. */
export const SOURCE_LIST_FILE = 'sources.yaml';

const DEFAULT_NAMES: Readonly<
  Record<Exclude<SourceType, 'food_file'>, string>
> = {
  healthify: 'Healthify',
  indb: 'Indian Nutrient Databank',
  usda: 'USDA FoodData Central',
};

interface IssueShape {
  readonly code: string;
  readonly path: readonly PropertyKey[];
  readonly received?: unknown;
  readonly keys?: readonly string[];
}

interface SourceErrorContext {
  readonly file: string;
  readonly position: number;
  readonly label: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSourceType(value: string): value is SourceType {
  return (SOURCE_TYPES as readonly string[]).includes(value);
}

function emptyToNull(value: string | null | undefined): string | null {
  // The YAML parser gives all values as text, so null is text too.
  const text = value?.trim() ?? '';
  return text === '' || text === '~' || text === 'null' ? null : text;
}

const textField = z.string().nullable().optional().transform(emptyToNull);

const commonFields = {
  name: textField,
  version: textField,
  license: textField,
  attribution: textField,
  url: textField,
};

const healthifySchema = z
  .object({
    type: z.literal('healthify'),
    ...commonFields,
    path: textField,
    corrections: textField,
  })
  .strict();

const indbSchema = z
  .object({
    type: z.literal('indb'),
    ...commonFields,
    path: textField,
  })
  .strict();

const usdaSchema = z
  .object({
    type: z.literal('usda'),
    ...commonFields,
    sr_legacy: textField,
    foundation: textField,
  })
  .strict();

const foodFileSchema = z
  .object({
    type: z.literal('food_file'),
    ...commonFields,
    path: textField,
  })
  .strict();

const SCHEMAS = {
  healthify: healthifySchema,
  indb: indbSchema,
  usda: usdaSchema,
  food_file: foodFileSchema,
} as const;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sourceError(
  context: SourceErrorContext,
  field: string,
  problem: string,
): CrumbError {
  return new CrumbError(
    'invalid_input',
    `${context.file}: source ${context.position} (${context.label}), ` +
      `field "${field}": ${problem}`,
  );
}

function rootError(file: string, problem: string): CrumbError {
  return new CrumbError('invalid_input', `${file}: ${problem}`);
}

function fieldProblem(field: string, issue: IssueShape): string {
  if (issue.code === 'invalid_type' && issue.received === 'undefined') {
    return 'a value is required.';
  }
  if (issue.code === 'unrecognized_keys') {
    return `unknown field "${issue.keys?.[0] ?? field}".`;
  }
  return 'give text.';
}

function sourceSchemaError(
  context: SourceErrorContext,
  issues: readonly IssueShape[],
): CrumbError {
  const issue = issues[0];
  if (issue === undefined)
    return sourceError(context, 'source', 'read the source.');
  const field = issue.path[0];
  const name = typeof field === 'string' ? field : 'source';
  return sourceError(context, name, fieldProblem(name, issue));
}

function labelOf(raw: Record<string, unknown>): {
  label: string;
  type: SourceType | null;
} {
  const rawType = raw['type'];
  if (typeof rawType === 'string') {
    if (isSourceType(rawType)) return {label: rawType, type: rawType};
    return {label: rawType, type: null};
  }
  const rawName = raw['name'];
  if (typeof rawName === 'string' && rawName.trim() !== '') {
    return {label: rawName, type: null};
  }
  return {label: 'unknown', type: null};
}

function resolveFrom(baseDir: string, value: string): string {
  return path.isAbsolute(value) ? value : path.resolve(baseDir, value);
}

function checkFile(
  context: SourceErrorContext,
  field: string,
  file: string,
): void {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch (error) {
    if (
      isRecord(error) &&
      (error['code'] === 'ENOENT' || error['code'] === 'ENOTDIR')
    ) {
      throw sourceError(context, field, `the file ${file} does not exist.`);
    }
    throw sourceError(
      context,
      field,
      `cannot read ${file}: ${errorMessage(error)}`,
    );
  }
  if (!stat.isFile()) {
    throw sourceError(
      context,
      field,
      stat.isDirectory()
        ? `the path ${file} is a folder, not a file.`
        : `the path ${file} is not a file.`,
    );
  }
}

function checkFolder(
  context: SourceErrorContext,
  field: string,
  folder: string,
): void {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(folder);
  } catch (error) {
    if (
      isRecord(error) &&
      (error['code'] === 'ENOENT' || error['code'] === 'ENOTDIR')
    ) {
      throw sourceError(context, field, `the folder ${folder} does not exist.`);
    }
    throw sourceError(
      context,
      field,
      `cannot read ${folder}: ${errorMessage(error)}`,
    );
  }
  if (!stat.isDirectory()) {
    throw sourceError(
      context,
      field,
      stat.isFile()
        ? `the path ${folder} is a file, not a folder.`
        : `the path ${folder} is not a folder.`,
    );
  }
}

function importerFor(
  type: SourceType,
  input: {
    readonly path: string | null;
    readonly corrections: string | null;
    readonly srLegacy: string | null;
    readonly foundation: string | null;
  },
  baseDir: string,
  create: Required<SourceImporterFactories>,
): CatalogImporter {
  if (type === 'usda') {
    return create.usda({
      srLegacyDir:
        input.srLegacy === null
          ? undefined
          : resolveFrom(baseDir, input.srLegacy),
      foundationDir:
        input.foundation === null
          ? undefined
          : resolveFrom(baseDir, input.foundation),
    });
  }
  if (input.path === null) {
    throw new Error('The source has no path.');
  }
  const file = resolveFrom(baseDir, input.path);
  if (type === 'healthify') {
    return create.healthify({
      path: file,
      corrections:
        input.corrections === null
          ? null
          : resolveFrom(baseDir, input.corrections),
    });
  }
  if (type === 'indb') return create.indb(file);
  return create.food_file(file);
}

/**
 * Reads the source list in `file`. The order in the file is the priority.
 * Relative paths start at the folder of the list. The optional second
 * parameter replaces the importer makers, for tests.
 */
export function loadSourceList(
  file: string,
  factories: SourceImporterFactories = {},
): CatalogSource[] {
  const listPath = path.resolve(file);
  let text: string;
  try {
    text = fs.readFileSync(listPath, 'utf8');
  } catch (error) {
    throw rootError(
      file,
      `cannot read the source list: ${errorMessage(error)}`,
    );
  }

  let raw: unknown;
  try {
    // Text only: a number would change version 1.10 into 1.1.
    raw = parseYaml(text, {schema: 'failsafe'});
  } catch (error) {
    throw rootError(file, `cannot read YAML: ${errorMessage(error)}`);
  }

  if (!isRecord(raw)) {
    throw rootError(file, 'field "sources": give a list of sources.');
  }
  for (const key of Object.keys(raw)) {
    if (key !== 'sources') {
      throw rootError(file, `field "${key}": unknown field.`);
    }
  }
  const rawSources = raw['sources'];
  if (!Array.isArray(rawSources)) {
    throw rootError(file, 'field "sources": give a list of sources.');
  }
  if (rawSources.length === 0) {
    throw rootError(
      file,
      'field "sources": the list has no sources. Add one source.',
    );
  }

  const baseDir = path.dirname(listPath);
  const create: Required<SourceImporterFactories> = {
    healthify:
      factories.healthify ?? DEFAULT_SOURCE_IMPORTER_FACTORIES.healthify,
    indb: factories.indb ?? DEFAULT_SOURCE_IMPORTER_FACTORIES.indb,
    usda: factories.usda ?? DEFAULT_SOURCE_IMPORTER_FACTORIES.usda,
    food_file:
      factories.food_file ?? DEFAULT_SOURCE_IMPORTER_FACTORIES.food_file,
  };
  const sources: CatalogSource[] = [];

  for (const [index, rawSource] of rawSources.entries()) {
    const position = index + 1;
    if (!isRecord(rawSource)) {
      throw new CrumbError(
        'invalid_input',
        `${file}: source ${position} (unknown), field "sources": ` +
          'each source must be an object.',
      );
    }
    const {label, type} = labelOf(rawSource);
    const context: SourceErrorContext = {file, position, label};
    const rawType = rawSource['type'];
    if (type === null) {
      const problem =
        typeof rawType === 'string'
          ? `unknown type "${rawType}". Use healthify, indb, usda or food_file.`
          : 'give one of: healthify, indb, usda or food_file.';
      throw sourceError(context, 'type', problem);
    }

    const allowed = Object.keys(SCHEMAS[type].shape);
    for (const key of Object.keys(rawSource)) {
      if (!allowed.includes(key)) {
        throw sourceError(context, key, 'unknown field.');
      }
    }

    let importer: CatalogImporter;
    let name: string;
    let version: string | null;
    let license: string | null;
    let attribution: string | null;
    let url: string | null;

    if (type === 'usda') {
      const parsed = usdaSchema.safeParse(rawSource);
      if (!parsed.success)
        throw sourceSchemaError(context, parsed.error.issues);
      const item = parsed.data;
      if (item.sr_legacy === null && item.foundation === null) {
        throw sourceError(
          context,
          'sr_legacy',
          'give sr_legacy, foundation or both.',
        );
      }
      if (item.sr_legacy !== null) {
        checkFolder(context, 'sr_legacy', resolveFrom(baseDir, item.sr_legacy));
      }
      if (item.foundation !== null) {
        checkFolder(
          context,
          'foundation',
          resolveFrom(baseDir, item.foundation),
        );
      }
      importer = importerFor(
        type,
        {
          path: null,
          corrections: null,
          srLegacy: item.sr_legacy,
          foundation: item.foundation,
        },
        baseDir,
        create,
      );
      name = item.name ?? DEFAULT_NAMES.usda;
      version = item.version;
      license = item.license;
      attribution = item.attribution;
      url = item.url;
    } else {
      const parsed =
        type === 'healthify'
          ? healthifySchema.safeParse(rawSource)
          : type === 'indb'
            ? indbSchema.safeParse(rawSource)
            : foodFileSchema.safeParse(rawSource);
      if (!parsed.success)
        throw sourceSchemaError(context, parsed.error.issues);
      const item = parsed.data;
      if (item.path === null) {
        throw sourceError(context, 'path', 'a path is required.');
      }
      const filePath = resolveFrom(baseDir, item.path);
      checkFile(context, 'path', filePath);
      const corrections = 'corrections' in item ? item.corrections : null;
      if (corrections !== null) {
        checkFile(context, 'corrections', resolveFrom(baseDir, corrections));
      }
      importer = importerFor(
        type,
        {
          path: item.path,
          corrections,
          srLegacy: null,
          foundation: null,
        },
        baseDir,
        create,
      );
      if (type === 'food_file') {
        name = item.name ?? importer.source;
      } else {
        name = item.name ?? DEFAULT_NAMES[type];
      }
      version = item.version;
      license = item.license;
      attribution = item.attribution;
      url = item.url;
    }

    const info: SourceInfo = {
      type,
      name,
      version,
      license,
      attribution,
      url,
    };
    sources.push({importer, info});
  }

  requireOwnPrefixes(sources, file);
  return sources;
}
