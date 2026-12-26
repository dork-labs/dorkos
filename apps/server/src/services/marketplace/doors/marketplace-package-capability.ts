/**
 * One package's detail on `GET /api/marketplace/packages/{name}`, as the
 * capability the mount serves (DOR-4978, ADR 261123-170830): the same query,
 * answer and refusals the hand route had, for the same readers. Reading it
 * fetches and stages the package, as the detail page always has; nothing is
 * installed. `marketplace.get` is the agents' own tool, so this has its own id.
 *
 * **Its refusals are the marketplace's own**, whole: an invalid package's
 * problem carries `errors` and `codes`, which no fixed sentence can. The
 * handler throws the problem `marketplaceProblemOf` built, and the `httpErrors`
 * reader sends only what its schema reads (`declarations/refusal-sentences.ts`).
 *
 * @module services/marketplace/doors/marketplace-package-capability
 */
import { z } from 'zod';

import {
  CapabilityToolError,
  defineCapability,
} from '../../core/capabilities/capability-definition.js';
import type { RebuiltRefusal } from '../../core/capabilities/declarations/refusal-sentences.js';
import { logger } from '../../../lib/logger.js';
import { packageContentHash } from '../lib/content-hash.js';
import { marketplaceProblemOf } from '../lib/error-problem.js';
import { disclosedEffectsOf } from '../preview/disclosed-effects.js';
import { readPackageReadme } from '../preview/package-readme.js';
import { PackageDetailSchema } from './marketplace-package-schemas.js';
import { marketplaceOf } from './marketplace-read-capabilities.js';

/** The tool code a package that can't be shown throws. */
const MARKETPLACE_PACKAGE_UNREADABLE = 'MARKETPLACE_PACKAGE_UNREADABLE';

/** The refusal's problem, as the mount may send it: nothing its schema does not read. */
const RefusalSchema = z.object({
  problem: z.object({
    status: z.union([
      z.literal(400),
      z.literal(403),
      z.literal(404),
      z.literal(500),
      z.literal(502),
    ]),
    code: z.enum([
      'invalid_request',
      'outside_boundary',
      'not_found',
      'internal_error',
      'upstream_unavailable',
    ]),
    detail: z.string().min(1),
    errors: z.array(z.string()).optional(),
    codes: z.array(z.string()).optional(),
  }),
});

/** Read a refusal back for the mount (`httpErrors.rebuilds`). */
function rebuilt(payload: unknown): RebuiltRefusal | undefined {
  const read = RefusalSchema.safeParse(payload);
  if (!read.success) return undefined;
  const { status, code, detail, errors, codes } = read.data.problem;
  return {
    status,
    code,
    detail,
    ...(errors && { extensions: { errors, ...(codes && { codes }) } }),
  };
}

/** `marketplace.read_package`: one package's manifest, what it would do, and its README. */
export const marketplaceReadPackageCapability = defineCapability({
  id: 'marketplace.read_package',
  title: 'Read one package',
  description:
    'Fetches and checks one package, and answers its manifest, what installing it would add ' +
    'and run, and its README. Nothing is installed. A package that needs a newer DorkOS is ' +
    'still described. `marketplace` names the source to look in; without it, every enabled ' +
    'source is searched.',
  tier: 'observe',
  area: null,
  areaNote: 'reading the marketplace; agents read the same with the marketplace_ tools',
  input: z.object({
    name: z.string().describe('The package’s name.'),
    marketplace: z.string().optional().describe('The marketplace to look in. Send it once.'),
  }),
  output: PackageDetailSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/marketplace/packages/{name}',
      stability: 'stable',
      precheck: 'marketplace',
    },
  },
  httpErrors: {
    400: {
      description:
        '`invalid_request`: the query, or an invalid package (`errors` and `codes` say what failed).',
      rebuilds: { [MARKETPLACE_PACKAGE_UNREADABLE]: rebuilt },
    },
    403: { description: '`outside_boundary`: the package is a folder DorkOS may not use.' },
    404: { description: '`not_found`: no such marketplace, package or version.' },
    500: { description: '`internal_error`: the package couldn’t be read.' },
    502: { description: '`upstream_unavailable`: the package’s repository couldn’t be reached.' },
  },
  invoke: async (deps, { name, marketplace }) => {
    const { installer } = marketplaceOf(deps);
    try {
      // A detail page: a package this DorkOS is too old to run still opens,
      // and its Install goes through the previews route, which refuses it.
      const { preview, manifest, packagePath } = await installer.preview(
        { name, marketplace },
        { describeOnly: true }
      );
      // Already staged on this computer, so no second fetch.
      const readme = await readPackageReadme(packagePath);
      return {
        manifest,
        packagePath,
        preview,
        disclosed: disclosedEffectsOf(preview),
        // What a global install's approval binds: sent back as
        // `approvedContentHash`, and compared with the hash the installer
        // records when the package lands (DOR-2306).
        contentHash: await packageContentHash(packagePath),
        ...(readme !== undefined && { readme }),
      };
    } catch (err) {
      logger.error(`[Marketplace] Failed to fetch package ${name}`, err);
      throw new CapabilityToolError({
        code: MARKETPLACE_PACKAGE_UNREADABLE,
        error: 'That package can’t be shown.',
        problem: marketplaceProblemOf(err),
      });
    }
  },
});
