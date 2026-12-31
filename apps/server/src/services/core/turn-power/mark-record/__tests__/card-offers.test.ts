/**
 * What a card the turn's outside text raised may offer (spec `fewer-asks` §8.4), through the real
 * turn recorder, permission and tier gates, approvals store and setting writes: when an offer is
 * made and which, that each one keeps the next card from being raised once a person makes it, and
 * that one which no longer holds is gone.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { approvals as rows, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { ApprovalMarkOffer, PendingApproval } from '@dorkos/shared/approval-schemas';
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import type { AgentPermissions } from '@dorkos/shared/permissions';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';
import { resetSessionKeys } from '../../../../session/resolution/session-key-registry.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../agent-identity/__tests__/agent-home-fixture.js';
import { ApprovalService } from '../../../approvals/index.js';
import {
  initPermissionGate,
  resetPermissionGate,
  resolveCallPermission,
  type CallPermission,
  type PermissionGatedAction,
} from '../../../capabilities/permission-enforcement.js';
import {
  enforceCapabilityTier,
  initCapabilityTierGate,
  resetCapabilityTierGate,
  type GatedAction,
} from '../../../capabilities/tier-enforcement.js';
import { eventFanOut } from '../../../event-fan-out.js';
import {
  outsideTextStopAt,
  setAgentOutsideText,
  setOutsideTextWrites,
} from '../../../permissions/outside-text-writes.js';
import { personWriter } from '../../../permissions/permission-history.js';
import {
  nameAccount,
  nameAgent,
  setTrustNameFacts,
} from '../../../permissions/confirm-words/trust-words.js';
import {
  addTrustedSource,
  listTrustedSources,
  setTrustedSourceWrites,
} from '../../../permissions/trusted-source-writes.js';
import { noteCarriedLaunch, resetCarriedSources } from '../../carried-sources.js';
import { setContinuationHoldDb } from '../../continuation-hold.js';
import { resetChosenTurns } from '../../full-autonomy.js';
import { resetLiveOutsiderTurns } from '../../live-outsider-turns.js';
import { noteRoomTurnWords } from '../../outside-words.js';
import { markRunningTurnOutsider, recordTurnLevels } from '../../turn-levels.js';
import { noteFlaggedStart, resetChainOrigins } from '../../turn-start-marks.js';
import { offersNow, setMarkOfferFacts } from '../card-offers.js';
import { resetMarkRecord } from '../mark-record.js';
import { setOutsideTextPort } from '../outside-text-switch.js';
import { setTrustedSourcesPort } from '../trusted-sources.js';

const WREN = '/agents/wren';
const IDENTITY = { agentPath: WREN, displayName: 'Wren', createdAt: '2026-12-22T12:00:00Z' };
const PERSON = personWriter('local-trust');
const WRITE = { id: 'connectors.execute_write', title: 'Change something', tier: 'act' } as const;

const TEAM = '11111111-2222-4333-8444-555555555555';
const app = (
  connectionId: string,
  scope?: Extract<ReadMarkSource, { kind: 'connector' }>['scope']
): ReadMarkSource => ({ kind: 'connector', connectionId, ...(scope ? { scope } : {}) });
const LINEAR = app('conn-linear');
const LINEAR_TEAM = app('conn-linear', { kind: 'team', value: TEAM });
const SITE: ReadMarkSource = { kind: 'web', host: 'example.com', soleHost: true };
const FOLDER: ReadMarkSource = {
  kind: 'file-place',
  place: 'downloads',
  path: '/made-up/Downloads/plan.pdf',
};

const PICK_LINEAR = {
  kind: 'trust-pick',
  connectionId: 'conn-linear',
  toolkit: 'linear',
  app: 'Linear',
};
const SETTINGS = { kind: 'trust-settings' };
const SETTING_OFF = { kind: 'outside-text-off', agentId: 'agent-wren', agentName: 'Wren' };

let db: Db;
let approvals: ApprovalService;
let accounts: Map<string, string>;
let ownerMade: boolean;
let teamName: string | undefined;
/** The app whose accounts hold writes nobody was asked about. */
let unaskedIn: string | undefined;
let chats = 0;

