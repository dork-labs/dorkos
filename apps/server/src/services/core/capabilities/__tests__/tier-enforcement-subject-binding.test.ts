/**
 * The gate hands the write what its approval was bound to about the subject
 * (DOR-5626): the agent's id and real folder, which the token's hash covers, so
 * the write compares those and never the card's short form.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createTestDb } from '@dorkos/test-utils/db';

import { defineCapability } from '../capability-definition.js';
import {
  enforceCapabilityTier,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../tier-enforcement.js';
import { ApprovalService, type SubjectBinding } from '../../approvals/index.js';
import { eventFanOut } from '../../event-fan-out.js';

const ACTION = defineCapability({
  id: 'demo.move',
  title: 'Demo move',
  description: 'A destructive capability used by the subject binding test.',
  tier: 'destructive',
  area: null,
  areaNote: 'A test capability; the card is what this test reads.',
  input: z.object({ cwd: z.string() }),
  output: z.unknown(),
  surfaces: { mcp: { toolName: 'demo_move', servers: ['external'] } },
  invoke: async () => ({ ok: true }),
});

const INPUT = { cwd: '/projects/link' };
const BINDING: SubjectBinding = { id: '01M054RMQAMZPXHWHRKPGY9Z87', place: '/projects/deputy' };

let approvals: ApprovalService;

beforeEach(() => {
  approvals = new ApprovalService(createTestDb());
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  initCapabilityTierGate({ approvals });
});

afterEach(() => {
  resetCapabilityTierGate();
  vi.restoreAllMocks();
});

const enforce = (approvalToken?: string) =>
  enforceCapabilityTier({
    permission: null,
    action: ACTION,
    input: INPUT,
    subjectBinding: BINDING,
    ...(approvalToken ? { approvalToken } : {}),
    retryChannel: 'mcp-argument',
  });

describe('a granted token for an action bound to its subject', () => {
  it('hands the write the binding the token was spent for', () => {
    const asked = enforce();
    if (asked.outcome !== 'approval_required') throw new Error('unreachable');
    approvals.grant(asked.payload.approvalId);

    const decision = enforce(asked.payload.approvalToken);

    expect(decision.outcome).toBe('allowed');
    if (decision.outcome !== 'allowed' || decision.approval?.via !== 'approval') {
      throw new Error('unreachable');
    }
    expect(decision.approval.subjectBinding).toEqual(BINDING);
  });
});
