/**
 * Another computer's asks on the home (spec `space-computer-contract` §5.7,
 * proof D5; step W14): keyed by the proven computer, its boot and the ask's
 * id, so a repeat joins the card and the answer is given once.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import { wireReceipts, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AskAnswer, AskRequest } from '@dorkos/shared/computer-asks';
import type { AsksRaiseCall } from '@dorkos/shared/wire/records';
import {
  createComputerAsks,
  type AskApprovals,
} from '../../../core/approvals/computer-asks/index.js';
import {
  memoryConsentStore,
  wireTestConsent,
  type MemoryConsentStore,
} from '../../../core/approvals/computer-asks/__tests__/wire-test-asks.js';
import { createWireAsks, refuseRemoteAsks, type WireAskDecider } from '../wire-asks.js';

const HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH';
const OTHER_HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WJ';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const ID = ulid();

const ask: AskRequest = {
  kind: 'repo_config',
  request: {
    kind: 'hooks',
    digest: 'd1',
    names: ['pre-commit'],
    detail: 'echo hi',
    cwd: '/work/repo',
  },
} as AskRequest;
const call: AsksRaiseCall = { op: 'asks.raise', id: ID, ask };

let db: Db;
beforeEach(() => {
  db = createTestDb();
});

/** A decider that waits until told, counting what it was asked. */
function heldDecider() {
  let answer!: (value: AskAnswer) => void;
  const decide = vi.fn<WireAskDecider>(
    () => new Promise<AskAnswer>((resolve) => (answer = resolve))
  );
  return { decide, answer: (value: AskAnswer) => answer(value) };
}

