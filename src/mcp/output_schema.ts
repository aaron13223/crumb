/** @fileoverview Keeps the schemas in tools/list small. The full ones still apply. */
import type {StandardSchemaWithJSON} from '@modelcontextprotocol/server';

interface JsonObject {
  [key: string]: Json;
}

type Json = null | boolean | number | string | Json[] | JsonObject;

const DROP_ON_OUTPUT = new Set([
  '$schema',
  'additionalProperties',
  'default',
  'description',
  'exclusiveMinimum',
  'format',
  'maxItems',
  'maxLength',
  'maximum',
  'minItems',
  'minLength',
  'minimum',
  'pattern',
  'propertyNames',
  'required',
]);

const SUMMARY_DEPTH = 2;

function isObject(value: Json): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNullableBranch(value: Json): boolean {
  return (
    isObject(value) &&
    Object.keys(value).length === 1 &&
    value['type'] === 'null'
  );
}

/** A JSON Schema keyword for allowed values applies also to `null`. */
function withNullValue(schema: JsonObject): JsonObject {
  const {const: only, enum: values, ...rest} = schema;
  if (only !== undefined) return {...rest, enum: [only, null]};
  if (!Array.isArray(values) || values.includes(null)) return schema;
  return {...rest, enum: [...values, null]};
}

function compactNullable(node: Json): Json {
  if (Array.isArray(node)) return node.map(compactNullable);
  if (!isObject(node)) return node;
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(node)) {
    out[key] = compactNullable(value);
  }
  const anyOf = out['anyOf'];
  if (Array.isArray(anyOf) && anyOf.length === 2) {
    const nullIndex = anyOf.findIndex(isNullableBranch);
    if (nullIndex >= 0) {
      const other = anyOf[1 - nullIndex];
      if (
        other !== undefined &&
        isObject(other) &&
        typeof other['type'] === 'string'
      ) {
        const merged = withNullValue({
          ...other,
          type: [other['type'], 'null'],
        });
        const description = out['description'];
        for (const [key, value] of Object.entries(out)) {
          if (key !== 'anyOf' && key !== 'description' && !(key in merged)) {
            merged[key] = value;
          }
        }
        if (description !== undefined) merged['description'] = description;
        return merged;
      }
    }
  }
  return out;
}

function summarize(node: Json, depth: number): Json {
  if (Array.isArray(node)) return node.map(item => summarize(item, depth));
  if (!isObject(node)) return node;
  const type = node['type'];
  const isArray =
    type === 'array' || (Array.isArray(type) && type.includes('array'));
  if (isArray) {
    const out: JsonObject = {type};
    if (node['items'] !== undefined) {
      out['items'] = summarize(node['items'], depth + 1);
    }
    return out;
  }
  const isPlainObject =
    type === 'object' || (Array.isArray(type) && type.includes('object'));
  if (isPlainObject && depth >= SUMMARY_DEPTH) return {type};
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(node)) {
    if (DROP_ON_OUTPUT.has(key)) {
      if (key === 'additionalProperties' && depth === 0) {
        out[key] = value;
      }
      continue;
    }
    if (key === 'properties' && isObject(value)) {
      const properties: JsonObject = {};
      for (const [name, property] of Object.entries(value)) {
        properties[name] = summarize(property, depth + 1);
      }
      out[key] = properties;
    } else {
      out[key] = summarize(value, depth);
    }
  }
  return out;
}

function summarizeJsonSchema(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  const summary = summarize(compactNullable(schema as Json), 0);
  return isObject(summary) ? summary : {type: 'object'};
}

/**
 * Wraps an output schema so tools/list shows a compact summary of it while
 * validation still runs against the full schema.
 */
export function advertisedOutputSchema(
  schema: StandardSchemaWithJSON,
): StandardSchemaWithJSON {
  const standard = schema['~standard'];
  return {
    '~standard': {
      version: standard.version,
      vendor: standard.vendor,
      validate: value => standard.validate(value),
      jsonSchema: {
        input: options => standard.jsonSchema.input(options),
        output: options =>
          summarizeJsonSchema(standard.jsonSchema.output(options)),
      },
    },
  };
}

/** Formats that say all that their long pattern says. */
const CLEAR_FORMATS = new Set<Json>(['date', 'date-time']);

/**
 * Removes what each client knows: the JSON Schema version, the integer limits
 * and the pattern of a date or a time.
 */
function withoutDefaults(node: Json): Json {
  if (Array.isArray(node)) return node.map(withoutDefaults);
  if (!isObject(node)) return node;
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === '$schema') continue;
    if (key === 'maximum' && value === Number.MAX_SAFE_INTEGER) continue;
    if (key === 'minimum' && value === Number.MIN_SAFE_INTEGER) continue;
    if (key === 'pattern' && CLEAR_FORMATS.has(node['format'] ?? null)) {
      continue;
    }
    out[key] = withoutDefaults(value);
  }
  return out;
}

/** Wraps an input schema so tools/list shows it without text that tells nothing. */
export function advertisedInputSchema(
  schema: StandardSchemaWithJSON,
): StandardSchemaWithJSON {
  const standard = schema['~standard'];
  return {
    '~standard': {
      version: standard.version,
      vendor: standard.vendor,
      validate: value => standard.validate(value),
      jsonSchema: {
        input: options => {
          const small = withoutDefaults(
            standard.jsonSchema.input(options) as Json,
          );
          return isObject(small) ? small : {type: 'object'};
        },
        output: options => standard.jsonSchema.output(options),
      },
    },
  };
}
