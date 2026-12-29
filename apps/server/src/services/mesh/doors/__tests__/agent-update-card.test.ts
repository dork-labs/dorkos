/** What a person reads on the card for an agent's change to an agent. */
import { describe, expect, it } from 'vitest';

import { meshUpdateAgentCapability } from '../agent-update-capability.js';

const card = (patch: unknown) => ({
  view: meshUpdateAgentCapability.approvalView?.({ agentId: 'agent-1', patch }),
  detail: meshUpdateAgentCapability.approvalViewDetail?.({ agentId: 'agent-1', patch }),
});

describe('the card for changing an agent', () => {
  it('names the agent, the fields and their new values, and no made-up field', () => {
    const { view, detail } = card({
      made_up_padding: 'x',
      description: 'Checks\nstock.',
      color: null,
    });
    expect(meshUpdateAgentCapability.approvalSubject).toEqual({ field: 'agentId', kind: 'agent' });
    expect(view).toEqual({ agentId: 'agent-1', changes: 'Description, Color' });
    expect(detail).toBe('Description: "Checks\\nstock."\nColor: cleared');
  });

  it('shows the words an agent runs on in the detail alone, and a switch as it would be saved', () => {
    const { view, detail } = card({ persona: 'made-up words', conventions: { soul: false } });
    expect(JSON.stringify(view)).not.toContain('made-up words');
    expect(detail).toBe(
      'Persona: "made-up words"\n' +
        'Instruction files: {"soul":false,"nope":true,"memory":true,"dorkosKnowledge":true}'
    );
  });
});
