/**
 * @vitest-environment node
 *
 * Every way a dial starts reads the same live facts (spec
 * `space-computer-contract` step W4): with an agent-computer pin linked and
 * every other fact allowing it, boot's `keepUp()` and a `viewer_open` both
 * dial; turning off any one fact (the experiment, Remote Access, the pin's
 * pause, the owner account) stops both, and a `computer` pin keeps dialing
 * only on `viewer_open`. Real config, pin and auth stores on a throwaway data
 * folder; only the socket is a stand-in.
 */
import { describe, expect, it, vi } from 'vitest';

// Before any server module loads: this process is a person's own computer.
vi.stubEnv('DORKOS_SERVER_ROLE', 'computer');
const { auditAfterRefusal, dialsWith, helloFeaturesWith, isTurnRequest } =
  await import('./keep-up-live-rig.js');

describe('the facts every dial reads', () => {
  it('with every fact allowing it, keepUp and viewer_open each dial', async () => {
    expect(await dialsWith('none')).toEqual({ keepUp: 1, viewerOpen: 1 });
  });

  for (const fact of [
    'experiment absent',
    'Remote Access off',
    'paused pin',
    'no owner',
  ] as const) {
    it(`${fact}: neither dials`, async () => {
      expect(await dialsWith(fact)).toEqual({ keepUp: 0, viewerOpen: 0 });
    });
  }

  it('a computer pin: keepUp does not dial; viewer_open still does', async () => {
    expect(await dialsWith('computer pin')).toEqual({ keepUp: 0, viewerOpen: 1 });
  });
});

describe('the full server’s hello', () => {
  it.each([[[]], [['computer pin']]] as const)('lists no turn requests (%j)', async (facts) => {
    const features = await helloFeaturesWith(facts);
    expect(features).toContain('chats.list');
    expect(features.filter(isTurnRequest)).toEqual([]);
  });
});

describe('a refusal from the home on the live dialer', () => {
  it('is written to the audit log once, as DorkOS’s own event, readable by the owner', async () => {
    const { events, refusalsKept } = await auditAfterRefusal();
    // Not an agent computer's own link: no run is kept for a home to hear of (W6).
    expect(refusalsKept).toBe(false);
    expect(events).toMatchObject([
      {
        action: 'relay.home.refused',
        actorKind: 'system',
        outcome: 'refused',
        error: 'unrecognised',
        visibility: 'participants',
      },
    ]);
  });
});
