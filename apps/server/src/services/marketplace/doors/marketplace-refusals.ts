/**
 * How the marketplace's reads and bookkeeping doors refuse over HTTP once the
 * capability mount serves them (DOR-4978): the codes and sentences the hand
 * routes answered with.
 *
 * A capability refuses with a `CapabilityToolError`, whose problem comes from
 * a fixed table (`routes/capability-refusals.ts`, ADR 261123-170831), never the
 * handler's own words. So each refusal is one tool code here with its fixed
 * sentence. A marketplace error the hand routes mapped through
 * `mapErrorToProblem` keeps that mapping's code and sentence: one tool code per
 * problem code, listing every sentence the mapping says under it. The two
 * sentences that point at a field the mount never sends (`errors`,
 * `conflicts`) get their own shorter wording.
 *
 * @module services/marketplace/doors/marketplace-refusals
 */
import { z } from 'zod';
import type { ProblemCode } from '@dorkos/shared/problem';

import { CapabilityToolError } from '../../core/capabilities/capability-definition.js';
import { marketplaceProblemOf } from '../lib/error-problem.js';
import { DEV_LINK_SENTENCES, type DevLinkError } from '../dev-links/errors.js';
import type { PackageNotInstalledForUpdateError } from '../flows/update-selection.js';

/** One refusal: its problem code, its fixed sentence, and any other sentence it may say. */
export interface MarketplaceToolRefusal {
  /** The problem code. */
  readonly code: ProblemCode;
  /** The sentence sent for this refusal. */
  readonly detail: string;
  /** Other sentences this refusal may say, each sent as it is. */
  readonly alsoSays?: readonly string[];
  /** The extension members the hand route sent beside the sentence, read off the refusal. */
  readonly extensions?: (payload: unknown) => Readonly<Record<string, unknown>> | undefined;
}

/**
 * A dev link refusal's own fields (`DevLinkError.details`: a package `name`, an
 * `installedVersion`, a `realPath`), sent as the hand route sent them. Only
 * string values are read.
 */
const DevLinkDetails = z.object({ details: z.record(z.string(), z.string()) });

/** The dev link refusal's fields, or none. */
function devLinkDetailsOf(payload: unknown): Readonly<Record<string, string>> | undefined {
  const parsed = DevLinkDetails.safeParse(payload);
  if (!parsed.success || Object.keys(parsed.data.details).length === 0) return undefined;
  return parsed.data.details;
}

/** A dev link refusal under `code`: any of its fixed sentences, with its fields. */
function devLinkRefusal(code: ProblemCode, detail: string): MarketplaceToolRefusal {
  return { code, detail, alsoSays: DEV_LINK_SENTENCES, extensions: devLinkDetailsOf };
}

/** The packages and installations an update check could not find, as the hand route sent them. */
const NotInstalledForUpdate = z.object({
  packageNames: z.array(z.string()),
  installPaths: z.array(z.string()),
});