/** One turn of Wren's in a fresh chat, below Full, then what it read. */
async function turn(reads: ReadMarkSource[], opts: Partial<MessageOpts> = {}): Promise<string> {
  const chat = `card-offers-${(chats += 1)}`;
  return run(chat, reads, opts);
}

async function run(chat: string, reads: ReadMarkSource[], opts: Partial<MessageOpts>) {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'acceptEdits'
  );
  for await (const _event of runtime.sendMessage(chat, 'hi', { cwd: WREN, ...opts })) {
    // drain
  }
  for (const source of reads) markRunningTurnOutsider(chat, WREN, source);
  return chat;
}

/** What the gates decide about a call from this chat: a draft in a connected app, or `more`. */
async function decide(
  chat: string,
  more: {
    action?: PermissionGatedAction & Pick<GatedAction, 'title'>;
    outward?: boolean;
    extra?: Partial<CallPermission>;
    spendAsk?: { reason: 'no-limit'; only: boolean };
  } = {}
) {
  const action = more.action ?? { ...WRITE, area: null };
  const permission = await resolveCallPermission({
    action,
    identity: IDENTITY,
    sessionId: chat,
    input: {},
    outward: more.outward ?? false,
  });
  return enforceCapabilityTier({
    action: action as GatedAction,
    input: {},
    permission: permission && { ...permission, ...more.extra },
    identity: IDENTITY,
    requestingSession: { sessionId: chat },
    retryChannel: 'mcp-argument',
    ...(more.spendAsk ? { spendAsk: more.spendAsk } : {}),
  });
}

/** The card that call raises, as the person reads it. */
async function cardFor(chat: string, more: Parameters<typeof decide>[1] = {}) {
  const decision = await decide(chat, more);
  if (decision.outcome !== 'approval_required') throw new Error(decision.outcome);
  return read(decision.payload.approvalId)!;
}

const read = (id: string): PendingApproval | undefined =>
  approvals.listPending(true).find((card) => card.approvalId === id);

const offersOn = async (chat: string, more: Parameters<typeof decide>[1] = {}) =>
  (await cardFor(chat, more)).askLess?.offers ?? [];

beforeEach(() => {
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  setContinuationHoldDb(createTestDb());
  db = createTestDb();
  approvals = new ApprovalService(db, { markOffersNow: offersNow });
  initCapabilityTierGate({ approvals });
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
  accounts = new Map([
    ['conn-linear', 'linear'],
    ['conn-github', 'github'],
    ['conn-slack', 'slack'],
    ['conn-mail', 'gmail'],
    ['conn-made-up', 'made_up_app'],
  ]);
  ownerMade = true;
  unaskedIn = undefined;
  // The setting writes and readers, wired as startup wires them, over memory.
  let trusted: readonly unknown[] = [];
  let own: AgentPermissions | undefined;
  setTrustedSourceWrites({
    store: { read: () => trusted, write: (next) => (trusted = next) },
    connectionToolkit: (id) => accounts.get(id),
  });
  setOutsideTextWrites({
    readEveryone: () => 'ask',
    writeEveryone: () => undefined,
    agents: () => [{ id: 'agent-wren', name: 'wren', projectPath: WREN }],
    personSet: () => own,
    readStored: async () => own,
    writeAgent: async (_id, next) => {
      own = next;
    },
    saveChoice: () => undefined,
    ownerMade: () => ownerMade,
  });
  setTrustedSourcesPort({
    list: listTrustedSources,
    appOf: (connectionId) => accounts.get(connectionId),
    unaskedWritesIn: (app) => app !== undefined && app === unaskedIn,
    ownerMadeAt: () => ownerMade,
    outsideTextOff: (agentPath) => outsideTextStopAt(agentPath) === 'off',
  });
  setOutsideTextPort({ stopAt: outsideTextStopAt });
  setMarkOfferFacts({
    accountToolkit: (id) => accounts.get(id),
    agentIdAt: (agentPath) => (agentPath === WREN ? 'agent-wren' : undefined),
    nameAccount,
    nameAgent,
  });
  teamName = 'Engineering';
  setTrustNameFacts({
    account: (id) => {
      const app = { linear: 'Linear', github: 'GitHub', slack: 'Slack' }[accounts.get(id) ?? ''];
      return app === undefined ? undefined : { app, account: 'Acme' };
    },
    teamName: () => teamName,
    agentName: () => 'Wren',
  });
  registerTestHomes([WREN]);
});
afterEach(() => {
  setMarkOfferFacts(undefined);
  setTrustNameFacts(undefined);
  setTrustedSourceWrites(undefined);
  setOutsideTextWrites(undefined);
  setTrustedSourcesPort(undefined);
  setOutsideTextPort(undefined);
  resetCapabilityTierGate();
  resetPermissionGate();
  setContinuationHoldDb(undefined);
  resetLiveOutsiderTurns();
  resetCarriedSources();
  resetMarkRecord();
  resetChosenTurns();
  resetChainOrigins();
  resetSessionKeys();
  clearTestHomes();
  vi.restoreAllMocks();
});

