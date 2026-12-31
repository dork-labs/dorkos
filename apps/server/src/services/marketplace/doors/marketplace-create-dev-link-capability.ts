/**
 * Running a package from a folder on this computer on `POST /api/marketplace/dev-links`
 * (DOR-2696), as the capability the mount serves (DOR-4978), with the body, answers and refusals
 * the hand route had.
 *
 * ## A person and an agent get different answers (`callerSplit`)
 *
 * A link runs a folder's code, unreviewed, on every edit. A person waits for "Confirm it's you"
 * (DOR-4355). An agent is decided as `marketplace.link` and always asked at this door, which names
 * no chat, on a card that shows the folder in full.
 *
 * ## Both are bound to what the folder says it runs
 *
 * The folder's description is read when the call is asked about, bound into the card or the hold,
 * and read again as the link is made: a folder that changed is refused (412). A person who sent
 * the preview they read (`expectedChange`) is held to that text instead.
 *
 * @module services/marketplace/doors/marketplace-create-dev-link-capability
 */
import { z } from 'zod';
import { problemBody } from '@dorkos/http-kit';

import {
  CapabilityToolError,
  defineCapability,
  sealHeldState,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import { logger } from '../../../lib/logger.js';
import { DEV_LINK_PATH_MAX, DevLinkError } from '../dev-links/errors.js';
import { confinedProject } from './marketplace-confined-project.js';
import { DevLinkStatusSchema } from './marketplace-door-schemas.js';
import { marketplaceOf } from './marketplace-read-capabilities.js';
import { devLinkFailure, marketplaceRefusal } from './marketplace-refusals.js';
import { WRITE_REFUSALS, writeRefusal } from './marketplace-write-refusals.js';

/**
 * The longest `expectedChange` accepted. Deliberately far above what one card
 * holds, so a folder that runs too much is refused by its own sentence
 * (`dev_link_card_too_long`) rather than a bare validation failure.
 */
const EXPECTED_CHANGE_MAX = 65_536;

const CreateDevLinkInputSchema = z
  .object({
    path: z.string().min(1).max(DEV_LINK_PATH_MAX),
    scope: z.enum(['global', 'project']),
    projectPath: z
      .string()
      .min(1)
      .optional()
      .describe('Required for, and only for, scope project.'),
    replaceInstalled: z.boolean().optional(),
    via: z
      .enum(['app', 'terminal'])
      .optional()
      .describe('Where the person is linking from, for the record. Ignored for an agent.'),
    expectedChange: z
      .string()
      .min(1)
      .max(EXPECTED_CHANGE_MAX)
      .optional()
      .describe(
        "The preview's `change` the person said yes to; a folder that no longer reads the same " +
          'is refused. Ignored for an agent, whose yes is the approval card.'
      ),
  })
  .strict()
  .refine((body) => (body.scope === 'project') === (body.projectPath !== undefined), {
    message: 'projectPath is required for, and only for, scope project',
  });

type CreateDevLinkInput = z.infer<typeof CreateDevLinkInputSchema>;

/** The dev link service, or the 503 that says it is not running here. */
function devLinksOf(deps: CapabilityDeps) {
  const { devLinks } = marketplaceOf(deps);
  if (!devLinks) throw marketplaceRefusal('MARKETPLACE_DEV_LINKS_UNAVAILABLE');
  return devLinks;
}

/** Run the link, or a look at its folder, worded and logged as the hand route did. */
async function orLinkRefusal<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof CapabilityToolError) throw err;
    if (err instanceof DevLinkError) throw devLinkFailure(err);
    logger.error('[Marketplace] Failed to link the folder', err);
    throw writeRefusal(
      problemBody('internal_error', { detail: "Couldn't link the folder. Try again." })
    );
  }
}

/** The link a call asks for, and what its folder says it runs, read now. */
async function linkOf(deps: CapabilityDeps, input: CreateDevLinkInput) {
  const devLinks = devLinksOf(deps);
  // The project first, so a path outside the boundary is refused before anyone is asked.
  const projectPath = await confinedProject(input.projectPath);
  const target = {
    path: input.path,
    scope: input.scope,
    ...(projectPath !== undefined && { projectPath }),
    ...(input.replaceInstalled && { replaceInstalled: true }),
  };
  // A folder that cannot be linked is refused here, with nobody asked.
  return { target, change: await devLinks.describeApproval(target) };
}

