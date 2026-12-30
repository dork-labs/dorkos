/**
 * @vitest-environment node
 *
 * A remote run's rules copy after the home restarts (spec
 * `space-computer-contract` §6.5; step W17, D12, D16, C2, C3): the run still
 * live there gets a copy built from its row, never looser than the one it
 * replaces, at a higher version; a run that ended here gets `rules.drop`, and
 * a run whose bound was never kept gets nothing.
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { eq, sessionMetadata, turnRuns, type Db } from '@dorkos/db';
import { levelOfMode } from '@dorkos/shared/permission-semantics';
import { hostRefOf } from '@dorkos/shared/space-computers';
import { RulesRequestFrameSchema, readRulesCopy, type RulesCopy } from '@dorkos/shared/wire/rules';
import { createTestDb } from '@dorkos/test-utils/db';
import { CLAUDE_CODE_CAPABILITIES } from '../../../services/runtimes/claude-code/runtime-constants.js';
import { buildTurnRules } from '../../../services/core/turn-power/turn-rules/builder.js';
import {
  HomeRules,
  type RulesChannel,
} from '../../../services/core/hub-relay/rules-copy/home-rules.js';
import {
  RemoteRunRules,
  type RemoteRunRulesDeps,
} from '../../../services/core/hub-relay/rules-copy/remote-run-rules.js';
import { RunStore } from '../../../services/runs/run-store.js';
import { writeStopReceipt, writeStopRequest } from '../../../services/runs/run-stops.js';
import { keepRunBounds, runBoundsOf } from '../../../services/runs/remote-runs/run-bounds.js';
import { remoteRunOwner } from '../../../services/runs/wire-receipts/remote-owner.js';
import { homeLevelOf } from '../remote-level.js';
import { RemoteRulesRestore } from '../remote-rules-restore.js';

const homeKey = generateKeyPairSync('ed25519');
const COMPUTER = 'cmp-otter';
const RECORD = '01KJXYKJYW4N8QGQ5W4GB6YH01';
const HOST = hostRefOf(RECORD);
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a01';
const MODES = CLAUDE_CODE_CAPABILITIES.permissionModes;
const EDITS = levelOfMode(MODES, 'acceptEdits')!;
const FULL = levelOfMode(MODES, 'bypassPermissions')!;

let db: Db;
let store: RunStore;
let sent: { op: string; runId: string; copy?: RulesCopy }[];
let channel: RulesChannel;
/** The versions on the runs' rows, which outlive the home's process. */
let versions: Map<string, number>;

/** One process of the home: its kept rules and its copies, in memory. */
function homeProcess(levelOf: RemoteRunRulesDeps['levelOf'] = async () => FULL) {
  const ref: { home: HomeRules | null } = { home: null };
  const kept = new RemoteRunRules({
    build: (input) => buildTurnRules({ ...input, chatIds: [input.sessionId] }),
    rules: () => ref.home!,
    channel: () => channel,
    levelOf,
  });
  const home = new HomeRules(
    {
      builder: { rules: (run) => kept.signRules(run) },
      versions: {
        next: (id) => {
          const version = (versions.get(id) ?? 0) + 1;
          versions.set(id, version);
          return version;
        },
      },
      lease: { leftMs: () => 300_000 },
      sign: (data) => sign(null, data, homeKey.privateKey),
    },
    () => 0
  );
  ref.home = home;
  return { home, kept };
}

/** A run of the agent on the computer, in `status`. */
function runIn(status: 'running' | 'ended'): string {
  const run = store.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status, agentId: AGENT, ownerEpoch: remoteRunOwner(HOST, BOOT) })
    .where(eq(turnRuns.id, run.id))
    .run();
  return run.id;
}

function restoreOver(process: ReturnType<typeof homeProcess>, held: string[]) {
  return new RemoteRulesRestore({
    runs: store,
    kept: process.kept,
    home: process.home,
    channel: () => channel,
    latest: () => ({ bootId: BOOT, held: held.map((runId) => ({ runId, rulesVersion: 1 })) }),
    hostOfChannel: () => RECORD,
    boundsOf: (runId) => runBoundsOf(store.frozen, runId),
  });
}

beforeEach(() => {
  db = createTestDb();
  store = new RunStore(db, { epoch: 'home-boot' });
  sent = [];
  versions = new Map();
  channel = {
    computerId: COMPUTER,
    async sendControl(_features, encode, parse) {
      const frame = RulesRequestFrameSchema.parse(JSON.parse(encode('c1')!));
      const request = frame.request as { op: string; runId: string; copy?: string };
      if (request.op !== 'rules.put') {
        sent.push({ op: request.op, runId: request.runId });
        return { ok: true, body: parse({ runId: request.runId }) };
      }
      const read = readRulesCopy(new TextEncoder().encode(request.copy!));
      if (!read.ok) throw new Error(read.reason);
      sent.push({ op: 'rules.put', runId: request.runId, copy: read.copy });
      return { ok: true, body: parse({ runId: request.runId, version: read.copy.version }) };
    },
  };
});

