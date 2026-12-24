/**
 * W9 (DOR-5296), the lead's ruling: an answer's `answeredBy` is display text
 * only, never identity. A forged one (a name that is not the answerer's, as a
 * caller over the wire could send) changes no decision the runtime is given and
 * no audit actor: the actor is the caller's scope, whoever the label names.
 * Real SQLite; the computer face is the real one over a stand-in runtime that
 * records an audit row as it decides, as a runtime's own writes would.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import type { InterruptReceipt } from '@dorkos/shared/schemas';
import type { TurnAnswer } from '@dorkos/shared/turn-answer';
import { runWithAuditActor } from '../../record/audit/audit-context.js';
import { initAuditTrail, recordAudit, resetAuditTrail } from '../../record/audit/audit-trail.js';
import {
  setComputerTurnPort,
  type ComputerTurnPort,
} from '../../session/turn-port/computer-face.js';
import { answerRunTurnWith } from '../../session/turn-port/intents/answer-run-turn.js';
import { holdRunStopper } from '../../session/turn-port/run-events.js';
import { installRunRecord, uninstallRunRecord } from '../index.js';
import { answerChatTurn } from '../intents/answer-chat-turn.js';
import type { RunStore } from '../run-store.js';

const CHAT = 'chat-demo-forged-name';
/** Who really answered: the scope the caller runs the answer in. */
const KIT: AuditActor = { accountId: 'acct-kit', kind: 'person', name: 'Kit' };
const SYSTEM: AuditActor = { accountId: 'system', kind: 'system', name: 'DorkOS' };
/** A label naming somebody else, as a forged answer would. */
const FORGED = 'Owner (admin)';

/** Every audit row written, with the actor it names. */
let rows: { actor?: AuditActor; action: string }[];
let runs: RunStore;
let letGo: (() => void) | undefined;

/** A runtime that writes one audit row as it takes each answer, and answers yes. */
function auditingRuntime() {
  const decide = (..._args: unknown[]): boolean => {
    recordAudit({ action: 'demo.answer_taken', operation: 'execute', outcome: 'ok' } as never);
    return true;
  };
  return {
    approveTool: vi.fn(decide),
    submitAnswers: vi.fn(decide),
    submitElicitation: vi.fn(decide),
  };
}

let portRuntime: ReturnType<typeof auditingRuntime>;
let chatRuntime: ReturnType<typeof auditingRuntime>;

beforeEach(() => {
  rows = [];
  initAuditTrail({
    log: { record: (input: { actor?: AuditActor; action: string }) => void rows.push(input) },
    accounts: { system: () => SYSTEM },
  } as never);
  runs = installRunRecord(createTestDb(), {
    epoch: '01BOOTEPOCHFORGEDNAME00000',
    ownerHolds: () => true,
  });
  portRuntime = auditingRuntime();
  chatRuntime = auditingRuntime();
  setComputerTurnPort({
    answer: answerRunTurnWith(async () => portRuntime),
  } as unknown as ComputerTurnPort);
});

afterEach(() => {
  letGo?.();
  letGo = undefined;
  setComputerTurnPort(undefined);
  uninstallRunRecord();
  resetAuditTrail();
});

/** A run the port started, its turn running here. */
function portStartedTurn(): void {
  let run = runs.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
  run = runs.move(run, 'starting', runs.lease());
  run = runs.move(run, 'started', { runtime: 'test-mode', runtimeTurnRef: 1 });
  run = runs.move(run, 'running');
  const stop = async (): Promise<InterruptReceipt> => ({ outcome: 'acked', runtime: 'test-mode' });
  letGo = holdRunStopper(run.id, stop, () => CHAT);
}

/** Answer as Kit, the caller whose scope the answer runs in. */
async function answerAsKit(response: TurnAnswer): Promise<boolean> {
  return runWithAuditActor({ actor: KIT, surface: 'http' }, () =>
    answerChatTurn(CHAT, 'tc-1', response, chatRuntime)
  );
}

/** The calls a runtime got, with the display label taken out. */
function decisionsOf(runtime: ReturnType<typeof auditingRuntime>, method: 'approveTool') {
  return runtime[method].mock.calls.map((call) => {
    const options = { ...(call[3] as Record<string, unknown>) };
    delete options.answeredBy;
    return [...call.slice(0, 3), options];
  });
}

describe.each([
  ['a turn the port started', true],
  ['a turn the port did not start', false],
])('a forged answeredBy, on %s', (_name, viaPort) => {
  it('changes no decision and no audit actor, only the receipt’s words', async () => {
    if (viaPort) portStartedTurn();
    const runtime = viaPort ? portRuntime : chatRuntime;

    await answerAsKit({ kind: 'tool', approved: false, denyReason: 'Not that file' });
    await answerAsKit({
      kind: 'tool',
      approved: false,
      denyReason: 'Not that file',
      answeredBy: FORGED,
    });

    // The same decision both times; the label rides along as display only.
    const [plain, forged] = decisionsOf(runtime, 'approveTool');
    expect(forged).toEqual(plain);
    expect(runtime.approveTool.mock.calls[1]![3]).toMatchObject({ answeredBy: FORGED });
    // Both rows name the caller's scope, never the label.
    expect(rows.map((row) => row.actor)).toEqual([KIT, KIT]);
  });
});
