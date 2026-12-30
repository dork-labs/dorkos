/**
 * Native cards on the home (spec `space-computer-contract` §5.7 and proof
 * G12, step W14): a runtime's own approval ask on another computer, kept as
 * that computer's report.
 *
 * - **Key.** A card is keyed by the proven computer, the boot its latest
 *   applied status names, the run and the ask: `(hostId, bootId, runId,
 *   askId)`, never by the ask's id alone. The run comes from the status's own
 *   list of pending asks, never from the ask, and must be one that status
 *   says the computer holds.
 * - **Made from a status.** An ask seen on a chat's stream is kept as an offer
 *   until the computer's status lists it; only then is it a card. A status
 *   withdraws only its own computer's cards: those of another boot, and those
 *   it no longer lists. An ask already pending in the first status this home
 *   applies for a boot, with no offer (the home restarted while it waited),
 *   is kept as expired, so it is never answered (W16 answers it no). A later
 *   ask whose offer has not arrived yet waits for it.
 * - **One card per ask.** An ask id carded once in a boot is never carded
 *   again in that boot, so dropping and listing it again cannot renew its
 *   time or ask for a second yes.
 * - **What it shows.** The tool's name only when it is plain (letters,
 *   digits, `_ . : -`, at most 64), and never a DorkOS tool's, whatever
 *   runtime the computer names (those cross as `tools.call`). A cleaned,
 *   bounded preview of the input, marked when it was shortened. A label
 *   naming the computer, from the home's own record, and its runtime from a
 *   fixed list, never DorkOS.
 * - **What it binds to.** A digest over the whole input as it arrived, before
 *   any cleaning, so a yes approves exactly what the runtime will run.
 * - **What a person can read in full.** The whole input, under the
 *   rules every card's request text follows, for the approval card's own
 *   request text. One over that text's limit is kept only long enough to say so.
 * - **Once, in time.** {@link NativeCards.consume} succeeds once, with the
 *   matching digest, before the hold cap runs out on the home's steady clock,
 *   counted from when the ask was first seen. W16's answer path calls it.
 *
 * Memory only: a restart forgets every card.
 *
 * @module services/core/hub-relay/native-cards/native-cards
 */
import { CAPABILITY_APPROVAL_HOLD_CAP_MS } from '@dorkos/shared/constants';
import {
  canAllowRequest,
  describeApprovalRequest,
  type RequestField,
} from '@dorkos/shared/approval-request';
import { APPROVAL_FULL_DETAIL_MAX_LENGTH } from '@dorkos/shared/approval-schemas';
import { hashApprovalInput, storableDetail } from '@dorkos/shared/approval-text';
import { sweptRequestFields } from '../../../../lib/approvals/request-sweep.js';

/** Longest tool name a card shows. */
const TOOL_NAME_MAX = 64;
/** A tool name a card may show. */
const PLAIN_TOOL_NAME = /^[A-Za-z0-9_.:-]+$/;
/** Characters a person cannot see, and blank-looking letters, dropped from the preview. */
const UNSHOWN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}ᅟᅠ⠀ㅤﾠ]/gu;
/** Most offers kept per computer while they wait for a status. */
const OFFERS_PER_HOST = 64;
/** Most ask ids remembered per computer boot as already carded. */
const CARDED_PER_BOOT = 1_024;
/** How a card names each runtime DorkOS runs a turn on. */
const RUNTIME_NAMES: Readonly<Record<string, string>> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  doe: 'Doe',
};

/** Which card: the proven computer, its boot, the run and the ask. */
export interface NativeCardKey {
  /** The computer record's id. */
  hostId: string;
  /** The boot its status named. */
  bootId: string;
  /** The run the status lists the ask under. */
  runId: string;
  /** The ask's id on that computer. */
  askId: string;
}

/**
 * A native ask's whole input, swept: named parts when it is a JSON object, else
 * one text. An empty text says the ask came with no request to show.
 */
export type NativeAskRequest = { parts: readonly RequestField[] } | { text: string };

/** One card, as the home built it. */
export interface NativeCard extends NativeCardKey {
  /** The tool's name, plain. */
  toolName: string;
  /** What the input says, cleaned and bounded. */
  preview: string;
  /** Whether the preview is not the whole input as sent: cut, or cleaned. */
  shortened: boolean;
  /** The whole input. A value whose name says secret is hidden. */
  request: NativeAskRequest;
  /** The digest of the whole input as it arrived. */
  digest: string;
  /** `<computer name> · <runtime>`. */
  label: string;
  /** When it expires, on the home's steady clock. */
  expiresAt: number;
  /** Whether it can never be answered: past its time, or left by a restart. */
  expired: boolean;
}

