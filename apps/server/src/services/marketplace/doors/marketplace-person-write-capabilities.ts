/**
 * Three marketplace writes that are the person's alone (DOR-4978, ADR
 * 261123-170830), on the paths, inputs, statuses and refusals their hand
 * routes had:
 *
 * - `marketplace.decide_held_back`: allow or refuse a package held back from
 *   every chat, after seeing all it runs;
 * - `marketplace.keep_files`: make the files an update kept, but nothing could
 *   sort, the person's (DOR-2341);
 * - `marketplace.delete_dev_link`: stop running a package from a folder
 *   (DOR-2696).
 *
 * **Only a person** (`http.callerBar: 'decision-authority'`, the subject in
 * `http.decisionSubject`, `lib/http/decision-subject-bar.ts`): the bar for
 * deciding an approval card, before the input is read. With sign-in on, an API
 * key is refused too. A sign-in on the network is refused on both doors: the
 * paths are on the central network list, and the capabilities declare no
 * `network` mode. No MCP tool.
 *
 * **"Confirm it's you"** (`http.stepUp`, DOR-4355) for the two that can let code
 * run here: allowing a held-back package, and keeping files. Refusing a package
 * and unlinking run at once.
 *
 * @module services/marketplace/doors/marketplace-person-write-capabilities
 */
import { z } from 'zod';
import type { HttpSurface } from '@dorkos/shared/capabilities';
import { DevLinkPackageNameSchema } from '@dorkos/shared/marketplace-schemas';

import {
  CapabilityToolError,
  defineCapability,
  sealHeldState,
} from '../../core/capabilities/capability-definition.js';
import { logger } from '../../../lib/logger.js';
import type { MarketplaceMcpDeps } from '../../marketplace-mcp/marketplace-mcp-tools.js';
import {
  decideHeldBackPackage,
  HeldBackDecisionError,
  listHeldBackPackages,
} from '../consent/ask-withheld-global-plugins.js';
import { DevLinkError } from '../dev-links/errors.js';
import { PackageNotInstalledError } from '../flows/uninstall/support.js';
import { KeptFilesChangedError, keepPackageFiles } from '../lib/integrity/keep-files.js';
import { installRootCandidates, locateInstallRoot } from '../lib/locate-install.js';
import { assertPackageName } from '../lib/package-paths.js';
import { DisclosedEffectsSchema } from '../preview/disclosed-effects.js';
import { confinedProject } from './marketplace-confined-project.js';
import { marketplaceOf } from './marketplace-read-capabilities.js';
import { devLinkFailure, marketplaceFailure, marketplaceRefusal } from './marketplace-refusals.js';

/** Why these writes have no permission area: no agent can call them. */
const AREA_NOTE = 'a person’s own decision about what runs here; agents are refused';

/** Who may call, and which hand route's answers they keep. */
const PERSON_WRITE = {
  stability: 'stable',
  precheck: 'marketplace',
  audience: 'person',
  callerBar: 'decision-authority',
} as const satisfies Partial<HttpSurface>;

/** The two of them that can let code run here wait for the owner to confirm it's them. */
const CONFIRMED = {
  stepUp: { kind: 'setting', subject: 'which code runs here' },
} as const satisfies Partial<HttpSurface>;

/** Who is refused, before the input is read. */
const REFUSED = {
  403: {
    description:
      '`operator_only` (an agent) or `person_only` (sign-in is on and this is not a sign-in in the app).',
  },
} as const;

/** What a decision that was not recorded answers: 412 when the package is not as shown, else 500. */
function decisionRefused(name: string, err: unknown): CapabilityToolError {
  if (err instanceof HeldBackDecisionError) {
    logger.info(`[Marketplace] Decision for ${name} not recorded`, { error: err.message });
    return marketplaceRefusal('MARKETPLACE_HELD_BACK_CHANGED');
  }
  logger.error(`[Marketplace] Failed to record a decision for ${name}`, err);
  return marketplaceRefusal('MARKETPLACE_DECISION_NOT_RECORDED');
}

