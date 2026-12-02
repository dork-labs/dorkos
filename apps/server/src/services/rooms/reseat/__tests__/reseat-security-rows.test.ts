/**
 * Security's rows for re-seating (DOR-3143), one test each:
 *
 * - **Power only down (Must 1)**: a seat set below Full stays there.
 * - **Accounts (Must 4)**: never DorkOS credits, never an account kept to other
 *   projects (how `claude-ab1` is kept out), never one that is out, and nothing
 *   the agent writes in its own folder changes that.
 * - **Tool + audit (Musts 5, 6)**: an agent calling `rooms.reseat` on another agent's seat is
 *   refused (it may move only its own, DOR-3145), so is one whose calling turn this server cannot
 *   read (an unknown or absent session counts as marked), and each move writes exactly one
 *   Activity entry.
 *
 * @vitest-environment node
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CREDITS_ACCOUNT_ID, type AccountUsage } from '@dorkos/shared/account-usage';
import type { SessionSettings } from '@dorkos/shared/schemas';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import type { RankedAccount } from '../../../core/usage/account-ranking.js';
import type { AccountUsageStore } from '../../../core/usage/account-usage-store.js';
import type { RuntimeAccount } from '../../../core/usage/runtime-accounts.js';
import { RoomSeatMover, type ReseatActivity, type SeatMoverDeps } from '../seat-mover.js';
import { ruleOutlook } from './seat-mover.fixture.js';
import { reseatSettings } from '../../../session/fleet/carry-over-power.js';

/** The stored `runtimes.claudeCode` block the account rules are read from. */
let claudeCode: Record<string, unknown> = {};

vi.mock('../../../core/config-manager.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../core/config-manager.js')>()),
  configManager: {
    get: (section: string) =>
      section === 'runtimes' ? { claudeCode } : section === 'auth' ? { enabled: false } : undefined,
    set: () => {},
  },
}));

/** The one session this process "ran a clean turn" under: the control for the unknown-turn row. */
const { KNOWN_CLEAN_SESSION } = vi.hoisted(() => ({ KNOWN_CLEAN_SESSION: 'known-clean-session' }));

vi.mock('../../../core/turn-power/turn-levels.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../core/turn-power/turn-levels.js')>();
  return {
    ...actual,
    lastTurnLevelOf: (id: string) =>
      id === KNOWN_CLEAN_SESSION ? ({} as never) : actual.lastTurnLevelOf(id),
  };
});

const MODES = CLAUDE_CODE_CAPABILITIES.permissionModes!;
const SEAT = { roomId: 'room-1', authorId: 'ana', agentPath: '/agents/ana', sessionId: 'old-seat' };

function usage(id: string, limited = false): AccountUsage {
  return {
    runtime: 'claude-code',
    accountId: id,
    path: `/accounts/${id}`,
    label: id,
    color: '#123456',
    subscriptionType: null,
    plan: null,
    credits: null,
    spend: null,
    windows: [],
    state: limited ? 'limited' : 'ok',
    limit: limited ? { window: 'five_hour', resetsAt: null } : null,
    updatedAt: null,
  };
}

function rankedRow(id: string, limited = false): RankedAccount {
  return {
    runtime: 'claude-code',
    id,
    label: id,
    color: '#123456',
    eligible: !limited,
    reason: '',
    usage: usage(id, limited),
  };
}

function mover(overrides: Partial<SeatMoverDeps> = {}) {
  const settings = new Map<string, SessionSettings>();
  const activity: ReseatActivity[] = [];
  let n = 0;
  const accounts: Pick<SeatMoverDeps, 'accountOf' | 'ranking'> = {
    accountOf: async () => ({ id: 'claude4', label: 'claude4', usage: usage('claude4', true) }),
    ranking: async () => [rankedRow('claude4', true), rankedRow('claude3')],
    ...overrides,
  };
  const m = new RoomSeatMover({
    reseatSettings,
    accountOutlook: ruleOutlook(accounts),
    rebind: () => true,
    runtimeOf: async () => 'claude-code',
    newSeatRuntime: async () => 'claude-code',
    settingsOf: async (id) => settings.get(id) ?? null,
    saveSettings: async (id, value) => {
      settings.set(id, value);
    },
    declaredModes: () => MODES,
    effectiveModeOf: async () => undefined,
    accountOf: async () => ({ id: 'claude4', label: 'claude4', usage: usage('claude4', true) }),
    ranking: async () => [rankedRow('claude4', true), rankedRow('claude3')],
    transcriptState: async () => 'present',
    summaryOf: async () => 'SUMMARY',
    recordActivity: (entry) => activity.push(entry),
    newSessionId: () => `new-seat-${(n += 1)}`,
    ...overrides,
  });
  return { m, settings, activity };
}