const puts = () => sent.filter((one) => one.op === 'rules.put').map((one) => one.copy!);

describe('after the home restarts (D12, D16)', () => {
  it('signs a live run’s copy again from its row, never looser, at a higher version (C2)', async () => {
    const runId = runIn('running');
    // The first process: the start's bound kept, its copy sent.
    const first = homeProcess();
    first.kept.keep(runId, {
      computerId: COMPUTER,
      sessionId: CHAT,
      agentId: AGENT,
      permissionCeiling: EDITS,
    });
    keepRunBounds(store.frozen, runId, { permissionCeiling: EDITS }, {});
    await first.kept.readLevel(runId);
    await first.home.putRules(channel, {
      computerId: COMPUTER,
      agentId: AGENT,
      runId,
      sessionId: CHAT,
      phase: 'turn',
    });
    // A call under the run reported a mark while it ran.
    store.frozen.addOutsiderMark(runId);

    const second = homeProcess();
    await restoreOver(second, [runId]).statusApplied(COMPUTER);

    const [before, after] = puts();
    expect(after!.version).toBeGreaterThan(before!.version);
    const expected = homeProcess();
    expected.kept.keep(runId, {
      computerId: COMPUTER,
      sessionId: CHAT,
      agentId: AGENT,
      permissionCeiling: EDITS,
      marks: { outsider: true },
    });
    await expected.kept.readLevel(runId);
    expect(after!.rules).toEqual(expected.kept.rulesOf({ runId }));
    expect(after!.rules).not.toEqual(before!.rules);
    // Built once: a later status renews it, never signs it again from scratch.
    await restoreOver(second, [runId]).statusApplied(COMPUTER);
    expect(puts()).toHaveLength(2);
  });

  it.each([
    { stored: 'plan', bounds: {}, level: 'plan' },
    { stored: 'bypassPermissions', bounds: { sendMode: 'default' }, level: 'default' },
  ])(
    'signs it again at the chat’s level and its start’s ($level)',
    async ({ stored, bounds, level }) => {
      const runId = runIn('running');
      keepRunBounds(store.frozen, runId, bounds, {});
      db.insert(sessionMetadata)
        .values({ sessionId: CHAT, permissionMode: stored, createdAt: '2026-12-01T00:00:00.000Z' })
        .run();
      const levels = {
        agentPath: () => '/home/agents/agent-1',
        runtimeOf: () => 'claude-code',
        capabilitiesOf: () => CLAUDE_CODE_CAPABILITIES,
        readLevel: async () => ({ stop: 'autonomy' as const, mode: 'bypassPermissions' }),
        chatMode: (sessionId: string) =>
          db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, sessionId)).get()
            ?.permissionMode ?? null,
      };
      const restarted = homeProcess((_run, inputs) => homeLevelOf(levels, inputs));
      await restoreOver(restarted, [runId]).statusApplied(COMPUTER);
      expect(puts().map((copy) => copy.rules.level)).toEqual([levelOfMode(MODES, level)]);
    }
  );

  it('drops the copy of a run that ended here, and never signs a background copy again (C3)', async () => {
    const runId = runIn('ended');
    keepRunBounds(store.frozen, runId, {}, {});
    await restoreOver(homeProcess(), [runId]).statusApplied(COMPUTER);
    expect(sent).toEqual([{ op: 'rules.drop', runId }]);
  });

  it.each([undefined, 'unconfirmed'])(
    'drops the copy of a live run a person stopped (%s), and never signs it again',
    async (outcome) => {
      const runId = runIn('running');
      keepRunBounds(store.frozen, runId, {}, {});
      const ask = writeStopRequest(store, { runId }, { via: 'stop' })!;
      if (outcome) writeStopReceipt(store, ask, { outcome });
      await restoreOver(homeProcess(), [runId]).statusApplied(COMPUTER);
      expect(sent).toEqual([{ op: 'rules.drop', runId }]);
    }
  );

  it('signs nothing for a run whose bound was never kept: never from the agent’s level alone', async () => {
    const runId = runIn('running');
    await restoreOver(homeProcess(), [runId]).statusApplied(COMPUTER);
    expect(sent).toEqual([]);
  });

  it('leaves a run of another boot alone', async () => {
    const runId = runIn('running');
    keepRunBounds(store.frozen, runId, {}, {});
    db.update(turnRuns)
      .set({ ownerEpoch: remoteRunOwner(HOST, '01KJXYKJYW4N8QGQ5W4GB6YB02') })
      .where(eq(turnRuns.id, runId))
      .run();
    await restoreOver(homeProcess(), [runId]).statusApplied(COMPUTER);
    expect(sent).toEqual([]);
  });
});
