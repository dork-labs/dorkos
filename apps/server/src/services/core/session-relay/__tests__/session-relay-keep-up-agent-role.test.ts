/**
 * @vitest-environment node
 *
 * On a server whose role is `agent-computer` nothing dials yet (spec
 * `space-computer-contract` step W4), even with an agent-computer pin, every
 * switch on and an account present: the owner check is closed there for every
 * way in (DOR-2940). The step that opens it gives the dialer a fact of its own
 * (spec §16, the W6 row); this pins today's closed state until then.
 */
import { describe, expect, it, vi } from 'vitest';

// Before any server module loads: this process is a sealed agent computer.
vi.stubEnv('DORKOS_SERVER_ROLE', 'agent-computer');
const { dialsWith } = await import('./keep-up-live-rig.js');

describe('a sealed agent computer', () => {
  it('dials neither at boot nor on viewer_open, with an account present', async () => {
    expect(await dialsWith('none')).toEqual({ keepUp: 0, viewerOpen: 0 });
  });
});
