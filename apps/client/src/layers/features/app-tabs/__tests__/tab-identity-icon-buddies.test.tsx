/**
 * @vitest-environment jsdom
 *
 * A tab's glyph around Block Buddies (DOR-5800).
 */
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { setBlockBuddiesEnabled } from '@/layers/shared/lib';
import { TabIdentityIcon } from '../ui/TabIdentityIcon';

const agent = (nickname?: string) =>
  render(<TabIdentityIcon icon={{ kind: 'emoji', emoji: '🦊', color: '#336699', nickname }} />)
    .container;

afterEach(() => {
  cleanup();
  act(() => setBlockBuddiesEnabled(false));
});

describe('an agent chat tab', () => {
  it('draws the emoji exactly as before while the experiment is off', () => {
    expect(agent('Example Name').innerHTML).toBe(agent().innerHTML);
  });

  it('draws the buddy when it is on, and the emoji for an agent with no nickname', async () => {
    act(() => setBlockBuddiesEnabled(true));
    const buddy = agent('Example Name');
    await waitFor(() => expect(buddy.querySelector('[data-face="buddy"] svg')).not.toBeNull());
    expect(agent().textContent).toBe('🦊');
  });
});