/** One ask seen on a chat's stream, before a status lists it. */
export interface NativeAskOffer {
  /** The computer record's id. */
  hostId: string;
  /** The boot its connection is on. */
  bootId: string;
  /** The ask's id. */
  askId: string;
  /** The tool's name, as the runtime said it. */
  toolName: string;
  /** The tool's input, as the runtime sent it. */
  input: string;
  /** True when the runtime received the call's arguments. */
  inputComplete?: true;
  /** The runtime's type on that computer, as it reported it. */
  runtime: string;
  /** What a person calls the computer: the home's own record of it. */
  computerName: string;
}

/** What a status says about pending asks. */
export interface StatusAsks {
  /** The runs the computer holds. */
  held: readonly { runId: string }[];
  /** Its pending native asks. */
  asks: readonly { runId: string; askId: string }[];
}

/** An offer as kept: what the card will show and bind to, never the raw input. */
type Offer = Omit<NativeCard, keyof NativeCardKey | 'expired'> & {
  hostId: string;
  bootId: string;
};

const keyOf = (key: NativeCardKey) => `${key.hostId} ${key.bootId} ${key.runId} ${key.askId}`;
const offerKeyOf = (hostId: string, bootId: string, askId: string) =>
  `${hostId} ${bootId} ${askId}`;

/** The home's native cards. */
export class NativeCards {
  private readonly cards = new Map<string, NativeCard>();
  private readonly offers = new Map<string, Offer>();
  /** The boot each computer's last applied status named. */
  private readonly boots = new Map<string, string>();
  /** The ask ids each computer's current boot already had carded, oldest first. */
  private readonly carded = new Map<string, Set<string>>();

  /**
   * Hold no cards yet.
   *
   * @param steady - The home's steady clock (ms).
   * @param isDorkosTool - Whether a tool's name is one of DorkOS's own, in any runtime's
   *   spelling; answer `true` when unsure.
   */
  constructor(
    private readonly steady: () => number,
    private readonly isDorkosTool: (name: string) => boolean
  ) {}

  /**
   * Keep an ask seen on a chat's stream until a status lists it. A tool name
   * that is not plain or is a DorkOS tool's is never kept, nor an ask this boot
   * already had carded.
   *
   * @param offer - The ask and where it came from.
   */
  offer(offer: NativeAskOffer): void {
    if (!plainToolName(offer.toolName) || this.isDorkosTool(offer.toolName)) return;
    const key = offerKeyOf(offer.hostId, offer.bootId, offer.askId);
    if (this.offers.has(key) || this.carded.get(offer.hostId)?.has(offer.askId)) return;
    const mine = [...this.offers.values()].filter((one) => one.hostId === offer.hostId);
    if (mine.length >= OFFERS_PER_HOST) return;
    this.offers.set(key, offerOf(offer, this.steady()));
  }

  /**
   * A computer's status was applied: make its listed asks cards, and withdraw
   * its cards it no longer lists or that another boot made.
   *
   * @param hostId - The computer record's id.
   * @param bootId - The boot the status names.
   * @param status - Its held runs and pending asks.
   */
  statusApplied(hostId: string, bootId: string, status: StatusAsks): void {
    const now = this.steady();
    // Asks pending before this home first heard from the boot: a restart left them, or they
    // predate what it saw. A later ask with no offer yet waits for one.
    const firstForBoot = this.boots.get(hostId) !== bootId;
    if (firstForBoot) this.carded.set(hostId, new Set());
    this.boots.set(hostId, bootId);
    const carded = this.carded.get(hostId)!;
    const held = new Set(status.held.map((run) => run.runId));
    const listed = new Set<string>();
    for (const ask of status.asks) {
      if (!held.has(ask.runId)) continue;
      const key: NativeCardKey = { hostId, bootId, runId: ask.runId, askId: ask.askId };
      listed.add(keyOf(key));
      if (this.cards.has(keyOf(key)) || carded.has(ask.askId)) continue;
      const offerKey = offerKeyOf(hostId, bootId, ask.askId);
      const offer = this.offers.get(offerKey);
      if (offer) {
        this.offers.delete(offerKey);
        this.cards.set(keyOf(key), { ...offer, ...key, expired: false });
      } else if (firstForBoot) {
        this.cards.set(keyOf(key), leftByRestart(key, now));
      } else {
        continue;
      }
      remember(carded, ask.askId);
    }
    for (const [key, card] of this.cards) {
      if (card.hostId === hostId && !listed.has(key)) this.cards.delete(key);
    }
    for (const [key, offer] of this.offers) {
      const stale = now >= offer.expiresAt;
      if (offer.hostId === hostId && (offer.bootId !== bootId || stale)) this.offers.delete(key);
    }
  }

