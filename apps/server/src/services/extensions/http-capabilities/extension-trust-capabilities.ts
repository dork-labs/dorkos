/**
 * Trusting, or no longer trusting, a code source (spec `flow-multiproject`
 * §9.3, V9, N11, D14), served by the capability mount (DOR-4978, once hand
 * routes):
 *
 * | Capability                         | Path                                     |
 * | ---------------------------------- | ---------------------------------------- |
 * | `extensions.trust_source`          | `POST /api/extensions/trusted-sources`   |
 * | `extensions.stop_trusting_source`  | `DELETE /api/extensions/trusted-sources` |
 *
 * Trusting code from a source not yet trusted is one of the asks only a person
 * answers, and which sources DorkOS trusts is a package source setting, so only
 * the owner at the front door changes it (DOR-2969). Both run the `front-door`
 * caller bar for `which sources DorkOS trusts` (`lib/http/front-door-bar.ts`):
 * the person bar in these routes' words, then the front-door check, before the
 * input is read. Trusting also waits for "Confirm it's you" through the hand
 * route's own helper (`runFrontDoorWrite`); stopping is immediate. No MCP
 * surface and no `ExtensionAPI` member reaches either.
 *
 * The residual is the one invariant 9 names: with login off a local caller that
 * sends no agent header passes, and an approved extension's own browser code
 * shares the app page.
 *
 * @module services/extensions/http-capabilities/extension-trust-capabilities
 */
import { z } from 'zod';
import {
  TrustedSourceRequestSchema,
  TrustedSourcesResponseSchema,
} from '@dorkos/shared/extension-approval-schemas';

import {
  CapabilityToolError,
  defineCapability,
  ownRefusals,
} from '../../core/capabilities/capability-definition.js';
import { personActivityActor } from '../../record/activity/activity-actor.js';
import { normalizeTrustedSource } from '../../marketplace/lib/trusted-source.js';
import { logger } from '../../../lib/logger.js';
import {
  readyExtensionPersonDeps,
  type ExtensionPersonDeps,
} from './extension-person-capabilities.js';

/** Why these need no permission area. */
const AREA_NOTE = 'the owner trusts a code source in person; no agent can call it';

/**
 * The source, in the one spelling DorkOS trusts by, so what is held, written
 * and named in a refusal is that `owner/repo`. Anything else fails the input.
 */
const input = z.object({
  source: TrustedSourceRequestSchema.shape.source
    .overwrite((source) => normalizeTrustedSource(source) ?? '')
    .min(1)
    .describe('The source, like `owner/repo` or its GitHub address.'),
});

/** Every trusted source now, as both writes answer it. */
const trustedNow = (deps: ExtensionPersonDeps) => ({
  sources: [...(deps.trustedSources?.() ?? [])],
});

const trustRefusals = ownRefusals({
  SOURCE_UNPROVEN: {
    status: 409,
    code: 'conflict',
    detail: 'Nothing from {source} is installed yet, so there’s nothing to trust.',
    when: 'nothing installed provably comes from that source',
  },
  SOURCE_TRUST_FAILED: {
    status: 500,
    code: 'internal_error',
    detail: 'Couldn’t trust that source. Try again.',
    when: 'the source could not be trusted; try again',
  },
});

/** `extensions.trust_source`: trust every extension that provably comes from a source. */
const trustSourceCapability = defineCapability({
  id: 'extensions.trust_source',
  title: 'Trust every extension from a source',
  description:
    'Answers "Next time, trust everything from <source>?" with yes. Only a source that some ' +
    'installed copy provably comes from can be trusted. It waits until the owner confirms it’s ' +
    'them. Only the app’s own screens call this; there is no MCP tool or extension API for it.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input,
  output: TrustedSourcesResponseSchema,
  httpErrors: trustRefusals.httpErrors,
  stepUpHold: {
    action: 'extensions.trust-source',
    statement: async (deps, { source }) => {
      // On `/invoke` nothing waited for the first extension scan yet; the path's own gate did.
      await readyExtensionPersonDeps(deps);
      return { target: source, input: { source }, reason: `Trust extensions from ${source}.` };
    },
  },
  surfaces: {
    http: {
      method: 'post',
      path: '/api/extensions/trusted-sources',
      audience: 'person',
      callerBar: 'front-door',
      frontDoorSubject: 'which sources DorkOS trusts',
      inputRefusal: { detail: 'Send the source to trust, like owner/repo.' },
      stepUp: { kind: 'setting', subject: 'which sources DorkOS trusts' },
    },
  },
  invoke: async (deps, { source }) => {
    const ready = await readyExtensionPersonDeps(deps);
    try {
      const result = await ready.manager.trustSource(source);
      if (result === 'unproven') throw trustRefusals.refuse('SOURCE_UNPROVEN');
      if (result === 'added') {
        await ready.activity?.emit({
          ...personActivityActor(),
          category: 'config',
          eventType: 'config.extension_updated',
          resourceType: 'extension',
          resourceId: source,
          resourceLabel: source,
          summary: `Trusted every extension from ${source}`,
        });
      }
      return trustedNow(ready);
    } catch (error) {
      if (error instanceof CapabilityToolError) throw error;
      logger.error('[Extensions] Failed to trust a source', error);
      throw trustRefusals.refuse('SOURCE_TRUST_FAILED');
    }
  },
});

const stopRefusals = ownRefusals({
  SOURCE_NOT_TRUSTED: {
    status: 404,
    code: 'not_found',
    detail: '{source} isn’t a trusted source.',
    when: 'that source is not trusted',
  },
  SOURCE_STOP_FAILED: {
    status: 500,
    code: 'internal_error',
    detail: 'Couldn’t stop trusting that source. Try again.',
    when: 'the source could not be dropped; try again',
  },
});

/** `extensions.stop_trusting_source`: stop trusting a source, at once. */
const stopTrustingSourceCapability = defineCapability({
  id: 'extensions.stop_trusting_source',
  title: 'Stop trusting a source',
  description:
    'Extensions from the source that are turned on stay on exactly as they are: each gets its ' +
    'own approval, pinned to that copy. A newer copy or a new extension from the source waits ' +
    'for a person again. The same bar as trusting applies.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input,
  output: TrustedSourcesResponseSchema,
  httpErrors: stopRefusals.httpErrors,
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/extensions/trusted-sources',
      deleteBody: true,
      audience: 'person',
      callerBar: 'front-door',
      frontDoorSubject: 'which sources DorkOS trusts',
      inputRefusal: { detail: 'Send the source to stop trusting, like owner/repo.' },
    },
  },
  invoke: async (deps, { source }) => {
    const ready = await readyExtensionPersonDeps(deps);
    try {
      if (!(await ready.manager.untrustSource(source))) {
        throw stopRefusals.refuse('SOURCE_NOT_TRUSTED');
      }
      await ready.activity?.emit({
        ...personActivityActor(),
        category: 'config',
        eventType: 'config.extension_updated',
        resourceType: 'extension',
        resourceId: source,
        resourceLabel: source,
        summary: `Stopped trusting every extension from ${source}`,
      });
      return trustedNow(ready);
    } catch (error) {
      if (error instanceof CapabilityToolError) throw error;
      logger.error('[Extensions] Failed to stop trusting a source', error);
      throw stopRefusals.refuse('SOURCE_STOP_FAILED');
    }
  },
});

/** Trusting and no longer trusting a source, served on `/api/extensions/trusted-sources`. */
export const extensionTrustCapabilities = [
  trustSourceCapability,
  stopTrustingSourceCapability,
] as const;
