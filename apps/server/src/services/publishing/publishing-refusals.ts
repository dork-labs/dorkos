/**
 * How the page capabilities refuse (spec `publish-and-share` §8.3, §8.4): each
 * a tool code, and the problem code, fixed sentence and extension members the
 * HTTP doors answer with (`routes/capability-refusals.ts`). An extension member
 * is drawn from the refusal by its own schema in `@dorkos/shared/publishing-schemas`,
 * so nothing else on it reaches a caller. No sentence or member carries the
 * account's key, a link or a file's contents.
 *
 * @module services/publishing/publishing-refusals
 */
import type { z } from 'zod';
import { PUBLISH_SHARING_OFF } from '@dork-labs/cloud-api';
import type { ProblemCode } from '@dorkos/shared/problem';
import {
  NotPublishableProblemSchema,
  PageChangedProblemSchema,
  PublishLimitProblemSchema,
  PublishingUnavailableProblemSchema,
  SourceChangedProblemSchema,
  type PagePreview,
  type PageRow,
  type PublishingUnavailableReason,
} from '@dorkos/shared/publishing-schemas';

import { CapabilityToolError } from '../core/capabilities/capability-definition.js';
import type { PublishCopyFailure } from './copy-port.js';
import { PublishServiceRefusal, PublishServiceUnreachable } from './publish-client.js';

/**
 * The sentences, each a fixed string (app copy, §12.6).
 *
 * @internal Exported for testing.
 */
export const PUBLISHING_SENTENCES = {
  noAccount: 'Publishing needs a DorkOS Publish account. You can open this on the canvas.',
  keyRefused: 'Your DorkOS Publish key doesn’t work. Check it in Settings.',
  keyLacksAbility: 'Your DorkOS Publish key can’t do this. Check it in Settings.',
  keyCannotShare: 'Your DorkOS Publish key can’t share pages, or update one that’s shared.',
  planRequired: 'Publishing needs an active plan. Get or renew one in DorkOS Cloud. Pages stay up.',
  notFound: 'That page or source doesn’t exist here, or isn’t yours to read.',
  sourceChanged: 'Those files changed since you looked. Check the new list, then publish.',
  pageChanged: 'This page changed since you read it. Read it again, then retry.',
  notPublishable: 'This can’t be published as a page yet.',
  docTooLarge: 'This doc is too long to publish. Make it shorter, then try again.',
  docTooComplex: 'This doc is too complex to publish. Make it shorter or simpler, then try again.',
  docRenderUnavailable: 'DorkOS couldn’t prepare this doc to publish. Try again in a moment.',
  publishLimit: 'This is over a publishing limit. Make it smaller, then try again.',
  unreachable: 'DorkOS Publish didn’t answer. Try again soon.',
  rateLimited: 'Too many publishing calls. Wait a moment, then try again.',
  agentNeeded: 'Name the agent whose folder holds it.',
  personOnly: 'Only a person can set the DorkOS Publish key, in Settings.',
  programCannotPublish:
    'A program can’t publish, update or share a page. A person or an agent can.',
  serviceError: 'DorkOS Publish couldn’t read that call. Nothing was saved.',
  sharingOff: 'Turn on Published pages in the Control Center. Unsharing and take-down still work.',
  passwordOn: 'This page’s password is already on. Ask for a new one instead.',
  passwordOff: 'This page’s password is off. Turn it on first.',
  sharingOffInPublish:
    'Sharing is switched off in DorkOS Publish. Unsharing and take-down still work.',
  linkOn: 'Anyone with the link can already open this page.',
  linkNotAvailable: 'Sharing by link isn’t available yet. A password still works.',
  sharedUpdateHeld:
    'This page is shared, so only a person or a chat with no outside words can update it.',
  entryInvalid: 'That isn’t an email address or a domain. Check it, then try again.',
  publicSuffix: 'That’s a whole web ending, not one domain. Name the domain itself.',
  publicMailProvider: 'That’s a public email service. Add one address there instead.',
  domainRefused: 'That domain can’t go on a list. Add one address there instead.',
  listFull: 'This page’s list is full. Nobody more can be added.',
  listDomainsFull: 'This page has all the domains it can hold. Add single addresses instead.',
} as const;