describe('which trust offer a card makes', () => {
  it.each<[string, ReadMarkSource[], unknown]>([
    ['a Linear account with no proven team: the person picks', [LINEAR], PICK_LINEAR],
    [
      'one proven Linear team: the exact entry',
      [LINEAR_TEAM],
      {
        kind: 'trust-place',
        entry: {
          kind: 'connection',
          connectionId: 'conn-linear',
          toolkit: 'linear',
          scope: { kind: 'team', value: TEAM },
        },
        names: { app: 'Linear', account: 'Acme', place: 'Engineering' },
      },
    ],
    [
      'one proven GitHub repo: the exact entry',
      [app('conn-github', { kind: 'repo', value: 'acme/app' })],
      {
        kind: 'trust-place',
        entry: {
          kind: 'connection',
          connectionId: 'conn-github',
          toolkit: 'github',
          scope: { kind: 'repo', value: 'acme/app' },
        },
        names: { app: 'GitHub', account: 'Acme' },
      },
    ],
    ['GitHub with no proven repo: Settings', [app('conn-github')], SETTINGS],
    ['Slack with no proven channel: Settings', [app('conn-slack')], SETTINGS],
    ['mail: Settings', [app('conn-mail')], SETTINGS],
    ['an app on no list: Settings', [app('conn-made-up')], SETTINGS],
    ['a website: Settings', [SITE], SETTINGS],
    ['a folder: Settings', [FOLDER], SETTINGS],
    [
      'a code host: Settings, naming no repo',
      [
        {
          kind: 'shell-network',
          host: 'github.com',
          soleHost: true,
          repo: 'acme/app',
          soleRepo: true,
        },
      ],
      SETTINGS,
    ],
    ['two sources not trusted: Settings', [LINEAR_TEAM, SITE], SETTINGS],
    ['a proven team and the same account unproven: Settings', [LINEAR_TEAM, LINEAR], SETTINGS],
  ])('%s', async (_case, reads, offer) => {
    // A send, so the agent's own setting is never beside it.
    expect(await offersOn(await turn(reads), { outward: true })).toEqual([offer]);
  });

  it.each<[string, ReadMarkSource]>([
    ['a room', { kind: 'room' }],
    ['another chat', { kind: 'chat' }],
    ['a memory note', { kind: 'memory' }],
    ['a DorkOS tool', { kind: 'dorkos-tool' }],
    ['a command that may have reached another host', { kind: 'shell-network', host: 'a.example' }],
    ['an account that is gone', app('conn-gone')],
  ])('none when a read is of %s', async (_case, source) => {
    expect(await offersOn(await turn([LINEAR, source]), { outward: true })).toEqual([]);
  });
});

it('sends the person to the picker when a proven team has no name here', async () => {
  teamName = undefined;
  expect(await offersOn(await turn([LINEAR_TEAM]), { outward: true })).toEqual([PICK_LINEAR]);
});

