/**
 * Start the extension system at boot: scan every known project's extensions,
 * follow the project registry for new ones, run them, ask in the inbox about
 * the ones waiting for a person, and close the open decisions of extensions
 * that are no longer installed. Non-fatal: the server runs without extensions.
 *
 * The first scan and compile run behind the open port: on a big install they
 * took about 17 s of boot. Whatever answers from the extensions waits for them
 * (`services/extensions/boot/extension-readiness.ts`).
 *
 * @module startup/extensions
 */
import { logger } from '../lib/logger.js';
import { broadcastExtensionReloaded } from '../routes/extensions.js';
import { assessPerson } from '../lib/http/person-bar.js';
import { setExtensionPersonBar } from '../services/extensions/inbox/extension-inbox-context.js';
import { startExtensionApprovalQueue } from '../services/extensions/extension-approval-queue.js';
import { ExtensionManager } from '../services/extensions/extension-manager.js';
import { ExtensionsStoppingError } from '../services/extensions/boot/extension-readiness.js';
import { calledAppAccessLookupIn } from '../services/extensions/isolation/called-apps.js';
import { setCalledAppAccessLookup } from '../services/extensions/isolation/permission-coverage.js';
import type { CoreExtensionInfo } from '../services/extensions/extension-enable-resolution.js';
import { getExtensionInbox } from '../services/extensions/inbox/extension-inbox.js';
import { knownProjectRootsForExtensions } from '../services/projects/extension-scan-roots.js';
import { projectRegistry } from '../services/projects/project-registry.js';

/**
 * Start the extension system.
 *
 * @param dorkHome - The DorkOS data directory.
 * @param coreExtensions - The core extensions staged for this boot.
 * @param initialCwd - The folder whose extensions run first, or `null`.
 * @param agentHomes - Every registered agent's folder, read at each scan, so
 *   an agent's mini apps (`<agentHome>/.dork/extensions`) show whatever
 *   folder is active (DOR-3068).
 * @returns The manager, before its first scan is done (its `whenReady()` says
 *   when), or `undefined` when it could not even be built.
 */
export function startExtensions(
  dorkHome: string,
  coreExtensions: CoreExtensionInfo[],
  initialCwd: string | null,
  agentHomes: () => readonly string[] = () => []
): ExtensionManager | undefined {
  try {
    // The bar an extension's own routes run is the extensions routes' bar, so
    // both refuse the same callers in the same words (DOR-4922: injected, since
    // a service never imports a route).
    setExtensionPersonBar(assessPerson);
    const manager = new ExtensionManager(dorkHome, coreExtensions);
    // An approval covers what each app it calls shared then; one that shares
    // more now asks again (DOR-3293). Read live from this manager's records.
    setCalledAppAccessLookup(calledAppAccessLookupIn((id) => manager.get(id)));
    // Scan every known project's extensions, not only this folder's, and
    // re-scan when a project is added, so which copy runs no longer depends on
    // where the server started (spec `flow-multiproject` §9.2). Only roots core
    // saw itself: never one only an extension reported (§6.1).
    manager.followProjects(
      {
        roots: (cwd) => knownProjectRootsForExtensions(projectRegistry, dorkHome, cwd, agentHomes),
        onChange: (listener) => projectRegistry.onChange(listener),
      },
      { announce: (ids) => broadcastExtensionReloaded(ids) }
    );
    // Not awaited: the port opens while it runs. A failed start leaves this
    // manager holding no extension and refusing every change (see
    // `ExtensionManager.initialize`), so it is kept, and nothing reads it as ready.
    void manager
      .initialize(initialCwd)
      .then(() => afterFirstScan(manager))
      .catch((err: unknown) => {
        // DorkOS stopped while it ran: it halted on purpose, nothing failed.
        if (err instanceof ExtensionsStoppingError) {
          logger.info('[Extensions] Stopped before the first scan finished');
          return;
        }
        // Extension failure is non-fatal: server continues without extensions
        logger.error('[Extensions] Failed to initialize extension system', err);
      });
    return manager;
  } catch (err) {
    logger.error('[Extensions] Failed to initialize extension system', err);
    return undefined;
  }
}

/**
 * What follows the first scan, once it is done.
 *
 * @param manager - The manager whose first start just finished.
 */
function afterFirstScan(manager: ExtensionManager): void {
  // Every extension waiting for a person to let it run asks in the Activity
  // inbox, and keeps asking as installs, updates and answers change the set
  // (DOR-2517). Follows the manager for the life of the process.
  startExtensionApprovalQueue(manager);
  // An extension that is no longer installed at all has nobody left to
  // explain its open decisions: they close as "no longer needed", quietly.
  getExtensionInbox()?.cancelUndiscovered(
    new Set(manager.listRecords().map((record) => record.id))
  );
  logger.info('[Extensions] Extension system initialized');
}