/** How long a caller waits after DorkOS Publish did not answer. */
const UNREACHABLE_RETRY_MS = 30_000;

/** One refusal: its problem code, sentences, and the members it carries. */
export interface PublishingToolRefusal {
  readonly code: ProblemCode;
  readonly detail: string;
  readonly alsoSays?: readonly string[];
  /** The extension members, read off the refusal by their schema; nothing else. */
  readonly extensions?: (payload: unknown) => Readonly<Record<string, unknown>> | undefined;
  /** Send the refusal's `retryAfterMs`, with its `Retry-After` header. */
  readonly retries?: true;
}

/** Read a refusal's members by one schema; `undefined` when they do not parse. */
function membersBy(schema: z.ZodType): (payload: unknown) => Record<string, unknown> | undefined {
  return (payload) => {
    const parsed = schema.safeParse(payload);
    return parsed.success ? (parsed.data as Record<string, unknown>) : undefined;
  };
}

/** The page capabilities' entries in the refusal table, keyed by tool code. */
export const PUBLISHING_TOOL_REFUSALS: Readonly<Record<string, PublishingToolRefusal>> = {
  PUBLISHING_UNAVAILABLE: {
    code: 'publishing_unavailable',
    detail: PUBLISHING_SENTENCES.noAccount,
    alsoSays: [
      PUBLISHING_SENTENCES.keyRefused,
      PUBLISHING_SENTENCES.keyLacksAbility,
      PUBLISHING_SENTENCES.keyCannotShare,
      PUBLISHING_SENTENCES.planRequired,
    ],
    extensions: membersBy(PublishingUnavailableProblemSchema),
  },
  PAGE_NOT_FOUND: { code: 'not_found', detail: PUBLISHING_SENTENCES.notFound },
  PAGE_SOURCE_CHANGED: {
    code: 'source_changed',
    detail: PUBLISHING_SENTENCES.sourceChanged,
    extensions: membersBy(SourceChangedProblemSchema),
  },
  PAGE_CHANGED: {
    code: 'page_changed',
    detail: PUBLISHING_SENTENCES.pageChanged,
    extensions: membersBy(PageChangedProblemSchema),
  },
  PAGE_NOT_PUBLISHABLE: {
    code: 'not_publishable',
    detail: PUBLISHING_SENTENCES.notPublishable,
    alsoSays: [
      PUBLISHING_SENTENCES.docTooLarge,
      PUBLISHING_SENTENCES.docTooComplex,
      PUBLISHING_SENTENCES.docRenderUnavailable,
    ],
    extensions: membersBy(NotPublishableProblemSchema),
  },
  PAGE_PUBLISH_LIMIT: {
    code: 'publish_limit',
    detail: PUBLISHING_SENTENCES.publishLimit,
    alsoSays: [PUBLISHING_SENTENCES.listFull, PUBLISHING_SENTENCES.listDomainsFull],
    extensions: membersBy(PublishLimitProblemSchema),
  },
  PUBLISHING_UNREACHABLE: {
    code: 'temporarily_unavailable',
    detail: PUBLISHING_SENTENCES.unreachable,
    retries: true,
  },
  PUBLISHING_RATE_LIMITED: {
    code: 'rate_limited',
    detail: PUBLISHING_SENTENCES.rateLimited,
    retries: true,
  },
  PAGE_SOURCE_AGENT_NEEDED: { code: 'invalid_request', detail: PUBLISHING_SENTENCES.agentNeeded },
  PUBLISHING_KEY_PERSON_ONLY: { code: 'person_only', detail: PUBLISHING_SENTENCES.personOnly },
  PAGE_PROGRAM_CANNOT_PUBLISH: {
    code: 'forbidden',
    detail: PUBLISHING_SENTENCES.programCannotPublish,
  },
  PUBLISHING_SERVICE_ERROR: { code: 'internal_error', detail: PUBLISHING_SENTENCES.serviceError },
  PAGE_SHARING_OFF: { code: 'sharing_off', detail: PUBLISHING_SENTENCES.sharingOff },
  PAGE_SHARING_OFF_IN_PUBLISH: {
    code: 'sharing_off',
    detail: PUBLISHING_SENTENCES.sharingOffInPublish,
  },
  PAGE_LINK_NOT_AVAILABLE: {
    code: 'link_not_available',
    detail: PUBLISHING_SENTENCES.linkNotAvailable,
  },
  PAGE_SHARED_UPDATE_HELD: { code: 'forbidden', detail: PUBLISHING_SENTENCES.sharedUpdateHeld },
  PAGE_PASSWORD_STATE: {
    code: 'conflict',
    detail: PUBLISHING_SENTENCES.passwordOn,
    alsoSays: [PUBLISHING_SENTENCES.passwordOff, PUBLISHING_SENTENCES.linkOn],
  },
  PAGE_LIST_ENTRY_REFUSED: {
    code: 'invalid_request',
    detail: PUBLISHING_SENTENCES.entryInvalid,
    alsoSays: [
      PUBLISHING_SENTENCES.publicSuffix,
      PUBLISHING_SENTENCES.publicMailProvider,
      PUBLISHING_SENTENCES.domainRefused,
    ],
  },
};

