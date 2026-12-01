/**
 * Reading one of a person's saved chat folders by its opaque reference, as the
 * capability the mount serves on `GET /api/session-locations/{id}` (DOR-4978).
 * Saving a folder and starting a chat in one stay hand routes
 * (`routes/session-locations.ts`).
 *
 * ## Who may: the hand route's rule, in the hand route's order
 *
 * The hand route ran the person bar with the chat-folder words, and refused a
 * request a browser sent from another site's page. The mount runs the same
 * person bar (`http.callerBar: 'person'`, with the same words); the handler
 * then asks `context.request.sameSiteRequest` (Security's ruling R9, ADR
 * 261125-114705 amendment 14) and refuses a cross-site request with the person
 * bar's own sentence. As by hand, with login off a program holding a key
 * passes the person bar on this read and reads its own saved folders.
 *
 * Only the caller's own reference answers: someone else's, an unknown one and
 * a malformed one are all `404`. The folder is checked against the boundary on
 * every read, so a boundary change or a moved link never widens what it names.
 * A read: a device on your network reads it. No MCP surface.
 *
 * @module services/core/runtime-doors/session-location-capability
 */
import { z } from 'zod';
import { PERSON_BAR_CROSS_SITE, type PersonBarCopy } from '@dorkos/shared/capabilities';
import type { ProblemCode } from '@dorkos/shared/problem';

import { BoundaryError, validateBoundaryOrDorkHome } from '../../../lib/boundary.js';
import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';
import type { SessionLocationStore } from '../runtime-seam/session-location-store.js';

/** What the saved-folder read needs, composed at boot. */
export interface SessionLocationDeps {
  /** The saved folders. */
  readonly store: Pick<SessionLocationStore, 'owned'>;
  /** The install owner's account id, the owner of a request with no signed-in account. */
  readonly ownerAccountId: () => string | undefined;
}

declare module '../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The saved chat folders, where their hand routes are mounted (DOR-4978). */
    sessionLocationDeps?: SessionLocationDeps;
  }
}

/** The deps, or a fault: the domain is composed only with them. */
function depsOf(deps: CapabilityDeps): SessionLocationDeps {
  if (!deps.sessionLocationDeps) throw new Error('Saved chat folders are unavailable.');
  return deps.sessionLocationDeps;
}

/** The person bar's words, as the saved-folder routes say them (`routes/session-person-birth.ts`). */
export const SESSION_LOCATION_PERSON_COPY: PersonBarCopy = {
  code: 'person_only',
  subject: 'chat folders',
  agent: 'Only a person can choose a chat folder.',
};

/** Every sentence the read refuses with, as the hand route said it. */
const SAYS = {
  missing: 'Chat folder not found.',
  crossSite: PERSON_BAR_CROSS_SITE,
} as const;

/** The read's tool codes, each with the hand route's problem code and sentence. */
export const SESSION_LOCATION_TOOL_REFUSALS: Readonly<
  Record<string, { readonly code: ProblemCode; readonly detail: string }>
> = {
  SESSION_LOCATION_NOT_FOUND: { code: 'not_found', detail: SAYS.missing },
  SESSION_LOCATION_CROSS_SITE: { code: 'person_only', detail: SAYS.crossSite },
};

/** The boundary's refusal as the file doors' codes, with their problems (`capability-refusals.ts`). */
function boundaryRefusal(err: BoundaryError): CapabilityToolError {
  const code =
    err.code === 'NULL_BYTE'
      ? 'PATH_NULL_BYTE'
      : err.code === 'OUTSIDE_BOUNDARY'
        ? 'PATH_OUTSIDE_BOUNDARY'
        : 'FOLDER_NOT_READABLE';
  return new CapabilityToolError({ code, error: err.message });
}

/** `session-locations.get`: the folder one of the caller's saved references names. */
export const getSessionLocationCapability = defineCapability({
  id: 'session-locations.get',
  title: 'Read a saved chat folder',
  description:
    'The folder one of your saved chat folder references names, checked against the folders ' +
    'DorkOS may use on every read. Someone else’s reference and an unknown one both answer 404. ' +
    'Only a person; a request from another site’s page is refused.',
  tier: 'observe',
  area: null,
  areaNote: 'a person’s own saved chat folders; an agent is refused',
  input: z.object({ id: z.string().describe('The saved folder’s opaque reference.') }),
  output: z.object({ cwd: z.string().describe('The folder, inside the boundary.') }),
  surfaces: {
    http: {
      method: 'get',
      path: '/api/session-locations/{id}',
      audience: 'person',
      callerBar: 'person',
      personCopy: SESSION_LOCATION_PERSON_COPY,
    },
  },
  httpErrors: {
    404: { description: '`not_found`: no saved folder of yours has that reference.' },
  },
  invoke: async (deps, { id }, context) => {
    // The hand route refused another site's page before anything else it checked.
    if (context.request?.sameSiteRequest !== true) {
      throw new CapabilityToolError({ code: 'SESSION_LOCATION_CROSS_SITE', error: SAYS.crossSite });
    }
    const missing = () =>
      new CapabilityToolError({ code: 'SESSION_LOCATION_NOT_FOUND', error: SAYS.missing });
    if (!z.uuid().safeParse(id).success) throw missing();
    const { store, ownerAccountId } = depsOf(deps);
    const location = store.owned(id, context.userId ?? ownerAccountId() ?? 'local');
    if (!location) throw missing();
    try {
      // Revalidate on every read: boundary changes and symlink retargets cannot widen access.
      return { cwd: await validateBoundaryOrDorkHome(location.cwd) };
    } catch (err) {
      if (err instanceof BoundaryError) throw boundaryRefusal(err);
      throw err;
    }
  },
});

/** The saved-folder read, where its hand routes are mounted. */
export const sessionLocationDomain: CapabilityDomain = {
  name: 'session-locations',
  assertDeps: depsOf,
  capabilities: [getSessionLocationCapability],
};
