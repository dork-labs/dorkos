/**
 * What a `tools.call` says about its turn's marks, and how the home decides it (spec
 * `space-computer-contract` §5.3), for a message to a group from a computer the owner
 * linked. `{ outsider: true }`, no `marks`, and a connection that did not agree the field are each
 * decided as marked; `{}` says the computer raised nothing. The card waits on the home, where the
 * person answers it through the real approvals route. What is real is listed in
 * `notify-wire-world.ts`.
 *
 * @vitest-environment node
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { CAPABILITY_APPROVAL_HOLD_CAP_MS } from '@dorkos/shared/constants';
import { logger } from '../../../lib/logger.js';
import { honoGroupListener } from '../../../http/__tests__/hono-group-listener.js';
import { createApprovalsRoutes } from '../../../routes/approvals.js';
import { initConfigManager } from '../../../services/core/config-manager.js';
import { createPermissionWorld } from '../../../services/core/permissions/__tests__/permission-fixtures.js';
import {
  setTurnMarkedSink,
  type TurnMarkedRow,
} from '../../../services/core/turn-power/mark-record/mark-record.js';
import {
  GROUP_SUBJECT,
  callOnTheHome,
  cardAtHome,
  closeNotifyWireWorld,
  openNotifyWireWorld,
  settled,
  type NotifyWireWorld,
} from './notify-wire-world.js';

const MARKED = { marks: { outsider: true } };
const NONE_RAISED = { marks: {} };
/** A turn nobody is watching: a call that needs a yes ends at once. */
const turnFacts = { unattended: true, holdsConnection: false, mode: 'default' };

const target = swappableServer();
let home: string;
let world: NotifyWireWorld;

beforeAll(() => {
  // The approvals route reads the login setting: a throwaway config, login off.
  home = mkdtempSync(join(tmpdir(), 'dorkos-notify-marks-'));
  initConfigManager(home);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setTurnMarkedSink(undefined);
  closeNotifyWireWorld();
});

/** The home's approvals, over HTTP, as the app reads and answers them. */
function homeApp() {
  return target.mount(
    honoGroupListener({
      path: '/api/approvals',
      routes: createApprovalsRoutes(world.approvals, {
        activity: { emit: async () => {} } as never,
        permissions: createPermissionWorld({ preset: 'trusted' }).service,
        isLoginEnabled: () => false,
        describeCapability: (id) =>
          id === 'relay.notify_user' ? { title: 'Send the person a message' } : undefined,
      }),
    })
  );
}

/** Answer the one waiting card through the approvals route. */
const decide = (approvalId: string, answer: 'once' | 'deny') =>
  request(homeApp()).post(`/api/approvals/${approvalId}/decision`).send({ answer });

/** The subjects every message left on. */
const sentTo = () => world.publish.mock.calls.map(([subject]) => subject as string);

describe('a call that says its turn is marked', () => {
  it('shows its card on the home, and a yes there sends it once, to the group it names', async () => {
    world = await openNotifyWireWorld();
    const call = world.notify(MARKED);
    const card = await cardAtHome(world);
    expect(JSON.stringify(card)).toContain('Team chat');
    expect(call.answer()).toBeUndefined();
    expect(sentTo()).toEqual([]);
    const listed = await request(homeApp()).get('/api/approvals/pending');
    expect(listed.body.approvals).toMatchObject([{ approvalId: card.approvalId }]);
    expect((await decide(card.approvalId, 'once')).status).toBe(200);
    expect(await settled(world, call)).toMatchObject({ ok: true });
    expect(sentTo()).toEqual([GROUP_SUBJECT]);
  });

  it('ends on a no, and sends nothing', async () => {
    world = await openNotifyWireWorld();
    const call = world.notify(MARKED);
    expect((await decide((await cardAtHome(world)).approvalId, 'deny')).status).toBe(200);
    expect(JSON.stringify(await settled(world, call))).toContain('denied');
    expect(sentTo()).toEqual([]);
  });

  it('keeps later calls of its run held, whatever they say', async () => {
    world = await openNotifyWireWorld();
    await settled(world, world.notify({ ...MARKED, turnFacts }, 'First note.'));
    const later = await settled(world, world.notify({ ...NONE_RAISED, turnFacts }, 'Second note.'));
    expect(JSON.stringify(later)).toContain('approval_required');
    expect(sentTo()).toEqual([]);
  });

  it('tells the agent it is waiting on a person after the wait, and a later yes sends nothing', async () => {
    world = await openNotifyWireWorld();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const call = world.notify(MARKED);
    for (let round = 0; round < 200 && !world.approvals.listPending().length; round += 1) {
      await world.turnOver();
    }
    const [card] = world.approvals.listPending();
    expect(card).toBeDefined();
    for (let waited = 60_000; waited < CAPABILITY_APPROVAL_HOLD_CAP_MS; waited += 60_000) {
      await vi.advanceTimersByTimeAsync(60_000);
      world.speak();
    }
    await vi.advanceTimersByTimeAsync(59_000);
    await world.turnOver();
    expect(call.answer()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_001);
    vi.useRealTimers();
    const told = JSON.stringify(await settled(world, call));
    expect(told).toContain('approval_required');
    expect(told).toContain('it is waiting on their approval');
    expect(told).not.toContain('"sent"');
    // The card is still on the home. A yes now is an answer for the agent, not a send.
    expect((await decide(card!.approvalId, 'once')).status).toBe(200);
    for (let round = 0; round < 50; round += 1) await world.turnOver();
    expect(sentTo()).toEqual([]);
  });
});