/** A refusal with its tool code, sentence and members. */
function refuse(code: string, error: string, members: Record<string, unknown> = {}) {
  return new CapabilityToolError({ code, error, ...members });
}

/** The sentence an agent reads for each reason this install cannot publish. */
const UNAVAILABLE_SENTENCES: Record<PublishingUnavailableReason, string> = {
  no_account: PUBLISHING_SENTENCES.noAccount,
  key_refused: PUBLISHING_SENTENCES.keyRefused,
  key_lacks_ability: PUBLISHING_SENTENCES.keyLacksAbility,
  plan_required: PUBLISHING_SENTENCES.planRequired,
};

/**
 * `publishing_unavailable`: no key, a refused key, a key that lacks the
 * ability, or an account with no active plan.
 */
export function publishingUnavailable(reason: PublishingUnavailableReason): CapabilityToolError {
  return refuse('PUBLISHING_UNAVAILABLE', UNAVAILABLE_SENTENCES[reason], {
    reason,
    ...(reason === 'no_account' ? { offer: 'canvas' } : {}),
  });
}

/** The key lacks `pages:share`: the same `key_lacks_ability`, saying what it couldn't do. */
export function keyCannotShare(): CapabilityToolError {
  return refuse('PUBLISHING_UNAVAILABLE', PUBLISHING_SENTENCES.keyCannotShare, {
    reason: 'key_lacks_ability',
  });
}

/** DorkOS Publish doesn't yet let a page open by its link alone. Nothing changed. */
function linkNotAvailable(): CapabilityToolError {
  return refuse('PAGE_LINK_NOT_AVAILABLE', PUBLISHING_SENTENCES.linkNotAvailable);
}

/**
 * An update that would show a shared page's people something new, from a turn
 * that read outside words or from the remote `/mcp`: the share tools' own rules
 * (Security, Dec 12), held for a person until a card can carry it.
 */
export function sharedUpdateHeld(): CapabilityToolError {
  return refuse('PAGE_SHARED_UPDATE_HELD', PUBLISHING_SENTENCES.sharedUpdateHeld);
}

/** The link is already on, so there is nothing to turn on. */
export function linkAlreadyOn(): CapabilityToolError {
  return refuse('PAGE_PASSWORD_STATE', PUBLISHING_SENTENCES.linkOn);
}

/** `not_found`: one body for a missing page or source and one this caller may not read. */
export function pageNotFound(): CapabilityToolError {
  return refuse('PAGE_NOT_FOUND', PUBLISHING_SENTENCES.notFound);
}