  /**
   * Forget every card and offer of one computer: it was unlinked.
   *
   * @param hostId - The computer record's id.
   */
  forgetHost(hostId: string): void {
    this.boots.delete(hostId);
    this.carded.delete(hostId);
    for (const [key, card] of this.cards) if (card.hostId === hostId) this.cards.delete(key);
    for (const [key, offer] of this.offers) if (offer.hostId === hostId) this.offers.delete(key);
  }

  /**
   * The card under a key, with its expiry as of now.
   *
   * @param key - Which card.
   */
  card(key: NativeCardKey): NativeCard | undefined {
    const card = this.cards.get(keyOf(key));
    if (!card) return undefined;
    return { ...card, expired: card.expired || this.steady() >= card.expiresAt };
  }

  /**
   * Every card of one computer a person can still answer: not past its time,
   * and not left by a restart (W16: each is shown on Needs you).
   *
   * @param hostId - The computer record's id.
   */
  cardsOf(hostId: string): NativeCard[] {
    const now = this.steady();
    return [...this.cards.values()].filter(
      (card) => card.hostId === hostId && !card.expired && now < card.expiresAt
    );
  }

  /**
   * Use a card's answer: once, before it expires, for the digest it showed.
   *
   * @param key - Which card.
   * @param digest - The digest the answer was given for.
   * @returns Whether the answer may go to that computer.
   */
  consume(key: NativeCardKey, digest: string): boolean {
    const card = this.card(key);
    if (!card || card.expired || card.digest !== digest) return false;
    this.cards.delete(keyOf(key));
    return true;
  }
}

/** Whether a tool's name is plain enough to show on a card. */
function plainToolName(name: string): boolean {
  return name.length <= TOOL_NAME_MAX && PLAIN_TOOL_NAME.test(name);
}

/** Remember an ask id as carded, forgetting the oldest past the bound. */
function remember(carded: Set<string>, askId: string): void {
  carded.add(askId);
  if (carded.size > CARDED_PER_BOOT) carded.delete(carded.values().next().value!);
}

/** What a computer's name may be on a card: never the home's own voice. */
function computerLabel(name: string): string {
  return name.trim().toLowerCase() === 'dorkos' ? 'Another computer' : name;
}

/** The whole input, swept and bounded: past the limit no card can show it whole. */
function requestOf(offer: NativeAskOffer): NativeAskRequest {
  const { input } = offer;
  // The same rule the chat's own card follows.
  if (!canAllowRequest(describeApprovalRequest(offer))) return { text: '' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    parsed = undefined;
  }
  if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
    const parts = sweptRequestFields(parsed as Record<string, unknown>);
    if (JSON.stringify(parts).length <= APPROVAL_FULL_DETAIL_MAX_LENGTH) return { parts };
  }
  // One character over is enough for the card to say it is too long.
  return { text: input.slice(0, APPROVAL_FULL_DETAIL_MAX_LENGTH + 1) };
}

/**
 * An offer as kept: the digest of the whole input, the cleaned preview and the
 * swept request, never the input itself. The digest is over the input string exactly as the
 * runtime sent it, so W16's computer half must hash that same string, never a
 * parsed copy of it.
 */
function offerOf(offer: NativeAskOffer, now: number): Offer {
  const digest = hashApprovalInput(offer.input);
  const preview = storableDetail(offer.input.replace(UNSHOWN, ''));
  const runtime = RUNTIME_NAMES[offer.runtime] ?? 'another runtime';
  return {
    hostId: offer.hostId,
    bootId: offer.bootId,
    toolName: offer.toolName,
    preview,
    shortened: preview !== offer.input,
    request: requestOf(offer),
    digest,
    label: `${computerLabel(offer.computerName)} · ${runtime}`,
    expiresAt: now + CAPABILITY_APPROVAL_HOLD_CAP_MS,
  };
}

/** A listed ask the home has no offer for: it restarted while the ask waited. */
function leftByRestart(key: NativeCardKey, now: number): NativeCard {
  return {
    ...key,
    toolName: '',
    preview: '',
    shortened: false,
    request: { text: '' },
    digest: '',
    label: '',
    expiresAt: now,
    expired: true,
  };
}
