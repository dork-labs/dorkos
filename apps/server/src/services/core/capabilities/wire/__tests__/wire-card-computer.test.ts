/**
 * A card a call from an agent computer raises names that computer (DOR-5711):
 * the real registry, the real tier gate and a real approval service over a test
 * database. The gate stores only the computer record's reference; the card
 * reads the name the home recorded for it when the card is read, and says
 * nothing about a computer when the call came from this one or the record no
 * longer names one.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { approvals, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import {
  CapabilityGateRefusal,
  composeRegistry,
  defineCapability,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../index.js';
import { ApprovalService } from '../../../approvals/index.js';
import { eventFanOut } from '../../../event-fan-out.js';
import { mintWireComputerProof, type WireComputerProof } from '../wire-proof.js';
import { handComputerRecordRule } from '../wire-table.js';
import { writesComputerRecord } from '../../../../space-computers/record-writes.js';

// As startup does: the computer record's own rule for the table's first row.
handComputerRecordRule(writesComputerRecord);

const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';

const registry = composeRegistry(
  [
    {
      name: 'probe',
      capabilities: [
        defineCapability({
          id: 'probe.destroy',
          title: 'Destroy a probe',
          description: 'Cannot be undone.',
          tier: 'destructive',
          area: null,
          areaNote: 'test probe',
          input: z.object({}),
          output: z.unknown(),
          surfaces: { mcp: { toolName: 'probe_destroy', servers: ['in-session'] } },
          invoke: async () => ({ destroyed: true }),
        }),
      ],
    },
  ],
  { logger: noopLogger }
);

let db: Db;
/** The names the home recorded, by reference; a missing or unlinked record has none. */
let recorded: Map<string, string>;
let service: ApprovalService;

beforeEach(() => {
  db = createTestDb();
  recorded = new Map([[HOST, 'Basement build box']]);
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  service = new ApprovalService(db, { computerNameOf: (ref) => recorded.get(ref) });
  initCapabilityTierGate({ approvals: service, onAttempt: () => {} });
});

afterEach(() => {
  resetCapabilityTierGate();
  vi.restoreAllMocks();
});

/** Call the destructive probe, which always stands a card, and return its card. */
async function cardOf(wireComputer?: WireComputerProof) {
  const thrown: unknown = await registry
    .invoke(
      'probe.destroy',
      {},
      { mcpServer: 'in-session', ...(wireComputer ? { wireComputer } : {}) }
    )
    .catch((error: unknown) => error);
  expect(thrown).toBeInstanceOf(CapabilityGateRefusal);
  const [card] = service.listPending();
  return card!;
}

describe('a card from an agent computer', () => {
  it('stores the record’s reference and reads the recorded name when shown', async () => {
    const proof = mintWireComputerProof({ hostId: HOST, bootId: BOOT, ownerLinked: true });
    const card = await cardOf(proof);

    expect(db.select().from(approvals).get()?.requestedViaHostId).toBe(HOST);
    expect(card.requestedVia).toBe('Basement build box');
    // Read when shown, so a rename reaches a waiting card.
    recorded.set(HOST, 'Studio Mac');
    expect(service.getPending(card.approvalId)?.requestedVia).toBe('Studio Mac');
  });

  it('says nothing about a computer once its record is gone or unlinked', async () => {
    const card = await cardOf(
      mintWireComputerProof({ hostId: HOST, bootId: BOOT, ownerLinked: true })
    );
    recorded.clear();

    expect(service.getPending(card.approvalId)).not.toHaveProperty('requestedVia');
  });

  it('says nothing about a computer for a call made on this one', async () => {
    const card = await cardOf();

    expect(db.select().from(approvals).get()?.requestedViaHostId).toBeNull();
    expect(card).not.toHaveProperty('requestedVia');
  });
});