/** The sentence for a doc refused for its own size or shape, by reason. */
const DOC_REFUSAL_SENTENCES: Readonly<Record<string, string>> = {
  doc_too_large: PUBLISHING_SENTENCES.docTooLarge,
  doc_too_complex: PUBLISHING_SENTENCES.docTooComplex,
  doc_render_unavailable: PUBLISHING_SENTENCES.docRenderUnavailable,
};

/** `not_publishable`, with why and, for one file, which. */
export function notPublishable(reason: string, path?: string): CapabilityToolError {
  const sentence = DOC_REFUSAL_SENTENCES[reason] ?? PUBLISHING_SENTENCES.notPublishable;
  return refuse('PAGE_NOT_PUBLISHABLE', sentence, {
    reason,
    ...(path ? { path } : {}),
  });
}

/** `source_changed`, with the list as it is now. */
export function sourceChanged(preview?: PagePreview): CapabilityToolError {
  return refuse('PAGE_SOURCE_CHANGED', PUBLISHING_SENTENCES.sourceChanged, {
    ...(preview ? { preview } : {}),
  });
}

/** `page_changed`, with the page as it is now when it could be read. */
export function pageChanged(page?: PageRow): CapabilityToolError {
  return refuse('PAGE_CHANGED', PUBLISHING_SENTENCES.pageChanged, page ? { page } : {});
}

/** A person, not an agent, names the agent whose folder holds the source. */
export function agentNeeded(): CapabilityToolError {
  return refuse('PAGE_SOURCE_AGENT_NEEDED', PUBLISHING_SENTENCES.agentNeeded);
}

/** Only a person sets the key. */
export function keyPersonOnly(): CapabilityToolError {
  return refuse('PUBLISHING_KEY_PERSON_ONLY', PUBLISHING_SENTENCES.personOnly);
}

/** `forbidden`: a caller that is neither a person nor an agent publishes nothing (Security, PS5). */
export function programCannotPublish(): CapabilityToolError {
  return refuse('PAGE_PROGRAM_CANNOT_PUBLISH', PUBLISHING_SENTENCES.programCannotPublish);
}

/** Sharing is off: Published pages is off on this install. */
export function sharingOff(): CapabilityToolError {
  return refuse('PAGE_SHARING_OFF', PUBLISHING_SENTENCES.sharingOff);
}

/**
 * Sharing is off in DorkOS Publish itself: switched off server-side, with no app
 * release. The same `sharing_off` problem and title as {@link sharingOff}, with
 * its own detail, because the person has nothing to turn on here.
 */
function sharingOffInPublish(): CapabilityToolError {
  return refuse('PAGE_SHARING_OFF_IN_PUBLISH', PUBLISHING_SENTENCES.sharingOffInPublish);
}

/**
 * Refuse a password change the page's ways in already settle: turning it on
 * while it is on or while the link is on, or a new one while it is off.
 *
 * @param page - The page as just read.
 * @param need - Whether the change needs the password `on` or `off` first.
 */
export function passwordState(
  page: { readonly waysIn: { readonly password: boolean; readonly link: boolean } },
  need: 'on' | 'off'
): void {
  if (need === 'off' && page.waysIn.link) {
    throw refuse('PAGE_PASSWORD_STATE', PUBLISHING_SENTENCES.linkOn);
  }
  if (need === 'off' && page.waysIn.password) {
    throw refuse('PAGE_PASSWORD_STATE', PUBLISHING_SENTENCES.passwordOn);
  }
  if (need === 'on' && !page.waysIn.password) {
    throw refuse('PAGE_PASSWORD_STATE', PUBLISHING_SENTENCES.passwordOff);
  }
}

/** The sentence for a list entry DorkOS Publish refused, by its `malformed_request` reason. */
const LIST_ENTRY_SENTENCES: Readonly<Record<string, string>> = {
  entry_invalid: PUBLISHING_SENTENCES.entryInvalid,
  public_suffix: PUBLISHING_SENTENCES.publicSuffix,
  public_mail_provider: PUBLISHING_SENTENCES.publicMailProvider,
  domain_refused: PUBLISHING_SENTENCES.domainRefused,
};

