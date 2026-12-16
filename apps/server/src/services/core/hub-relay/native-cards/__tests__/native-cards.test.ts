/**
 * Native cards on the home (spec `space-computer-contract` §5.7, proof G12's
 * card half; step W14): keyed by the proven computer, boot, run and ask,
 * digest-bound, expiring on the home's clock, used once.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { CAPABILITY_APPROVAL_HOLD_CAP_MS } from '@dorkos/shared/constants';
import { hashApprovalInput } from '@dorkos/shared/approval-text';
import { NativeCards, type NativeAskOffer, type NativeCardKey } from '../native-cards.js';

const HOST = '01HZY8X3K7Q4M2N6P9R5T1V0WH';
const OTHER = '01HZY8X3K7Q4M2N6P9R5T1V0WJ';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const NEW_BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WM';
const RUN = '01HZY8X3K7Q4M2N6P9R5T1V0WA';
const ASK = 'ask-1';
const INPUT = JSON.stringify({ command: 'ls -la' });
/** DorkOS's tools, as Claude Code spells them. */
const isDorkos = (name: string) => name.startsWith('mcp__dorkos__');

const offer = (over: Partial<NativeAskOffer> = {}): NativeAskOffer => ({
  hostId: HOST,
  bootId: BOOT,
  askId: ASK,
  toolName: 'Bash',
  input: INPUT,
  runtime: 'claude-code',
  computerName: 'Cedar box',
  ...over,
});
const status = (asks = [{ runId: RUN, askId: ASK }], held = [{ runId: RUN }]) => ({ held, asks });
const key = (over: Partial<NativeCardKey> = {}): NativeCardKey => ({
  hostId: HOST,
  bootId: BOOT,
  runId: RUN,
  askId: ASK,
  ...over,
});

let clock: number;
let cards: NativeCards;
beforeEach(() => {
  clock = 1_000;
  cards = new NativeCards(() => clock, isDorkos);
  // The home already knows this boot, so a later ask waits for its offer.
  cards.statusApplied(HOST, BOOT, status([]));
  cards.statusApplied(OTHER, BOOT, status([]));
});

