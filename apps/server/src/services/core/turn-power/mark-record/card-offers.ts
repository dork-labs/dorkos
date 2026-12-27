/**
 * What a card a turn's outside text raised may offer so that the next one isn't raised (spec
 * `fewer-asks` §8.4): trust the one place it read, or set the agent's own Outside text to Don't ask.
 * The card's row keeps what the turn read ({@link holdToKeep}); the offers are worked out from it each
 * time the card is read ({@link offersNow}), so one that no longer holds is gone. No gate reads any of
 * this, and it changes no setting.
 *
 * ## An offer is made only when it would have prevented this card
 *
 * - The caller found the mark to be the only reason the card was raised, and every source of the
 *   hold known (`card-reason.ts`).
 * - The owner made the agent: no other takes the trusted list, nor everyone's setting (§7.3).
 * - A trust offer needs every source to be one a trusted entry could cover, by the reads' own check
 *   (`trusted-sources.ts`). A room, a chat, memory or a DorkOS tool never is, nor a command that may
 *   have reached another host, so any of them ends it.
 * - The agent's own setting is offered only where the caller says the gate follows it and it lets
 *   reads through in such a turn.
 *
 * ## What a trust offer names
 *
 * Only a connected account does, and only when it is the one source not trusted now: the exact place
 * the read proved, or, for Linear with no team proven and named, the account for the person to narrow. Everything
 * else is a way to Settings that fills nothing in, since text the agent read can cause the card.
 *
 * @module services/core/turn-power/mark-record/card-offers
 */
import type {
  ApprovalMarkOffer,
  MarkHeldSource,
  StoredMarkHold,
} from '@dorkos/shared/approval-schemas';
import {
  NARROWABLE_TOOLKIT_SCOPES,
  TrustedHostPathSchema,
  type NewTrustedSource,
  type TrustedPlaceNames,
  type TrustSubject,
} from '@dorkos/shared/permissions';
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import { logger } from '../../../../lib/logger.js';
import { outsideTextStopFor } from './outside-text-switch.js';
import { trustedEntryNow } from './source-blocks.js';
import { folderTrustedSince, ownerMadeAgentAt, wouldBeTrustedWith } from './trusted-sources.js';

/** Apps where one click may trust the whole account, by toolkit. None yet: Security adds each one. */
const WHOLE_ACCOUNT_IN_ONE_CLICK: ReadonlySet<string> = new Set();

/** The app whose account opens the add form when no place in it was proven. */
const PICKS_A_PLACE = 'linear';

/** What the offers need to know about accounts and agents. Set once at boot. */
export interface MarkOfferFacts {
  /** The app a connected account belongs to, or `undefined` once the account is gone. */
  accountToolkit: (connectionId: string) => string | undefined;
  /** The id of the registered agent at this home. */
  agentIdAt: (agentPath: string) => string | undefined;
  /** An account, whole or narrowed to one place, by the names its confirm uses. */
  nameAccount: (
    connectionId: string,
    place?: Pick<TrustedPlaceNames, 'kind' | 'value'>
  ) => Extract<TrustSubject, { kind: 'connection' }> | undefined;
  /** An agent's name, as its confirm uses it. */
  nameAgent: (agentId: string) => string;
}

let facts: MarkOfferFacts | undefined;

/**
 * Set where accounts and agents are read. Called once at startup; until then nothing is offered.
 *
 * @param next - The lookups, or `undefined`.
 */
export function setMarkOfferFacts(next: MarkOfferFacts | undefined): void {
  facts = next;
}

/** A source as a card's row keeps it, or `undefined` for one no trusted entry could cover. */
function heldSource(source: ReadMarkSource, agentPath: string): MarkHeldSource | undefined {
  switch (source.kind) {
    case 'connector': {
      const { connectionId, scope } = source;
      return { kind: 'connector', connectionId, ...(scope ? { scope: { ...scope } } : {}) };
    }
    case 'web':
      return source.host !== undefined && source.soleHost === true
        ? { kind: 'web', host: source.host.toLowerCase(), soleHost: true }
        : undefined;
    case 'shell-network': {
      if (source.host === undefined || source.soleHost !== true) return undefined;
      const repo = TrustedHostPathSchema.safeParse(source.repo);
      return {
        kind: 'shell-network',
        host: source.host.toLowerCase(),
        soleHost: true,
        ...(repo.success && source.soleRepo === true ? { repo: repo.data, soleRepo: true } : {}),
      };
    }
    case 'mcp':
      return source.server !== undefined && source.endpoint !== undefined
        ? { kind: 'mcp', server: source.server, endpoint: source.endpoint }
        : undefined;
    case 'file-place':
      // Judged now, by its real path: the row keeps none.
      return source.path !== undefined &&
        wouldBeTrustedWith({ kind: 'local-path', path: source.path }, source, { agentPath })
        ? { kind: 'file-place' }
        : undefined;
    default:
      return undefined;
  }
}

/** Every source as the row keeps it, or `undefined` when trusting them all is not possible. */
function heldSources(
  sources: readonly ReadMarkSource[],
  agentPath: string
): MarkHeldSource[] | undefined {
  const held: MarkHeldSource[] = [];
  for (const source of sources) {
    // A folder trusted now is no part of the hold, and the row could not say so later.
    if (source.kind === 'file-place' && trustedEntryNow(source, agentPath)) continue;
    const kept = heldSource(source, agentPath);
    if (!kept) return undefined;
    held.push(kept);
  }
  return held.length > 0 ? held : undefined;
}

