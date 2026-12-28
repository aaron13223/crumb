/** @fileoverview Image records and references. */
import {z} from 'zod';

/** Schema of: image ID. */
export const imageIdSchema = z.string().regex(/^image:[a-z0-9]+$/);

/** Schema of: image. */
export const imageSchema = z.object({
  id: imageIdSchema,
  width: z.int().positive(),
  height: z.int().positive(),
  bytes: z.int().positive(),
  caption: z.string().nullable(),
  deleted: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});

/** Schema of: image reference. */
export const imageRefSchema = z.object({
  id: imageIdSchema,
  caption: z.string().nullable(),
});

/** A list of at most ten image IDs, without repeats. */
export const imageIdsSchema = z
  .array(imageIdSchema)
  .max(10)
  .refine(ids => new Set(ids).size === ids.length, {
    message: 'Do not send the same image ID two times.',
  })
  .describe(
    'Full list in order. The first is the cover. Without it nothing changes.',
  );

/** Schema of: update image input. */
export const updateImageInputSchema = z.object({
  id: imageIdSchema,
  caption: z.string().max(500).nullable(),
});

/** Type of: image. */
export type Image = z.infer<typeof imageSchema>;
/** Type of: image reference. */
export type ImageRef = z.infer<typeof imageRefSchema>;
/** Type of: update image input. */
export type UpdateImageInput = z.infer<typeof updateImageInputSchema>;
