/** Who an approval card says an agent would report to, by the lookup boot wires. */
import { afterEach, beforeEach, expect, it } from 'vitest';

import { resetApprovalSubjectResolvers } from '../../../../services/core/approvals/index.js';
import {
  initManagerNames,
  meshUpdateAgentCapability,
} from '../../../../services/mesh/doors/agent-update-capability.js';
import { wireApprovalSubjectNames } from '../approval-subject-names.js';

const AGENTS: Record<string, { id: string; name: string; displayName?: string }> = {
  'made-up-wren': { id: 'made-up-wren', name: 'wren', displayName: 'Wren' },
  'made-up-blank': { id: 'made-up-blank', name: 'blank', displayName: '' },
};

beforeEach(() => {
  wireApprovalSubjectNames(
    { meshCore: { get: (id: string) => AGENTS[id] } } as never,
    {} as never,
    {} as never
  );
});
afterEach(() => {
  initManagerNames(undefined);
  resetApprovalSubjectResolvers();
});

it.each([
  ['an agent', 'made-up-wren', '"Wren" (id "made-up-wren")'],
  ['an agent with an empty display name', 'made-up-blank', '"blank" (id "made-up-blank")'],
  ['the owner', 'owner', 'the owner of this DorkOS (id "owner")'],
  ['an id nobody has', 'made-up-nobody', '"made-up-nobody" (DorkOS couldn’t look up the name)'],
])('names %s', (_who, reportsTo, shown) => {
  const input = { agentId: 'made-up-juno', patch: { reportsTo } };
  expect(meshUpdateAgentCapability.approvalViewDetail?.(input)).toBe(`Reports to: ${shown}`);
});
