/**
 * What each mini app in a package folder may reach, and what a new version of
 * one reaches that the installed one did not (DOR-4852).
 *
 * The install preview reads a staged package with {@link previewExtensionsOf}.
 * An update check reads both sides with {@link appReachOf}, so the update card
 * can put an app's new reach first, in plain words, or say it has none.
 *
 * @module services/marketplace/preview/app-reach
 */
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { PACKAGE_TEXT_MAX_BYTES, readPackageFileWithin } from '@dorkos/shared/bounded-read';
import { revealHiddenCharacters } from '@dorkos/shared/marketplace-schemas';
import { EFFECT_BEARING_PATHS } from '@dorkos/marketplace';
import { declaredContributions, ExtensionManifestSchema } from '@dorkos/extension-api';
import { eventTypeWords, runsAnyProgram } from '@dorkos/shared/extension-approval-schemas';
import {
  addedSince,
  declaredSet,
  type ApprovedPermissionSet,
  type PermissionSetAdditions,
} from '../../extensions/isolation/permission-coverage.js';
import { hasServerHalf } from '../../extensions/isolation/server-half.js';
import type { PreviewExtension, PreviewExtensionIsolation } from '../types.js';

/** One parsed `extension.json`. */
type ExtensionManifest = ReturnType<typeof ExtensionManifestSchema.parse>;

/** Whether anything exists at `target`. */
async function pathExists(target: string): Promise<boolean> {
  return stat(target).then(
    () => true,
    () => false
  );
}

/**
 * Read every `extension.json` under `<root>/.dork/extensions/<id>/` and return
 * the parsed manifests. Invalid manifests are skipped: the package validator
 * surfaces schema errors before the preview ever runs.
 *
 * @param root - A staged package or an installed copy.
 */
export async function readExtensionManifests(
  root: string
): Promise<Array<{ id: string; manifest: ExtensionManifest }>> {
  const extRoot = join(root, ...EFFECT_BEARING_PATHS.extensions.split('/'));
  if (!(await pathExists(extRoot))) return [];
  const entries = await readdir(extRoot, { withFileTypes: true });
  const results: Array<{ id: string; manifest: ExtensionManifest }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (!(await pathExists(join(extRoot, entry.name, 'extension.json')))) continue;
    try {
      // Inside the package, never through a link out of it (DOR-2319).
      const raw = await readPackageFileWithin(
        root,
        join(EFFECT_BEARING_PATHS.extensions, entry.name, 'extension.json'),
        PACKAGE_TEXT_MAX_BYTES,
        "The package's extension.json"
      );
      const parsed = ExtensionManifestSchema.safeParse(JSON.parse(raw));
      if (parsed.success) results.push({ id: entry.name, manifest: parsed.data });
    } catch {
      // Malformed JSON or unreadable file — surfaced elsewhere; skip here.
    }
  }
  return results;
}

/**
 * Where one extension runs and what it may reach (DOR-2686): the same set an
 * approval of it would record (`declaredSet`), so the install card and the
 * approval can never describe two different things.
 */
function isolationOfManifest(manifest: ExtensionManifest): PreviewExtensionIsolation {
  // The places travel on the extension's own `slots` list.
  const { slots: _slots, ...set } = declaredSet(manifest);
  return set;
}

/**
 * Each mini app in a folder as a card describes it: its places, where it runs,
 * whether it has a server half, and the secrets it asks for.
 *
 * @param root - A staged package or an installed copy.
 * @param manifests - Its manifests, when the caller already read them.
 */
export async function previewExtensionsOf(
  root: string,
  manifests?: Array<{ id: string; manifest: ExtensionManifest }>
): Promise<PreviewExtension[]> {
  const extRoot = join(root, ...EFFECT_BEARING_PATHS.extensions.split('/'));
  return Promise.all(
    (manifests ?? (await readExtensionManifests(root))).map(async ({ id, manifest }) => ({
      id,
      // The places it will show in, and only those (DOR-4282); unknown keys
      // are left out, so the card names only places DorkOS has.
      slots: declaredContributions(manifest),
      isolation: isolationOfManifest(manifest),
      hasServer: await hasServerHalf(join(extRoot, id), manifest),
      secrets: (manifest.serverCapabilities?.secrets ?? []).map(
        ({ key, required, description }) => ({
          key,
          required,
          ...(description ? { description } : {}),
        })
      ),
    }))
  );
}

/**
 * Everything one app declares that the update card compares (DOR-4852): the
 * permission set an approval records ({@link declaredSet}, places included),
 * whether it has a server half, its secrets, the hosts it says it contacts,
 * and its data proxy, which sends a stored secret to a host from DorkOS's own
 * code whatever the app's runtime.
 */
export interface AppReach {
  set: ApprovedPermissionSet;
  hasServer: boolean;
  secrets: string[];
  hosts: string[];
  /** The proxy's origin and the secret it sends there. */
  proxy?: { origin: string; secret: string };
}

