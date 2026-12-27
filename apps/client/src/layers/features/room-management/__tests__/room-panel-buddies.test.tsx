/**
 * @vitest-environment jsdom
 *
 * The room panel around Block Buddies (DOR-5800): with the experiment off a
 * nickname changes nothing, and with it on a member wears its buddy, dot and all.
 */
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RoomRosterEntry } from '@dorkos/shared/room-schemas';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { createTestQueryClient } from '@dorkos/test-utils/react-helpers';
import { setBlockBuddiesEnabled } from '@/layers/shared/lib';
import { TransportProvider } from '@/layers/shared/model';
import { AgentChipPicker } from '../ui/AgentChipPicker';
import { RoomMemberRow } from '../ui/RoomMemberRow';

const VISUAL = { color: '#336699', emoji: '🦊' };

function panel(nickname?: string): HTMLElement {
  const visual = nickname ? { ...VISUAL, nickname } : VISUAL;
  const member: RoomRosterEntry = {
    roomId: 'room-1',
    authorId: 'author-ana',
    responseMode: 'mention-only',
    joinedAt: '2026-07-26T10:00:00.000Z',
    joinedSeq: 0,
    lastReadSeq: 0,
    author: { id: 'author-ana', kind: 'agent', displayName: 'Ana', handle: null },
    origin: 'local',
  };
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <TransportProvider transport={createMockTransport()}>
        <RoomMemberRow
          member={member}
          roomKind="channel"
          isReader={false}
          visual={visual}
          presence={{ id: 'author-ana', displayName: 'Ana' } as never}
          lastSpokeAt={null}
          expanded={false}
          onExpandedChange={vi.fn()}
          onRungChange={vi.fn()}
          onRungPreview={vi.fn()}
          savingRung={false}
          rungError={null}
          roomTitle="#general"
          onRemoveRequested={vi.fn()}
          confirmingRemoval={false}
          onConfirmRemoval={vi.fn()}
          onCancelRemoval={vi.fn()}
          engagedWindow={null}
          dormantReasonId={null}
        />
      </TransportProvider>
    </QueryClientProvider>
  ).container;
}

/** React numbers its ids per render, so two equal trees differ only there. */
const markup = (container: HTMLElement) =>
  container.innerHTML.replace(/_r_\w+_|«r\w+»|:r\w+:/g, 'id');

afterEach(() => {
  cleanup();
  act(() => setBlockBuddiesEnabled(false));
});

describe('a member of an open room', () => {
  it('is drawn exactly as before while the experiment is off', () => {
    expect(markup(panel('Example Name'))).toBe(markup(panel()));
  });

  it('wears its buddy, and the dot that stays clear of its eyes, while it works', async () => {
    const container = panel('Example Name');
    act(() => setBlockBuddiesEnabled(true));
    await waitFor(() => expect(container.querySelector('svg[viewBox]')).not.toBeNull());
    expect(container.querySelector('[data-face]')!.getAttribute('data-face')).toBe('buddy');
    expect(container.querySelector('[data-slot="identity-buddy-dot"]')).not.toBeNull();
    expect(container.querySelector('[data-slot="identity-status-dot"]')).toBeNull();
  });
});

describe('an agent offered for the room', () => {
  it('wears its buddy in the list', async () => {
    act(() => setBlockBuddiesEnabled(true));
    const { container } = render(
      <AgentChipPicker
        candidates={[
          {
            agentPath: '/w/ana',
            displayName: 'Ana',
            visual: { ...VISUAL, nickname: 'Example Name' },
            description: null,
          },
        ]}
        onSubmit={vi.fn()}
        submitLabel={() => 'Add'}
        emptyRosterMessage="No agents."
        allChosenMessage="All chosen."
      />
    );
    await waitFor(() => expect(container.querySelector('[data-face="buddy"] svg')).not.toBeNull());
  });
});
