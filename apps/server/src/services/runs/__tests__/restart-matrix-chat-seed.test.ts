/**
 * Tier A, a person's move to another runtime (ADR `261130-135004`, spec
 * `chat-continues-on-another-runtime` B): the summary saved for the new chat
 * moves into the person's first message there in the transaction that saves
 * it, so two first messages at once carry it once, and a kill between the
 * save and the runtime seeing it still delivers it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatLinks } from '@dorkos/db';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import { createRunRecord } from '../index.js';
import { createComputerTurnPort } from '../../session/turn-port/computer-turn-port.js';
import { ChatLinkStore } from '../../session/fleet/chat-link-store.js';
import { SessionLimitStore } from '../../session/fleet/session-limit-store.js';
import { registerClaudeCodeFacts } from '../../../startup/register-claude-code-facts.js';
import {
  AGENT,
  DEAD_EPOCH,
  boot,
  h,
  kill,
  pass,
  setUpHarness,
  tearDownHarness,
} from './restart-harness.js';

registerClaudeCodeFacts();

beforeEach(async () => {
  await setUpHarness();
});

afterEach(async () => {
  await tearDownHarness();
});

const SEED = 'This chat continues work from another chat on Codex. Plant-marker 7731.';

/** A person's message by the chat box, as the route hands it over. */
function personSays(content: string): StartTurnInput {
  return {
    sessionId: h.sessionId,
    content,
    origin: { kind: 'interactive' },
    tier: 'owner',
    cwd: AGENT.home,
    agentId: AGENT.id,
    chatBox: { window: 'web-1f2e3d4c-0000-4000-8000-0000000000b1', disposition: 'queue' },
  };
}

/** Every argument the runtime was handed, as one string. */
function whatTheRuntimeSaw(): string {
  return JSON.stringify(h.inner.sendMessage.mock.calls);
}

/** The harness's chat, made by a person's move from Codex, its seed waiting. */
function movedHere(): ChatLinkStore {
  h.db
    .insert(chatLinks)
    .values({
      toSessionId: h.sessionId,
      fromSessionId: crypto.randomUUID(),
      why: 'person',
      fromRuntime: 'codex',
      toRuntime: h.inner.type,
      createdAt: new Date().toISOString(),
      createdBy: null,
      seed: SEED,
    })
    .run();
  return new ChatLinkStore(h.db);
}

describe('a moved chat’s seed', () => {
  it('moves into one of two first messages sent at once, and survives a kill before the runtime sees it', async () => {
    // Purpose: fails if the seed is read outside the saving transaction (sent
    // twice), cleared before it is saved with the message (lost at a restart),
    // or kept on the link after it moved (sent again later).
    const links = movedHere();
    // The boot that dies: every slot taken, so both messages wait, saved.
    const dying = createRunRecord(h.db, {
      epoch: DEAD_EPOCH,
      now: () => h.now,
      ownerHolds: () => true,
      admission: { admit: () => ({ wait: 'machine_full' }) },
      takeSeed: (sessionId, runId) => links.takeSeed(sessionId, runId),
    });
    const answers = await Promise.all([
      dying.handOver(personSays('first: pick up where it stopped')),
      dying.handOver(personSays('second: and add a test')),
    ]);
    const seeds = answers.map(
      (a) =>
        (dying.effects.byKey(`start:${a.runId}:1`)?.payload as { seedContext?: string })
          ?.seedContext
    );
    expect(seeds.filter((s) => s === SEED)).toHaveLength(1);
    expect(links.linkTo(h.sessionId)?.seed).toBeNull();
    // The move's runtime binds the chat, whatever the window asked for.
    const seeded = answers[seeds.indexOf(SEED)]!;
    expect(dying.effects.byKey(`start:${seeded.runId}:1`)?.payload).toMatchObject({
      runtime: h.inner.type,
    });

    kill();
    boot();
    await pass();
    await pass();
    await pass();
    expect(h.answered).toHaveLength(2);
    expect(whatTheRuntimeSaw().split('Plant-marker 7731')).toHaveLength(2);
  });

  it('goes back on the link when the first message is refused, and rides the next one once', async () => {
    // Purpose: fails if a first message refused before any turn takes the
    // summary with it, or if the summary is then sent twice.
    const links = movedHere();
    const real = createComputerTurnPort({
      meshCore: () => ({
        getProjectPath: (id: string) => (id === AGENT.id ? AGENT.home : undefined),
        listWithPaths: () => [{ id: AGENT.id, name: 'porter', projectPath: AGENT.home }] as never,
      }),
      roomSessionPlace: () => undefined,
    });
    // The agent is paused for the first message: this computer refuses it.
    let paused = true;
    const face = new Proxy(real, {
      get: (target, key, receiver) =>
        key === 'handOver' && paused
          ? async () => {
              paused = false;
              return { answer: { refused: 'agent_paused' } };
            }
          : Reflect.get(target, key, receiver),
    });
    const record = createRunRecord(h.db, {
      epoch: DEAD_EPOCH,
      now: () => h.now,
      ownerHolds: () => true,
      computer: () => face,
      agentHome: () => (id) => (id === AGENT.id ? AGENT.home : undefined),
      admission: { admission: { pausedAgent: () => undefined, machineFull: () => false } },
      takeSeed: (sessionId, runId) => links.takeSeed(sessionId, runId),
      returnSeed: (sessionId, runId, seed) => links.returnSeed(sessionId, runId, seed),
    });

    const refused = await record.handOver(personSays('first: while the agent is paused'));
    expect(refused).toMatchObject({ kind: 'refused', reason: 'agent_paused' });
    expect(links.linkTo(h.sessionId)?.seed).toBe(SEED);

    await record.handOver(personSays('second: now it is back'));
    expect(links.linkTo(h.sessionId)?.seed).toBeNull();
    await vi.waitFor(() => expect(h.answered).toEqual(['second: now it is back']));
    expect(whatTheRuntimeSaw().split('Plant-marker 7731')).toHaveLength(2);
  });
});