describe('a call that says the computer raised nothing', () => {
  it('is decided as local on a clean run', async () => {
    world = await openNotifyWireWorld();
    expect(await settled(world, world.notify(NONE_RAISED))).toMatchObject({ ok: true });
    expect(sentTo()).toEqual([GROUP_SUBJECT]);
    expect(world.approvals.listPending()).toEqual([]);
  });
});

describe('a call that says nothing about its marks', () => {
  for (const [how, options] of [
    ['on a connection that did not agree the field', { without: ['tools.call.marks'] }],
    ['on a connection that agreed it', {}],
  ] as const) {
    it(`is held ${how}, and marks nothing but itself`, async () => {
      const rows: TurnMarkedRow[] = [];
      setTurnMarkedSink((row) => {
        rows.push(row);
        return undefined;
      });
      world = await openNotifyWireWorld(options);
      const call = world.notify();
      const card = await cardAtHome(world);
      // While it waits, the same agent's clean turn on the home sends unasked.
      await callOnTheHome(world, 'From the home.');
      expect(sentTo()).toEqual([GROUP_SUBJECT]);
      expect(world.approvals.listPending()).toMatchObject([{ approvalId: card.approvalId }]);
      // No read was logged, and the run carries no mark.
      expect(rows).toEqual([]);
      expect(world.runIsMarked()).toBe(false);
      world.approvals.deny(card.approvalId);
      expect(JSON.stringify(await settled(world, call))).toContain('denied');
      expect(sentTo()).toHaveLength(1);
    });
  }

  it('leaves the run’s next call to say its own', async () => {
    world = await openNotifyWireWorld();
    const first = await settled(world, world.notify({ turnFacts }, 'First note.'));
    expect(JSON.stringify(first)).toContain('approval_required');
    const next = world.notify({ ...NONE_RAISED, turnFacts }, 'Second note.');
    expect(await settled(world, next)).toMatchObject({ ok: true });
    expect(sentTo()).toEqual([GROUP_SUBJECT]);
  });

  it('is logged as a fault that names the computer and the run, never the words', async () => {
    const error = vi.spyOn(logger, 'error');
    world = await openNotifyWireWorld();
    await settled(world, world.notify({ turnFacts }, 'The numbers are ready.'));
    const faults = error.mock.calls.filter(([message]) => String(message).includes('its marks'));
    expect(faults).toEqual([
      [expect.any(String), { hostId: world.hostId, runId: world.runId, agreed: true }],
    ]);
    expect(JSON.stringify(faults)).not.toContain('numbers');
    error.mockClear();
    await settled(world, world.notify({ ...NONE_RAISED, turnFacts }, 'Another note.'));
    expect(error).not.toHaveBeenCalled();
  });
});

describe('a call whose marks cannot be read', () => {
  for (const marks of ['yes', { outsider: false }, { outsider: true, other: 1 }, null]) {
    it(`is answered and sends nothing: ${JSON.stringify(marks)}`, async () => {
      world = await openNotifyWireWorld();
      expect(await settled(world, world.notify({ marks, turnFacts }))).not.toMatchObject({
        ok: true,
        output: expect.stringContaining('"sent"'),
      });
      expect(sentTo()).toEqual([]);
    });
  }
});