/** A URL's origin, or the whole text when it is not a URL. */
function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

/**
 * Each app in a folder, by id, as the update card compares it.
 *
 * @param root - A staged package or an installed copy.
 */
export async function appReachOf(root: string): Promise<Record<string, AppReach>> {
  const extRoot = join(root, ...EFFECT_BEARING_PATHS.extensions.split('/'));
  const entries = await Promise.all(
    (await readExtensionManifests(root)).map(async ({ id, manifest }) => {
      const caps = manifest.serverCapabilities;
      const proxy = manifest.dataProxy;
      const reach: AppReach = {
        set: declaredSet(manifest),
        hasServer: await hasServerHalf(join(extRoot, id), manifest),
        secrets: (caps?.secrets ?? []).map((secret) => secret.key),
        hosts: caps?.externalHosts ?? [],
        ...(proxy && { proxy: { origin: originOf(proxy.baseUrl), secret: proxy.authSecret } }),
      };
      return [id, reach] as const;
    })
  );
  return Object.fromEntries(entries);
}

/** A value quoted whole, hidden characters shown. */
const quoted = (value: string): string => revealHiddenCharacters(JSON.stringify(value));

/** A list of values, quoted. */
const listed = (values: readonly string[]): string => values.map(quoted).join(', ');

/** What `after` lists that `before` does not. */
const added = (after: readonly string[], before: readonly string[]): string[] =>
  after.filter((value) => !before.includes(value));

/**
 * The words for what {@link addedSince} found, one sentence per kind. A field
 * it gains later that is not worded here is still said, by name, so the card
 * never shows "nothing new" for reach DorkOS asks about in Activity.
 */
function additionsInWords(additions: PermissionSetAdditions, hasServer: boolean): string[] {
  const { net, run, agents, runtime, apps, slots, wakes, watchTools, connectionEvents, ...rest } =
    additions;
  return [
    ...(runtime && hasServer
      ? ['Moves its server code inside DorkOS, with full access to this computer.']
      : []),
    ...(net.length ? [`Can now connect to: ${listed(net)}`] : []),
    ...(run.length ? [`Can now run: ${listed(run)}`] : []),
    ...run
      .filter(runsAnyProgram)
      .map((program) => `Can run ${quoted(program)}, which can run any program.`),
    ...(agents ? ['Can now message your agents and start chats.'] : []),
    ...(apps?.length ? [`Can now use the apps: ${listed(apps)}`] : []),
    ...(slots?.length ? [`Shows in new places: ${listed(slots)}`] : []),
    ...(wakes ? ['Can now wake chats.'] : []),
    ...(watchTools?.length ? [`Can now set up watches with: ${listed(watchTools)}`] : []),
    ...Object.entries(connectionEvents ?? {}).map(
      ([service, types]) =>
        `Can now receive these events from ${quoted(service)}: ${listed(types.map(eventTypeWords))}`
    ),
    ...Object.entries(rest)
      .filter(([, value]) => value !== undefined && value !== false)
      .map(([field]) => `Asks for more access: ${quoted(field)}`),
  ];
}

/**
 * What a new version of one app reaches that the installed one did not, one
 * plain sentence per thing. Empty means no new reach. The permission set is
 * compared exactly as Activity compares it ({@link addedSince}), so the card
 * and Activity agree; secrets, declared hosts and the data proxy are compared
 * here too, since a proxy sends a stored secret to its host whatever the
 * app's runtime.
 *
 * @param before - The installed app, as {@link appReachOf} read it.
 * @param after - The new version's app.
 */
export function appReachAdded(before: AppReach, after: AppReach): string[] {
  const inProcess = after.set.runtime === 'in-process';
  const lines: string[] = [];
  if (after.hasServer && !before.hasServer) {
    lines.push(
      inProcess
        ? 'Adds server code that runs inside DorkOS, with full access to this computer.'
        : 'Adds server code that runs separately from DorkOS.'
    );
  }
  // Screens alone were never given server reach: compare with none, so a new
  // separate server half lists every host and program it asks for.
  const was: ApprovedPermissionSet = before.hasServer
    ? before.set
    : { ...before.set, runtime: 'subprocess', net: [], run: [], agents: false };
  const additions = addedSince(after.set, was);
  if (additions) lines.push(...additionsInWords(additions, after.hasServer && before.hasServer));
  const hosts = added(after.hosts, before.hosts);
  if (hosts.length) lines.push(`Says it connects to: ${listed(hosts)}`);
  const secrets = added(after.secrets, before.secrets);
  if (secrets.length) lines.push(`Asks for new secrets: ${listed(secrets)}`);
  const proxy = after.proxy;
  if (proxy && (proxy.origin !== before.proxy?.origin || proxy.secret !== before.proxy?.secret)) {
    lines.push(`Sends the secret ${quoted(proxy.secret)} to ${quoted(proxy.origin)}`);
  }
  return lines;
}
