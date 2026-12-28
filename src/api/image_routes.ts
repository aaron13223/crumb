/** @fileoverview REST routes for images. */
import {createRoute, type OpenAPIHono} from '@hono/zod-openapi';
import type {MiddlewareHandler} from 'hono';
import {z, type ZodType} from 'zod';
import type {Crumb} from '../core/contracts/crumb.ts';
import {CrumbError} from '../core/contracts/errors.ts';
import type {ImageFiles} from '../core/contracts/images.ts';
import {
  imageIdSchema,
  imageSchema,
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
  writeGuard,
} from './http_helpers.ts';

const IMAGE_NOT_READY =
  'Image files are not ready. Send no images until the server has the image feature.';
const IMAGE_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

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

/** Mounts the image routes and adds them to the OpenAPI document. */
export function mountImageRoutes(
  app: OpenAPIHono<AppEnv>,
  options: {readonly crumb: Crumb; readonly files: ImageFiles},
): void {
  void options.files;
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
    middleware: [writeGuard, imageBodyGuard],
    request: {
      body: {required: true, content: imageBodyContent},
    },
    responses: {
      200: okResponse(image, 'The image.'),
      ...writeErrors,
    },
  });
  app.openapi(addImageRoute, c =>
    crumbErrorResponse(c, new CrumbError('invalid_input', IMAGE_NOT_READY)),
  );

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
  app.openapi(getImageRoute, c =>
    crumbErrorResponse(c, new CrumbError('invalid_input', IMAGE_NOT_READY)),
  );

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
    request: {params: imageIdParam},
    responses: {
      200: okResponse(remove, 'The image is deleted.'),
      ...writeErrors,
    },
  });
  app.openapi(deleteImageRoute, c =>
    runApi(c, () => options.crumb.deleteItem({id: c.req.valid('param').id})),
  );

  const restoreImageRoute = createRoute({
    method: 'post',
    path: '/api/images/{id}/restore',
    summary: 'Restore an image',
    middleware: [writeGuard],
    request: {params: imageIdParam},
    responses: {
      200: okResponse(remove, 'The image is restored.'),
      ...writeErrors,
    },
  });
  app.openapi(restoreImageRoute, c =>
    runApi(c, () => options.crumb.restoreItem({id: c.req.valid('param').id})),
  );
}
