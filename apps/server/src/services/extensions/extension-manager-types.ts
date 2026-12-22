/**
 * Shared types and helpers for the extension manager system.
 *
 * @module services/extensions/extension-manager-types
 */
import type {
  ExtensionRecord,
  ExtensionRecordPublic,
  ExtensionPointId,
  ExtensionStatus,
  ExtensionToolStatus,
} from '@dorkos/extension-api';
import type { ExtensionHttpHandler } from './http/extension-http.js';
import type { ExtensionMediaFetch } from './http/media-fetch.js';
import type { ApprovedPermissionSet } from '@dorkos/shared/config-schema';
import {
  isScreenHalfWithheld,
  mayRunExtensionCode,
  type ExtensionApprovals,
} from './extension-load-policy.js';
import type { IsolatedExtensionHost } from './isolation/isolated-host.js';
import { allowedPlacesOf } from './isolation/place-grace.js';
import { calledAppsView } from './isolation/called-apps.js';
import { awaitsNextScan } from './pin/extension-content-pin.js';
import type { RunningExtensionTools } from './agent-tools/tool-binding.js';

/** Tracks an active server-side extension instance. */
export interface ActiveServerExtension {
  extensionId: string;
  /** Answers `/api/ext/<id>/*` (`extension-http.ts`). */
  handler: ExtensionHttpHandler;
  /**
   * Answers a video by ticket (`http/media-fetch.ts`, DOR-4321). Null or
   * absent when it cannot: a proxy-only extension, or one with only an
   * Express router.
   */
  mediaFetch?: ExtensionMediaFetch | null;
  cleanup: (() => void) | null;
  scheduledCleanups: Array<() => void>;
  /**
   * Removes every account usage listener and account advisor the extension
   * registered through `ctx.accounts`, and every project change listener it
   * added through `ctx.projects`, so a shutdown or reload never leaves one
   * behind even when the extension's own cleanup forgot it. Absent for a
   * proxy-only extension, which has no context.
   */
  releaseListeners?: () => void;
  /**
   * What this instance was built from — see `buildSourceKey` in
   * `extension-server-lifecycle.ts`. An `initialize` call carrying the same key
   * is answered without a restart, which is what keeps the client's per-page-load
   * init request from cycling every server-side extension.
   */
  sourceKey: string;
  /**
   * The tools this instance gives agents (DOR-2685): contributed to the
   * capability registry once it is active, and taken out first on shutdown.
   * Absent for a proxy-only extension, which binds no handlers.
   */
  agentTools?: RunningExtensionTools;
  /** Closes the instance's tool binding (an isolated instance, which offers none yet). */
  closeTools?: () => void;
  /**
   * Makes the instance's real ctx inert, so a call its isolated child left
   * running does nothing more once the child is gone.
   */
  disposeCtx?: () => void;
  /**
   * The host of an extension that runs in its own process (DOR-2686): its
   * child is stopped (and waited for) on shutdown, in place of `cleanup`.
   */
  isolated?: IsolatedExtensionHost;
}

/**
 * Turn a compiler failure into the `error` a discovery record carries, so the
 * cockpit is told the same thing whichever compile produced it — the client
 * bundle's (`ExtensionManager`'s `applyCompileResult`) or the server entry's
 * ({@link ExtensionServerLifecycle.initialize}).
 *
 * @param error - The compiler's structured failure.
 */
export function toRecordError(error: {
  code: string;
  message: string;
  errors: Array<{ text: string }>;
}): NonNullable<ExtensionRecord['error']> {
  return {
    code: error.code,
    message: error.message,
    details: error.errors.map((e) => e.text).join('\n'),
  };
}

/** Result of creating a new extension. */
export interface CreateExtensionResult {
  id: string;
  path: string;
  scope: 'global' | 'local';
  template: string;
  status: ExtensionStatus;
  bundleReady: boolean;
  files: string[];
  /**
   * Present when DorkOS approved this new copy to run as it was created,
   * because the install is Trusted (ADR 261006-225605): the permission set the
   * approval covers. Absent means it waits for a person like any other.
   */
  autoApproved?: ApprovedPermissionSet;
  error?: {
    code: string;
    message: string;
    errors?: Array<{
      text: string;
      location?: { file: string; line: number; column: number };
    }>;
  };
}

