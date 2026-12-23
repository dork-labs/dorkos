/**
 * The permission view each card builds (a waiting extension's, an installed
 * one's) and the set a yes echoes back. Split from `permission-lines.ts`,
 * which re-exports these and turns a view into lines.
 *
 * @module entities/extension/lib/permission-view
 */
import {
  bridgeWritesFor,
  type PendingExtensionApproval,
} from '@dorkos/shared/extension-approval-schemas';
import {
  declaredContributions,
  RUN_PROGRAM_NOT_FOUND,
  type ExtensionRecordPublic,
} from '@dorkos/extension-api';
import type { ExtensionPermissionSet, ExtensionPermissionView } from './permission-lines';

/** One other app an extension calls, as the view names it. */
type ExtensionCalledApp = NonNullable<ExtensionPermissionView['apps']>[number];

/**
 * The grants a manifest declares beside run access, as the server's
 * `declaredSet` records them: `wakes` only for an app that runs separately
 * and says `allow.wakes`, `watchTools` only when a tool is marked
 * `registersWatches`, `connectionEvents` only for a service that lists events.
 */
function grantsOf(
  manifest: ExtensionRecordPublic['manifest']
): Pick<ExtensionPermissionView, 'wakes' | 'watchTools' | 'connectionEvents'> {
  const caps = manifest.serverCapabilities;
  const wakes = caps?.runtime === 'subprocess' && caps.allow?.wakes === true;
  const watchTools = (manifest.tools ?? [])
    .filter((tool) => tool.registersWatches === true)
    .map((tool) => tool.name)
    .sort();
  const events = (caps?.connections ?? []).flatMap((declaration) =>
    declaration.events?.length ? [[declaration.service, [...declaration.events].sort()]] : []
  );
  return {
    ...(wakes ? { wakes: true } : {}),
    ...(watchTools.length > 0 ? { watchTools } : {}),
    ...(events.length > 0 ? { connectionEvents: Object.fromEntries(events) } : {}),
  };
}

/**
 * The apps a card showed, what each shared and which it opens, as the yes
 * echoes them. Every listed app, even one the card leaves off for giving no
 * power, so a target that starts sharing later still asks again.
 */
function sharedOf(
  apps: readonly ExtensionCalledApp[]
): Pick<ExtensionPermissionSet, 'apps' | 'appAccess' | 'appOpens'> {
  const shared = apps.flatMap((app) => (app.access ? [[app.id, app.access] as const] : []));
  const opens = apps.filter((app) => app.opens === true).map((app) => app.id);
  return {
    apps: apps.map((app) => app.id),
    ...(shared.length > 0 ? { appAccess: Object.fromEntries(shared) } : {}),
    ...(opens.length > 0 ? { appOpens: opens } : {}),
  };
}

/**
 * The view for a waiting extension, or `null` when the server sent none (a
 * server one version behind), so the card adds nothing rather than guessing.
 *
 * @param approval - The waiting extension.
 */
export function permissionViewFromApproval(
  approval: Pick<PendingExtensionApproval, 'permissions' | 'runsInServer'>
): ExtensionPermissionView | null {
  return approval.permissions
    ? { ...approval.permissions, hasServer: approval.runsInServer }
    : null;
}

/**
 * What an installed app's screens can change, by the rule the approval queue
 * uses: the table's writes when it has screens, nothing at all when it has
 * neither screens nor a server part, and unknown otherwise (a server part's
 * reach has its own lines).
 */
function recordWrites(
  record: Pick<
    ExtensionRecordPublic,
    'bundleReady' | 'hasServerEntry' | 'hasDataProxy' | 'manifest'
  >
): Pick<ExtensionPermissionView, 'writes'> {
  if (record.bundleReady) return { writes: bridgeWritesFor(record.manifest) };
  return record.hasServerEntry || record.hasDataProxy ? {} : { writes: [] };
}

/**
 * The view for an installed extension's card. `isolation: undefined` is a
 * server that never sends it, so the card adds nothing; `null` is an
 * extension that runs inside DorkOS. The apps it calls come as the server
 * names them, so the yes echoes what the server compares.
 *
 * @param record - The extension record.
 */
export function permissionViewFromRecord(
  record: Pick<
    ExtensionRecordPublic,
    'isolation' | 'bundleReady' | 'hasServerEntry' | 'hasDataProxy' | 'manifest' | 'calledApps'
  >
): ExtensionPermissionView | null {
  if (record.isolation === undefined) return null;
  const slots = declaredContributions(record.manifest);
  const apps = record.calledApps?.length ? { apps: record.calledApps } : {};
  if (record.isolation === null) {
    return {
      slots,
      runtime: 'in-process',
      net: [],
      run: [],
      agents: false,
      hasServer: record.hasServerEntry || record.hasDataProxy,
      ...recordWrites(record),
      ...apps,
      ...grantsOf(record.manifest),
    };
  }
  return {
    ...recordWrites(record),
    ...apps,
    slots,
    runtime: 'subprocess',
    net: record.isolation.net,
    run: record.isolation.resolvedRun.map((program) => ({
      name: program.name,
      found: program.path !== null,
      ...(program.path === null && program.reason && program.reason !== RUN_PROGRAM_NOT_FOUND
        ? { refusedReason: program.reason }
        : {}),
    })),
    agents: record.isolation.agents,
    hasPage: record.bundleReady,
    ...grantsOf(record.manifest),
  };
}

/**
 * The permission set a card showed, as the approve request echoes it back
 * (`ApproveExtensionRequest.permissions`): the server refuses the yes as
 * stale when the extension declares anything else by the time it lands.
 * `undefined` when the card showed no set, so nothing is compared.
 *
 * @param view - What the card showed, or `null`.
 */
export function approvedSetOf(
  view: ExtensionPermissionView | null
): ExtensionPermissionSet | undefined {
  if (!view) return undefined;
  return {
    runtime: view.runtime,
    net: [...view.net],
    run: view.run.map((program) => program.name),
    agents: view.agents,
    ...(view.apps && view.apps.length > 0 ? sharedOf(view.apps) : {}),
    ...(view.slots ? { slots: [...view.slots] } : {}),
    ...(view.wakes ? { wakes: true } : {}),
    ...(view.watchTools && view.watchTools.length > 0 ? { watchTools: [...view.watchTools] } : {}),
    ...(view.connectionEvents && Object.keys(view.connectionEvents).length > 0
      ? { connectionEvents: copyEvents(view.connectionEvents) }
      : {}),
  };
}

/** A mutable copy of event types by service, for the echo. */
function copyEvents(events: Readonly<Record<string, readonly string[]>>): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(events).map(([service, types]) => [service, [...types]])
  );
}