describe('the reads must explain the whole hold', () => {
  it.each<[string, () => Promise<string>]>([
    [
      'a turn a stranger started',
      () => turn([LINEAR], { permissionCeiling: 'runtime-default', turnStarter: 'telegram' }),
    ],
    [
      'a carried hold with no sources',
      () => turn([LINEAR], { carriedMarks: { outsider: true }, turnStarter: 'agent-message' }),
    ],
    [
      'a room note beside the read',
      async () => {
        const chat = await turn([LINEAR]);
        noteRoomTurnWords(chat, true);
        return chat;
      },
    ],
  ])('%s offers nothing', async (_case, start) => {
    const card = await cardFor(await start());
    expect(card.markReason).toEqual({ kind: 'unknown' });
    expect(card).not.toHaveProperty('askLess');
  });

  it('a carried hold that names its source offers trust, never the agent’s own setting', async () => {
    // With a database, a chat it holds no row for counts as one that ran before.
    setContinuationHoldDb(undefined);
    noteCarriedLaunch('msg-1', 'carried-chat', { sources: [LINEAR] }, false, WREN);
    await run('carried-chat', [], {
      messageId: 'msg-1',
      turnStarter: 'agent-message',
      carriedMarks: { outsider: true },
    });
    expect(await offersOn('carried-chat')).toEqual([PICK_LINEAR]);
  });
});

describe('the agent’s own setting', () => {
  it('is offered on a card its switch would have prevented', async () => {
    expect(await offersOn(await turn([LINEAR]))).toEqual([PICK_LINEAR, SETTING_OFF]);
  });

  it('is not offered by a gate the switch never lifts', async () => {
    expect(await offersOn(await turn([LINEAR]), { outward: true })).toEqual([PICK_LINEAR]);
  });

  it('is not offered when DorkOS can’t place how the turn started', async () => {
    const chat = `card-offers-${(chats += 1)}`;
    noteFlaggedStart(chat);
    await run(chat, [LINEAR], { turnStarter: 'schedule' as never });
    expect(await offersOn(chat)).toEqual([PICK_LINEAR]);
  });
});

it('never offers to trust an app agents have changed without asking', async () => {
  unaskedIn = 'linear';
  // Trusting it would not keep the next card away, so only the agent's own setting is left.
  expect(await offersOn(await turn([LINEAR]))).toEqual([SETTING_OFF]);
  expect(await offersOn(await turn([LINEAR_TEAM]), { outward: true })).toEqual([]);
});

it('offers nothing for an agent the owner didn’t make', async () => {
  ownerMade = false;
  expect(await cardFor(await turn([LINEAR]))).not.toHaveProperty('askLess');
});

describe('a card something else would raise anyway offers nothing', () => {
  it('a paid run', async () => {
    const spendAsk = { reason: 'no-limit', only: false } as const;
    expect(await offersOn(await turn([LINEAR]), { spendAsk })).toEqual([]);
  });

  it('an action the person set to Ask, held in a marked turn too', async () => {
    const action = { id: 'binding_create', title: 'Link a chat', tier: 'act', area: 'connections' };
    const call = { action: action as never, outward: true };
    expect(await offersOn(await turn([LINEAR]), call)).toEqual([PICK_LINEAR]);
    initPermissionGate({
      readConfig: () => ({
        preset: 'trusted',
        defaults: { areas: { connections: 'ask' }, actions: {} },
      }),
      readAgentPermissions: async () => undefined,
    });
    expect(await offersOn(await turn([LINEAR]), call)).toEqual([]);
  });

  it('a change to team work', async () => {
    const extra = { teamWriteWhy: 'synced' } as const;
    expect(await offersOn(await turn([LINEAR]), { extra })).toEqual([]);
  });
});

