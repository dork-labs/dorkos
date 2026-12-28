/**
 * Removing an installed package on `POST /api/marketplace/packages/{name}/uninstall`, as the
 * capability the mount serves (DOR-4978), with the body, answers and refusals the hand route had.
 *
 * A person's click removes it at once, on the path, as before. Everyone else, and a person who
 * calls it by id, is decided as `marketplace.uninstall`: a destructive action, so the card
 * (`callerSplit`, `runs-on-path`). An approval given for one works on the other.
 *
 * @module services/marketplace/doors/marketplace-uninstall-capability
 */
import { z } from 'zod';

import { defineCapability } from '../../core/capabilities/capability-definition.js';
import { marketplaceProblemOf } from '../lib/error-problem.js';
import { assertPackageName } from '../lib/package-paths.js';
import { confinedProject } from './marketplace-confined-project.js';
import { UninstallResultSchema } from './marketplace-door-schemas.js';
import { PACKAGE_BODY_FIELD, packageCall, packageWriteInput } from './marketplace-package-input.js';
import { marketplaceOf } from './marketplace-read-capabilities.js';
import { orWriteRefusal, WRITE_REFUSALS, writeRefusal } from './marketplace-write-refusals.js';

/** The failure's log line, as the hand route wrote it. */
const whatFailed = (name: string) => `uninstall package ${name}`;

/**
 * Refuse a name that is not a package's. It is joined straight into a folder, so `../../victim`
 * would climb, and refusing it here means no card is raised for it.
 */
function assertName(name: string): void {
  try {
    assertPackageName(name);
  } catch (err) {
    throw writeRefusal(marketplaceProblemOf(err));
  }
}

/** `marketplace.uninstall_package`: remove an installed package. */
export const marketplaceUninstallPackageCapability = defineCapability({
  id: 'marketplace.uninstall_package',
  title: 'Uninstall a marketplace package',
  description:
    'Remove an installed package. Files a person or an agent added or changed stay unless ' +
    '`purge` is set. A person in the app removes it at once; an agent waits for a person to ' +
    'approve the card (202), then sends the same call with the `X-DorkOS-Approval` header. Send ' +
    'the options, even as an empty object: a call with none is refused.',
  tier: 'destructive',
  area: null,
  areaNote: 'decided as `marketplace.uninstall`, whose permission area it keeps',
  approvalDisplayFields: ['name', 'purge', 'projectPath'],
  input: packageWriteInput({
    purge: z.boolean().optional(),
    projectPath: z.string().optional(),
  }),
  output: UninstallResultSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/marketplace/packages/{name}/uninstall',
      bodyField: PACKAGE_BODY_FIELD,
      stability: 'stable',
      precheck: 'marketplace',
    },
  },
  httpErrors: {
    400: {
      description: '`invalid_request`: a body that fails its checks, or not a package name.',
      ...WRITE_REFUSALS,
    },
    403: { description: '`outside_boundary`, or the permission check’s refusal.' },
    404: { description: '`not_found`: package not installed.' },
    409: { description: '`conflict`: the package runs from a dev link. Unlink it first.' },
    412: { description: '`precondition_failed`: the package changed since it was shown.' },
    500: { description: '`internal_error`: the uninstall failed.' },
    502: { description: "`upstream_unavailable`: the package's repository did not answer." },
  },
  callerSplit: {
    person: 'runs-on-path',
    gateAs: (_deps, sent) => {
      const input = packageCall(sent);
      assertName(input.name);
      return orWriteRefusal(whatFailed(input.name), async () => {
        await confinedProject(input.projectPath);
        // The arguments in that capability's own shape and the caller's own spelling, so an
        // approval binds to the same call on either.
        return [{ id: 'marketplace.uninstall', input }];
      });
    },
  },
  invoke: (deps, sent) =>
    orWriteRefusal(whatFailed(sent.name), async () => {
      const input = packageCall(sent);
      const { uninstallFlow, consent, onPluginsChanged } = marketplaceOf(deps);
      const projectPath = await confinedProject(input.projectPath);
      const result = await uninstallFlow.uninstall({
        ...input,
        ...(projectPath !== undefined && { projectPath }),
      });
      // A removed global package's approvals go with it, so the same bytes put back later are
      // asked about again (DOR-2306).
      if (projectPath === undefined) consent.removed(result.packageName);
      // The resolved name, not the raw `name` (DOR-264).
      onPluginsChanged({
        projectPath: input.projectPath,
        packageName: result.packageName,
        action: 'uninstall',
      });
      return result;
    }),
});
