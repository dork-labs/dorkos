/**
 * A page run's hand-over meets a held or failing source (T11b, DOR-5500): only a
 * proven, permanent loss of the page's authority ends the receipt; an identity
 * hold or a passing failure keeps it, its claim untried, for the next hand-over.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  canvasDocIdentityIntents,
  canvasDocuments,
  eq,
  sessionMessageAcceptanceReceipts,
  type Db,
} from '@dorkos/db';
import { batchFixture, NOW, type BatchFixture } from './batch-fixtures.js';
import { DocChannelAuthorization, DocChannelNotFoundError } from '../authorization.js';
import { DocRouteGrantError } from '../grant-policy.js';
import { PrivateSessionMessageRefusalError } from '../../../conversations/private-messages/acceptance.js';
import { getRunRecord, installRunRecord, uninstallRunRecord } from '../../../runs/index.js';
import { wireProtectedStarts } from '../../../../startup/protected-starts.js';

const databases: Db[] = [];
afterEach(() => {
  uninstallRunRecord();
  vi.restoreAllMocks();
  for (const db of databases.splice(0)) if (db.$client.open) db.$client.close();
});

/** One accepted page batch with its run, under real document authorization. */
function acceptedPage() {
  const f: BatchFixture = batchFixture();
  databases.push(f.db);
  installRunRecord(f.db, { epoch: '01DOCB00TAUTH0000000000000', ownerHolds: () => true });
  const record = getRunRecord()!;
  wireProtectedStarts({
    db: f.db,
    acceptance: f.admission.acceptance,
    port: record.port,
    queue: f.queue,
  });
  f.input();
  const accepted = f.admission.admit(f.batchId());
  const authorization = new DocChannelAuthorization(f.db, f.documents, {
    ownsInstallation: (claims) =>
      claims.owner.kind === 'local_install' && claims.owner.installationId === 'installation',
    principalCurrent: (proof) => proof === f.actor.principal,
    roomMembership: () => undefined,
  });
  f.authority.requireGrantedCurrent = (grant, tx) =>
    authorization.requireCurrent(grant.documentId, f.actor, true, tx);
  const runId = accepted.receipt.queueMessageId;
  const build = () => record.port.build(record.store.get(runId)!, { tier: 'owner' });
  const receipt = () =>
    f.db
      .select()
      .from(sessionMessageAcceptanceReceipts)
      .where(eq(sessionMessageAcceptanceReceipts.id, accepted.receipt.id))
      .get();
  return { f, record, accepted, runId, build, receipt };
}

/** A real identity hold on the page's move to another chat. */
function hold(f: BatchFixture, sourceId: string, generation: string, status: string) {
  f.db
    .insert(canvasDocIdentityIntents)
    .values({
      intentId: 'hold',
      documentId: f.documentId,
      fromScope: 'session:session-1',
      toScope: 'session:canonical',
      sourceId,
      sourceGeneration: generation,
      evidence: {},
      status: status as 'pending',
      createdAt: NOW,
      updatedAt: NOW,
    })
    .run();
}

describe('a held page source keeps its receipt for the next hand-over', () => {
  it.each(['pending', 'in_doubt', 'failed'] as const)(
    'a real %s identity hold answers busy, claims nothing, and the page starts once it clears',
    async (status) => {
      // Purpose: fails if a passing identity hold is read as the page's authority gone.
      const w = acceptedPage();
      hold(w.f, w.accepted.receipt.sourceId, w.accepted.receipt.sourceGeneration, status);
      const batchBefore = w.f.store.getBatch(w.accepted.receipt.sourceId);
      const built = await w.build();
      expect(built.kind).toBe('busy');
      expect(w.receipt()?.state).toBe('accepted');
      expect(w.f.store.getBatch(w.accepted.receipt.sourceId)).toEqual(batchBefore);
      w.f.db
        .delete(canvasDocIdentityIntents)
        .where(eq(canvasDocIdentityIntents.intentId, 'hold'))
        .run();
      expect((await w.build()).kind).toBe('turn');
      expect(w.receipt()?.state).toBe('dispatching');
    }
  );

  it('a hold another connection released before classification is still not a permanent refusal', async () => {
    const w = acceptedPage();
    const { sourceId, sourceGeneration } = w.accepted.receipt;
    hold(w.f, sourceId, sourceGeneration, 'pending');
    const prepare = w.f.admission.source.prepare.bind(w.f.admission.source);
    let refusal: unknown;
    vi.spyOn(w.f.admission.source, 'prepare').mockImplementationOnce(async (receipt) => {
      try {
        return await prepare(receipt);
      } catch (error) {
        refusal = error;
        w.f.db
          .delete(canvasDocIdentityIntents)
          .where(eq(canvasDocIdentityIntents.intentId, 'hold'))
          .run();
        throw error;
      }
    });
    expect((await w.build()).kind).toBe('busy');
    expect(refusal).toBeInstanceOf(DocChannelNotFoundError);
    expect(w.receipt()?.state).toBe('accepted');
    expect((await w.build()).kind).toBe('turn');
  });

  it.each([
    new Error('Temporary source failure'),
    new PrivateSessionMessageRefusalError('source_adapter_unavailable', 'Unavailable'),
    new DocRouteGrantError('AUTHORITY_REFRESH_REQUIRES_COMMIT_BOUNDARY'),
    new DocRouteGrantError('TEMPORARILY_UNAVAILABLE', 503),
  ])('a passing failure %s answers busy and keeps the receipt', async (failure) => {
    const w = acceptedPage();
    vi.spyOn(w.f.admission.source, 'prepare').mockRejectedValueOnce(failure);
    expect((await w.build()).kind).toBe('busy');
    expect(w.receipt()?.state).toBe('accepted');
    expect((await w.build()).kind).toBe('turn');
  });
});

it.each(['delete', 'close', 'revoke'] as const)(
  'a page’s actual %s ends its receipt, batch and run, and nothing starts',
  async (loss) => {
    const w = acceptedPage();
    if (loss === 'delete')
      w.f.db.delete(canvasDocuments).where(eq(canvasDocuments.id, w.f.documentId)).run();
    else if (loss === 'close') w.f.canvas.close('session:session-1', w.f.documentId);
    else w.f.grants.revoke(w.f.documentId, w.f.grantId, w.f.actor);
    await w.record.worker.runOnce();
    expect(w.receipt()?.state).toBe('cancelled');
    expect(w.f.store.getBatch(w.accepted.receipt.sourceId)?.status).toBe('cancelled');
    expect(w.record.store.get(w.runId)?.status).toBe('cancelled');
  }
);
