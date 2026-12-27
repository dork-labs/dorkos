/**
 * @vitest-environment jsdom
 */
import type { ReactNode } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentAuthorRef, type AuthorRef } from '@dorkos/shared/room-schemas';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { createTestQueryClient } from '@dorkos/test-utils/react-helpers';
import { setBlockBuddiesEnabled } from '@/layers/shared/lib';
import { TransportProvider } from '@/layers/shared/model';
import { useBuddyNicknameAtPath, useBuddyRoomFaces } from '../model/use-buddy-agents';

const AGENTS = [
  { id: 'a1', name: 'ana', displayName: 'Ana', projectPath: '/w/ana', nickname: 'Calm Otter' },
  { id: 'k1', name: 'kai', displayName: 'Kai', projectPath: '/w/kai', nickname: 'Bold Heron' },
  { id: 'k2', name: 'kai', displayName: 'Kai', projectPath: '/x/kai', nickname: 'Shy Newt' },
];

function setup(agents = AGENTS) {
  const listMeshAgentPaths = vi.fn().mockResolvedValue({ agents });
  const transport = createMockTransport({ listMeshAgentPaths });
  const client = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>{children}</TransportProvider>
    </QueryClientProvider>
  );
  return { wrapper, listMeshAgentPaths };
}

afterEach(() => {
  cleanup();
  act(() => setBlockBuddiesEnabled(false));
});

describe('useBuddyNicknameAtPath', () => {
  it('asks the server nothing while the experiment is off', () => {
    const { wrapper, listMeshAgentPaths } = setup();
    const { result } = renderHook(() => useBuddyNicknameAtPath('/w/ana'), { wrapper });
    expect(result.current).toBeUndefined();
    expect(listMeshAgentPaths).not.toHaveBeenCalled();
  });

  it('places an agent by its folder, never by its name', async () => {
    act(() => setBlockBuddiesEnabled(true));
    const { wrapper } = setup();
    const { result } = renderHook(
      () => ({ path: useBuddyNicknameAtPath('/x/kai'), name: useBuddyNicknameAtPath('Ana') }),
      { wrapper }
    );
    await waitFor(() => expect(result.current.path).toBe('Shy Newt'));
    expect(result.current.name).toBeUndefined();
  });

  it('gives no face to two agents with one nickname', async () => {
    act(() => setBlockBuddiesEnabled(true));
    const copy = { ...AGENTS[1]!, id: 'c1', projectPath: '/w/copy', nickname: 'cálm  otter' };
    // Nothing in this one can be drawn; it must not break the lookup for the rest.
    const unreadable = { ...copy, id: 'u1', projectPath: '/w/odd', nickname: '!!!' };
    const { wrapper } = setup([unreadable, ...AGENTS, copy]);
    const { result } = renderHook(
      () => ({ own: useBuddyNicknameAtPath('/w/kai'), copied: useBuddyNicknameAtPath('/w/copy') }),
      { wrapper }
    );
    await waitFor(() => expect(result.current.own).toBe('Bold Heron'));
    expect(result.current.copied).toBeUndefined();
  });
});

describe('useBuddyRoomFaces', () => {
  it("finds a direct message's agent by its room handle", async () => {
    act(() => setBlockBuddiesEnabled(true));
    const participants = [
      { id: 'p1', kind: 'human', displayName: 'You', handle: null },
      {
        id: 'p2',
        kind: 'agent',
        displayName: 'Kai',
        handle: null,
        agentRef: agentAuthorRef('/w/kai'),
      },
    ] as AuthorRef[];
    const { wrapper } = setup();
    const { result } = renderHook(() => useBuddyRoomFaces(participants), { wrapper });
    await waitFor(() => expect(result.current).toHaveLength(1));
    expect(result.current![0]!.nickname).toBe('Bold Heron');
  });

  it('draws no faces when one of the agents is gone, rather than one of two', async () => {
    act(() => setBlockBuddiesEnabled(true));
    const agent = (path: string) => ({
      id: path,
      kind: 'agent',
      displayName: path,
      handle: null,
      agentRef: agentAuthorRef(path),
    });
    const here = [agent('/w/kai')] as AuthorRef[];
    const oneGone = [agent('/w/kai'), agent('/w/gone')] as AuthorRef[];
    const { wrapper } = setup();
    const { result } = renderHook(
      () => ({ here: useBuddyRoomFaces(here), oneGone: useBuddyRoomFaces(oneGone) }),
      { wrapper }
    );
    await waitFor(() => expect(result.current.here).toHaveLength(1));
    expect(result.current.oneGone).toBeUndefined();
  });
});
