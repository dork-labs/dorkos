/**
 * What the home writes down about runs its computers open and reports that
 * come ahead of its clock (step W17, C4 and R8): one audit row each, read by
 * whoever linked the computer, and one event on the computer's record.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ulid } from 'ulidx';
import { eq, turnRuns, wireReceipts, type Db } from '@dorkos/db';
import { hostRefOf } from '@dorkos/shared/space-computers';
import { createTestDb } from '@dorkos/test-utils/db';
import { AccountIds } from '../../../services/record/audit/account-ids.js';
import { AuditLog } from '../../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../../services/record/audit/audit-trail.js';
import {
  AgentSync,
  installAgentSync,
} from '../../../services/core/hub-relay/agent-sync/agent-sync.js';
import {
  getRunRecord,
  installRunRecord,
  uninstallRunRecord,
} from '../../../services/runs/index.js';
import { resetRecordPorts, setRecordPorts } from '../../../services/runs/records/index.js';
import { ChatComputerBindings } from '../../../services/runs/remote-runs/chat-bindings.js';
import type { RemoteFactPorts } from '../../../services/runs/remote-runs/remote-facts.js';
import { runCarriesOutsiderMark } from '../../../services/runs/turn-levels/run-marks.js';
import { sendingChatHolds } from '../../../services/core/turn-power/chat-outside-words.js';
import { createRunWireReceiver } from '../../../services/runs/wire-receipts/index.js';
import { remoteRunOwner } from '../../../services/runs/wire-receipts/remote-owner.js';
import {
  MoveStore,
  PlacementSync,
  installSpaceComputerStore,
  spaceComputerStore,
} from '../../../services/space-computers/index.js';
import type { RemoteRunOpened } from '../../../services/runs/remote-runs/remote-facts.js';
import { startSpaceComputers } from '../../space-computers.js';
import {
  recordLateMark,
  recordRemoteRunOpened,
  recordReportsAhead,
  recordReportsTooOld,
  remoteFactPorts,
} from '../remote-fact-ports.js';

const LINKER = 'acct_made_up_linker';
const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR01';
const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';

let db: Db;
let hostId: string;
let recordId: string;

beforeEach(() => {
  db = createTestDb();
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  const record = installSpaceComputerStore(db).createLinked({
    channelComputerId: 'box-made-up',
    name: 'Made-up box',
    kind: 'added',
    cloudComputerId: null,
    linkedBy: LINKER,
    made: 'linked',
  });
  recordId = record.id;
  hostId = hostRefOf(record.id);
});
afterEach(() => resetAuditTrail());

const rows = () =>
  db.$client
    .prepare(
      'select action, outcome, target_id, container_id, visibility, participants, reason from audit_events'
    )
    .all() as Record<string, string | null>[];

describe('a run a computer opened, or tried to (C4)', () => {
  it('names the computer, its boot, the chat, the run and the agent kept', () => {
    recordRemoteRunOpened({
      kind: 'opened',
      hostId,
      bootId: BOOT,
      sessionId: 'chat-1',
      runId: RUN,
      agentId: null,
      namedAgentId: null,
    });
    const [row] = rows();
    expect(row).toMatchObject({
      action: 'hub.relay.run.opened',
      outcome: 'ok',
      target_id: RUN,
      container_id: hostId,
      visibility: 'participants',
    });
    expect(row!.participants).toContain(LINKER);
    expect(row!.reason).toBe(`boot ${BOOT}; chat chat-1; agent not synced`);
  });

  it('writes a refused one for whoever linked the computer only', () => {
    recordRemoteRunOpened({
      kind: 'refused',
      hostId,
      bootId: BOOT,
      sessionId: 'chat-1',
      runId: RUN,
      why: 'a run id already taken',
      namedAgentId: AGENT,
    });
    expect(rows()[0]).toMatchObject({
      action: 'hub.relay.run.refused',
      outcome: 'refused',
      visibility: 'participants',
    });
  });
});

describe('many runs a computer was refused, or that wait, in one minute', () => {
  const OTHER = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH09';
  let clock: number;
  let told: (kind: RemoteRunOpened['kind'], host?: string) => void;

  beforeEach(() => {
    clock = 1_000_000;
    const ports = remoteFactPorts(
      db,
      () => null,
      () => clock
    );
    told = (kind, host = hostId) =>
      ports.opened!({
        ...{ hostId: host, bootId: BOOT, sessionId: 'chat-1', runId: ulid(), namedAgentId: null },
        ...(kind === 'opened'
          ? { kind, agentId: null }
          : kind === 'refused'
            ? { kind, why: 'a chat not bound to it' }
            : { kind, behind: RUN }),
      });
  });
  const refusals = (host = hostId) =>
    rows().filter(
      (row) =>
        row.action === 'hub.relay.run.refused' && [row.container_id, row.target_id].includes(host)
    );

  it('writes ten rows, then one that counts the rest', () => {
    for (let i = 0; i < 25; i += 1) told('refused');
    expect(refusals()).toHaveLength(10);
    clock += 60_000;
    told('refused');
    expect(refusals()).toHaveLength(12);
    expect(refusals()[10]).toMatchObject({
      outcome: 'refused',
      target_id: hostId,
      visibility: 'participants',
      reason: '15 more refused runs from this computer in one minute were not recorded one by one',
    });
    expect(refusals()[11]!.reason).toContain('refused: a chat not bound to it');
  });

  it('writes ten waiting ones and counts the rest, apart from the refused', () => {
    const waits = () => rows().filter((row) => row.action === 'hub.relay.run.waiting');
    for (let i = 0; i < 25; i += 1) told('refused');
    for (let i = 0; i < 12; i += 1) told('waiting');
    expect(waits()).toHaveLength(10);
    expect(waits()[0]).toMatchObject({
      outcome: 'ok',
      container_id: hostId,
      visibility: 'participants',
      reason: `boot ${BOOT}; chat chat-1; waits for run ${RUN}`,
    });
    clock += 60_000;
    told('waiting');
    expect(waits()).toHaveLength(12);
    expect(waits()[10]!.reason).toContain('2 more waiting runs');
  });

  it('never holds back a run that opened, or another computer’s refusal', () => {
    for (let i = 0; i < 25; i += 1) told('refused');
    for (let i = 0; i < 12; i += 1) told('opened');
    told('refused', OTHER);
    expect(rows().filter((row) => row.action === 'hub.relay.run.opened')).toHaveLength(12);
    expect(refusals(OTHER)).toHaveLength(1);
  });
});

describe('a mark that came after its run was over', () => {
  it('writes one audit row naming the run and the computer, for whoever linked it', () => {
    recordLateMark({ id: RUN, sessionId: 'chat-1' }, hostId);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({
      action: 'hub.relay.run.marked_late',
      outcome: 'ok',
      target_id: RUN,
      container_id: hostId,
      visibility: 'participants',
      reason: 'chat chat-1; came late',
    });
    // What that chat sends another is held from now on.
    expect(sendingChatHolds('chat-1', true)).toBe(true);
  });
});

describe('the agent of a run a computer opened', () => {
  let home: string;
  let placements: PlacementSync;
  let ports: RemoteFactPorts;
  const opened = () => {
    const { agentId } = ports.keepAgents(hostId, { agentId: AGENT });
    const event = { hostId, bootId: BOOT, sessionId: 'chat-1', runId: RUN, namedAgentId: AGENT };
    recordRemoteRunOpened({ kind: 'opened', ...event, agentId });
    return { agentId, reason: rows().at(-1)!.reason };
  };

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'dorkos-remote-fact-ports-'));
    await startSpaceComputers({ db, dorkHome: home, role: 'computer' });
    placements = new PlacementSync(db);
    placements.place(AGENT, recordId);
    placements.beginSync(recordId, AGENT, 1);
    placements.synced(recordId, AGENT, 1, { homePath: '/c/home', deskPath: '/c/desk' });
    ports = remoteFactPorts(db, () => 'box-made-up');
  });
  afterEach(() => {
    installAgentSync(null);
    rmSync(home, { recursive: true, force: true });
  });

  it('is kept while it is synced to that computer, by the reference the report came under', () => {
    expect(opened()).toEqual({
      agentId: AGENT,
      reason: `boot ${BOOT}; chat chat-1; agent ${AGENT}`,
    });
  });

  it('is not kept while it leaves that computer, and the row still names it (W18, C4)', () => {
    const toHostId = spaceComputerStore()!
      .all()
      .find((one) => one.kind === 'own')!.id;
    new MoveStore(db).begin({ agentId: AGENT, fromHostId: recordId, toHostId, askedBy: LINKER });
    placements.leaving(recordId, AGENT);
    expect(opened()).toEqual({
      agentId: null,
      reason: `boot ${BOOT}; chat chat-1; agent ${AGENT}, leaving this computer`,
    });
  });

  it('is only that computer’s word once it runs elsewhere, and the row says so', () => {
    placements.unplace(AGENT);
    expect(opened()).toEqual({
      agentId: null,
      reason: `boot ${BOOT}; chat chat-1; agent not synced; the computer named ${AGENT}`,
    });
  });
});

describe('a computer’s reports ahead of the home’s clock (R8)', () => {
  it('writes one audit row and one event on its record', () => {
    recordReportsAhead(hostId);
    expect(rows()[0]).toMatchObject({ action: 'hub.relay.reports.ahead', outcome: 'refused' });
    const events = installSpaceComputerStore(db).get(recordId)!.events;
    expect(events.filter((event) => event.code === 'clock-ahead')).toHaveLength(1);
  });
});

describe('a computer’s reports too old to keep (W20)', () => {
  it('writes one audit row that names the computer and says how many', () => {
    recordReportsTooOld(hostId, 3);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({
      action: 'hub.relay.reports.too_old',
      outcome: 'refused',
      reason: '3 reports were not kept',
    });
  });
});

describe('the agent of a run a computer opened by itself', () => {
  const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
  const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a01';

  /** The home placed the agent there; `synced` when that computer answered its facts too. */
  function place(synced: boolean): void {
    const placements = new PlacementSync(db);
    placements.place(AGENT, recordId);
    if (synced) {
      placements.beginSync(recordId, AGENT, 1);
      placements.synced(recordId, AGENT, 1, { homePath: '/agents/a', deskPath: '/desks/a' });
    }
    installAgentSync(
      new AgentSync({
        placements,
        hostOf: () => recordId,
        channelOf: () => null,
        channel: () => null,
        reported: () => null,
        facts: async () => null,
        leaving: () => false,
      })
    );
  }

  /** Hand the home one report through its own ports; what its receipt says came of it. */
  function report(body: object): string | null | undefined {
    const id = ulid();
    const ports = remoteFactPorts(db, () => null);
    createRunWireReceiver(db, getRunRecord()!, ports).receive(
      { id, bootId: BOOT, ...body } as never,
      { hostId }
    );
    return db.select().from(wireReceipts).where(eq(wireReceipts.callId, id)).get()?.outcome;
  }

  const opens = () =>
    report({
      op: 'run.fact',
      fact: {
        kind: 'started',
        runId: RUN,
        sessionId: CHAT,
        runtime: 'codex',
        runtimeTurnRef: 1,
        openedBy: 'runtime',
        agentId: AGENT,
      },
    });

  const byAgent = { actor: { kind: 'agent', agentId: AGENT }, at: Date.now(), runId: RUN };

  beforeEach(() => {
    installRunRecord(db, { epoch: 'home-boot', ownerHolds: () => true });
    const { store } = getRunRecord()!;
    setRecordPorts({
      agentOf: () => ({ name: 'Prober', path: '/agents/a' }),
      outsider: () => {},
      lateMark: recordLateMark,
    });
    new ChatComputerBindings(db).bind({
      sessionId: CHAT,
      hostId,
      agentId: AGENT,
      runtimeType: 'codex',
      boundAt: new Date().toISOString(),
    });
    // A clean turn of the chat that boot ran before, so the home has heard it.
    const run = store.create({
      chatKey: CHAT,
      status: 'queued',
      openedBy: 'caller',
      origin: null,
    });
    const at = new Date().toISOString();
    db.update(turnRuns)
      .set({
        status: 'settled',
        agentId: AGENT,
        ownerEpoch: remoteRunOwner(hostId, BOOT),
        startedAt: at,
        endedAt: at,
      })
      .where(eq(turnRuns.id, run.id))
      .run();
  });
  afterEach(() => {
    installAgentSync(null);
    resetRecordPorts();
    uninstallRunRecord();
  });

  it('is kept when it is synced to that computer, and its own records of the run are taken', () => {
    place(true);
    expect(opens()).toBe('applied');
    const { store } = getRunRecord()!;
    expect(store.get(RUN)!.agentId).toBe(AGENT);
    expect(runCarriesOutsiderMark(store, RUN)).toBe(false);
    const raised = { kind: 'mark_raised', ...byAgent, raised: { mark: 'outsider' } };
    expect(report({ op: 'records.put', record: raised })).toBe('applied');
    expect(runCarriesOutsiderMark(store, RUN)).toBe(true);
    const work = {
      kind: 'background_work_registered',
      ...byAgent,
      backgroundWorkId: 'bash-1',
      workKind: 'bash',
      label: 'Build',
      startedAt: Date.now(),
    };
    expect(report({ op: 'records.put', record: work })).toBe('applied');
  });

  it('has its mark taken after that run ended too', () => {
    place(true);
    opens();
    report({ op: 'run.fact', fact: { kind: 'ended', runId: RUN, ending: 'completed' } });
    const { store } = getRunRecord()!;
    expect(store.get(RUN)!.endedAt).not.toBeNull();
    const raised = { kind: 'mark_raised', ...byAgent, raised: { mark: 'outsider' } };
    expect(report({ op: 'records.put', record: raised })).toBe('applied');
    expect(runCarriesOutsiderMark(store, RUN)).toBe(true);
    expect(rows().map((row) => row.action)).toContain('hub.relay.run.marked_late');
  });

  it('leaves its audit row when the run is refused, though the refusal undoes what it wrote', () => {
    place(true);
    expect(opens()).toBe('applied');
    expect(opens()).toBe('dropped');
    expect(rows().map((row) => row.action)).toEqual([
      'hub.relay.run.opened',
      'hub.relay.run.refused',
    ]);
    expect(rows()[1]!.reason).toContain('refused: a run id already taken');
  });

  it('is nobody when that computer has not answered its facts', () => {
    place(false);
    expect(opens()).toBe('applied');
    expect(getRunRecord()!.store.get(RUN)!.agentId).toBeNull();
  });

  it('is nobody when the computer is not named by a reference', () => {
    place(true);
    const kept = remoteFactPorts(db, () => null).keepAgents(recordId, { agentId: AGENT });
    expect(kept).toEqual({ agentId: null, folderAgentId: null });
  });
});
