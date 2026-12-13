/**
 * The record kinds only another computer reports (step W14): each relay action
 * carries exactly its own id field, and a tool call's new fields hold.
 */
import { describe, expect, it } from 'vitest';
import { COMPUTER_RELAY_ACTIONS, ComputerRecordSchema } from '../computer-records.js';

const AT = 1_764_547_200_000;
const relay = (fields: Record<string, unknown>) => ({
  kind: 'relay_event',
  actor: { kind: 'runtime', runtime: 'dorkos' },
  at: AT,
  ...fields,
});

/** Each action with the one field it carries, and a valid value for it. */
const OWN_FIELD: Record<(typeof COMPUTER_RELAY_ACTIONS)[number], [string, string]> = {
  'computer_relay.device.new': ['deviceRef', 'device-7'],
  'computer_relay.home.refused': ['refusal', 'duplicate'],
  'computer_relay.passkey.added': ['keyRef', 'key-3'],
  'computer_relay.passkey.removed': ['keyRef', 'key-3'],
};
const OTHER_FIELDS: Record<string, string> = {
  deviceRef: 'device-7',
  refusal: 'unproved',
  keyRef: 'key-3',
};

describe('a relay event carries exactly its action’s own id field', () => {
  for (const action of COMPUTER_RELAY_ACTIONS) {
    it(action, () => {
      const [field, value] = OWN_FIELD[action];
      expect(ComputerRecordSchema.safeParse(relay({ action, [field]: value })).success).toBe(true);
      // None at all.
      expect(ComputerRecordSchema.safeParse(relay({ action })).success).toBe(false);
      // Its own and another's, or another's alone.
      for (const [other, otherValue] of Object.entries(OTHER_FIELDS)) {
        if (other === field) continue;
        expect(
          ComputerRecordSchema.safeParse(relay({ action, [field]: value, [other]: otherValue }))
            .success
        ).toBe(false);
        expect(ComputerRecordSchema.safeParse(relay({ action, [other]: otherValue })).success).toBe(
          false
        );
      }
    });
  }

  it('refuses a home relay action, a person actor and free text', () => {
    const device = { deviceRef: 'device-7' };
    expect(
      ComputerRecordSchema.safeParse(relay({ action: 'relay.device.new', ...device })).success
    ).toBe(false);
    expect(
      ComputerRecordSchema.safeParse({
        ...relay({ action: 'computer_relay.device.new', ...device }),
        actor: { kind: 'agent', agentId: '01HZY8X3K7Q4M2N6P9R5T1V0WB' },
      }).success
    ).toBe(false);
    expect(
      ComputerRecordSchema.safeParse(
        relay({ action: 'computer_relay.device.new', ...device, summary: 'hello' })
      ).success
    ).toBe(false);
  });
});