describe('native cards', () => {
  it('makes a card only once a status lists the ask under a held run', () => {
    cards.offer(offer());
    expect(cards.card(key())).toBeUndefined();
    cards.statusApplied(HOST, BOOT, status());
    expect(cards.card(key())).toMatchObject({
      toolName: 'Bash',
      preview: INPUT,
      shortened: false,
      label: 'Cedar box · Claude Code',
      digest: hashApprovalInput(INPUT),
      expired: false,
    });
  });

  it('makes no card for an ask under a run the computer does not hold', () => {
    cards.offer(offer());
    cards.statusApplied(HOST, BOOT, status(undefined, []));
    expect(cards.card(key())).toBeUndefined();
  });

  it('makes the card when the offer comes after the status that listed it', () => {
    cards.statusApplied(HOST, BOOT, status());
    expect(cards.card(key())).toBeUndefined();
    cards.offer(offer());
    cards.statusApplied(HOST, BOOT, status());
    expect(cards.card(key())?.expired).toBe(false);
  });

  it('keeps two computers’ cards with the same ask apart; neither’s status withdraws the other’s (M1)', () => {
    cards.offer(offer());
    cards.offer(offer({ hostId: OTHER, computerName: 'Birch box' }));
    cards.statusApplied(HOST, BOOT, status());
    cards.statusApplied(OTHER, BOOT, status());
    expect(cards.card(key())?.label).toBe('Cedar box · Claude Code');
    expect(cards.card(key({ hostId: OTHER }))?.label).toBe('Birch box · Claude Code');

    cards.statusApplied(OTHER, BOOT, status([]));
    expect(cards.card(key({ hostId: OTHER }))).toBeUndefined();
    expect(cards.card(key())).toBeDefined();
    expect(cards.consume(key({ hostId: OTHER }), hashApprovalInput(INPUT))).toBe(false);
    expect(cards.consume(key(), hashApprovalInput(INPUT))).toBe(true);
  });

  it('withdraws a card its status no longer lists, and every card of an older boot', () => {
    cards.offer(offer());
    cards.statusApplied(HOST, BOOT, status());
    cards.statusApplied(HOST, BOOT, status([]));
    expect(cards.card(key())).toBeUndefined();

    cards.offer(offer());
    cards.statusApplied(HOST, BOOT, status());
    cards.statusApplied(HOST, NEW_BOOT, status());
    expect(cards.card(key())).toBeUndefined();
  });

  it('answers once, only with the digest it showed, and never past its time (G12)', () => {
    cards.offer(offer());
    cards.statusApplied(HOST, BOOT, status());
    expect(cards.consume(key(), hashApprovalInput('{"command":"rm -rf /"}'))).toBe(false);
    expect(cards.consume(key(), hashApprovalInput(INPUT))).toBe(true);
    expect(cards.consume(key(), hashApprovalInput(INPUT))).toBe(false);

    cards.offer(offer({ askId: 'ask-2' }));
    cards.statusApplied(HOST, BOOT, status([{ runId: RUN, askId: 'ask-2' }]));
    clock += CAPABILITY_APPROVAL_HOLD_CAP_MS;
    expect(cards.card(key({ askId: 'ask-2' }))?.expired).toBe(true);
    expect(cards.consume(key({ askId: 'ask-2' }), hashApprovalInput(INPUT))).toBe(false);
  });

  it('never makes a card for a DorkOS tool or a name that is not plain', () => {
    for (const toolName of ['mcp__dorkos__send_message', 'Bash\u202e', 'x'.repeat(65)]) {
      const fresh = new NativeCards(() => clock, isDorkos);
      fresh.statusApplied(HOST, BOOT, status([]));
      fresh.offer(offer({ toolName }));
      fresh.statusApplied(HOST, BOOT, status());
      expect(fresh.card(key())).toBeUndefined();
    }
  });

  it('binds the digest to the whole input when the preview is cleaned or cut (M2)', () => {
    const long = JSON.stringify({ command: `echo ${'a'.repeat(20_000)}\u200b` });
    cards.offer(offer({ input: long }));
    cards.statusApplied(HOST, BOOT, status());
    const card = cards.card(key())!;
    expect(card.shortened).toBe(true);
    expect(card.preview.length).toBeLessThan(long.length);
    expect(card.preview).not.toContain('\u200b');
    expect(card.digest).toBe(hashApprovalInput(long));
  });

  it('shows an ask a restart left waiting as expired, never answerable (S2)', () => {
    const afterRestart = new NativeCards(() => clock, isDorkos);
    afterRestart.statusApplied(HOST, BOOT, status());
    expect(afterRestart.card(key())?.expired).toBe(true);
    expect(afterRestart.consume(key(), '')).toBe(false);
  });

  it('never cards an ask twice in a boot: a second offer cannot renew it or ask for a second yes', () => {
    cards.offer(offer());
    cards.statusApplied(HOST, BOOT, status());
    // A second window, or a stream read again, offers the same ask.
    cards.offer(offer());
    expect(cards.consume(key(), hashApprovalInput(INPUT))).toBe(true);
    cards.statusApplied(HOST, BOOT, status());
    expect(cards.card(key())).toBeUndefined();
    expect(cards.consume(key(), hashApprovalInput(INPUT))).toBe(false);

    // Dropped from one status and listed again, it is not carded again either.
    cards.statusApplied(HOST, BOOT, status([]));
    cards.offer(offer());
    cards.statusApplied(HOST, BOOT, status());
    expect(cards.card(key())).toBeUndefined();
  });

  it('counts the hold cap from when the ask was first seen, and lets an old offer go', () => {
    cards.offer(offer());
    clock += CAPABILITY_APPROVAL_HOLD_CAP_MS - 1;
    cards.statusApplied(HOST, BOOT, status());
    clock += 1;
    expect(cards.card(key())?.expired).toBe(true);

    cards.offer(offer({ askId: 'ask-2' }));
    clock += CAPABILITY_APPROVAL_HOLD_CAP_MS;
    cards.statusApplied(HOST, BOOT, status([]));
    cards.statusApplied(HOST, BOOT, status([{ runId: RUN, askId: 'ask-2' }]));
    expect(cards.card(key({ askId: 'ask-2' }))).toBeUndefined();
  });

  it('keeps at most 64 offers for one computer, without crowding out another', () => {
    for (let n = 0; n < 65; n += 1) cards.offer(offer({ askId: `ask-${n}` }));
    cards.offer(offer({ hostId: OTHER }));
    cards.statusApplied(HOST, BOOT, status([{ runId: RUN, askId: 'ask-64' }]));
    cards.statusApplied(OTHER, BOOT, status());
    expect(cards.card(key({ askId: 'ask-64' }))).toBeUndefined();
    expect(cards.card(key({ hostId: OTHER }))?.expired).toBe(false);
  });

  it('labels the card with a known runtime’s name, and never in DorkOS’s voice', () => {
    cards.offer(offer({ computerName: 'DorkOS', runtime: 'dorkos' }));
    cards.statusApplied(HOST, BOOT, status());
    expect(cards.card(key())?.label).toBe('Another computer · another runtime');
  });
});
