/**
 * Which capability HTTP paths read a JSON body (`HttpSurface.deleteBody`, DOR-4978).
 *
 * @module services/core/capabilities/declarations/http-reads-body
 */
import type { HttpSurface } from '@dorkos/shared/capabilities';

/**
 * Whether a capability's HTTP path reads its input from a JSON body: `post`, `put` and `patch`
 * always, `delete` only when it declares {@link HttpSurface.deleteBody}. The mount and the
 * OpenAPI projection both ask this, so the served route and its document agree.
 *
 * @param surface - The capability's HTTP surface.
 * @returns Whether the JSON body carries input.
 */
export function httpReadsBody(surface: Pick<HttpSurface, 'method' | 'deleteBody'>): boolean {
  if (surface.method === 'delete') return surface.deleteBody === true;
  return surface.method !== 'get';
}
