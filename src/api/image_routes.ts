/** @fileoverview REST routes for images. */
import {createHash} from 'node:crypto';
import {createRoute, type OpenAPIHono} from '@hono/zod-openapi';
import {bodyLimit} from 'hono/body-limit';
import type {MiddlewareHandler} from 'hono';
import {z, type ZodType} from 'zod';
import type {Crumb} from '../core/contracts/crumb.ts';
import {CrumbError} from '../core/contracts/errors.ts';
import type {ImageFiles, ImageRepeat} from '../core/contracts/images.ts';
import {cleanUpImages} from '../images/cleanup.ts';
import {repeatKeySchema} from '../schemas/common.ts';
import {
  imageIdSchema,
  imageSchema,
  type Image,
  updateImageInputSchema,
} from '../schemas/images.ts';
import {removeOutputSchema} from '../schemas/items.ts';
import type {AppEnv} from '../server/app.ts';
import {
  crumbErrorResponse,
  errorBody,
  jsonBody,
  jsonBodyGuard,
  okResponse,
  runApi,
  useInputErrors,
  withRepeatKey,
  writeGuard,
} from './http_helpers.ts';
import {versionQuerySchema} from './schemas.ts';

const IMAGE_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
const UPLOAD_LIMIT = 10 * 1024 * 1024;
const UPLOAD_LIMIT_MESSAGE = 'Request body must be at most 10 MB.';

const imageBodyGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  const header = c.req.header('content-type') ?? '';
  const [type] = header.split(';');
  const contentType = (type ?? '').trim().toLowerCase();
  if (!(IMAGE_CONTENT_TYPES as readonly string[]).includes(contentType)) {
    return c.json(
      errorBody(
        'invalid_input',
        'Send the image bytes with Content-Type: image/jpeg, image/png or image/webp.',
      ),
      415,
    );
  }
  await next();
};

const uploadBodyLimit = bodyLimit({
  maxSize: UPLOAD_LIMIT,
  onError: c =>
    c.json(errorBody('payload_too_large', UPLOAD_LIMIT_MESSAGE), 413),
});

function logCleanupError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Image cleanup failed: ${message}`);
}

function startCleanup(crumb: Crumb, files: ImageFiles, now: Date): void {
  void cleanUpImages({crumb, files, now}).catch(logCleanupError);
}

/** Removes files that no row uses. A failure does not change the answer. */
async function removeUnused(files: ImageFiles, id: string): Promise<void> {
  try {
    await files.remove(id);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Could not remove unused image files: ${message}`);
  }
}

