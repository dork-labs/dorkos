/**
 * The Activity line for a package whose hooks the Full preset let run, or held
 * back, outside any chat (DOR-3422). The computer that projected the hooks says
 * which package, where and how many; the words are the space's.
 *
 * @module services/core/turn-power/package-hook-lines
 */
import { changedAgainLine } from '@dorkos/shared/computer-records';
import type { PackageHooksAtFull } from '@dorkos/shared/space-turn-port';
import { recordFullAction } from './full-autonomy.js';

/**
 * Write one package's line. Never throws.
 *
 * @param hooks - The package, its project and what happened to its hooks.
 * @returns Always `true`: this Mac's Activity log was handed it, and nothing is tried again.
 */
export function recordPackageHooks(hooks: PackageHooksAtFull): boolean {
  const { packageName, projectPath, count, moreChanges } = hooks;
  const commands = `${count} command${count === 1 ? '' : 's'}`;
  const heldBack = hooks.unpinnable
    ? `Held back ${commands} from "${packageName}" in ${projectPath}: DorkOS ` +
      'did not install it, and they name no file DorkOS can check. To run them, install ' +
      "the package through DorkOS, or, if it's a package you're developing, link its " +
      'folder as a dev link'
    : `Held back ${commands} from "${packageName}" in ${projectPath}: it is ` +
      'in the project but DorkOS did not install it. Allow it under Needs you';
  recordFullAction({
    actionId: hooks.actionId,
    agentName: 'DorkOS',
    did: hooks.withheld
      ? `held back ${commands} from the package "${packageName}"`
      : `let the package "${packageName}" run ${commands} automatically`,
    limit: 'a person is asked first',
    // The preset, not a chat, let this through, so the chat sentence does not fit.
    summary:
      moreChanges !== undefined
        ? changedAgainLine({
            named: `the package "${packageName}"`,
            place: `in ${projectPath}`,
            count,
            moreChanges,
            heldBack: hooks.withheld === true,
          })
        : hooks.withheld
          ? heldBack
          : `The installed package "${packageName}" can now run ${commands} automatically ` +
            `in ${projectPath}, without asking: DorkOS is set to Full`,
    // The count, not the commands: a command line can carry a token, and this row is
    // readable by every agent.
    facts: {
      packageName,
      projectPath,
      count,
      ...(hooks.withheld ? { withheld: true } : {}),
      ...(hooks.unpinnable ? { unpinnable: true } : {}),
      ...(moreChanges !== undefined ? { moreChanges } : {}),
    },
  });
  return true;
}
