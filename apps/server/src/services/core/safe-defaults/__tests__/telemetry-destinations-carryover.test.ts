/**
 * A config wipe and where usage data goes (DOR-5000): an owner's choice not to
 * send to dorkos.ai survives, and the destinations they added do not come
 * back (sending to fewer places is the protective side).
 */
import { describe, expect, it } from 'vitest';
import { USER_CONFIG_DEFAULTS } from '@dorkos/shared/config-schema';

import { salvageProtectedState, salvageTelemetryDecision } from '../protected-state.js';

const FRESH = USER_CONFIG_DEFAULTS.telemetry;
const DESTINATIONS = {
  alsoSendToDorkos: false,
  list: [{ id: 'td_aaaaaaaa', enabled: true, format: 'dorkos', url: 'https://x.test' }],
};

describe('telemetry destinations across a wipe', () => {
  it('carries a choice not to send to dorkos.ai, and drops the owner’s own destinations', () => {
    const answered = { ...FRESH, userHasDecided: true, destinations: DESTINATIONS };
    expect(salvageTelemetryDecision({ telemetry: answered }, FRESH)?.destinations).toEqual({
      alsoSendToDorkos: false,
      list: [],
    });
  });

  it('carries it for an install that never answered too', () => {
    const unanswered = { ...FRESH, destinations: DESTINATIONS };
    const salvaged = salvageProtectedState({ telemetry: unanswered }, USER_CONFIG_DEFAULTS);
    expect(salvaged.leaves['telemetry.destinations.alsoSendToDorkos']).toBe(false);
  });
});
