/**
 * The HTTP shapes of the trusted-source routes (spec `fewer-asks` §7.2): read the list, add one,
 * remove one.
 * All three are person-only; an Undo goes through the permission history’s own route.
 *
 * @module shared/permissions/trusted-source-api-schemas
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from '../zod-openapi.js';
import { nextCursorOutput } from '../paging.js';
import { PermissionChangeSchema, PermissionSurfaceSchema } from './permission-schemas.js';
import { NewTrustedSourceSchema, TrustedSourceSchema } from './trusted-source-shape.js';

extendZodWithOpenApiOnce();

/** `POST /api/permissions/trusted-sources` body. */
export const AddTrustedSourceBodySchema = z
  .object({
    entry: NewTrustedSourceSchema,
    /** Where the person added it; `settings` when left out. */
    surface: PermissionSurfaceSchema.optional(),
  })
  .openapi('AddTrustedSourceBody');

/** `POST /api/permissions/trusted-sources` body. */
export type AddTrustedSourceBody = z.infer<typeof AddTrustedSourceBodySchema>;

/** What an add or a remove answers: the change it made, and the list after it. */
export const TrustedSourcesChangeResponseSchema = z
  .object({
    /** The change recorded in the permission history; empty when the list already said so. */
    changes: z.array(PermissionChangeSchema),
    /** Every trusted source, after the write. */
    trustedSources: z.array(TrustedSourceSchema),
  })
  .openapi('TrustedSourcesChangeResponse');

/** What an add or a remove answers. */
export type TrustedSourcesChangeResponse = z.infer<typeof TrustedSourcesChangeResponseSchema>;

/**
 * `GET /api/permissions/trusted-sources`: one page of the trusted sources, oldest added first.
 */
export const TrustedSourceListResponseSchema = z
  .object({
    /** This page's trusted sources; an entry a hand edit broke is left out. */
    trustedSources: z.array(TrustedSourceSchema),
    nextCursor: nextCursorOutput,
  })
  .openapi('TrustedSourceListResponse');

/** `GET /api/permissions/trusted-sources`. */
export type TrustedSourceListResponse = z.infer<typeof TrustedSourceListResponseSchema>;