/** `marketplace.create_dev_link`: run a package from a folder. */
export const marketplaceCreateDevLinkCapability = defineCapability({
  id: 'marketplace.create_dev_link',
  title: 'Run a package from a folder',
  description:
    "Link a plugin's or skill pack's folder, so edits take effect without reinstalling. A person " +
    "confirms it's them first (`428`). An agent waits for a person to approve a card showing the " +
    'folder in full (202), then sends the same call with the `X-DorkOS-Approval` header; no ' +
    'setting can approve it ahead of time. A folder that changed since is refused (412). An ' +
    'installed copy of the same package is set aside only with `replaceInstalled: true`.',
  tier: 'destructive',
  area: null,
  areaNote: 'decided as `marketplace.link`, which asks every time at this door',
  approvalDisplayFields: ['path', 'projectPath', 'replaceInstalled'],
  input: CreateDevLinkInputSchema,
  output: DevLinkStatusSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/marketplace/dev-links',
      stability: 'stable',
      precheck: 'marketplace',
      success: 201,
      stepUp: { kind: 'setting', subject: 'which code runs here' },
    },
  },
  httpErrors: {
    400: {
      description: '`invalid_request`: not linkable (`detail` says why), or a malformed body.',
      ...WRITE_REFUSALS,
    },
    403: {
      description:
        'Refused by the permission check, or `forbidden`/`outside_boundary`: outside the ' +
        'folders DorkOS may use.',
    },
    409: { description: '`conflict`: the slot or name is taken.' },
    412: { description: '`precondition_failed`: the folder changed after it was approved.' },
    500: { description: '`internal_error`: the folder could not be linked.' },
    503: { description: '`temporarily_unavailable`: dev links are not running here.' },
  },
  callerSplit: {
    person: 'held',
    gateAs: (deps, input) =>
      orLinkRefusal(async () => {
        const { change } = await linkOf(deps, input);
        // What the caller sent, in that capability's own shape, plus the description, so an
        // approval given on one works on the other.
        const { path, projectPath, replaceInstalled } = input;
        const asLink = {
          path,
          ...(projectPath !== undefined && { projectPath }),
          ...(replaceInstalled !== undefined && { replaceInstalled }),
        };
        return [{ id: 'marketplace.link', input: asLink, change }];
      }),
  },
  stepUpHold: {
    action: 'marketplace.install',
    statement: (deps, input) =>
      orLinkRefusal(async () => {
        const { target, change } = await linkOf(deps, input);
        return {
          target: input.path,
          input: {
            ...target,
            via: input.via ?? 'app',
            expectedChange: input.expectedChange ?? change,
          },
          reason: `Run code from the folder ${input.path}.`,
          heldState: change,
        };
      }),
  },
  invoke: (deps, input, context) =>
    orLinkRefusal(async () => {
      const devLinks = devLinksOf(deps);
      const { target, change } = await linkOf(deps, input);
      if (context.callerSplit?.side !== 'person') {
        // The text the card showed, which the gate just honoured. Nothing the caller sent
        // replaces it.
        if (context.approvedChange === undefined) throw new Error('A link ran with no approval.');
        return devLinks.link({
          ...target,
          via: 'agent-card',
          expectedChange: context.approvedChange,
        });
      }
      if (!context.personConfirmedIt) throw new Error('A link ran with no confirmation.');
      // The folder the sheet was about, unless the person sent the text they read.
      if (input.expectedChange === undefined && sealHeldState(change) !== context.heldState) {
        throw devLinkFailure(
          new DevLinkError('dev_link_changed', 409, 'The folder changed after you approved it.')
        );
      }
      return devLinks.link({
        ...target,
        via: input.via ?? 'app',
        expectedChange: input.expectedChange ?? change,
      });
    }),
});