/** Result of reloading a single extension. */
export interface ReloadExtensionResult {
  id: string;
  status: ExtensionStatus;
  bundleReady: boolean;
  sourceHash?: string;
  error?: {
    code: string;
    message: string;
    errors?: Array<{
      text: string;
      location?: { file: string; line: number; column: number };
    }>;
  };
}

/** Result of turning an extension on or off, or null when there is no such extension. */
export type ToggleExtensionResult = {
  extension: ExtensionRecordPublic;
  reloadRequired: boolean;
} | null;

/** Result of headless extension testing via `testExtension()`. */
export interface TestExtensionResult {
  status: 'ok' | 'error';
  id: string;
  /**
   * Which step failed. `'approval'` is not a failure of the extension: it means a
   * person has not yet approved this extension to run code inside DorkOS
   * (`extension-load-policy.ts`), so the harness refused before evaluating the
   * bundle. Nothing about the code was executed.
   */
  phase?: 'approval' | 'compilation' | 'activation';
  /** Registrations per UI slot, plus `pages` for `registerPage`. */
  contributions?: Record<ExtensionPointId | 'pages', number>;
  errors?: Array<{
    text: string;
    location?: { file: string; line: number; column: number };
  }>;
  error?: string;
  stack?: string;
  message?: string;
  /** Calls the real host would refuse, such as `registerComponent('dialog', …)`. Absent when none. */
  warnings?: string[];
}

/**
 * Strip server-internal fields from ExtensionRecord for client consumption.
 *
 * @param record - The internal discovery record.
 * @param approvals - `config.extensions` (the approved ids and the copy each is
 *   for), so the public record can carry the load-approval answer the cockpit
 *   renders. Passed in rather than read here to keep this module free of config
 *   I/O.
 * @param tools - Where each declared tool stands right now
 *   (`ExtensionServerLifecycle.toolStatuses`), when it declares any.
 * @param records - DorkOS's records of the other apps, by id: given, the
 *   record names the apps it calls as its approval card does, so a yes from
 *   Settings echoes what `declaredSet` compares.
 */
export function toPublic(
  record: ExtensionRecord,
  approvals: ExtensionApprovals,
  tools?: ExtensionToolStatus[],
  records?: Pick<ReadonlyMap<string, ExtensionRecord>, 'get'>
): ExtensionRecordPublic {
  const screensPaused = isScreenHalfWithheld(record, approvals);
  // The places a person allowed, plus any an old approval keeps (DOR-4282).
  const allowedSlots = allowedPlacesOf(record, approvals);
  const calledApps = records ? calledAppsView(record, (id) => records.get(id)) : [];
  return {
    id: record.id,
    manifest: record.manifest,
    status: record.status,
    scope: record.scope,
    origin: record.origin,
    ...(record.sourcePlugin ? { sourcePlugin: record.sourcePlugin } : {}),
    error: record.error,
    serverError: record.serverError,
    restartingAt: record.restartingAt ?? null,
    // A screen half waiting for a person (DOR-3068) is not offered to the app,
    // and Settings says so rather than showing a silent "allowed".
    bundleReady: record.bundleReady && !screensPaused,
    hasServerEntry: record.hasServerEntry,
    hasDataProxy: record.hasDataProxy,
    approvedToRun: mayRunExtensionCode(record, approvals),
    screensPaused,
    allowedSlots,
    shadowedBy: record.shadowedBy ?? null,
    ...(record.originProblem ? { originProblem: record.originProblem } : {}),
    // Its files changed after the scan; the next scan decides (DOR-4282).
    ...(awaitsNextScan(record) ? { awaitingScan: true } : {}),
    ...(record.devLink ? { devLink: { path: record.devLink.path } } : {}),
    ...(record.currentDigest ? { digest: record.currentDigest } : {}),
    ...(tools ? { tools } : {}),
    isolation: record.isolation ?? null,
    ...(record.skillChecks ? { skills: record.skillChecks.map((skill) => ({ ...skill })) } : {}),
    ...(calledApps.length > 0 ? { calledApps } : {}),
  };
}
