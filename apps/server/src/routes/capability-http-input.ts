/**
 * Turn one request on a capability's own REST path into the capability's input: the path's
 * segments, the query string and the JSON body, as its HTTP surface declares them.
 * `POST /api/capabilities/{id}/invoke` reads its whole body as the input instead.
 *
 * @module routes/capability-http-input
 */
import type { Context } from 'hono';
import { z } from 'zod';
import type { HttpSurface } from '@dorkos/shared/capabilities';
import { readJsonBody } from '@dorkos/http-kit';

import type { ApiEnv } from '../http/api-chain.js';
import { readQuery } from '../http/request-query.js';
import { httpReadsBody } from '../services/core/capabilities/declarations/http-reads-body.js';

/** The `{name}` segments of an OpenAPI-form path, in order. */
function pathSegments(path: string): string[] {
  return [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]!);
}

/**
 * The capability's input from one request: the query fields the surface reads,
 * then the JSON body for a write (or a `delete` that declares `deleteBody`),
 * then the path's segments, which win.
 *
 * A write's body that is not an object is passed on as it is, so the
 * capability's schema refuses it as it would on the invoke endpoint.
 *
 * A surface that declares `bodyField` gets the whole body in that one field instead.
 *
 * @param c - The request.
 * @param surface - The capability's HTTP surface.
 */
export function requestInput(c: Context<ApiEnv>, surface: HttpSurface): unknown {
  const isWrite = httpReadsBody(surface);
  const fromPath: Record<string, string> = {};
  for (const segment of pathSegments(surface.path)) {
    fromPath[surface.params?.[segment] ?? segment] = c.req.param(segment)!;
  }
  const query = readQuery(c);
  const fromQuery = surface.query
    ? Object.fromEntries(
        surface.query.filter((key) => key in query).map((key) => [key, query[key]])
      )
    : isWrite
      ? {}
      : { ...query };
  if (!isWrite) return { ...fromQuery, ...fromPath };
  if (surface.bodyField) {
    const whole = readJsonBody(c);
    return {
      ...fromQuery,
      ...fromPath,
      ...(whole === undefined ? {} : { [surface.bodyField]: whole }),
    };
  }
  const body = readJsonBody(c, { emptyAs: {} });
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return body;
  return { ...body, ...fromQuery, ...fromPath };
}

/**
 * Drop a request's body once its input was read, for a surface whose body carries a secret
 * (`http.secretBody`): a held call keeps the request it answers, so the input it holds is then
 * the only copy, and goes when the hold does.
 *
 * @param c - The request, on the capability's own path or on `/invoke`.
 */
export function dropRequestBody(c: Context<ApiEnv>): void {
  c.set('body', undefined);
  (c.env.incoming as { body?: unknown }).body = undefined;
}

/**
 * The failure a query field the surface does not read is refused with (`http.refuseUnknownQuery`),
 * or `undefined` when there is none or the surface ignores them.
 *
 * @param c - The request, on the capability's own path.
 * @param surface - The capability's HTTP surface.
 */
export function unknownQuery(
  c: Context<ApiEnv>,
  surface: HttpSurface | undefined
): z.ZodError | undefined {
  if (!surface?.refuseUnknownQuery) return undefined;
  const keys = Object.keys(readQuery(c)).filter((key) => !surface.query?.includes(key));
  if (keys.length === 0) return undefined;
  const message = 'This address takes no such query field.';
  return new z.ZodError([{ code: 'unrecognized_keys', keys, path: [], message, input: undefined }]);
}

/**
 * A body field the path also fills, sent with another value (spec
 * `publish-and-share` §8.1, PP45): its name, so the call is refused rather
 * than run on the path's value while the caller meant the body's.
 *
 * @param c - The request.
 * @param surface - The capability's HTTP surface.
 */
export function bodyDisagreesWithPath(
  c: Context<ApiEnv>,
  surface: HttpSurface
): string | undefined {
  if (!surface.bodyMustMatchPath) return undefined;
  if (!httpReadsBody(surface)) return undefined;
  const body = readJsonBody(c, { emptyAs: {} });
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined;
  const fields = body as Record<string, unknown>;
  return pathSegments(surface.path)
    .map((segment) => [surface.params?.[segment] ?? segment, c.req.param(segment)] as const)
    .find(([field, value]) => field in fields && String(fields[field]) !== value)?.[0];
}
