/**
 * Installing a package on `POST /api/marketplace/packages/{name}/install`, as the capability the
 * mount serves (DOR-4978), with the body, answers and refusals the hand route had.
 *
 * ## A person and an agent get different answers (`callerSplit`)
 *
 * An install brings new code. The person waits for "Confirm it's you" (DOR-4355) and an agent for
 * the approval card (`marketplace-agent-install-card.ts`), decided first as `marketplace.install`,
 * so its stored permission and its earlier approvals still count. By id a person is held the same
 * way; with no owner yet there is no password to ask for, so by id a card is raised.
 *
 * ## Both are bound to the same content
 *
 * The preview, the ask and the install are separate fetches. So the hold is bound to the files and
 * type the server fetched when it asked (`heldState`), as the card is, and the installer refuses a
 * package that came through different (412) before it writes anything.
 *
 * @module services/marketplace/doors/marketplace-install-capability
 */
import { z } from 'zod';

import { defineCapability, sealHeldState } from '../../core/capabilities/capability-definition.js';
import type { ApprovedPackage } from '../consent/global-plugin-consent.js';
import { packageContentHash } from '../lib/content-hash.js';
import { DisclosedEffectsSchema } from '../preview/disclosed-effects.js';
import type { InstallRequest } from '../types.js';
import { askAboutAgentInstall } from './marketplace-agent-install-card.js';
import { confinedProject } from './marketplace-confined-project.js';
import { InstallResultSchema } from './marketplace-door-schemas.js';
import { PACKAGE_BODY_FIELD, packageCall, packageWriteInput } from './marketplace-package-input.js';
import { InstallCardSchema } from './marketplace-package-schemas.js';
import { marketplaceOf } from './marketplace-read-capabilities.js';
import { orWriteRefusal, WRITE_REFUSALS } from './marketplace-write-refusals.js';

/** What an install takes; a preview takes the same (`marketplace-preview-capability.ts`). */
export const InstallInputSchema = packageWriteInput({
  marketplace: z.string().optional(),
  source: z.string().optional(),
  force: z.boolean().optional(),
  yes: z.boolean().optional(),
  projectPath: z.string().optional(),
  approvedDisclosure: DisclosedEffectsSchema.optional().describe(
    "The preview's `disclosed`, sent back untouched. The install refuses a package that now " +
      'runs anything else (412 `precondition_failed`).'
  ),
  approvedContentHash: z
    .string()
    .min(1)
    .optional()
    .describe(
      "The preview's `contentHash`. A global package that runs anything loads into sessions " +
        'only when its installed files hash the same.'
    ),
  confirmationToken: z
    .string()
    .min(1)
    .optional()
    .describe("The token an agent's earlier 202 carried, once a person approved."),
});

type InstallInput = ReturnType<typeof installCall>;

/** The call, flat. */
const installCall = (input: z.infer<typeof InstallInputSchema>) => packageCall(input);

/** The failure's log line, as the hand route wrote it. */
const whatFailed = (name: string) => `install package ${name}`;

/** The files and type an install is bound to, as one text. */
const contentOf = (contentHash: string | undefined, type: string) =>
  JSON.stringify([contentHash ?? null, type]);

/**
 * What a person said they were shown: the consent to record, when they sent both halves, and the
 * request the installer is held to.
 */
function personInstall(
  input: InstallInput,
  projectPath: string | undefined
): { approved: ApprovedPackage | undefined; request: InstallRequest } {
  const { approvedDisclosure, approvedContentHash, confirmationToken: _unused, ...rest } = input;
  return {
    approved:
      approvedDisclosure && approvedContentHash
        ? { disclosed: approvedDisclosure, contentHash: approvedContentHash }
        : undefined,
    request: {
      ...rest,
      ...(approvedDisclosure !== undefined && { approvedDisclosure }),
      ...(projectPath !== undefined && { projectPath }),
    },
  };
}

