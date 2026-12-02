/**
 * Ordinary authenticated operator recovery: content/path/authority never come from this body.
 * Who may ask is the document channel's one caller function (`DocChannelHttp.actor`), at the
 * route's access, exactly as for the other document routes: only the operator it answers
 * reaches the writer.
 */
import { Hono, type Context } from 'hono';
import {
  DocChannelNotFoundError,
  disclosableRefusalReason,
} from '../../services/canvas/doc-channel/authorization.js';
import { logger } from '../../lib/logger.js';
import { z } from 'zod';
import {
  FileSaveRecoverBodySchema,
  FileSaveRecoveryLookupSchema,
} from '@dorkos/shared/file-save/recovery';
import type { ApiEnv } from '../../http/api-chain.js';
import { honoRequestFacts, type RequestFacts } from '../../http/request-facts.js';
import type { DocChannelHttpSource } from '../canvas-doc-events.js';
import type { DocChannelAccess } from '../../services/canvas/doc-channel/http-composition.js';
import type { DocumentFileSaveCaller } from '../../services/canvas/doc-channel/writes/document-file-save.js';
import { problem, readJsonBody } from '@dorkos/http-kit';
import { readQuery } from '../../http/request-query.js';
import {
  discoverOriginalDocumentFileSaves,
  recoverOriginalDocumentFileSave,
  type InstallationFileWrites,
} from '../../services/canvas/doc-channel/writes/installation-file-writes.js';
import { REFUSED_BECAUSE } from '../../services/core/directory/file-refusals.js';

/**
 * Whether the document channel's caller function answers the operator. An agent token that
 * does not verify is refused as any other caller that is not the operator, as these routes
 * always answered it; a write with no person session keeps its own refusal, so the app asks
 * for the password.
 */
function isOperator(
  deps: NonNullable<ReturnType<DocChannelHttpSource>>,
  facts: RequestFacts,
  access: DocChannelAccess
): boolean {
  try {
    return deps.actor(facts, access).principal.claims.kind === 'operator';
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'AGENT_IDENTITY_UNVERIFIED') return false;
    throw error;
  }
}

/**
 * The recovery routes over the document channel the server composition supplies.
 *
 * @param source - The document channel, read per request; without its writer the routes answer 503.
 */
export function createFileSaveRecoveryRoutes(source: DocChannelHttpSource) {
  const router = new Hono<ApiEnv>();
  /**
   * The writer, once the caller is the operator at this access. The writer is then handed no
   * credential at all, as `files.save` hands it one after the mount's person bar: the door
   * decided who is asking, and the writer never decides it a second way.
   */
  const operatorWrites = (c: Context<ApiEnv>, access: DocChannelAccess) => {
    const deps = source();
    const writes: InstallationFileWrites | undefined = deps?.fileWrites;
    if (deps && writes && !isOperator(deps, honoRequestFacts(c), access))
      throw new DocChannelNotFoundError({ reason: 'not_operator' });
    const caller: DocumentFileSaveCaller = { headers: {} };
    return { owner: writes, caller };
  };
  const documentId = (value: unknown) => z.string().min(1).max(200).parse(value);
  /**
   * Answer a refusal as a problem: a fixed sentence per case, and for a 404 a
   * sentence naming which check refused when the owner may know (DOR-4442).
   * Never a path; anything else stays in the log.
   */
  const failure = (c: Context<ApiEnv>, error: unknown): Response => {
    if (error instanceof z.ZodError)
      return problem(c, 'invalid_request', { detail: 'That save recovery request isn’t valid.' });
    const refusal = (error as { code?: unknown; status?: unknown } | null) ?? undefined;
    if (refusal?.code === 'PERSON_SESSION_REQUIRED')
      return problem(c, 'person_session_required', {
        detail: 'Enter your password to confirm it’s you, then try again.',
      });
    if (error instanceof DocChannelNotFoundError) {
      logger.info('[file-saves] a document save check refused', { reason: error.reason ?? null });
      const reason = disclosableRefusalReason(error);
      return problem(c, 'not_found', {
        detail: reason ? REFUSED_BECAUSE[reason] : 'The document save evidence is not available.',
      });
    }
    if (error !== undefined) logger.warn('[file-saves] save evidence failed', { error });
    return problem(c, 'temporarily_unavailable', {
      detail: 'Save evidence isn’t available right now. Try again soon.',
    });
  };
  router.get('/:id/file-saves', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      if (Object.keys(readQuery(c)).length) throw new z.ZodError([]);
      const { owner, caller } = operatorWrites(c, 'read');
      if (!owner) return failure(c, undefined);
      return c.json(
        await discoverOriginalDocumentFileSaves(owner, documentId(c.req.param('id')), caller)
      );
    } catch (error) {
      return failure(c, error);
    }
  });
  router.post('/:id/file-saves/:eventId/recover', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      if (Object.keys(readQuery(c)).length) throw new z.ZodError([]);
      const body = FileSaveRecoverBodySchema.parse(readJsonBody(c));
      const lookup = FileSaveRecoveryLookupSchema.parse({
        ...body,
        documentId: documentId(c.req.param('id')),
        eventId: c.req.param('eventId'),
      });
      const { owner, caller } = operatorWrites(c, 'write');
      if (!owner) return failure(c, undefined);
      return c.json(await recoverOriginalDocumentFileSave(owner, lookup, caller));
    } catch (error) {
      return failure(c, error);
    }
  });
  return router;
}
