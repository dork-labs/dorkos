/**
 * The "DorkOS Publish key" setting (spec `publish-and-share` §13, §17): a
 * person sets it in Settings, and it is kept as a credential, never in config.
 *
 * | Capability                 | Path                             |
 * | -------------------------- | -------------------------------- |
 * | `publishing.key_status`    | `GET /api/publishing-key`        |
 * | `publishing.set_key`       | `PUT /api/publishing-key`        |
 * | `publishing.clear_key`     | `DELETE /api/publishing-key`     |
 *
 * **Person-only, every door** (`audience: 'person'`, the person bar), with no
 * MCP surface and no permission area: no agent sees or sets the key. Setting
 * and clearing it also take the front-door bar (the owner, at this computer or
 * over their own encrypted connection), as every credential does. No answer,
 * log or audit row carries the key: the status says only whether one is set.
 *
 * @module services/publishing/publishing-key-capabilities
 */
import { z } from 'zod';
import type { HttpSurface } from '@dorkos/shared/capabilities';
import {
  PublishingKeyInputSchema,
  PublishingKeyStatusSchema,
} from '@dorkos/shared/publishing-schemas';

import {
  CapabilityToolError,
  defineCapability,
} from '../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../core/capabilities/registry.js';
import { publishingDepsOf, type PublishingDeps } from './publishing-deps.js';
import { keyPersonOnly } from './publishing-refusals.js';

/** What the person bar's refusals say on these doors. */
const PERSON_COPY = {
  code: 'person_only',
  subject: 'the DorkOS Publish key',
  agent: 'Agents can’t see or set the DorkOS Publish key. A person sets it in Settings.',
} as const;

/** Why no agent reaches these, for the catalog. */
const PERSON_ONLY_NOTE = 'the account key for DorkOS Publish, a credential; no agent sees it';

/** The person-only door every key capability takes. */
function keyDoor(method: HttpSurface['method'], extra: Partial<HttpSurface> = {}): HttpSurface {
  return {
    method,
    path: '/api/publishing-key',
    stability: 'preview',
    audience: 'person',
    callerBar: 'person',
    personCopy: PERSON_COPY,
    noStore: true,
    ...extra,
  };
}

/** The person, never a key or an agent. */
function requirePerson(context: CapabilityHandlerContext): void {
  if (context.personBar?.caller !== 'person') throw keyPersonOnly();
}

/** The owner, at this computer: a credential is a front-door setting. */
function requireFrontDoor(context: CapabilityHandlerContext): void {
  requirePerson(context);
  if (context.request?.frontDoorOwner) return;
  throw new CapabilityToolError({
    code: 'OPERATOR_ONLY',
    error: 'Set the DorkOS Publish key on the computer DorkOS runs on.',
  });
}

/** Record a key change: never the key. */
function auditKey(publishing: PublishingDeps, context: CapabilityHandlerContext, set: boolean) {
  publishing.audit(context, {
    action: set ? 'publishing.key_set' : 'publishing.key_cleared',
    operation: set ? 'modify' : 'remove',
    target: { type: 'setting', id: 'publishing.key', name: 'DorkOS Publish key' },
    outcome: 'ok',
    change: [{ field: 'publishing.key', redacted: true }],
    visibility: 'admins',
    summary: set ? 'Set the DorkOS Publish key' : 'Removed the DorkOS Publish key',
  });
}

/** `publishing.key_status`: whether a key is set. */
export const publishingKeyStatusCapability = defineCapability({
  id: 'publishing.key_status',
  title: 'See whether a DorkOS Publish key is set',
  description: 'Whether this DorkOS has a key for DorkOS Publish. Never the key. Only a person.',
  tier: 'observe',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z.object({}),
  output: PublishingKeyStatusSchema,
  surfaces: { http: keyDoor('get') },
  invoke: async (deps, _input, context) => {
    requirePerson(context);
    return { keySet: (await publishingDepsOf(deps).keys.read()) !== undefined };
  },
});

/** `publishing.set_key`: keep a key for DorkOS Publish, as a credential. */
export const publishingSetKeyCapability = defineCapability({
  id: 'publishing.set_key',
  title: 'Set the DorkOS Publish key',
  description:
    'Keep the account key DorkOS publishes pages with, encrypted on this computer. Only the ' +
    'owner, at this computer. It never comes back out.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: PublishingKeyInputSchema,
  output: PublishingKeyStatusSchema,
  surfaces: { http: keyDoor('put') },
  invoke: async (deps, { key }, context) => {
    requireFrontDoor(context);
    const publishing = publishingDepsOf(deps);
    await publishing.keys.set(key);
    auditKey(publishing, context, true);
    return { keySet: true };
  },
});

/** `publishing.clear_key`: forget the key. */
export const publishingClearKeyCapability = defineCapability({
  id: 'publishing.clear_key',
  title: 'Remove the DorkOS Publish key',
  description: 'Forget the DorkOS Publish key. Pages already published stay up. Only the owner.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z.object({}),
  output: PublishingKeyStatusSchema,
  surfaces: { http: keyDoor('delete') },
  invoke: async (deps, _input, context) => {
    requireFrontDoor(context);
    const publishing = publishingDepsOf(deps);
    await publishing.keys.clear();
    auditKey(publishing, context, false);
    return { keySet: false };
  },
});