describe('an offer a person makes', () => {
  /** What each offer's save would be sent; a pick and Settings are the person's own choice there. */
  const make = (offer: ApprovalMarkOffer) => {
    switch (offer.kind) {
      case 'trust-place':
        return addTrustedSource(offer.entry, PERSON);
      case 'trust-pick': {
        const { connectionId, toolkit } = offer;
        return addTrustedSource({ kind: 'connection', connectionId, toolkit }, PERSON);
      }
      case 'trust-settings':
        return addTrustedSource({ kind: 'host', host: 'example.com' }, PERSON);
      case 'outside-text-off':
        return setAgentOutsideText(offer.agentId, 'off', PERSON);
    }
  };

  it.each<[ApprovalMarkOffer['kind'], ReadMarkSource, boolean]>([
    ['trust-place', LINEAR_TEAM, true],
    ['trust-pick', LINEAR, true],
    ['trust-settings', SITE, true],
    ['outside-text-off', SITE, false],
  ])('%s: the same read and action raise no card, and this one still waits', async (...row) => {
    const [kind, source, outward] = row;
    const card = await cardFor(await turn([source]), { outward });
    const offer = card.askLess!.offers.find((one) => one.kind === kind)!;
    await make(offer);

    expect((await decide(await turn([source]), { outward })).outcome).toBe('allowed');
    const still = read(card.approvalId)!;
    expect(still.markReason).toEqual(card.markReason);
    // Made already, so no longer offered.
    expect(still.askLess?.offers ?? []).not.toContainEqual(offer);
  });
});

describe('an offer that no longer holds is gone when the card is read again', () => {
  it.each<[string, () => unknown]>([
    ['its account is disconnected', () => accounts.delete('conn-linear')],
    ['the agent is no longer one the owner made', () => (ownerMade = false)],
  ])('%s', async (_case, change) => {
    const card = await cardFor(await turn([LINEAR]), { outward: true });
    expect(card.askLess).toEqual({ offers: [PICK_LINEAR] });
    change();
    expect(read(card.approvalId)).not.toHaveProperty('askLess');
  });

  it('a folder was trusted since, which the row can’t match by path', async () => {
    const card = await cardFor(await turn([FOLDER]), { outward: true });
    expect(card.askLess).toEqual({ offers: [SETTINGS] });
    await addTrustedSource({ kind: 'local-path', path: '/made-up/Downloads' }, PERSON);
    expect(read(card.approvalId)).not.toHaveProperty('askLess');
  });
});

describe('failing to work an offer out costs only the offer', () => {
  const reason = { kind: 'reads', reads: [{ kind: 'app', app: 'Linear' }], more: 0 };
  it.each<[string, unknown, unknown]>([
    ['a row from before offers were kept', { v: 1, reason }, reason],
    ['a kept hold that no longer reads', { v: 2, reason, hold: { sources: 'all' } }, reason],
    ['a version this one doesn’t know', { v: 3, reason, hold: {} }, { kind: 'unknown' }],
  ])('%s', async (_case, stored, markReason) => {
    const { approvalId } = await cardFor(await turn([LINEAR]));
    db.update(rows)
      .set({ markReason: JSON.stringify(stored) })
      .run();
    expect(read(approvalId)!.markReason).toEqual(markReason);
    expect(read(approvalId)).not.toHaveProperty('askLess');
  });

  it('as the card is raised', async () => {
    setMarkOfferFacts({
      accountToolkit: () => {
        throw new Error('the store is gone');
      },
      agentIdAt: () => 'agent-wren',
      nameAccount,
      nameAgent,
    });
    const card = await cardFor(await turn([LINEAR]));
    expect(card.markReason).toMatchObject({ kind: 'reads' });
    expect(card).not.toHaveProperty('askLess');
  });

  it('as the card is read', async () => {
    const { approvalId } = await cardFor(await turn([LINEAR]));
    setTrustedSourcesPort({
      list: () => {
        throw new Error('unreadable');
      },
      ownerMadeAt: () => {
        throw new Error('unreadable');
      },
      appOf: () => undefined,
      unaskedWritesIn: () => false,
    });
    expect(read(approvalId)).toMatchObject({ markReason: { kind: 'reads' } });
    expect(read(approvalId)).not.toHaveProperty('askLess');
  });
});