/**
 * What a card's row keeps so its offers can be worked out when it is read, or `undefined` when
 * there is nothing to offer now. Never throws.
 *
 * @param sources - Every source of the hold, all of them known.
 * @param agentPath - The agent's home, from its verified identity.
 * @param agentSetting - Whether the agent's own Outside text setting would have let the reads
 *   through and lifted the gate that raised the card.
 */
export function holdToKeep(
  sources: readonly ReadMarkSource[],
  agentPath: string | undefined,
  agentSetting: boolean
): StoredMarkHold | undefined {
  try {
    if (agentPath === undefined) return undefined;
    const held = heldSources(sources, agentPath);
    const switchAgentId = agentSetting ? facts?.agentIdAt(agentPath) : undefined;
    const hold: StoredMarkHold = {
      ...(held ? { sources: held } : {}),
      ...(switchAgentId !== undefined ? { switchAgentId } : {}),
    };
    return offersNow(hold, agentPath, new Date().toISOString()).length > 0 ? hold : undefined;
  } catch (err) {
    logger.warn('[approvals] could not tell what a card may offer; it offers nothing', {
      err: String(err),
    });
    return undefined;
  }
}

/** The widest entry that could cover a kept source; none for an account that is gone. */
function widestEntry(
  source: Exclude<MarkHeldSource, { kind: 'file-place' }>
): NewTrustedSource | undefined {
  switch (source.kind) {
    case 'connector': {
      const toolkit = facts?.accountToolkit(source.connectionId);
      if (toolkit === undefined) return undefined;
      return { kind: 'connection', connectionId: source.connectionId, toolkit };
    }
    case 'mcp':
      return { kind: 'mcp-server', server: source.server, endpoint: source.endpoint };
    default:
      return { kind: 'host', host: source.host };
  }
}

/** The offer for the one account a turn read. */
function accountOffer(
  source: Extract<MarkHeldSource, { kind: 'connector' }>,
  agentPath: string
): ApprovalMarkOffer {
  const { connectionId, scope } = source;
  const toolkit = facts!.accountToolkit(connectionId)!.toLowerCase();
  const named = facts!.nameAccount(connectionId, scope);
  const provable = Object.entries(NARROWABLE_TOOLKIT_SCOPES).some(
    ([app, kind]) => app === toolkit && kind === scope?.kind
  );
  if ((scope && provable) || (!scope && WHOLE_ACCOUNT_IN_ONE_CLICK.has(toolkit))) {
    const entry = {
      kind: 'connection' as const,
      connectionId,
      toolkit,
      ...(scope ? { scope } : {}),
    };
    // A team is offered in one click only by name: its id tells a person nothing.
    const nameless = scope?.kind === 'team' && named?.place?.name === undefined;
    if (named && !nameless && wouldBeTrustedWith(entry, source, { agentPath })) {
      const { app, account, place } = named;
      const names = { app, account, ...(place?.name ? { place: place.name } : {}) };
      return { kind: 'trust-place', entry, names };
    }
  }
  if (named && toolkit === PICKS_A_PLACE) {
    return { kind: 'trust-pick', connectionId, toolkit, app: named.app };
  }
  return { kind: 'trust-settings' };
}

/** The trust offer for a kept hold, judged against the trusted list now. */
function trustOffer(
  sources: readonly MarkHeldSource[],
  agentPath: string,
  raisedAt: string
): ApprovalMarkOffer | undefined {
  const untrusted = sources.filter((source) => trustedEntryNow(source, agentPath) === undefined);
  if (untrusted.length === 0) return undefined;
  for (const source of untrusted) {
    if (source.kind === 'file-place') {
      if (folderTrustedSince(raisedAt)) return undefined;
      continue;
    }
    const entry = widestEntry(source);
    if (!entry || !wouldBeTrustedWith(entry, source, { agentPath })) return undefined;
  }
  const [only] = untrusted;
  return untrusted.length === 1 && only!.kind === 'connector'
    ? accountOffer(only!, agentPath)
    : { kind: 'trust-settings' };
}

/**
 * What a card may offer now: at most one trust offer, then the agent's own setting. Empty when the
 * owner didn't make the agent, when each place is trusted already or its account is gone, and when
 * the agent's setting no longer asks. Never throws.
 *
 * @param hold - What the card's row kept ({@link holdToKeep}).
 * @param agentPath - The home of the agent that asked, as the row recorded it.
 * @param raisedAt - When the card was raised, ISO 8601.
 */
export function offersNow(
  hold: StoredMarkHold,
  agentPath: string | undefined,
  raisedAt: string
): ApprovalMarkOffer[] {
  try {
    if (agentPath === undefined || !ownerMadeAgentAt(agentPath)) return [];
    const trust = hold.sources && trustOffer(hold.sources, agentPath, raisedAt);
    const agentId = hold.switchAgentId;
    const known = facts;
    const setting =
      agentId !== undefined &&
      known !== undefined &&
      known.agentIdAt(agentPath) === agentId &&
      outsideTextStopFor(agentPath) === 'ask';
    return [
      ...(trust ? [trust] : []),
      ...(setting
        ? [{ kind: 'outside-text-off' as const, agentId, agentName: known.nameAgent(agentId) }]
        : []),
    ];
  } catch (err) {
    logger.warn('[approvals] could not work out what a card may offer; it offers nothing', {
      err: String(err),
    });
    return [];
  }
}