/** `marketplace.decide_held_back`: a person's allow or refuse for a held-back package. */
export const marketplaceDecideHeldBackCapability = defineCapability({
  id: 'marketplace.decide_held_back',
  title: 'Decide on a held-back package',
  description:
    'Record the person’s allow or refuse for a global package held back from chats. The person ' +
    'only: the same bar as deciding an approval card. Send back `effects` and `bindsTo` exactly ' +
    'as `GET /held-back` listed them; a package that changed since is not decided by it. ' +
    'Allowing lets its code run in every chat, so it waits for the owner to confirm it’s ' +
    'them (`428`); refusing is recorded at once. Answers 204.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: z
    .object({
      name: z.string(),
      decision: z.enum(['allow', 'refuse']),
      effects: DisclosedEffectsSchema.describe('What it runs, as the held-back list showed it.'),
      bindsTo: z.string().min(1).describe('What the decision binds, as the list showed it.'),
    })
    .strict(),
  output: z.null(),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/marketplace/held-back/{name}/decision',
      success: 204,
      ...PERSON_WRITE,
      ...CONFIRMED,
      decisionSubject: 'a held-back package',
    },
  },
  httpErrors: {
    ...REFUSED,
    412: {
      description:
        '`precondition_failed`: not held back, unreadable, or changed since it was shown.',
    },
  },
  stepUpHold: {
    action: 'marketplace.install',
    // Refusing keeps it from running, so it is recorded at once.
    when: ({ decision }) => decision === 'allow',
    statement: async (deps, { name, decision, effects, bindsTo }) => {
      const { dorkHome } = marketplaceOf(deps);
      try {
        // A package that is not held back is refused before anyone is asked.
        const held = await listHeldBackPackages(dorkHome, { bindings: false });
        if (!held.some((pkg) => pkg.name === name)) {
          throw new HeldBackDecisionError(`${name} is not held back.`);
        }
      } catch (err) {
        throw decisionRefused(name, err);
      }
      return {
        target: name,
        input: { name, decision, effects, bindsTo },
        reason: `Let ${name} run in every session.`,
      };
    },
  },
  invoke: async (deps, { name, decision, effects, bindsTo }) => {
    const { dorkHome, heldBackCards } = marketplaceOf(deps);
    try {
      if (!heldBackCards) throw new Error('The held-back cards are not wired.');
      await decideHeldBackPackage(dorkHome, name, decision, { effects, bindsTo });
      if (decision === 'allow') await heldBackCards.onGranted();
      return null;
    } catch (err) {
      throw decisionRefused(name, err);
    }
  },
});

/** What the person sends to keep an update's leftover files. */
const KeepFilesInputSchema = z
  .object({
    name: z.string(),
    projectPath: z.string().optional(),
    installRoot: z
      .string()
      .optional()
      .describe('One installation the caller already sees; narrows, never widens, the lookup.'),
    keepKey: z
      .string()
      .min(1)
      .describe('`integrity.unproven.keepKey` from `GET /installed?verify=true`.'),
    review: z
      .object({ effects: DisclosedEffectsSchema, bindsTo: z.string().min(1) })
      .optional()
      .describe('For a held-back global package: what it runs and what a decision binds.'),
  })
  .strict();

/** Where a keep acts: the package, in the scope the caller named. */
async function keepScopeOf(
  { dorkHome }: MarketplaceMcpDeps,
  { name, projectPath, installRoot }: z.infer<typeof KeepFilesInputSchema>
) {
  assertPackageName(name);
  const project = await confinedProject(projectPath);
  return {
    dorkHome,
    name,
    ...(project !== undefined && { projectPath: project }),
    ...(installRoot !== undefined && { installRoot }),
  };
}

/** What a keep does at `root`: exactly what the sheet's hold binds and the write runs. */
function keepAt(
  root: string,
  scope: Awaited<ReturnType<typeof keepScopeOf>>,
  { keepKey, review }: z.infer<typeof KeepFilesInputSchema>
) {
  const global = scope.projectPath === undefined;
  return {
    dorkHome: scope.dorkHome,
    root,
    name: scope.name,
    global,
    keepKey,
    ...(global && review && { review }),
  };
}

/** What a keep that failed answers: files that changed since they were shown, or the mapped error. */
function keepRefused(name: string, err: unknown): CapabilityToolError {
  if (err instanceof CapabilityToolError) return err;
  if (err instanceof KeptFilesChangedError) {
    logger.info(`[Marketplace] Kept files of ${name} changed`, { error: err.message });
    return marketplaceRefusal('MARKETPLACE_KEPT_FILES_CHANGED');
  }
  const refusal = marketplaceFailure(err);
  // Logged as the hand route logged a 5xx: DorkOS's own fault, or a remote's.
  const { code } = refusal.payload as { code: string };
  if (code === 'MARKETPLACE_INTERNAL_ERROR' || code === 'MARKETPLACE_UPSTREAM_UNAVAILABLE') {
    logger.error(`[Marketplace] Failed to keep the files of ${name}`, err);
  }
  return refusal;
}