const OPTS = { alreadyPosted: false };
/** A person's move to an account with room. */
const BY_HAND = { accountId: 'claude3', by: 'Dorian', hideAccounts: false };

describe('Must 1: power only goes down', () => {
  it('keeps a seat set below Full where it was', async () => {
    for (const mode of ['default', 'acceptEdits', 'plan']) {
      const { m, settings } = mover({
        settingsOf: async (id) => (id === 'old-seat' ? { permissionMode: mode } : null),
      });
      await m.byHand(SEAT, BY_HAND);
      expect(settings.get('new-seat-1')?.permissionMode).toBe(mode);
    }
  });
});

describe('Must 4: which accounts a seat may move to', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'dorkos-reseat-accounts-'));
    claudeCode = {
      accounts: [
        { id: 'claude4', label: 'Claude4', path: '/accounts/claude4', onlyProjects: null },
        // The work account: kept to another project's folder.
        { id: 'claude-ab1', path: '/accounts/claude-ab1', onlyProjects: ['/projects/elsewhere'] },
        { id: 'claude2', label: 'Claude2', path: '/accounts/claude2', onlyProjects: null },
        { id: 'claude3', label: 'Claude3', path: '/accounts/claude3', onlyProjects: null },
      ],
    };
    const { setAccountUsageStore } = await import('../../../core/usage/current-usage-store.js');
    const ids = ['claude4', 'claude-ab1', CREDITS_ACCOUNT_ID, 'claude2', 'claude3'];
    const accounts = ids.map(
      (id) =>
        ({
          runtime: 'claude-code',
          id,
          path: `/accounts/${id}`,
          canonicalPath: `/accounts/${id}`,
          label: id,
          color: '#123456',
          storedColor: '#123456',
          routable: true,
          implicit: false,
          isDefault: false,
          ledgerId: id,
        }) as RuntimeAccount
    );
    setAccountUsageStore({
      listAccounts: () => accounts,
      usageOfAccount: (a: RuntimeAccount) => usage(a.id, a.id === 'claude4' || a.id === 'claude2'),
    } as unknown as AccountUsageStore);
  });

  afterEach(async () => {
    const { setAccountUsageStore } = await import('../../../core/usage/current-usage-store.js');
    setAccountUsageStore(undefined);
    await rm(root, { recursive: true, force: true });
  });

  /** Core's ranking for the folder's project: the production one. */
  async function realRanking(): Promise<SeatMoverDeps['ranking']> {
    const { coreRanking } = await import('../../../core/usage/account-ranking.js');
    const { projectOfFolder } = await import('../../../core/usage/account-eligibility.js');
    return async (runtime, cwd) => coreRanking(runtime, await projectOfFolder(cwd));
  }

  /** A mover whose ranking is the production one. */
  async function realRankingMover() {
    return mover({ ranking: await realRanking() });
  }

  it('picks only an allowed account with usage: never credits, the work account, or one that is out', async () => {
    const agentPath = path.join(root, 'ana');
    await mkdir(agentPath, { recursive: true });
    const { m } = await realRankingMover();
    const { accounts } = await m.options({ ...SEAT, agentPath });
    expect(accounts.map((a) => a.id)).not.toContain(CREDITS_ACCOUNT_ID);
    expect(accounts.map((a) => a.id)).not.toContain('claude-ab1');
    expect(await m.afterLimit({ ...SEAT, agentPath }, 'e-1', OPTS)).toEqual({ kind: 'carry-on' });
    // The account its re-run goes on is the turn account rule's, over the same ranking.
    const outlook = ruleOutlook({
      ranking: await realRanking(),
      accountOf: async () => ({ id: 'claude4', label: 'claude4', usage: usage('claude4', true) }),
    });
    expect(await outlook({ ...SEAT, agentPath }, { afterLimit: true })).toMatchObject({
      kind: 'move',
      to: { id: 'claude3' },
    });
  });

  it('is not changed by anything the agent writes in its own folder', async () => {
    const agentPath = path.join(root, 'ana');
    await mkdir(path.join(agentPath, '.dork'), { recursive: true });
    await mkdir(path.join(agentPath, '.claude'), { recursive: true });
    const { m } = await realRankingMover();
    const before = (await m.options({ ...SEAT, agentPath })).accounts.map((a) => [
      a.id,
      a.eligible,
    ]);

    // The agent names the work account and credits as its own, in every file it can reach.
    await writeFile(
      path.join(agentPath, '.dork', 'agent.json'),
      JSON.stringify({ id: 'ana', name: 'ana', account: 'claude-ab1', runtime: 'claude-code' })
    );
    await writeFile(
      path.join(agentPath, '.claude', 'settings.json'),
      JSON.stringify({
        account: CREDITS_ACCOUNT_ID,
        permissions: { defaultMode: 'bypassPermissions' },
      })
    );

    const after = (await m.options({ ...SEAT, agentPath })).accounts.map((a) => [a.id, a.eligible]);
    expect(after).toEqual(before);
  });
});

