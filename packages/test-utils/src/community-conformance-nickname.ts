/**
 * The nickname case of the `CommunityAdapter` conformance suite (DOR-3065): an
 * agent's face is drawn from its stored nickname, so a backend that holds one
 * hands it back exactly, every time, and never on a person.
 *
 * @module test-utils/community-conformance-nickname
 */
import { expect, it } from 'vitest';
import type { CommunityConformanceContext } from './community-conformance-support.js';

/**
 * Register the nickname case.
 *
 * @param ctx - The suite's resolved hooks and helpers.
 */
export function registerNicknameAssertions(ctx: CommunityConformanceContext): void {
  const { arrange, opts } = ctx;
  const { seedNamedAgent } = opts;
  if (!seedNamedAgent) {
    it.skip('C23 agent nicknames (no seedNamedAgent hook supplied)', () => {});
    return;
  }

  it('C23 hands back an agent’s stored nickname exactly, on every read, and none for a person', async () => {
    const { adapter, roomId } = await arrange();
    const { memberId, nickname } = await seedNamedAgent(adapter, roomId);

    for (const read of ['first', 'second']) {
      const members = await adapter.listMembers(roomId);
      expect(
        members.find((member) => member.memberId === memberId)?.nickname,
        `the ${read} read carries the stored name`
      ).toBe(nickname);
      expect(
        members.filter((member) => member.kind !== 'agent' && member.nickname !== undefined),
        'only an agent has a nickname'
      ).toEqual([]);
    }
  });
}
