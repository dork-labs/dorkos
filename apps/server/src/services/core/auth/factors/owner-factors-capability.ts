/**
 * The owner's sign-in checks, read, as the capability the mount serves on
 * `GET /api/owner-factors` (DOR-3647, DOR-4978). Adding and removing one stay hand routes
 * (`routes/owner-factors.ts`).
 *
 * **The owner in person** (`http.callerBar: 'front-door'`, subject `sign-in checks`,
 * `lib/http/front-door-bar.ts`): never the network, an agent, an API key or an approval token, and
 * a signed-in session is asked for after that, on the REST path and on `/invoke` alike. Whose
 * checks they are is read here from the server's own record of the owner, never from the call.
 *
 * Every answer from the bar on is `no-store` (`http.noStore`), as the group's own middleware made
 * the hand route's. The answer never holds a secret or a key, and a failure's own words never reach
 * the log.
 *
 * @module services/core/auth/factors/owner-factors-capability
 */
import { z } from 'zod';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';
import { QUIET_FAILURE_ERRORS, quietly } from '../../../../lib/http/quiet-failure.js';
import { listOwnerFactors, readFactorOwner } from './owner-factors.js';
import { everHadRemoteFactor, worksFromOtherDevices } from './owner-passkeys.js';

/** One sign-in check, as the app shows it. Never the secret itself. */
const OwnerFactorSchema = z.object({
  id: z.string(),
  kind: z.enum(['totp', 'passkey']),
  label: z.string(),
  host: z.string().optional(),
  addedAt: z.string(),
  lastUsedAt: z.string().optional(),
  worksFromAway: z.boolean(),
});

/** `owner-factors.list`: the passkeys and authenticator apps the owner set up. */
const listOwnerFactorsCapability = defineCapability({
  id: 'owner-factors.list',
  title: 'Your sign-in checks',
  description:
    'The passkeys and authenticator apps that prove a sign-in from another device, each saying ' +
    'whether it works from one. Never a secret or a key. Only the owner, signed in, using the ' +
    'app. Sent `no-store`.',
  tier: 'observe',
  area: null,
  areaNote: 'the owner’s own sign-in; no agent can call it',
  input: z.object({}),
  output: z.object({ factors: z.array(OwnerFactorSchema), everHadAway: z.boolean() }),
  surfaces: {
    http: {
      method: 'get',
      path: '/api/owner-factors',
      noStore: true,
      audience: 'person',
      callerBar: 'front-door',
      frontDoorSubject: 'sign-in checks',
    },
  },
  httpErrors: {
    ...QUIET_FAILURE_ERRORS,
    403: {
      description:
        'Not the owner, in the app, at the computer DorkOS runs on or signed in over https ' +
        '(`operator_only`), or not signed in as the owner (`owner_only`).',
    },
  },
  invoke: async () =>
    quietly('owner-factors.list', () => {
      const owner = readFactorOwner();
      if (!owner) {
        // The owner went away since the bar let them in (`remote/doors/front-door-refusals.ts`).
        throw new CapabilityToolError({
          code: 'SIGN_IN_CHECKS_OWNER_ONLY',
          error: 'Open DorkOS to change sign-in checks.',
        });
      }
      return {
        factors: listOwnerFactors(owner.id, worksFromOtherDevices),
        everHadAway: everHadRemoteFactor(owner.id),
      };
    }),
});

/** The owner's sign-in checks, served on `/api/owner-factors` by the mount. */
export const ownerFactorsDomain: CapabilityDomain = {
  name: 'owner-factors',
  capabilities: [listOwnerFactorsCapability],
};
