/** @fileoverview Makes every object in an input schema reject unknown keys. */
import {z} from 'zod';

function withChecks<T extends z.ZodType>(original: z.ZodType, rebuilt: T): T {
  let result = rebuilt;
  const checks = original.def.checks;
  if (checks !== undefined && checks.length > 0) {
    result = result.check(
      ...(checks as unknown as Parameters<z.ZodType['check']>),
    );
  }
  if (original.description !== undefined) {
    result = result.describe(original.description);
  }
  return result;
}

function strictClone(schema: z.ZodType): z.ZodType {
  if (schema instanceof z.ZodObject) {
    const shape: Record<string, z.ZodType> = {};
    for (const [key, value] of Object.entries(schema.shape)) {
      shape[key] = strictClone(value);
    }
    return withChecks(schema, z.object(shape).strict());
  }
  if (schema instanceof z.ZodArray) {
    const element = strictClone(schema.element as z.ZodType);
    return element === schema.element
      ? schema
      : withChecks(schema, z.array(element));
  }
  if (schema instanceof z.ZodOptional) {
    const inner = strictClone(schema.unwrap() as z.ZodType);
    return inner === schema.unwrap()
      ? schema
      : withChecks(schema, inner.optional());
  }
  if (schema instanceof z.ZodNullable) {
    const inner = strictClone(schema.unwrap() as z.ZodType);
    return inner === schema.unwrap()
      ? schema
      : withChecks(schema, inner.nullable());
  }
  if (schema instanceof z.ZodRecord) {
    const value = strictClone(schema.valueType as z.ZodType);
    return value === schema.valueType
      ? schema
      : withChecks(schema, z.record(schema.keyType, value));
  }
  return schema;
}

/** Rejects unknown keys in the object and in every nested object. */
export function strictSchema<T extends z.ZodType>(schema: T): T {
  return strictClone(schema) as T;
}