/** Mounts the image routes and adds them to the OpenAPI document. */
export function mountImageRoutes(
  app: OpenAPIHono<AppEnv>,
  options: {readonly crumb: Crumb; readonly files: ImageFiles},
): void {
  useInputErrors(app);

  const registered = new Map<string, ZodType>();
  function named<T extends ZodType>(name: string, schema: T): T {
    const existing = registered.get(name);
    if (existing !== undefined) return existing as T;
    const result = app.openAPIRegistry.register(name, schema.clone());
    registered.set(name, result);
    return result;
  }

  const image = named('Image', imageSchema);
  const remove = named('RemoveOutput', removeOutputSchema);
  const errorSchema = named(
    'ErrorResponse',
    z.object({
      error: z.object({
        code: z.string(),
        message: z.string(),
        details: z.unknown(),
      }),
    }),
  );
  const errorResponse = (description: string) => ({
    description,
    content: {'application/json': {schema: errorSchema}},
  });
  const commonErrors = {
    400: errorResponse('Invalid input.'),
    401: errorResponse('Missing or invalid bearer token.'),
    404: errorResponse('Item not found.'),
    409: errorResponse('Conflict.'),
    422: errorResponse('The request cannot be applied.'),
    503: errorResponse('Catalog is missing.'),
    500: {description: 'Unexpected internal error.'},
  };
  const writeErrors = {
    ...commonErrors,
    403: errorResponse('A write-scoped token is required.'),
  };

  const imageIdParam = z.object({id: imageIdSchema});
  const updateImageBody = updateImageInputSchema.omit({id: true}).strict();
  const imageBodyContent = {
    'image/jpeg': {schema: z.string()},
    'image/png': {schema: z.string()},
    'image/webp': {schema: z.string()},
  };

  const addImageRoute = createRoute({
    method: 'post',
    path: '/api/images',
    summary: 'Add an image',
    middleware: [writeGuard, imageBodyGuard, uploadBodyLimit],
    request: {
      headers: z.object({'idempotency-key': repeatKeySchema.optional()}),
      body: {required: true, content: imageBodyContent},
    },
    responses: {
      200: okResponse(image, 'The image.'),
      413: errorResponse('The request body is too large.'),
      415: errorResponse('The Content-Type is not an image type.'),
      ...writeErrors,
    },
  });
  app.openapi(addImageRoute, async c => {
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.byteLength === 0) {
      return crumbErrorResponse(
        c,
        new CrumbError(
          'invalid_input',
          'The image body is empty. Send a JPEG, PNG or WebP image.',
        ),
      );
    }
    const key = c.req.valid('header')['idempotency-key'];
    let repeat: ImageRepeat | undefined;
    if (key !== undefined) {
      repeat = {
        repeat_key: key,
        content_hash: createHash('sha256').update(bytes).digest('hex'),
      };
      // A repeat does not convert the image again. addImage checks the key
      // one more time, because an equal upload can run at the same time.
      try {
        const earlier = options.crumb.repeatImage(repeat);
        if (earlier !== null) return c.json(earlier, 200);
      } catch (error) {
        return crumbErrorResponse(c, error);
      }
    }
    let saved: {id: string; width: number; height: number; bytes: number};
    try {
      saved = await options.files.save(bytes);
    } catch (error) {
      if (error instanceof CrumbError) return crumbErrorResponse(c, error);
      throw error;
    }
    let imageRow: Image;
    try {
      imageRow = options.crumb.addImage(
        {
          id: saved.id,
          width: saved.width,
          height: saved.height,
          bytes: saved.bytes,
          caption: null,
        },
        repeat,
      );
    } catch (error) {
      await removeUnused(options.files, saved.id);
      return crumbErrorResponse(c, error);
    }
    if (imageRow.id !== saved.id) {
      await removeUnused(options.files, saved.id);
    } else {
      // The new row has the time of the clock that cleanup must use.
      startCleanup(options.crumb, options.files, new Date(imageRow.created_at));
    }
    return c.json(imageRow, 200);
  });

  const getImageRoute = createRoute({
    method: 'get',
    path: '/api/images/{id}',
    summary: 'Read an image file',
    request: {
      params: imageIdParam,
      query: z
        .object({
          size: z.enum(['full', 'preview']).default('full'),
        })
        .strict(),
    },
    responses: {
      200: {
        description: 'The image file.',
        content: {'image/webp': {schema: z.string()}},
      },
      ...commonErrors,
    },
  });
  app.openapi(getImageRoute, async c => {
    const {id} = c.req.valid('param');
    const {size} = c.req.valid('query');
    let image: Image;
    try {
      image = options.crumb.getImage(id);
    } catch (error) {
      return crumbErrorResponse(c, error);
    }
    if (image.deleted) {
      return crumbErrorResponse(
        c,
        new CrumbError(
          'not_found',
          `Image ${id} is deleted. Restore it before reading the file.`,
        ),
      );
    }
    const bytes = await options.files.read(id, size);
    if (bytes === null) {
      console.error(
        `The file for image ${id} is missing from the image folder.`,
      );
      return crumbErrorResponse(
        c,
        new CrumbError(
          'not_found',
          `The file for image ${id} is missing. Upload the image again.`,
        ),
      );
    }
    return c.body(new Uint8Array(bytes), 200, {
      'Content-Type': 'image/webp',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=31536000, immutable',
    });
  });

  const updateImageRoute = createRoute({
    method: 'patch',
    path: '/api/images/{id}',
    summary: 'Edit an image caption',
    middleware: [writeGuard, jsonBodyGuard],
    request: {
      params: imageIdParam,
      body: jsonBody(updateImageBody),
    },
    responses: {
      200: okResponse(image, 'The changed image.'),
      ...writeErrors,
    },
  });
  app.openapi(updateImageRoute, c => {
    const params = c.req.valid('param');
    const body = c.req.valid('json');
    return runApi(c, () =>
      options.crumb.updateImage({id: params.id, caption: body.caption}),
    );
  });

  const deleteImageRoute = createRoute({
    method: 'delete',
    path: '/api/images/{id}',
    summary: 'Delete an image',
    middleware: [writeGuard],
    request: {params: imageIdParam, query: versionQuerySchema},
    responses: {
      200: okResponse(remove, 'The image is deleted.'),
      ...writeErrors,
    },
  });
  app.openapi(deleteImageRoute, c => {
    const input = withRepeatKey(c, {
      ...c.req.valid('query'),
      id: c.req.valid('param').id,
    });
    return runApi(c, () => options.crumb.deleteItem(input));
  });

  const restoreImageRoute = createRoute({
    method: 'post',
    path: '/api/images/{id}/restore',
    summary: 'Restore an image',
    middleware: [writeGuard],
    request: {params: imageIdParam, query: versionQuerySchema},
    responses: {
      200: okResponse(remove, 'The image is restored.'),
      ...writeErrors,
    },
  });
  app.openapi(restoreImageRoute, c => {
    const input = withRepeatKey(c, {
      ...c.req.valid('query'),
      id: c.req.valid('param').id,
    });
    return runApi(c, () => options.crumb.restoreItem(input));
  });
}