/** `marketplace.keep_files`: a person's "Keep these as mine" for an update's leftover files. */
export const marketplaceKeepFilesCapability = defineCapability({
  id: 'marketplace.keep_files',
  title: 'Keep a package’s leftover files',
  description:
    'Make the files an update kept, because it could not tell whether they were the person’s or ' +
    'left over from the earlier version, the person’s: the record stops listing them, and ' +
    'nothing is moved or deleted (DOR-2341). Only a person may do this, once the owner confirms ' +
    'it’s them (`428`): kept files stay in use. Bound to `keepKey` as the installed list showed ' +
    'it: when a kept file or the installed version changed since, the answer is 412 ' +
    '`precondition_failed` and nothing is written. For a global package held back from chats, ' +
    '`review` (exactly as `GET /held-back` listed it) also approves what the package discloses ' +
    'now, like a Review.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: KeepFilesInputSchema,
  output: z.object({
    outcome: z.enum(['kept', 'not-needed']),
    message: z.string(),
    files: z.array(z.string()).optional(),
    approved: z.boolean().optional(),
  }),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/marketplace/packages/{name}/keep-files',
      ...PERSON_WRITE,
      ...CONFIRMED,
      decisionSubject: 'keeping changed files',
    },
  },
  httpErrors: {
    ...REFUSED,
    404: { description: '`not_found`: package not installed.' },
    412: { description: '`precondition_failed`: the kept files changed since they were shown.' },
  },
  stepUpHold: {
    action: 'marketplace.install',
    statement: async (deps, input) => {
      const { name } = input;
      try {
        const scope = await keepScopeOf(marketplaceOf(deps), input);
        const root = await locateInstallRoot(scope);
        if (root === null) throw new PackageNotInstalledError(name);
        return {
          target: name,
          input: keepAt(root, scope, input),
          reason: `Keep the leftover files of ${name} as yours.`,
          heldState: root,
        };
      } catch (err) {
        throw keepRefused(name, err);
      }
    },
  },
  invoke: async (deps, input, { heldState }) => {
    const { name } = input;
    try {
      const market = marketplaceOf(deps);
      const { heldBackCards } = market;
      if (!heldBackCards) throw new Error('The held-back cards are not wired.');
      const scope = await keepScopeOf(market, input);
      // The installation the sheet was about, even when another one of the same name appeared
      // meanwhile. None of today's candidates is it: the project now leads somewhere else.
      const root = installRootCandidates(scope).find(
        (candidate) => sealHeldState(candidate.installRoot) === heldState
      )?.installRoot;
      if (root === undefined) throw new KeptFilesChangedError(name);
      const result = await keepPackageFiles(keepAt(root, scope, input));
      if (result.approved) await heldBackCards.onGranted();
      return result;
    } catch (err) {
      throw keepRefused(name, err);
    }
  },
});

/** A project unlink names its project; a global one does not. */
const UnlinkInputSchema = z.preprocess(
  // The name is checked first, in its own sentence, whatever else is wrong.
  (raw) => {
    const name = (raw as { name?: unknown } | null | undefined)?.name;
    if (typeof name === 'string' && !DevLinkPackageNameSchema.safeParse(name).success) {
      throw marketplaceRefusal('MARKETPLACE_DEV_LINK_NAME_INVALID');
    }
    return raw;
  },
  z
    .object({
      name: z.string(),
      scope: z.enum(['global', 'project']),
      projectPath: z
        .string()
        .min(1)
        .optional()
        .describe('Required for, and only for, scope project.'),
    })
    .strict()
    .refine((input) => (input.scope === 'project') === (input.projectPath !== undefined), {
      message: 'projectPath is required for, and only for, scope project',
    })
);

/** `marketplace.delete_dev_link`: stop running a package from a folder. */
export const marketplaceDeleteDevLinkCapability = defineCapability({
  id: 'marketplace.delete_dev_link',
  title: 'Unlink a dev link',
  description:
    'The person only: the same bar as deciding an approval card. Takes the link out (never the ' +
    'folder) and puts a set-aside installed copy back with its approvals. It runs at once.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: UnlinkInputSchema,
  output: z.object({
    restored: z.enum(['installed', 'removed']),
    parkedLeftAt: z.string().optional(),
    leftInPlace: z
      .literal(true)
      .optional()
      .describe(
        "Set when something else had already taken the link's place; it was left as it is."
      ),
  }),
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/marketplace/dev-links/{name}',
      ...PERSON_WRITE,
      decisionSubject: 'unlinking a dev link',
    },
  },
  httpErrors: { ...REFUSED, 404: { description: '`not_found`: no such dev link.' } },
  invoke: async (deps, { name, scope, projectPath }) => {
    const { devLinks } = marketplaceOf(deps);
    if (!devLinks) throw marketplaceRefusal('MARKETPLACE_DEV_LINKS_UNAVAILABLE');
    try {
      const project = await confinedProject(projectPath);
      return await devLinks.unlink({ name, scope, ...(project ? { projectPath: project } : {}) });
    } catch (err) {
      if (err instanceof CapabilityToolError) throw err;
      if (err instanceof DevLinkError) throw devLinkFailure(err);
      logger.error('[Marketplace] Failed to unlink the dev link', err);
      throw marketplaceRefusal('MARKETPLACE_DEV_LINK_NOT_UNLINKED');
    }
  },
});
