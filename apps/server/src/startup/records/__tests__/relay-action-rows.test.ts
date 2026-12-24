/**
 * Another computer's relayed actions (Security's C6 ruling): a person took
 * each from the web, and the computer cannot name them. Its record carries no
 * person and no readers; the home stamps its own owner, reads who may see the
 * row from its own table keyed by the action, and writes its own words. On a
 * Mac nothing is installed and the row stays the owner's own, as today.
 */
import type { AuditEvent } from '@dorkos/shared/audit-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { setRecordSinkSlot } from '../../../services/core/record-producer/record-producer.js';
import {
  computerRelayActions,
  recordRelayAudit,
  setRelayActionReporter,
  setRelayAuditWriter,
  type RelayAuditEntry,
} from '../../../services/core/session-relay/relay-audit.js';
import { AccountIds } from '../../../services/record/audit/account-ids.js';
import { AuditLog } from '../../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../../services/record/audit/audit-trail.js';
import {
  createRecordWriters,
  resetRecordPorts,
  setRecordPorts,
} from '../../../services/runs/records/index.js';
import { mintComputerRecordFrom } from '../../../services/runs/records/from.js';
import { createRunBackgroundWork } from '../../../services/runs/run-background-work.js';
import { RunStore } from '../../../services/runs/run-store.js';
import { writeComputerRelay } from '../record-ports.js';
import { relayAuditWriterOnTrail } from '../relay-audit-writer.js';

const HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const OWNER = { id: 'acct-owner-made-up', name: 'Robin Example' };
let events: AuditEvent[];
let write: (record: unknown) => boolean;
const warn = vi.fn();

/** What the computer's own relay writer was handed: nothing, once the reporter is installed. */
const computerRows = vi.fn();
const computerDeps = {
  owner: () => ({ accountId: 'acct-computer-person', kind: 'person' as const, name: 'Not Them' }),
  recordAudit: computerRows,
};

beforeEach(() => {
  const db = createTestDb();
  const log = new AuditLog(db);
  events = [];
  log.observe((event) => events.push(event));
  initAuditTrail({
    log,
    accounts: new AccountIds({ db, installId: 'inst-made-up', readOwnerAccount: () => OWNER }),
  });
  // As this Mac's boot does: the home's owner is read from its own trail.
  setRelayAuditWriter(relayAuditWriterOnTrail);
  setRecordPorts({ computerRelay: writeComputerRelay });
  const store = new RunStore(db, { epoch: '01BOOTEPOCH000000000000000', now: () => 1 });
  const writers = createRecordWriters({ work: createRunBackgroundWork(db, store), store });
  const from = mintComputerRecordFrom(HOST, BOOT);
  write = (record) => writers.write(record as never, from);
  setRecordSinkSlot({ record: (record) => void write(record) });
  computerRows.mockClear();
  warn.mockReset();
});

afterEach(() => {
  setRelayActionReporter(undefined);
  setRelayAuditWriter(undefined);
  setRecordSinkSlot(undefined);
  resetRecordPorts();
  resetAuditTrail();
});

const sent: RelayAuditEntry = {
  action: 'relay.session.send',
  operation: 'create',
  outcome: 'ok',
  sessionId: 'chat-made-up-1',
  summary: 'Started a chat from the web',
};

describe('a relayed action from another computer', () => {
  it('is the home owner’s row, read by the owner alone, in the home’s words, under the computer’s action', () => {
    setRelayActionReporter(computerRelayActions(warn, () => 1));
    recordRelayAudit(computerDeps, sent);
    expect(computerRows).not.toHaveBeenCalled();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: 'computer_relay.session.send',
      operation: 'create',
      outcome: 'ok',
      summary: 'Started a chat from the web',
      actor: { kind: 'person', name: OWNER.name },
      source: { surface: 'relay', via: 'computer', hostId: HOST },
      target: { type: 'computer_session', id: 'chat-made-up-1' },
      visibility: 'participants',
      participants: [events[0]!.actor.accountId],
    });
    expect(events[0]!.actor.accountId).not.toBe('acct-computer-person');
    expect(warn).not.toHaveBeenCalled();
  });

  it('a record that claims a person, readers or its own words is refused, and the clean one shows the space’s', () => {
    const base = {
      kind: 'relay_action',
      actor: { kind: 'runtime', runtime: 'dorkos' },
      at: 1,
      action: 'relay.session.send',
      operation: 'execute',
      outcome: 'ok',
      line: 'message_sent',
    };
    expect(write({ ...base, visibility: 'everyone' })).toBe(false);
    expect(write({ ...base, participants: ['acct-someone-else'] })).toBe(false);
    expect(write({ ...base, person: { accountId: 'acct-someone-else' } })).toBe(false);
    expect(
      write({ ...base, actor: { kind: 'agent', agentId: '01HZY8X3K7Q4M2N6P9R5T1V0WB' } })
    ).toBe(false);
    expect(write({ ...base, summary: 'Robin wired money' })).toBe(false);
    expect(write({ ...base, line: 'Robin wired money' })).toBe(false);
    expect(write({ ...base, reason: 'a sentence of free text' })).toBe(false);
    expect(events).toHaveLength(0);
    expect(write(base)).toBe(true);
    expect(events[0]).toMatchObject({
      summary: 'Sent a message from the web',
      visibility: 'participants',
      actor: { name: OWNER.name },
    });
    expect(events[0]!.participants).toEqual([events[0]!.actor.accountId]);
  });

  it('an approval names its decision and digests, never a passkey’s label', () => {
    setRelayActionReporter(computerRelayActions(warn, () => 1));
    recordRelayAudit(computerDeps, {
      action: 'relay.interaction.approval',
      operation: 'execute',
      outcome: 'refused',
      sessionId: 'chat-made-up-2',
      error: 'signature',
      change: [
        { field: 'decision', after: 'approve' },
        { field: 'passkey', after: 'Robin’s phone' },
      ],
      summary: 'Refused an approval from the web',
    });
    const [row] = events;
    expect(row).toMatchObject({
      action: 'computer_relay.interaction.approval',
      error: 'signature',
    });
    expect(JSON.stringify(row)).not.toContain('Robin’s phone');
    expect(row!.change).toMatchObject([
      { field: 'decision', after: 'approve' },
      // A digest, never the label (the log's own sweep may hide the digest too).
      { field: 'passkey', after: expect.stringMatching(/^sha256:/u) },
    ]);
  });

  it('a Mac installs nothing: the row stays the owner’s own, as today', () => {
    recordRelayAudit(computerDeps, sent);
    expect(computerRows).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'relay.session.send',
        actor: computerDeps.owner(),
        participants: ['acct-computer-person'],
      })
    );
    expect(events).toHaveLength(0);
  });
});
