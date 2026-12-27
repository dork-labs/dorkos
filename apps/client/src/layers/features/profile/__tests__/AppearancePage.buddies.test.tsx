/**
 * @vitest-environment jsdom
 *
 * The Appearance page around Block Buddies (DOR-5800): a buddy ignores the
 * colour and icon chosen here, so the page says so, and only then.
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it, vi } from 'vitest';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TestProviders } from '@dorkos/test-utils/react-helpers';
import { MOCK_TEAM_ROSTER } from '@/dev/mock-samples';
import { setBlockBuddiesEnabled } from '@/layers/shared/lib';
import { TransportProvider } from '@/layers/shared/model';
import { TooltipProvider } from '@/layers/shared/ui';
import { AppearancePage } from '../ui/pages/AppearancePage';

const WARDEN = MOCK_TEAM_ROSTER.find((member) => member.id === 'agent-warden')!;
const NOTE = /^Block Buddies draws this face/;

/** Draw the page for an agent with this nickname, and wait until it has read it. */
async function openPage(nickname?: string) {
  const transport = createMockTransport({
    getAgentByPath: vi.fn().mockResolvedValue({
      id: WARDEN.agent!.manifestId,
      name: 'warden',
      nickname,
      runtime: 'claude-code',
      capabilities: [],
    } as unknown as AgentManifest),
  });
  render(
    <TestProviders>
      <TransportProvider transport={transport}>
        <TooltipProvider>
          <AppearancePage member={WARDEN} roster={[WARDEN]} onPush={vi.fn()} />
        </TooltipProvider>
      </TransportProvider>
    </TestProviders>
  );
  await screen.findByText('Personality');
}

afterEach(() => {
  cleanup();
  act(() => setBlockBuddiesEnabled(false));
});

it('says the colour and icon are parked only while a buddy draws the face', async () => {
  await openPage('Calm Otter');
  expect(screen.queryByText(NOTE)).toBeNull();
  act(() => setBlockBuddiesEnabled(true));
  expect(await screen.findByText(NOTE)).toBeInTheDocument();
});

it('says nothing about an agent with no nickname, whose colour still shows', async () => {
  act(() => setBlockBuddiesEnabled(true));
  await openPage();
  expect(screen.queryByText(NOTE)).toBeNull();
});
