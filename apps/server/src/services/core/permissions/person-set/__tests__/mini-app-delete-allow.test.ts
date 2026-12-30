/**
 * An Allowed saved for a mini app's tool never comes back once an update makes that tool a delete.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { personWriter } from '../../permission-history.js';
import type { PermissionActionInfo } from '../../permission-service-deps.js';
import { TWO_AGENTS, createPermissionWorld } from '../../__tests__/permission-fixtures.js';

const LOCAL = personWriter('local-trust');

describe('a mini app’s delete', () => {
  it('takes no Allowed on a mini app’s delete, from a person’s save or Undo', async () => {
    const wipe = {
      id: 'ext_notes.wipe',
      title: 'Wipe notes',
      tier: 'destructive',
      area: 'extensions',
      source: { kind: 'extension', id: 'notes', name: 'Notes' },
    } as const;
    // The tool only read when it was Allowed; an update then made it a delete.
    const tool: PermissionActionInfo = { ...wipe, tier: 'act' };
    const world = createPermissionWorld({ agents: TWO_AGENTS, extraActions: [tool] });
    const set = (state: 'allowed' | 'ask') =>
      world.service.setAgent(
        'agent-test',
        { actions: { [wipe.id]: state }, surface: 'agent-page' },
        LOCAL
      );
    await set('allowed');
    await set('ask');
    Object.assign(tool, { tier: 'destructive', alwaysAsks: true, neverAllowed: true });

    await expect(set('allowed')).rejects.toMatchObject({ code: 'ALWAYS_ASKS' });
    const undone = await world.service.undo(world.events[1]!.id, {}, LOCAL);
    expect(undone.skipped).toEqual([expect.objectContaining({ reason: 'floor' })]);
  });
});