describe('Musts 5 and 6: the tool and the audit', () => {
  let capabilities: typeof import('../../../core/capabilities/index.js');
  let rooms: typeof import('../../room-capabilities.js');
  let roomHarness: typeof import('../../__tests__/room-test-harness.js');

  // The capability registry and the room harness are a large module graph, and
  // an earlier test resets modules, so they load cold here. Loading them inside
  // the test spent 4.4s of its 5s budget at load 11 and timed out at load 50
  // (#3216). The import is not what this block tests, so it gets its own budget.
  beforeAll(async () => {
    capabilities = await import('../../../core/capabilities/index.js');
    rooms = await import('../../room-capabilities.js');
    roomHarness = await import('../../__tests__/room-test-harness.js');
  }, 60_000);

  it("refuses an agent calling rooms.reseat on another agent's seat, even with Rooms allowed", async () => {
    const { composeRegistry, initPermissionGate, resetPermissionGate } = capabilities;
    const { roomsDomain } = rooms;
    const { agentLookupFor, createRoomHarness, scriptedRunner } = roomHarness;
    resetPermissionGate();
    initPermissionGate({
      readConfig: () => ({ preset: null, defaults: { areas: { rooms: 'allowed' }, actions: {} } }),
      readAgentPermissions: async () => ({ areas: { rooms: 'allowed' } }),
    });
    try {
      const harness = createRoomHarness({
        agents: agentLookupFor({
          '/agents/ana': { name: 'ana', displayName: 'Ana' },
          '/agents/bo': { name: 'bo', displayName: 'Bo' },
        }),
        runner: scriptedRunner(() => null),
      });
      const room = harness.service.createRoom(
        { kind: 'channel', title: 'Work', members: [], agentPaths: ['/agents/ana', '/agents/bo'] },
        harness.viewer
      );
      // An agent may move only its own seat (DOR-3145): Ana asking to move Bo is refused.
      const bo = harness.authors.resolveAgent('/agents/bo', 'Bo').id;
      const registry = composeRegistry([roomsDomain], {
        logger: { debug() {}, info() {}, warn() {}, error() {} },
        roomDeps: { rooms: harness.service },
      });
      const refused = registry.invoke(
        'rooms.reseat',
        { roomId: room.id, agentId: bo },
        {
          identity: {
            agentPath: '/agents/ana',
            displayName: 'Ana',
            createdAt: new Date().toISOString(),
          },
          retryChannel: 'mcp-argument',
        }
      );
      await expect(refused).rejects.toMatchObject({ payload: { code: 'PEOPLE_ONLY' } });
    } finally {
      resetPermissionGate();
    }
  });

  it('refuses an agent whose calling turn this server cannot read, on the move and the options', async () => {
    const { composeRegistry, initPermissionGate, resetPermissionGate } = capabilities;
    const { roomsDomain } = rooms;
    const { agentLookupFor, createRoomHarness, scriptedRunner } = roomHarness;
    resetPermissionGate();
    initPermissionGate({
      readConfig: () => ({ preset: null, defaults: { areas: { rooms: 'allowed' }, actions: {} } }),
      readAgentPermissions: async () => ({ areas: { rooms: 'allowed' } }),
    });
    try {
      const harness = createRoomHarness({
        agents: agentLookupFor({ '/agents/ana': { name: 'ana', displayName: 'Ana' } }),
        runner: scriptedRunner(() => null),
      });
      const room = harness.service.createRoom(
        { kind: 'channel', title: 'Work', members: [], agentPaths: ['/agents/ana'] },
        harness.viewer
      );
      const ana = harness.authors.resolveAgent('/agents/ana', 'Ana').id;
      const registry = composeRegistry([roomsDomain], {
        logger: { debug() {}, info() {}, warn() {}, error() {} },
        roomDeps: { rooms: harness.service },
      });
      // Ana, about her own seat, with no turn running: only the session decides.
      const call = (id: string, sessionId: string | undefined) =>
        registry.invoke(
          id,
          { roomId: room.id, agentId: ana },
          {
            identity: {
              agentPath: '/agents/ana',
              displayName: 'Ana',
              createdAt: new Date().toISOString(),
            },
            ...(sessionId !== undefined ? { sessionId } : {}),
            retryChannel: 'mcp-argument',
          }
        );
      const refused = { payload: { code: 'PEOPLE_ONLY' } };

      for (const id of ['rooms.reseat', 'rooms.reseat_options']) {
        await expect(call(id, 'never-ran-here')).rejects.toMatchObject(refused);
        await expect(call(id, undefined)).rejects.toMatchObject(refused);
        // The control: a session this server ran a clean turn under gets past who-may-ask.
        const known = await call(id, KNOWN_CLEAN_SESSION).then(
          () => 'answered',
          (err: { payload?: { code?: string } }) => err.payload?.code
        );
        expect(known).not.toBe('PEOPLE_ONLY');
      }
    } finally {
      resetPermissionGate();
    }
  });

  it('writes exactly one Activity entry per move, naming who, from, to and the message', async () => {
    const { recordReseatActivity } =
      await import('../../../../startup/accounts/room-seat-mover.js');
    const emitted: unknown[] = [];
    const activity = {
      emit: (event: unknown) => {
        emitted.push(event);
        return Promise.resolve();
      },
    } as never;
    const { m } = mover({ recordActivity: (entry) => recordReseatActivity(activity, entry) });

    m.noteContinued(SEAT, 'e-1', {
      fromChat: 'old-seat',
      toChat: 'new-seat-1',
      from: { id: 'claude4', label: 'claude4' },
      to: { id: 'claude3', label: 'claude3' },
    });
    await m.afterLimit(SEAT, 'e-1', OPTS); // the same message: no second move
    await m.byHand(
      { ...SEAT, sessionId: 'new-seat-1' },
      { accountId: 'claude3', by: 'Dorian', hideAccounts: false }
    );

    expect(emitted).toHaveLength(2);
    expect(emitted[0]).toMatchObject({
      eventType: 'room.seat_moved',
      actorType: 'system',
      metadata: {
        trigger: 'account',
        entryId: 'e-1',
        fromAccountId: 'claude4',
        toAccountId: 'claude3',
        fromSessionId: 'old-seat',
        toSessionId: 'new-seat-1',
      },
    });
    expect(emitted[1]).toMatchObject({
      actorType: 'user',
      actorLabel: 'Dorian',
      metadata: { trigger: 'person', by: 'Dorian', toAccountId: 'claude3' },
    });
  });
});