/** The copy maker's refusal, as the capability's. */
export function copyRefusal(failure: PublishCopyFailure): CapabilityToolError {
  if (failure.code === 'not_found') return pageNotFound();
  if (failure.code === 'publish_limit') {
    return refuse('PAGE_PUBLISH_LIMIT', PUBLISHING_SENTENCES.publishLimit, {
      limit: failure.limit,
      max: failure.max,
    });
  }
  return notPublishable(failure.reason, failure.path);
}

/**
 * DorkOS Publish's refusal, in the app's own shape (§8.3): a refused key, a
 * key without the ability and a write after the plan lapsed are
 * `publishing_unavailable`; the rest keep their contract fields. Anything
 * else is passed on as it was thrown.
 *
 * @param error - What a contract call threw.
 */
export function serviceRefusal(error: unknown): unknown {
  if (error instanceof PublishServiceUnreachable) {
    return refuse('PUBLISHING_UNREACHABLE', PUBLISHING_SENTENCES.unreachable, {
      retryAfterMs: UNREACHABLE_RETRY_MS,
    });
  }
  if (!(error instanceof PublishServiceRefusal)) return error;
  const { reason, path, limit, max } = error.fields;
  switch (error.code) {
    case 'unauthenticated':
    case 'invalid_token':
      return publishingUnavailable('key_refused');
    case 'scope_required':
      return error.fields.missingAbility === 'pages:share'
        ? keyCannotShare()
        : publishingUnavailable('key_lacks_ability');
    case 'plan_required':
      return publishingUnavailable('plan_required');
    // Sharing is switched off in DorkOS Publish, server-side: the same title as
    // this install's own off, and a detail of its own.
    case PUBLISH_SHARING_OFF.code:
      return sharingOffInPublish();
    case 'not_found':
      return pageNotFound();
    case 'page_changed':
      return pageChanged();
    case 'source_changed':
      return sourceChanged();
    case 'not_publishable':
      return notPublishable(reason ?? 'refused', path);
    case 'publish_limit': {
      const sentence =
        limit === 'list_entries'
          ? PUBLISHING_SENTENCES.listFull
          : limit === 'list_domains'
            ? PUBLISHING_SENTENCES.listDomainsFull
            : PUBLISHING_SENTENCES.publishLimit;
      return refuse('PAGE_PUBLISH_LIMIT', sentence, { limit: limit ?? 'unknown', max: max ?? 0 });
    }
    case 'malformed_request': {
      // The reasons a person can act on; the rest are this app's own mistakes.
      if (reason === 'link_not_available') return linkNotAvailable();
      if (reason === 'link_on') return linkAlreadyOn();
      const entry = reason ? LIST_ENTRY_SENTENCES[reason] : undefined;
      if (entry) return refuse('PAGE_LIST_ENTRY_REFUSED', entry);
      if (reason === 'password_on' || reason === 'password_off') {
        const sentence = reason === 'password_on' ? 'passwordOn' : 'passwordOff';
        return refuse('PAGE_PASSWORD_STATE', PUBLISHING_SENTENCES[sentence]);
      }
      return refuse('PUBLISHING_SERVICE_ERROR', PUBLISHING_SENTENCES.serviceError);
    }
    case 'rate_limited':
      return refuse('PUBLISHING_RATE_LIMITED', PUBLISHING_SENTENCES.rateLimited, {
        retryAfterMs: error.retryAfterMs ?? UNREACHABLE_RETRY_MS,
      });
    default:
      return refuse('PUBLISHING_SERVICE_ERROR', PUBLISHING_SENTENCES.serviceError);
  }
}

/**
 * Run one contract call, turning its refusal into the capability's.
 *
 * @param run - The call.
 */
export async function onService<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw serviceRefusal(error);
  }
}