describe('a seed a run did not take from the link', () => {
  it('stays off the link when that run is cancelled', async () => {
    // Purpose: fails if a cancel puts back a seed its run carried of its own.
    const links = movedHere();
    const record = createRunRecord(h.db, {
      epoch: DEAD_EPOCH,
      now: () => h.now,
      ownerHolds: () => true,
      admission: { admit: () => ({ wait: 'machine_full' }) },
      takeSeed: (sessionId, runId) => links.takeSeed(sessionId, runId),
      returnSeed: (sessionId, runId, seed) => links.returnSeed(sessionId, runId, seed),
    });
    // The first message takes the link's seed and waits for a slot.
    await record.handOver(personSays('first: waiting for a slot'));
    expect(links.linkTo(h.sessionId)?.seed).toBeNull();
    // A second message carries a seed of its own, and is taken back.
    const own = await record.handOver({
      ...personSays('second: with its own background'),
      seedContext: 'A seed of its own, not the link’s.',
    });
    expect(record.port.withdraw(own.runId, 'signed_out')).toBe(true);
    expect(links.linkTo(h.sessionId)?.seed).toBeNull();
  });
});

describe('a chat’s links follow its id', () => {
  it('moves both ends of a link with the chat’s usage-limit rows', () => {
    // Purpose: fails if a rekey leaves either end of a link on the old id.
    const links = new ChatLinkStore(h.db);
    const [old, mid, next, renamed] = Array.from({ length: 4 }, () => crypto.randomUUID());
    const link = (to: string, from: string) =>
      h.db
        .insert(chatLinks)
        .values({
          toSessionId: to,
          fromSessionId: from,
          why: 'person',
          fromRuntime: 'codex',
          toRuntime: 'claude-code',
          createdAt: new Date().toISOString(),
          createdBy: 'user-ana',
          seed: null,
        })
        .run();
    // A person continued `old` as `mid`, then `mid` again before it sent anything.
    link(mid!, old!);
    link(next!, mid!);
    // The rekey every chat id change runs (the projector's, recovery's, the registry's).
    new SessionLimitStore(h.db).rekeySession(mid!, renamed!);
    expect(links.linkTo(renamed!)?.fromSessionId).toBe(old);
    expect(links.linkTo(mid!)).toBeUndefined();
    expect(links.linkTo(next!)?.fromSessionId).toBe(renamed);
  });
});