/** The marketplace reads' entries in the refusal table, keyed by tool code. */
export const MARKETPLACE_TOOL_REFUSALS = {
  MARKETPLACE_SOURCES_UNLISTED: {
    code: 'internal_error',
    detail: 'Couldn’t list the marketplace sources.',
  },
  MARKETPLACE_CACHE_UNREADABLE: {
    code: 'internal_error',
    detail: "Couldn't read the cache status. Try again.",
  },
  MARKETPLACE_INSTALLED_UNLISTED: {
    code: 'internal_error',
    detail: "Couldn't list installed packages. Try again.",
  },
  MARKETPLACE_INSTALLED_UNREADABLE: {
    code: 'internal_error',
    detail: "Couldn't read that installed package. Try again.",
  },
  MARKETPLACE_HELD_BACK_UNLISTED: {
    code: 'internal_error',
    detail: "Couldn't list held-back packages. Try again.",
  },
  MARKETPLACE_UPDATE_NOTICES_UNREAD: {
    code: 'internal_error',
    detail: "Couldn't read the update notices. Try again.",
  },
  MARKETPLACE_DEV_LINKS_UNAVAILABLE: {
    code: 'temporarily_unavailable',
    detail: "Dev links aren't available on this server right now.",
  },
  MARKETPLACE_DEV_LINKS_UNLISTED: {
    code: 'internal_error',
    detail: "Couldn't list dev links. Try again.",
  },
  // The bookkeeping doors (`marketplace-door-capabilities.ts`), as their hand routes said them.
  MARKETPLACE_CACHE_NOT_CLEARED: {
    code: 'internal_error',
    detail: "Couldn't clear the package cache. Try again.",
  },
  MARKETPLACE_CACHE_INSTALLS_UNREADABLE: {
    code: 'temporarily_unavailable',
    detail: "Nothing was removed. Some installs couldn't be read; the server log names them.",
  },
  MARKETPLACE_CACHE_NOT_PRUNED: {
    code: 'internal_error',
    detail: "Couldn't clean up the package cache. Try again.",
  },
  MARKETPLACE_NOTHING_TO_REVIEW: {
    code: 'conflict',
    detail: 'This package has nothing to review right now.',
  },
  MARKETPLACE_CARD_NOT_RAISED: {
    code: 'internal_error',
    detail: "Couldn't raise the approval card. Try again.",
  },
  // "Check now" on one source (`marketplace-source-refresh-capability.ts`), as its hand route said them.
  MARKETPLACE_SOURCE_NOT_FOUND: {
    code: 'not_found',
    detail: 'There is no package source by that name.',
  },
  MARKETPLACE_SOURCE_NOT_REFRESHED: {
    code: 'upstream_unavailable',
    detail: "Couldn't fetch that source's listing, and none is saved. Try again.",
  },
  // Adding and removing a source (`marketplace-source-write-capabilities.ts`).
  MARKETPLACE_SOURCE_NAME_TAKEN: {
    code: 'conflict',
    detail: 'A package source with that name already exists. Pick another name.',
  },
  MARKETPLACE_SOURCE_NAME_UNUSABLE: {
    code: 'invalid_request',
    detail: "That name can't be used. Use letters, numbers, dots, dashes and underscores.",
  },
  MARKETPLACE_SOURCE_ADDRESS_UNSUPPORTED: {
    code: 'invalid_request',
    detail: "DorkOS can't fetch from that address. Use an https:// or file:// address.",
  },
  MARKETPLACE_SOURCE_NOT_ADDED: {
    code: 'internal_error',
    detail: "Couldn't add the package source. Try again.",
  },
  MARKETPLACE_SOURCE_UNNAMED: { code: 'invalid_request', detail: 'Name the source to remove.' },
  MARKETPLACE_SOURCE_NOT_REMOVED: {
    code: 'internal_error',
    detail: "Couldn't remove the package source. Try again.",
  },
  // The person's own writes (`marketplace-person-write-capabilities.ts`).
  MARKETPLACE_HELD_BACK_CHANGED: {
    code: 'precondition_failed',
    detail: "That package isn't held back as shown. Check again, then decide.",
  },
  MARKETPLACE_DECISION_NOT_RECORDED: {
    code: 'internal_error',
    detail: "Couldn't record the decision. Try again.",
  },
  MARKETPLACE_KEPT_FILES_CHANGED: {
    code: 'precondition_failed',
    detail: 'The kept files changed since you looked. Nothing was changed.',
  },
  MARKETPLACE_DEV_LINK_NAME_INVALID: {
    code: 'invalid_request',
    detail: 'That is not a package name.',
  },
  MARKETPLACE_DEV_LINK_NOT_UNLINKED: {
    code: 'internal_error',
    detail: "Couldn't unlink the dev link. Try again.",
  },
  MARKETPLACE_PROJECT_PATH_REPEATED: {
    code: 'invalid_request',
    detail: 'Send `projectPath` only once.',
  },
  MARKETPLACE_PROJECT_PATH_OUTSIDE: {
    code: 'outside_boundary',
    detail: '`projectPath` is outside the folders DorkOS may use.',
  },
  // Previewing or unlinking a dev link (`marketplace-check-capabilities.ts`,
  // `marketplace-person-write-capabilities.ts`): `DevLinkError.toProblem()`
  // by its problem code, with the same sentences and fields.
  MARKETPLACE_DEV_LINK_INVALID_REQUEST: devLinkRefusal(
    'invalid_request',
    'No valid package found in this folder.'
  ),
  MARKETPLACE_DEV_LINK_FORBIDDEN: devLinkRefusal(
    'forbidden',
    "That folder can't be linked. Pick another folder DorkOS may use."
  ),
  MARKETPLACE_DEV_LINK_NOT_FOUND: devLinkRefusal(
    'not_found',
    "That project wasn't found. Pick another one."
  ),
  MARKETPLACE_DEV_LINK_CONFLICT: devLinkRefusal(
    'conflict',
    'Something else is installed under that name. Remove it first.'
  ),
  MARKETPLACE_DEV_LINK_PRECONDITION_FAILED: devLinkRefusal(
    'precondition_failed',
    'The folder changed after you approved it. Ask again.'
  ),
  MARKETPLACE_DEV_LINK_NOT_PREVIEWED: {
    code: 'internal_error',
    detail: "Couldn't preview the dev link. Try again.",
  },
  // Checking one package for an update (`marketplace-check-capabilities.ts`): the names
  // and paths it could not find ride along, as on the hand route.
  MARKETPLACE_UPDATE_NOT_INSTALLED: {
    code: 'not_found',
    detail: "Some of those packages aren't installed here.",
    extensions: (payload) => {
      const parsed = NotInstalledForUpdate.safeParse(payload);
      return parsed.success ? parsed.data : undefined;
    },
  },
  // What `mapErrorToProblem` (`../lib/error-problem.ts`) answers, by code.
  MARKETPLACE_INVALID_REQUEST: {
    code: 'invalid_request',
    // The mount sends no `errors`, so it says less than the hand routes' sentence.
    detail: "That package isn't valid.",
    alsoSays: [
      'That path resolves outside its own folder. Nothing was changed.',
      "That package or marketplace name can't be used. Pick another.",
      "This package ships files DorkOS can't install. Nothing was written.",
      "DorkOS can't fetch from that address. Use an https:// or file:// address.",
    ],
  },
  MARKETPLACE_OUTSIDE_BOUNDARY: {
    code: 'outside_boundary',
    detail: 'Pick a folder DorkOS may use.',
  },
  MARKETPLACE_CONFLICT: {
    code: 'conflict',
    // The mount sends no `conflicts`, so it says less than the hand routes' sentence.
    detail: 'Installing would clash with what is already here.',
    alsoSays: [
      'An app with that name is already connected. Remove or rename it, then install again.',
    ],
  },
  MARKETPLACE_SKIP_NOT_OFFERED: {
    code: 'precondition_failed',
    detail: 'This security fix changed since you saw it. Check again, then decide.',
  },
  // Undoing an update (`marketplace-revert-capability.ts`, DOR-4852).
  MARKETPLACE_UNDO_REFUSED: {
    code: 'conflict',
    detail: 'This package can’t go back to its earlier version. Nothing changed.',
  },
  MARKETPLACE_UNDO_CHANGED: {
    code: 'precondition_failed',
    detail: 'The earlier version changed since you looked. Nothing changed.',
  },
  MARKETPLACE_UNDO_FAILED: {
    code: 'internal_error',
    detail: 'Couldn’t put the earlier version back. The server log says why.',
  },
  MARKETPLACE_PRECONDITION_FAILED: {
    code: 'precondition_failed',
    detail: 'This package changed what it runs since you looked. Review it again.',
  },
  MARKETPLACE_NOT_FOUND: {
    code: 'not_found',
    detail: "That package isn't installed here.",
    alsoSays: [
      "Some of those packages aren't installed here.",
      'No configured marketplace lists that package.',
      "That marketplace isn't configured. Add it first.",
      "That version isn't in the package's repository.",
    ],
  },
  MARKETPLACE_UPSTREAM_UNAVAILABLE: {
    code: 'upstream_unavailable',
    detail: "Couldn't reach the package's repository. Try again.",
  },
  MARKETPLACE_INTERNAL_ERROR: {
    code: 'internal_error',
    detail: 'Something went wrong on the DorkOS side. Try again.',
  },
} as const satisfies Readonly<Record<string, MarketplaceToolRefusal>>;

