/**
 * @vitest-environment node
 *
 * On a server whose role is `agent-computer` nothing dials yet (spec
 * `space-computer-contract` step W4), even with an agent-computer pin, every
 * switch on and an account present: the owner check is closed there for every
 * way in (DOR-2940). W6 opens it for an agent computer with no owner of its own,
 * with a fact of the dialer's own (spec §16, the W6 row); this pins today's
 * closed state until then.
 */
import { describe, expect, it, vi } from 'vitest';

// Before any server module loads: this process is an agent computer, with no owner of its own.
vi.stubEnv('DORKOS_SERVER_ROLE', 'agent-computer');
const { dialsWith } = await import('./keep-up-live-rig.js');

describe('an agent computer with no owner of its own', () => {
  it('dials neither at boot nor on viewer_open, with an account present', async () => {
    expect(await dialsWith('none')).toEqual({ keepUp: 0, viewerOpen: 0 });
  });
});
