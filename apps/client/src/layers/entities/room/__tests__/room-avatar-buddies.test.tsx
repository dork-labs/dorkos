/**
 * @vitest-environment jsdom
 *
 * A direct message's mark around Block Buddies (DOR-3065): off changes nothing,
 * on shows a small group as one whole face with a second tile behind it.
 */
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { setBlockBuddiesEnabled, type AgentVisual } from '@/layers/shared/lib';
import { RoomAvatar, type RoomAvatarProps } from '../ui/RoomAvatar';

const ROOM = { id: 'dm-1', kind: 'dm', title: 'Ana and Kai' } as const;
const EMOJI: AgentVisual = { color: '#3ca078', emoji: '🔔' };
const face = (index: number): AgentVisual => ({
  color: '#7c3aed',
  emoji: '🐙',
  nickname: `Example ${index}`,
});

function mark(props: Partial<RoomAvatarProps>): HTMLElement {
  return render(<RoomAvatar room={ROOM} {...props} />).container;
}

const tiles = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>('[data-slot="identity-avatar"]'),
];

afterEach(() => {
  cleanup();
  act(() => setBlockBuddiesEnabled(false));
});

describe('with the experiment off', () => {
  it.each([
    [1, 'xs'],
    [3, 'xs'],
    [7, 'md'],
  ] as const)('ignores the nicknames of %i agents at %s', (count, size) => {
    const visuals = Array.from({ length: count }, (_, i) => face(i));
    const plain = visuals.map(({ color, emoji }) => ({ color, emoji }));
    expect(mark({ visuals, size, working: true }).innerHTML).toBe(
      mark({ visuals: plain, size, working: true }).innerHTML
    );
  });
});

describe('with the experiment on', () => {
  it('puts the first agent’s whole face in front, however many there are', async () => {
    const two = mark({ visuals: [face(1), face(2)] });
    const seven = mark({ visuals: Array.from({ length: 7 }, (_, i) => face(i + 1)) });
    const solo = mark({ visuals: [face(1)] });
    act(() => setBlockBuddiesEnabled(true));
    await waitFor(() => expect(solo.querySelector('svg')).not.toBeNull());

    const drawing = (tile: HTMLElement) =>
      tile.querySelector('[data-slot="avatar-view"]')!.innerHTML;
    expect(tiles(two)).toHaveLength(2);
    // Painted last, so nothing covers it.
    expect(drawing(tiles(two)[1]!)).toBe(drawing(tiles(solo)[0]!));
    expect(seven.innerHTML).toBe(two.innerHTML);
  });

  it('shows an emoji agent’s emoji in front and only its colour behind', async () => {
    const front = mark({ visuals: [EMOJI, face(1)] });
    const behind = mark({ visuals: [face(1), EMOJI] });
    act(() => setBlockBuddiesEnabled(true));
    await waitFor(() => expect(front.querySelector('svg')).not.toBeNull());

    expect(front.textContent).toBe('🔔');
    expect(behind.textContent).toBe('');
    expect(tiles(behind)[0]!.style.backgroundColor).toBe(tiles(front)[1]!.style.backgroundColor);
    expect(front.querySelector('[data-slot="identity-badge"]')).toBeNull();
  });

  it('counts an agent whose face the caller could not find', () => {
    const participants = [1, 2, 3].map((index) => ({
      id: `author-${index}`,
      kind: 'agent' as const,
      displayName: `Example ${index}`,
      handle: null,
    }));
    act(() => setBlockBuddiesEnabled(true));
    const container = mark({ visuals: [face(1), face(2)], participants, size: 'md' });
    expect(container.textContent).toBe('+1');
  });
});