/** A tool code of {@link MARKETPLACE_TOOL_REFUSALS}. */
export type MarketplaceRefusalCode = keyof typeof MARKETPLACE_TOOL_REFUSALS;

/** Whether `code` is a tool code of {@link MARKETPLACE_TOOL_REFUSALS}. */
function isMarketplaceRefusalCode(code: string): code is MarketplaceRefusalCode {
  return Object.hasOwn(MARKETPLACE_TOOL_REFUSALS, code);
}

/**
 * A marketplace refusal, as a handler throws it.
 *
 * @param code - The tool code.
 * @param error - The sentence, when the entry lists more than one; else its own.
 */
export function marketplaceRefusal(
  code: MarketplaceRefusalCode,
  error?: string
): CapabilityToolError {
  return new CapabilityToolError({
    code,
    error: error ?? MARKETPLACE_TOOL_REFUSALS[code].detail,
  });
}

/**
 * What a marketplace error the hand routes answered through `mapErrorToProblem`
 * throws on the mount: the same code and sentence, and the same log line. The
 * problem's extension members (`errors`, `conflicts`) do not ride along.
 *
 * @param err - What the marketplace threw.
 */
export function marketplaceFailure(err: unknown): CapabilityToolError {
  const problem = marketplaceProblemOf(err);
  const code = `MARKETPLACE_${problem.code.toUpperCase()}`;
  return isMarketplaceRefusalCode(code)
    ? marketplaceRefusal(code, problem.detail)
    : marketplaceRefusal('MARKETPLACE_INTERNAL_ERROR');
}

