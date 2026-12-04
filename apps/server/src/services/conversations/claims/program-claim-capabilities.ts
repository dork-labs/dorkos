/**
 * A program's claims on work (DOR-5463): `work-claims.create_program_claim`,
 * `work-claims.delete_program_claim` and `work-claims.list_program_claims`, on
 * `/api/program-claims` (the release takes `?ref=`) and `/invoke` (`dorkos call`). A session outside
 * DorkOS, holding its own API key, claims a ticket or pull request before it
 * starts, so the owner's other programs see it is taken.
 *
 * **Who may call.** Only a program: each door declares the `program` caller
 * bar, which admits a call only when `context.caller` names a program (a
 * verified per-user key, set by the server's one caller builder, frozen). A
 * person in the app, an agent, an approval retry and a browser session are
 * refused by the bar, before the input is read. The handler reads the holder
 * from `context.caller` and nothing else: the input names only the item, so a
 * program can never claim as a chat or as another program.
 *
 * **No MCP surface.** Agents claim through their chats (`work_claim`). The
 * outside MCP server sets `context.caller` only from a later step of the send
 * work (spec `send-to-an-agent` item 10, D11), so a door here would see no
 * program there.
 *
 * @module services/conversations/claims/program-claim-capabilities
 */
import { PageQuerySchema } from '@dorkos/shared/paging';
import {
  ProgramClaimCreatedSchema,
  ProgramClaimCreateInputSchema,
  ProgramClaimDeleteInputSchema,
  ProgramClaimListPageSchema,
} from '@dorkos/shared/program-schemas';
import { parseWorkItemRef } from '@dorkos/shared/work-graph-reads';
import { z } from 'zod';

import type { HttpSurface } from '@dorkos/shared/capabilities';
import type { CapabilityHandlerContext } from '../../core/capabilities/index.js';
import {
  defineCapability,
  invalidCursor,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import { keysetPage } from '../../../lib/paging/keyset-page.js';
import type { ProgramClaimHolder, ProgramClaimService } from './program-claim-service.js';
import { claimHeld, notYours, programClaimNotFound } from './program-claim-refusals.js';

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** A program's claims on work (DOR-5463). */
    programClaimDeps?: {
      service: Pick<ProgramClaimService, 'claim' | 'release' | 'list'>;
    };
  }
}

function requireDeps(deps: CapabilityDeps) {
  if (!deps.programClaimDeps) throw new Error('Program claims are unavailable.');
  return deps.programClaimDeps;
}

/**
 * The program behind this call, from `context.caller`. The `program` bar let
 * only a program through, so anything else is a wiring bug, not a caller to
 * refuse.
 */
function holderOf(context: CapabilityHandlerContext): ProgramClaimHolder {
  const caller = context.caller;
  if (caller?.kind !== 'program') throw new Error('A program claim ran without the program bar.');
  return { accountId: caller.accountId, keyId: caller.keyId };
}

/** The work item a ref names; the input schema already refused anything else. */
function itemOf(ref: string) {
  const item = parseWorkItemRef(ref);
  if (!item) throw new Error('A program claim ref passed its schema and still names no item.');
  return item;
}

/** A program's door: the bar, no audience, no network mode. */
function door(method: HttpSurface['method'], path: string, success?: 204): HttpSurface {
  return {
    method,
    path,
    stability: 'preview',
    callerBar: 'program',
    ...(success ? { success } : {}),
  };
}

const AREA_NOTE = 'a claim is advisory, and only ever the calling program’s own';

const createProgramClaim = defineCapability({
  id: 'work-claims.create_program_claim',
  title: 'Claim work as a program',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  description:
    'Claim a ticket or pull request for this program before you start it, so the owner’s other ' +
    'programs see it is taken. Only a program, by its own API key, may call. Another of the ' +
    'owner’s programs holding it is refused (409 claim_held), naming no one. A chat holding it ' +
    'never blocks you: `others` lists who else holds it, as a chat or a program key and the ' +
    'day it began. A chat matches only a ticket or a pull request written `PR #42`: a chat’s ' +
    '`owner/repo#42` key is a free key and never matches. A claim lapses two hours after this program’s last call (any call DorkOS ' +
    'verifies renews it); `lapsesAt` says when. Claim again to renew, or to change the note. ' +
    'The note is shown only to the owner. Claiming again without a note keeps it; an empty ' +
    'note clears it.',
  input: ProgramClaimCreateInputSchema,
  output: ProgramClaimCreatedSchema,
  surfaces: { http: door('post', '/api/program-claims') },
  invoke: async (deps, input, context) => {
    const result = requireDeps(deps).service.claim(
      holderOf(context),
      itemOf(input.ref),
      input.note
    );
    if (!result.ok) throw claimHeld();
    return { renewed: result.renewed, claim: result.claim, others: result.others };
  },
});

const deleteProgramClaim = defineCapability({
  id: 'work-claims.delete_program_claim',
  title: 'Release a program’s claim',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  description:
    'Release a ticket or pull request this program claimed, when the work is done. Only the ' +
    'program that holds a claim can release it; a chat’s claim or another program’s is ' +
    'refused (403 forbidden, “That belongs to someone else.”). The ref rides in the query (`?ref=owner%2Frepo%2342`), never the ' +
    'path: Remote Access refuses an encoded `/` in a URL path.',
  input: ProgramClaimDeleteInputSchema,
  // Nothing: the route answers 204 with no body.
  output: z.unknown(),
  // The ref in the query, never the path: a pull request's ref holds a `/`, and Remote Access
  // refuses an encoded `/` in a URL path (DOR-4212, `contributing/api-reference.md`).
  surfaces: { http: door('delete', '/api/program-claims', 204) },
  invoke: async (deps, input, context) => {
    const result = requireDeps(deps).service.release(holderOf(context), itemOf(input.ref));
    if (result.ok) return;
    throw result.code === 'NOT_YOURS' ? notYours() : programClaimNotFound();
  },
});

const listProgramClaims = defineCapability({
  id: 'work-claims.list_program_claims',
  title: 'List a program’s claims',
  tier: 'observe',
  area: null,
  areaNote: 'reading the calling program’s own claims',
  description:
    'The live claims this program holds, newest first, each with when it lapses. Page with ' +
    '`limit` and the returned `nextCursor`, which only this program can use. Who else ' +
    'worked on an item is `work-graph.work_item_chats`.',
  input: PageQuerySchema,
  output: ProgramClaimListPageSchema,
  surfaces: { http: door('get', '/api/program-claims') },
  invoke: async (deps, query, context) => {
    const holder = holderOf(context);
    const page = keysetPage(
      'program-claims',
      requireDeps(deps).service.list(holder),
      (claim) => [claim.claimedAt, claim.ref],
      query,
      invalidCursor,
      `program:${holder.keyId}`
    );
    return { claims: page.items, nextCursor: page.nextCursor };
  },
});

/** A program's claims on work, behind the `program` caller bar. */
export const programClaimDomain: CapabilityDomain = {
  name: 'work-claims',
  assertDeps: requireDeps,
  capabilities: [createProgramClaim, deleteProgramClaim, listProgramClaims],
};
