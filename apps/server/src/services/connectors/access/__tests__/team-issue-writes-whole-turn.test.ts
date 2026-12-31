/**
 * The one card a turn the server can't place gets for team writes: what its yes covers, what the
 * card says about that, and what ends it. Runs through a runtime's own gate and DorkOS's.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connections, connectorUnaskedWrites, eq } from '@dorkos/db';
import type { ChainOrigin } from '@dorkos/shared/turn-start-carries';
import { eventFanOut } from '../../../core/event-fan-out.js';
import { setUnaskedWriteStore } from '../../../core/prompts/team-write-records.js';
import { resetTurnYeses } from '../../../core/prompts/team-write-turn-yes.js';
import { setChainOriginDb } from '../../../core/turn-power/chain-origin/origin-records.js';
import { setTrustedSourcesPort } from '../../../core/turn-power/mark-record/trusted-sources.js';
import { allowanceSkipsRuntimeCard } from '../../../runtimes/allowance-card.js';
import { setTeamWriteSyncCheck } from '../team-write-preflight.js';
import { connectedAppFacts } from '../team-writes/unasked-writes-store.js';
import { setTeamWritesReady } from '../team-writes-store.js';
import { AGENT, REV, TRACKER, useAllowanceHarness } from './allowance-harness.js';
import { steerInto, turn } from './team-write-turns.js';

const CREATE = { team_id: 'team-aurora', title: 'Water the garden' };
const CHANGE = { issueId: 'GAR-12', title: 'Water the garden twice' };

describe('team writes in a chain the server can’t place', () => {
  const h = useAllowanceHarness({ realOrigins: true });
  let synced: boolean;

  const confirm = (at: string | null) =>
    h.db
      .update(connections)
      .set({ teamWritesConfirmedAt: at })
      .where(eq(connections.id, TRACKER))
      .run();

  beforeEach(() => {
    synced = false;
    h.setLive(undefined);
    confirm('2026-12-24T12:00:00.000Z');
    setTeamWritesReady(() => true);
    setTeamWriteSyncCheck(async () => synced);
    setTrustedSourcesPort({
      ...connectedAppFacts(h.db),
      list: () => [],
      ownerMadeAt: () => true,
    });
    setChainOriginDb(h.db);
  });
  afterEach(() => {
    setTeamWritesReady(undefined);
    setTeamWriteSyncCheck(undefined);
    setTrustedSourcesPort(undefined);
    setChainOriginDb(undefined);
    setUnaskedWriteStore(undefined);
    resetTurnYeses();
  });

  /** Whether the runtime's own gate would skip its card. */
  const runtimeSkips = (chat: string, operationRevisionId: string, args: object) =>
    allowanceSkipsRuntimeCard(
      h.principalFor(chat),
      'connectors.execute_write',
      { connectionId: TRACKER, operationRevisionId, arguments: args },
      AGENT
    );

  /** One card for the turn's first write, a yes, and the write it let through. */
  async function approveOne(chat: string) {
    expect(await runtimeSkips(chat, REV.create, CREATE)).toBe(true);
    const asked = await h.writeWith(chat, REV.create, CREATE);
    expect(asked.outcome).toBe('approval_required');
    expect(h.cardSummary()).toContain('until this turn ends or another message arrives');
    h.grantCard(asked.approvalId!);
    const ran = await h.writeWith(chat, REV.create, CREATE, asked.approvalToken);
    expect(ran.outcome).toBe('ran');
  }

  it.each([true, false])('gets one card for the whole turn (read outside: %s)', async (read) => {
    const chat = await turn('unknown', {}, read);
    await approveOne(chat);
    expect(await runtimeSkips(chat, REV.update, CHANGE)).toBe(true);
    expect(await h.write(chat, REV.update, CHANGE)).toEqual({ outcome: 'ran', cards: 0 });
    // The write a person approved is on its approval; the one nobody was asked about is recorded.
    expect(h.db.select().from(connectorUnaskedWrites).all()).toMatchObject([
      { target: 'GAR-12', chainOrigin: 'unknown' },
    ]);
  });

  it('asks again once a message was steered in', async () => {
    const chat = await turn('unknown');
    await approveOne(chat);
    steerInto(chat);
    expect(await h.write(chat, REV.update, CHANGE)).toMatchObject({ cards: 1 });
  });

  it('says on the card, from its first showing, that a yes covers the turn', async () => {
    const chat = await turn('unknown');
    await h.writeWith(chat, REV.create, CREATE);
    const drawn = vi
      .mocked(eventFanOut.broadcast)
      .mock.calls.filter(([event]) => event === 'approval_pending');
    expect(drawn.at(-1)?.[1]).toMatchObject({ coversTurn: true });
    expect(h.cardCoversTurn()).toBe(true);
    // A message that joins while it waits leaves the yes for this one write, so it stops saying so.
    steerInto(chat);
    expect(h.cardSummary()).toBeDefined();
    expect(h.cardCoversTurn()).toBeUndefined();
  });

  it('says why it asks even in a turn that read nothing from outside', async () => {
    const chat = await turn('unknown', {}, false);
    expect(await runtimeSkips(chat, REV.create, CREATE)).toBe(true);
    await h.writeWith(chat, REV.create, CREATE);
    const drawn = vi
      .mocked(eventFanOut.broadcast)
      .mock.calls.filter(([event]) => event === 'approval_pending');
    expect(drawn.at(-1)?.[1]).toMatchObject({
      markReason: { kind: 'team-write', why: 'unplaced-chain' },
    });
  });

  it.each<[string, () => void, ChainOrigin]>([
    ['somebody outside the team started', () => {}, 'stranger'],
    ['the owner has not turned the switch on for', () => confirm(null), 'unknown'],
    ['asks for its own reason', () => void (synced = true), 'team'],
  ])('never says so on a card in a turn %s', async (_which, arrange, origin) => {
    arrange();
    await h.writeWith(await turn(origin), REV.update, CHANGE);
    expect(h.cardSummary()).toBeDefined();
    expect(h.cardCoversTurn()).toBeUndefined();
  });

  it('still asks about a synced issue after the yes', async () => {
    const chat = await turn('unknown');
    await approveOne(chat);
    synced = true;
    expect(await runtimeSkips(chat, REV.update, CHANGE)).toBe(false);
    expect(await h.write(chat, REV.update, CHANGE)).toMatchObject({ cards: 1 });
  });
});