describe('wire asks', () => {
  it('joins a repeat while the card waits, and asks once (D5)', async () => {
    const { decide, answer } = heldDecider();
    const asks = createWireAsks(db, decide);
    const first = asks.raise(call, { hostId: HOST, bootId: BOOT });
    const repeat = asks.raise(call, { hostId: HOST, bootId: BOOT });
    await new Promise((resolve) => setTimeout(resolve, 0));
    answer({ outcome: 'granted' });
    expect(await first).toEqual({ outcome: 'granted' });
    expect(await repeat).toEqual({ outcome: 'granted' });
    expect(decide).toHaveBeenCalledTimes(1);
  });

  it('answers a repeat after the card was decided from its receipt, without asking again', async () => {
    const decide = vi.fn<WireAskDecider>(async () => ({ outcome: 'denied' }));
    const asks = createWireAsks(db, decide);
    await asks.raise(call, { hostId: HOST, bootId: BOOT });
    expect(await asks.raise(call, { hostId: HOST, bootId: BOOT })).toEqual({ outcome: 'denied' });
    expect(decide).toHaveBeenCalledTimes(1);
    expect(db.select().from(wireReceipts).all()).toEqual([
      expect.objectContaining({ op: 'asks.raise', state: 'done', outcome: 'answered' }),
    ]);
  });

  it('keeps two computers’ asks with the same id apart', async () => {
    const decide = vi.fn<WireAskDecider>(async (_ask, caller) => ({
      outcome: caller.hostId === HOST ? 'granted' : 'denied',
    }));
    const asks = createWireAsks(db, decide);
    expect(await asks.raise(call, { hostId: HOST, bootId: BOOT })).toEqual({ outcome: 'granted' });
    expect(await asks.raise(call, { hostId: OTHER_HOST, bootId: BOOT })).toEqual({
      outcome: 'denied',
    });
    expect(decide).toHaveBeenCalledTimes(2);
  });

  it('keeps its receipt from the later of now and its id’s own time, so it outlives every repeat', async () => {
    const now = Date.now();
    const ahead = ulid(now + 4 * 60 * 1_000);
    const decide = vi.fn<WireAskDecider>(async () => ({ outcome: 'denied' }));
    await createWireAsks(db, decide, { now: () => now }).raise(
      { ...call, id: ahead },
      { hostId: HOST, bootId: BOOT }
    );
    expect(db.select().from(wireReceipts).all()[0]!.createdAt).toBe(now + 4 * 60 * 1_000);
  });

  it('answers expired when the home restarted while the card waited', async () => {
    const { decide } = heldDecider();
    void createWireAsks(db, decide).raise(call, { hostId: HOST, bootId: BOOT });
    const afterRestart = createWireAsks(db, decide);
    expect(await afterRestart.raise(call, { hostId: HOST, bootId: BOOT })).toEqual({
      outcome: 'expired',
    });
    expect(decide).toHaveBeenCalledTimes(1);
  });

  it('answers every ask unwired, keeping no receipt, until another computer’s consent is kept apart', async () => {
    const dropped = vi.fn();
    const asks = createWireAsks(db, refuseRemoteAsks(), { dropped });
    expect(await asks.raise(call, { hostId: HOST, bootId: BOOT })).toEqual({ outcome: 'unwired' });
    expect(db.select().from(wireReceipts).all()).toEqual([]);
    expect(dropped).toHaveBeenCalledWith(
      { hostId: HOST, bootId: BOOT },
      'asks.raise',
      expect.any(String)
    );
  });

  describe('a yes another computer asks for, on a folder this home also has', () => {
    let home: string;
    let consent: MemoryConsentStore;
    beforeEach(() => {
      home = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-asks-home-'));
      consent = memoryConsentStore();
      wireTestConsent(consent);
    });
    afterEach(() => {
      wireTestConsent();
      fs.rmSync(home, { recursive: true, force: true });
    });

    const folderAsk = (): AskRequest => ({
      kind: 'folder_allows',
      request: { agentId: '01AGENT', agentName: 'Ops', home, rules: ['Bash(ls:*)'] },
    });
    const approvals: AskApprovals = {
      request: () => ({
        approvalId: 'a1',
        token: 't1',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
      consume: () => ({ outcome: 'granted', approvalId: 'a1', capabilityId: 'x' }),
    };

    it('writes nothing to this home’s consent when the ask comes from another computer', async () => {
      const asks = createWireAsks(db, refuseRemoteAsks());
      const remote: AsksRaiseCall = { op: 'asks.raise', id: ulid(), ask: folderAsk() };
      expect(await asks.raise(remote, { hostId: HOST, bootId: BOOT })).toEqual({
        outcome: 'unwired',
      });
      expect(consent.sections.permissions.approvedFolderAllows).toEqual([]);
      expect(consent.sections).toEqual(memoryConsentStore().sections);
    });

    it('still writes the yes when this computer asks the same', async () => {
      expect(await createComputerAsks(approvals).raise(folderAsk())).toEqual({
        outcome: 'granted',
      });
      expect(consent.sections.permissions.approvedFolderAllows).toHaveLength(1);
    });
  });

  it('never answers yes under an id a report already used', async () => {
    db.insert(wireReceipts)
      .values({
        hostId: HOST,
        bootId: BOOT,
        callId: ID,
        op: 'records.put',
        state: 'done',
        outcome: 'applied',
        createdAt: Date.now(),
      })
      .run();
    const decide = vi.fn<WireAskDecider>(async () => ({ outcome: 'granted' }));
    expect(await createWireAsks(db, decide).raise(call, { hostId: HOST, bootId: BOOT })).toEqual({
      outcome: 'unknown',
    });
    expect(decide).not.toHaveBeenCalled();
  });

  it('answers an ask whose id is far from this clock unwired, asking nobody', async () => {
    const decide = vi.fn<WireAskDecider>(async () => ({ outcome: 'granted' }));
    const dropped = vi.fn();
    const old = { ...call, id: '00000000000000000000000000' };
    const asks = createWireAsks(db, decide, { dropped });
    expect(await asks.raise(old, { hostId: HOST, bootId: BOOT })).toEqual({ outcome: 'unwired' });
    expect(decide).not.toHaveBeenCalled();
    expect(dropped).toHaveBeenCalledTimes(1);
  });
});
