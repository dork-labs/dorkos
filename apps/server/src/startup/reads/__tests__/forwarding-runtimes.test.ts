/**
 * The DorkOS-tool check the home's native cards use (step W14): a computer
 * names its own runtimes, so a DorkOS tool is refused whatever runtime it names.
 */
import { describe, expect, it } from 'vitest';
import { isDorkosToolAnywhere } from '../forwarding-runtimes.js';

describe('the native cards’ DorkOS-tool check', () => {
  it('refuses a DorkOS tool in any runtime’s spelling and any case', () => {
    for (const name of [
      'mcp__dorkos__marketplace_install',
      'MCP__DORKOS__marketplace_install',
      'dorkos_send_message',
      'DorkOS_send_message',
    ]) {
      expect(isDorkosToolAnywhere(name)).toBe(true);
    }
  });

  it('lets another tool through', () => {
    expect(isDorkosToolAnywhere('Bash')).toBe(false);
    expect(isDorkosToolAnywhere('mcp__github__create_issue')).toBe(false);
  });
});
