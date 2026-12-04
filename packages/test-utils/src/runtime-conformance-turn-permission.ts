import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import type { PermissionModeId, StreamEvent } from '@dorkos/shared/types';
import { expect, it } from 'vitest';

/** A saved conversation and real adapter-boundary observations for its turns. */
export interface TurnPermissionFixture<Boundary> {
  sessionId: string;
  savedMode: PermissionModeId;
  ordinary: Boundary;
  held: Boundary;
  readSavedMode(sessionId: string): Promise<PermissionModeId | null> | PermissionModeId | null;
  sendTurn(
    sessionId: string,
    options: Pick<MessageOpts, 'permissionCeiling'>
  ): Promise<{ events: readonly StreamEvent[]; boundary: Boundary }>;
}

/**
 * Drive three ordinary sends on one saved conversation, holding only the middle one.
 * Drivers read effective behavior from the backend seam and saved mode from storage.
 *
 * @param name - Runtime name in the test title.
 * @param makeFixture - Factory that saves the ordinary mode before the first send.
 */
export function runtimeTurnPermissionConformance<Boundary>(
  name: string,
  makeFixture: () => Promise<TurnPermissionFixture<Boundary>>
): void {
  it(`${name} applies a one-turn permission ceiling without changing the saved mode (DOR-2515)`, async () => {
    const fixture = await makeFixture();
    expect(fixture.held, 'the observed boundary must distinguish the two modes').not.toEqual(
      fixture.ordinary
    );
    expect(await fixture.readSavedMode(fixture.sessionId)).toBe(fixture.savedMode);

    for (const pass of ['ordinary', 'held', 'ordinary'] as const) {
      const options = pass === 'held' ? { permissionCeiling: 'runtime-default' as const } : {};
      const { events, boundary } = await fixture.sendTurn(fixture.sessionId, options);
      expect(
        events.filter((event) => event.type === 'error'),
        pass
      ).toEqual([]);
      expect(
        events.filter((event) => event.type === 'done'),
        pass
      ).toHaveLength(1);
      expect(boundary, pass).toEqual(fixture[pass]);
      expect(await fixture.readSavedMode(fixture.sessionId), pass).toBe(fixture.savedMode);
    }
  });
}
