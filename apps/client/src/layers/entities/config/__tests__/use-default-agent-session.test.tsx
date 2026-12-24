/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { ServerConfig } from '@dorkos/shared/types';
import type { AgentPathEntry } from '@dorkos/shared/mesh-schemas';

const mockNavigate = vi.fn();
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => mockNavigate,
}));

const mockToastError = vi.fn();
vi.mock('sonner', () => ({ toast: { error: (message: string) => mockToastError(message) } }));

let mockConfig: Partial<ServerConfig> | undefined;
vi.mock('../model/use-config', () => ({
  useConfig: () => ({ data: mockConfig }),
}));

let mockAgentPaths: AgentPathEntry[];
const mockListMeshAgentPaths = vi.fn(() => Promise.resolve({ agents: mockAgentPaths }));
vi.mock('@/layers/shared/model', () => ({
  useTransport: () => ({ listMeshAgentPaths: mockListMeshAgentPaths }),
}));

import { resolveDefaultAgentDir, useDefaultAgentSession } from '../model/use-default-agent-session';

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('resolveDefaultAgentDir', () => {
  it('names no directory at all until the config arrives', () => {
    // The server reports the directory it actually resolves agent paths
    // against; the client cannot compute it, and guessing `~/.dork/agents`
    // named a folder the server does not use once `DORK_HOME` moved (DOR-662).
    expect(resolveDefaultAgentDir(undefined)).toBe('');
  });

  it('uses the configured default agent and directory', () => {
    const config = {
      agents: { defaultAgent: 'scout', defaultDirectory: '/custom/agents' },
    } as ServerConfig;
    expect(resolveDefaultAgentDir(config)).toBe('/custom/agents/scout');
  });
});

describe('useDefaultAgentSession', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockConfig = { agents: { defaultAgent: 'dorkbot', defaultDirectory: '~/.dork/agents' } };
    mockAgentPaths = [];
  });

  it('prefers the agent REGISTERED absolute path (never the literal tilde) and navigates there', async () => {
    mockAgentPaths = [{ id: '1', name: 'dorkbot', projectPath: '/home/kai/.dork/agents/dorkbot' }];
    const { result } = renderHook(() => useDefaultAgentSession(), { wrapper });

    await waitFor(() =>
      expect(result.current.defaultAgentDir).toBe('/home/kai/.dork/agents/dorkbot')
    );
    expect(result.current.defaultAgentDir).not.toContain('~');

    result.current.startSession();
    expect(mockNavigate).toHaveBeenCalledWith({
      to: '/session',
      search: { agentId: '1', dir: undefined },
    });
  });

  it('matches the configured default agent name, not just DorkBot', async () => {
    mockConfig = { agents: { defaultAgent: 'scout', defaultDirectory: '/custom/agents' } };
    mockAgentPaths = [
      { id: '1', name: 'dorkbot', projectPath: '/home/kai/.dork/agents/dorkbot' },
      { id: '2', name: 'scout', projectPath: '/home/kai/projects/scout' },
    ];
    const { result } = renderHook(() => useDefaultAgentSession(), { wrapper });
    await waitFor(() => expect(result.current.defaultAgentDir).toBe('/home/kai/projects/scout'));
  });

  it('falls back to the config-composed dir when the agent is not yet registered', async () => {
    mockAgentPaths = [];
    const { result } = renderHook(() => useDefaultAgentSession(), { wrapper });
    // No registered match — the last-resort compose is used.
    await waitFor(() => expect(mockListMeshAgentPaths).toHaveBeenCalled());
    expect(result.current.defaultAgentDir).toBe('~/.dork/agents/dorkbot');
  });

  it('says there is no default agent once the registry names none (DorkBot off)', async () => {
    mockAgentPaths = [{ id: '2', name: 'scout', projectPath: '/home/kai/projects/scout' }];
    const { result } = renderHook(() => useDefaultAgentSession(), { wrapper });
    await waitFor(() => expect(mockListMeshAgentPaths).toHaveBeenCalled());
    await waitFor(() => {
      result.current.startSession();
      expect(mockToastError).toHaveBeenCalledWith('No default agent. Pick one in Settings.');
    });
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});
