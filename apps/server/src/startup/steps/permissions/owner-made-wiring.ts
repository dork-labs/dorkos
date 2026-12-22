/**
 * Boot wiring for the owner-made record and a person's marks on it (spec
 * `fewer-asks` §7.3): one record, read by the creation pipeline and the
 * permission gate, written by creation paths and by the person-only routes.
 *
 * @module startup/steps/permissions/owner-made-wiring
 */
import path from 'node:path';

import type { ActivityService } from '../../../services/record/activity/activity-service.js';
import { recordAudit } from '../../../services/record/audit/audit-trail.js';
import { setOwnerMadeRecord } from '../../../services/core/owner-made.js';
import { OwnerMadeRecord, setOwnerMadeWrites } from '../../../services/core/permissions/index.js';
import { DORKBOT_AGENT_NAME } from '../../../services/mesh/ensure-dorkbot.js';
import { readProjectInstalls } from '../../../services/marketplace/lib/project-install-index.js';
import { readInstalledFiles } from '../../../services/marketplace/lib/records/installed-files.js';
import { logger } from '../../../lib/logger.js';
import type { ServerRefs } from '../../server-refs.js';

/**
 * The marketplace package that installed the agent in this folder: the
 * installer's own record of a project install, or the package record an agent
 * install leaves in its folder. Either only ever makes the row say "package",
 * which asks a person to look harder, never less.
 *
 * @param dorkHome - DorkOS's data directory.
 * @param projectPath - The agent's folder.
 */
async function packageOf(dorkHome: string, projectPath: string): Promise<string | undefined> {
  const folder = path.resolve(projectPath);
  // An unreadable index throws: the caller shows "couldn't check", never "not a package".
  const installs = await readProjectInstalls(dorkHome);
  const recorded = installs.find((install) => path.resolve(install.installRoot) === folder);
  if (recorded) return recorded.name;
  const record = await readInstalledFiles(folder);
  return record?.package.type === 'agent' && !record.uninstalledAt
    ? record.package.name
    : undefined;
}

/**
 * Set the process-wide owner-made record and the person's writes to it.
 *
 * @param refs - The server's late-bound references; the mesh is read per call, as it is built later in boot.
 * @param dorkHome - DorkOS's data directory.
 * @param activity - The permission history's writer.
 */
export function wireOwnerMade(
  refs: ServerRefs,
  dorkHome: string,
  activity: Pick<ActivityService, 'emit'>
): void {
  // Which agents the owner made, written only when a server creation path
  // makes one or a person marks one, never read from a manifest.
  const record = new OwnerMadeRecord({
    file: path.join(dorkHome, 'permissions', 'owner-made-agents.json'),
    logger,
    // Read per check: the mesh is built later in boot. No mesh, no agent counts.
    agentAt: (folder) => refs.meshCore?.getByPath(folder),
    audit: recordAudit,
  });
  setOwnerMadeRecord(record);
  const dorkbotFolder = path.join(dorkHome, 'agents', DORKBOT_AGENT_NAME);
  setOwnerMadeWrites({
    record,
    agents: () =>
      (refs.meshCore?.listWithPaths() ?? []).map((agent) => ({
        id: agent.id,
        name: agent.displayName || agent.name,
        projectPath: agent.projectPath,
      })),
    // Both: the registry's flag comes from the manifest, the folder is DorkOS's own.
    isSystemAgent: (agent) =>
      path.resolve(agent.projectPath) === dorkbotFolder &&
      refs.meshCore?.agentRegistry.get(agent.id)?.isSystem === true,
    packageOf: (projectPath) => packageOf(dorkHome, projectPath),
    activity,
  });
}
