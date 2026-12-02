/**
 * The shapes of one home's link answer (`routes/link-answer.ts`), kept here so
 * a Mac home (`services/core/mac-home/`) can name them without importing a
 * route; startup hands it the route's function.
 *
 * @module services/core/hub-relay/link-answer-types
 */
import type { Problem } from '@dorkos/shared/problem';
import type { AnyRelayLinkResponse, LinkedVia, RelayDialPath } from '@dorkos/shared/wire/link';
import type { LinkComputerInput } from './computer-store.js';
import type { LinkCodeRedemption, RedeemedLinkCode } from './link-codes.js';
import type { HubLinkSigner } from './relay-endpoint.js';

/** What a home's link answer reads and writes, injectable for tests. */
export interface LinkAnswerDeps {
  /** Whether this home links computers here at all. */
  isHub: () => boolean;
  /** The origin the computer signed: the hub's while it serves, or the pipe's far origin; `null` otherwise. */
  servingOrigin: () => string | null;
  /** The home's key, or `null` while it cannot sign. */
  signer: () => HubLinkSigner | null;
  /** The account the hub is assigned to, when it knows it. */
  owner: () => { ownerAccountId: string; issuer: string } | null;
  /** Redeem a code: on a Mac, only the codes bound to this pipe. */
  consume: (code: string) => LinkCodeRedemption;
  /** Store the computer, from the code it spent. */
  link: (input: LinkComputerInput, redeemed: RedeemedLinkCode) => Promise<unknown>;
  /** Whether the linked computers' file reads (missing counts): checked before a code is spent. */
  readable: () => boolean;
  /**
   * The pipe and the dial path the answer names. A hub's: `https` and
   * `/api/relay/computer`; a Mac's: its pipe's and `/relay/computer`. Never
   * from the request.
   */
  pipe?: () => { linkedVia: LinkedVia; dialPath: RelayDialPath };
}

/**
 * Thrown when a link through a Mac home's pipe would take a pipe another
 * linked computer is bound to: refused 409, the first computer kept (step W6).
 */
export class PipeTakenError extends Error {
  constructor() {
    super('That pipe already links another computer');
    this.name = 'PipeTakenError';
  }
}

/** What answering one link request came to. */
export type LinkAnswer =
  | { kind: 'not-found' }
  | { kind: 'problem'; problem: Problem }
  | { kind: 'ok'; body: AnyRelayLinkResponse };
