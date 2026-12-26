import { describe, expect, it } from 'vitest';
import { agentMayResetConfig } from '../operator-only-refusal.js';
import { CONFIG_WRITE_POLICY } from '../config-write-policy.js';

describe('agentMayResetConfig', () => {
  it('allows a plain preference', () => {
    expect(agentMayResetConfig('ui.theme')).toBe(true);
    expect(agentMayResetConfig('server.port')).toBe(true);
  });

  it('refuses every setting that is not an agent’s to write, and every section above one', () => {
    // Purpose: fails if a reset from an agent's shell can reach a person's setting by any prefix.
    for (const [path, access] of Object.entries(CONFIG_WRITE_POLICY)) {
      if (access === 'agent-writable') continue;
      const segments = path.replaceAll('[]', '').split('.');
      for (let length = 1; length <= segments.length; length += 1) {
        const key = segments.slice(0, length).join('.');
        expect(agentMayResetConfig(key), key).toBe(false);
      }
    }
  });

  it('refuses a full reset, an unknown key, and another spelling of a known one', () => {
    for (const key of [undefined, '', 'nope', '\\permissions', 'server\\.port', 'ui.', 'ui[0]']) {
      expect(agentMayResetConfig(key), String(key)).toBe(false);
    }
  });
});