/** `marketplace.install_package`: install a marketplace package. */
export const marketplaceInstallPackageCapability = defineCapability({
  id: 'marketplace.install_package',
  title: 'Install a marketplace package',
  description:
    'Install a package from a configured marketplace, a source or a folder. A person confirms ' +
    "it's them first (`428`). An agent's global install that runs things on its own, or replaces " +
    'a global package, and any agent package, wait for a person to approve the card (`202 ' +
    'requires_confirmation`): send the same call again with its `confirmationToken`. Both are ' +
    'held to the files the server fetched when it asked (412 `precondition_failed` when they ' +
    'changed). Send the options, even as an empty object: a call with none is refused.',
  tier: 'act',
  area: null,
  areaNote: 'decided as `marketplace.install`, whose permission area it keeps',
  input: InstallInputSchema,
  output: z.union([InstallResultSchema, InstallCardSchema]),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/marketplace/packages/{name}/install',
      bodyField: PACKAGE_BODY_FIELD,
      stability: 'stable',
      precheck: 'marketplace',
      successes: [200, 202],
      stepUp: { kind: 'setting', subject: 'which code runs here' },
    },
  },
  httpErrors: {
    400: {
      description:
        '`invalid_request`: a body that fails its checks, or an invalid package (`errors` and ' +
        '`codes` say what failed).',
      ...WRITE_REFUSALS,
    },
    403: {
      description:
        '`declined` (a person said no), `outside_boundary`, or the permission check’s refusal.',
    },
    404: { description: '`not_found`: marketplace or package not found.' },
    409: { description: '`conflict`: blocked by the packages listed in `conflicts`.' },
    412: {
      description:
        '`precondition_failed`: the package now runs something else, or its files changed.',
    },
    500: { description: '`internal_error`: the install failed.' },
    502: { description: "`upstream_unavailable`: the package's repository did not answer." },
  },
  callerSplit: {
    person: 'held',
    gateAs: (_deps, { name, options: { marketplace, projectPath } }) =>
      orWriteRefusal(whatFailed(name), async () => {
        // A project outside the boundary is refused before anyone is asked.
        await confinedProject(projectPath);
        const input = {
          name,
          ...(marketplace !== undefined && { marketplace }),
          ...(projectPath !== undefined && { projectPath }),
        };
        return [{ id: 'marketplace.install', input }];
      }),
  },
  stepUpHold: {
    action: 'marketplace.install',
    statement: (deps, sent, call) =>
      orWriteRefusal(whatFailed(sent.name), async () => {
        const input = installCall(sent);
        const { installer } = marketplaceOf(deps);
        const { approved, request } = personInstall(
          input,
          await confinedProject(input.projectPath)
        );
        const statement = {
          target: input.name,
          input: {
            ...request,
            ...(approved !== undefined && { consentContentHash: approved.contentHash }),
          },
          reason: `Install ${input.name}, which can run new code here.`,
        };
        // Nothing is fetched for a caller the front-door bar refuses next, or with no owner to ask.
        if (call.callerSplit?.noOwner || !call.request?.frontDoorOwner) return statement;
        const staged = await installer.preview(request);
        const contentHash = await packageContentHash(staged.packagePath);
        return { ...statement, heldState: contentOf(contentHash, staged.manifest.type) };
      }),
  },
  invoke: (deps, sent, context) =>
    orWriteRefusal(whatFailed(sent.name), async () => {
      const input = installCall(sent);
      const market = marketplaceOf(deps);
      const { callerSplit: split, heldState } = context;
      const projectPath = await confinedProject(input.projectPath);
      const global = projectPath === undefined;
      let { approved, request } = personInstall(input, projectPath);
      let confirmedHash: string | undefined;
      if (split?.side === 'person') {
        if (!context.personConfirmedIt) throw new Error('An install ran with no confirmation.');
        if (!split.noOwner) {
          // Exactly the files and type the hold was bound to; a hold bound to none matches nothing.
          request.stillAsHeld = (contentHash, type) =>
            contentHash !== undefined &&
            heldState !== undefined &&
            sealHeldState(contentOf(contentHash, type)) === heldState;
          if (!global) confirmedHash = approved?.contentHash;
        }
      } else {
        // An agent's global install can load into every session, and an agent package lands in a
        // folder whose sessions run its skills: both wait on a card (DOR-2306, DOR-2325).
        const { approvedDisclosure: shown, ...asked } = request;
        const answer = await askAboutAgentInstall(market, {
          request: asked,
          token: input.confirmationToken,
          identity: context.identity,
          everyTime: split?.asksEveryTime === true,
        });
        if ('waiting' in answer) {
          context.httpAnswer?.status(202);
          return answer.waiting;
        }
        // Held to what the preview fetched, card or not: the install is a second fetch, and a
        // source that serves something else to it is refused before anything lands (DOR-2325).
        const heldTo = 'unasked' in answer ? shown : answer.previewed;
        approved = 'unasked' in answer ? undefined : answer.approved;
        request = {
          ...asked,
          ...(heldTo !== undefined && { approvedDisclosure: heldTo }),
          approvedContentHash: answer.contentHash,
          approvedPackageType: answer.packageType,
        };
      }
      const result =
        confirmedHash === undefined
          ? await market.installer.install(request)
          : await market.installer.install(request, {
              kind: 'owner-step-up',
              contentHash: confirmedHash,
            });
      // After the install landed, never before: a failed install records nothing.
      await market.consent.settle(
        { installPath: result.installPath, type: result.type, global },
        approved
      );
      // The RESOLVED manifest name, never the raw `name`: for `./local/path` or `github:user/repo`
      // that is an install identifier, and listeners look up `.dork/plugins/<packageName>` (DOR-264).
      market.onPluginsChanged({
        projectPath: input.projectPath,
        packageName: result.packageName,
        action: 'install',
      });
      return result;
    }),
});
