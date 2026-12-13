/**
 * Another computer's sign-in evidence starts the home's probe at most once a
 * minute per agent and server (W14-6, Security's S1).
 */
import { describe, expect, it, vi } from 'vitest';
import { coolDownMcpEvidence } from '../mcp-evidence-cooldown.js';

describe('the sign-in evidence cooldown', () => {
  it('probes each agent’s server once a minute, and another agent’s at once', () => {
    let now = 1_000_000;
    const probe = vi.fn();
    const port = coolDownMcpEvidence(probe, () => now);
    const ada = { sessionId: 'chat-1', cwd: '/agents/ada', serverNames: ['github', 'linear'] };
    port(ada);
    port(ada);
    port({ ...ada, cwd: '/agents/bo' });
    now += 30_000;
    port({ ...ada, serverNames: ['github', 'notion'] });
    now += 31_000;
    port(ada);
    expect(probe.mock.calls.map(([e]) => [e.cwd, e.serverNames])).toEqual([
      ['/agents/ada', ['github', 'linear']],
      ['/agents/bo', ['github', 'linear']],
      ['/agents/ada', ['notion']],
      ['/agents/ada', ['github', 'linear']],
    ]);
  });
});