/**
 * Put one field on a refusal's payload that the caller is sent and the log is not. The mount
 * writes a refusal's payload to the debug log; these hold folder paths and what a package runs,
 * which no marketplace log line has carried. Not enumerable, so the logger's JSON skips it and the
 * schema that reads the refusal back still finds it.
 *
 * @param payload - The refusal's code and sentence.
 * @param name - The field.
 * @param value - What it holds.
 */
export function keptFromLog(
  payload: Record<string, unknown>,
  name: string,
  value: unknown
): Record<string, unknown> {
  return Object.defineProperty(payload, name, { value, enumerable: false });
}

/**
 * What a dev link refusal throws on the mount: the code, status, sentence and
 * fields `DevLinkError.toProblem()` answered with on the hand route.
 *
 * @param err - The dev link's refusal.
 */
export function devLinkFailure(err: DevLinkError): CapabilityToolError {
  const problem = err.toProblem();
  const code = `MARKETPLACE_DEV_LINK_${problem.code.toUpperCase()}`;
  if (!isMarketplaceRefusalCode(code)) return marketplaceRefusal('MARKETPLACE_INTERNAL_ERROR');
  return new CapabilityToolError(
    keptFromLog({ code, error: problem.detail }, 'details', err.details)
  );
}

/**
 * What an update check of a package installed nowhere in view throws on the
 * mount: the hand route's `404`, with the names and paths it could not find.
 *
 * @param err - The update flow's refusal.
 */
export function updateNotInstalled(err: PackageNotInstalledForUpdateError): CapabilityToolError {
  return new CapabilityToolError({
    code: 'MARKETPLACE_UPDATE_NOT_INSTALLED',
    error: MARKETPLACE_TOOL_REFUSALS.MARKETPLACE_UPDATE_NOT_INSTALLED.detail,
    packageNames: err.packageNames,
    installPaths: err.installPaths,
  });
}
