// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';
import { resolveAgentVisual, type ExecutionException } from '@/layers/entities/agent';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider, useAppStore } from '@/layers/shared/model';
import { useProfileStore } from '@/layers/features/profile';
import { ExecutionExceptionsStrip } from '../ui/runtimes/ExecutionExceptionsStrip';

// No RouterProvider here — the strip only asks the deep-link hook to CLOSE the
// dialog, which the close-then-open assertion below stands in for. URL behavior
// is covered by `use-dialog-deep-link.test.tsx`.
const mockCloseSettings = vi.fn();
vi.mock('@/layers/shared/model/use-dialog-deep-link', () => ({
  useSettingsDeepLink: () => ({
    isOpen: true,
    activeTab: 'runtimes',
    section: null,
    open: vi.fn(),
    close: mockCloseSettings,
    setTab: vi.fn(),
    setSection: vi.fn(),
  }),
}));

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function agent(name: string, extra: Partial<AgentManifest> = {}): AgentManifest {
  return {
    id: name,
    name,
    description: '',
    runtime: 'claude-code',
    capabilities: [],
    color: '#888',
    icon: '🤖',
    ...extra,
  } as AgentManifest;
}

const CATALOG = [
  { value: 'opus', displayName: 'Opus', description: '', supportsEffort: true },
  { value: 'haiku', displayName: 'Haiku', description: '', supportsEffort: false },
];

/** The runtimes this machine has, and what each declares about effort. */
const CAPABILITIES = {
  capabilities: { 'claude-code': { type: 'claude-code' } },
  defaultRuntime: 'claude-code',
};

/**
 * One registered account, beside an id-less row.
 *
 * `describeClaudeCodeAccounts` heals an id onto every registered account, so
 * this server never actually emits the id-less row — but the wire type permits
 * one (it is reserved for a row a caller synthesizes to describe an unregistered
 * root, which nothing may reference, ADR 260821-205324). It is here so the
 * client's filter is exercised as the defensiveness it is, rather than being
 * dead code nobody would notice breaking.
 */
const ACCOUNTS = {
  resolvedAccount: '/Users/dev/.claude',
  inherited: true,
  accounts: [
    { id: null, path: '/Users/dev/.claude', label: null, isAccountRoot: true },
    { id: 'work', path: '/Users/dev/.claude-work', label: 'Acme Corp', isAccountRoot: true },
  ],
};

function renderStrip(
  agents: Record<string, AgentManifest>,
  opts: {
    models?: typeof CATALOG;
    perRuntimeModel?: string | null;
    capabilities?: typeof CAPABILITIES;
    claudeCode?: typeof ACCOUNTS;
  } = {}
) {
  const models = opts.models ?? CATALOG;
  const transport = createMockTransport({
    getConfig: vi.fn().mockResolvedValue({
      version: '1.0.0',
      port: 4242,
      uptime: 0,
      workingDirectory: '/test',
      nodeVersion: 'v20.0.0',
      platform: 'linux-x64',
      runtimes: ['claude-code'],
      claudeCliPath: null,
      claudeCode: opts.claudeCode,
      executionDefaults: {
        runtime: 'claude-code',
        perRuntime: [
          {
            runtime: 'claude-code',
            model: opts.perRuntimeModel ?? null,
            effort: null,
            supportsEffort: true,
          },
        ],
      },
      tunnel: {
        enabled: false,
        connected: false,
        url: null,
        authEnabled: false,
        tokenConfigured: false,
      },
    }),
    getCapabilities: vi.fn().mockResolvedValue(opts.capabilities ?? CAPABILITIES),
    listMeshAgentPaths: vi
      .fn()
      .mockResolvedValue({ agents: Object.keys(agents).map((p) => ({ projectPath: p })) }),
    resolveAgents: vi.fn().mockResolvedValue(agents),
    getModels: vi.fn().mockResolvedValue(models),
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>
        <ExecutionExceptionsStrip />
      </TransportProvider>
    </QueryClientProvider>
  );
  return { transport, queryClient };
}

/**
 * Wait until the fleet has been resolved (and, with `catalog`, the model catalog
 * asked) and nothing is still fetching, so an absence asserted after it is a
 * verdict on the data rather than a frame drawn before the data arrived. The
 * catalog is only fetched for an agent that pins a model or an effort.
 */
async function settled(
  { transport, queryClient }: ReturnType<typeof renderStrip>,
  { catalog = false } = {}
): Promise<void> {
  await waitFor(() => {
    expect(transport.resolveAgents).toHaveBeenCalled();
    if (catalog) expect(transport.getModels).toHaveBeenCalled();
    expect(queryClient.isFetching()).toBe(0);
  });
}

describe('ExecutionExceptionsStrip — an injected fleet (showcase path)', () => {
  /** One exception, already decided, as a showcase hands it over. */
  function exception(name: string, broken: boolean): ExecutionException {
    return {
      path: `/${name}`,
      agent: agent(name),
      report: {
        breakages: broken
          ? [{ kind: 'runtime-not-connected', message: 'Codex is not connected.' }]
          : [],
        deviations: broken ? [] : [{ field: 'model', label: 'opus' }],
        isException: true,
        isBroken: broken,
      },
    };
  }

  /** Renders the strip with `exceptions` handed in, over a transport whose own fleet is `fleet`. */
  function renderInjected(
    exceptions: ExecutionException[],
    fleet: Record<string, AgentManifest> = {}
  ) {
    const transport = createMockTransport({
      listMeshAgentPaths: vi
        .fn()
        .mockResolvedValue({ agents: Object.keys(fleet).map((p) => ({ projectPath: p })) }),
      resolveAgents: vi.fn().mockResolvedValue(fleet),
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <TransportProvider transport={transport}>
          <ExecutionExceptionsStrip exceptions={exceptions} />
        </TransportProvider>
      </QueryClientProvider>
    );
    return { transport, queryClient };
  }

  it('gives a colourless agent its hashed identity colour, not a flat grey', async () => {
    // Every other AgentAvatar call site resolves through `resolveAgentVisual`,
    // which hashes a stable colour from the agent's id so an agent that never
    // picked one still reads as AN identity. This strip used to hand the disc a
    // literal `#888` for that case (DOR-1750) — the one production site that
    // skipped the resolver, for exactly the case it exists to answer.
    const colourless = {
      ...exception('scout', false),
      agent: agent('scout', { color: undefined }),
    };
    renderInjected([colourless]);

    const disc = await screen.findByTestId('execution-exceptions-strip');
    const avatar = disc.querySelector('[data-slot="identity-avatar"]') as HTMLElement;
    const resolved = resolveAgentVisual(colourless.agent);

    expect(resolved.color).not.toBe('#888');
    expect(avatar.style.getPropertyValue('--identity-color')).toBe(resolved.color);
  });

  it('draws what it was handed, over a fleet that deviates in nothing', async () => {
    // The transport's fleet is empty, so every row on screen came from the prop.
    renderInjected([exception('beta', true), exception('alpha', false)]);

    expect(await screen.findByTestId('execution-exception-broken')).toHaveTextContent(
      'Codex is not connected.'
    );
    expect(screen.getByTestId('execution-exception')).toHaveTextContent('model opus');
  });

  it('says where an agent runs as a sentence, never with the word runtime', async () => {
    const onCodex = exception('gamma', false);
    onCodex.report.deviations = [{ field: 'runtime', label: 'Codex' }];
    renderInjected([onCodex]);

    const row = await screen.findByTestId('execution-exception');
    expect(row).toHaveTextContent('runs on Codex');
    expect(row).not.toHaveTextContent(/runtime/i);
  });

  it('spends no catalog round-trip deciding what the caller already decided', async () => {
    // The transport's own fleet pins a model, so the live path WOULD fetch the
    // catalog; wait until that fleet has been read and everything is idle.
    const strip = renderInjected([exception('alpha', false)], {
      '/a': agent('alpha', { model: 'opus' }),
    });
    await screen.findByTestId('execution-exception');
    await settled(strip);
    expect(strip.transport.getModels).not.toHaveBeenCalled();
  });

  it('still draws nothing at all when it is handed an empty fleet', () => {
    // Nothing here is fetched, so the first render is the final one.
    renderInjected([]);
    expect(screen.queryByTestId('execution-exceptions-strip')).toBeNull();
  });
});

describe('ExecutionExceptionsStrip', () => {
  it('draws nothing at all when the whole fleet inherits', async () => {
    await settled(renderStrip({ '/a': agent('alpha') }));
    expect(screen.queryByTestId('execution-exceptions-strip')).toBeNull();
  });

  it('names a healthy deviation without calling it broken', async () => {
    renderStrip({ '/a': agent('alpha', { model: 'opus' }) });
    expect(await screen.findByTestId('execution-exception')).toHaveTextContent('model opus');
    expect(screen.queryByTestId('execution-exception-broken')).toBeNull();
  });

  it('puts broken agents first, in their own row kind', async () => {
    renderStrip({
      '/a': agent('alpha', { model: 'opus' }),
      '/b': agent('beta', { runtime: 'codex' }),
    });
    const broken = await screen.findByTestId('execution-exception-broken');
    expect(broken).toHaveTextContent('Codex is not connected');
    const rows = screen.getAllByRole('button');
    expect(rows[0]).toBe(broken);
  });

  it('opens the agent’s own profile, and gets the dialog out of the way first', async () => {
    const openProfileDocked = vi.spyOn(useProfileStore.getState(), 'openProfileDocked');
    renderStrip({ '/a': agent('alpha', { model: 'opus' }) });
    await userEvent.click(await screen.findByTestId('execution-exception'));
    expect(mockCloseSettings).toHaveBeenCalled();
    expect(openProfileDocked).toHaveBeenCalledWith('/a');
    // Naming the agent is not the same as showing it: without these the dialog
    // closes onto an unchanged dashboard.
    expect(useAppStore.getState().explicitAgentPath).toBe('/a');
    expect(useAppStore.getState().rightPanelOpen).toBe(true);
    expect(useAppStore.getState().activeRightPanelTab).toBe('profile');
  });

  it('calls a pinned model the runtime no longer offers broken', async () => {
    renderStrip({ '/a': agent('alpha', { model: 'opus-3' }) });
    expect(await screen.findByTestId('execution-exception-broken')).toHaveTextContent(
      'Claude Code no longer offers opus-3'
    );
  });

  // ── B1: the catalog answers 200 {models: []} while it warms up ─────────────
  it('does not turn the whole fleet amber against a cold catalog', async () => {
    const strip = renderStrip({ '/a': agent('alpha', { model: 'opus' }) }, { models: [] });
    // The row still appears — pinning a model IS a deviation — but a warming
    // catalog must not upgrade that deviation to breakage.
    await settled(strip, { catalog: true });
    expect(screen.getByTestId('execution-exception')).toHaveTextContent('model opus');
    expect(screen.queryByTestId('execution-exception-broken')).toBeNull();
  });

  // ── I3: the strip and the Config tab judge effort by the same model ────────
  it('calls an effort broken against the INHERITED model that cannot take it', async () => {
    // The agent pins nothing; the server default for its runtime is Haiku,
    // which takes no effort. The strip used to look only at pinned models and
    // so called this agent healthy while its own Config tab called it broken.
    renderStrip({ '/a': agent('alpha', { effort: 'high' }) }, { perRuntimeModel: 'haiku' });
    expect(await screen.findByTestId('execution-exception-broken')).toHaveTextContent(
      'haiku does not take an effort setting'
    );
  });

  // A runtime this machine does not have declares nothing, so its effort
  // support is unknown rather than absent — and unknown is never reported. The
  // one breakage a person can act on is the one they get.
  it('says only that an unconnected runtime is missing, not what its effort would do', async () => {
    renderStrip({ '/a': agent('alpha', { runtime: 'opencode', effort: 'high' }) });
    const row = await screen.findByTestId('execution-exception-broken');
    expect(row).toHaveTextContent('OpenCode is not connected on your computer.');
    expect(row).not.toHaveTextContent('has no effort setting');
  });

  // ── I4: a joined multi-breakage sentence must not be cut off mid-word ──────
  it('carries the whole reason in a tooltip, however many breakages joined it', async () => {
    // A connected OpenCode that declares no effort, carrying a model pin its
    // catalog dropped: two breakages at once, from one agent, both real.
    renderStrip(
      { '/a': agent('alpha', { runtime: 'opencode', model: 'haiku', effort: 'high' }) },
      {
        capabilities: {
          capabilities: {
            'claude-code': { type: 'claude-code' },
            opencode: {
              type: 'opencode',
              settings: { configSection: 'opencode', supportsEffort: false, sections: [] },
            },
          },
          defaultRuntime: 'claude-code',
        } as unknown as typeof CAPABILITIES,
        models: [{ value: 'opus', displayName: 'Opus', description: '', supportsEffort: true }],
      }
    );
    const row = await screen.findByTestId('execution-exception-broken');
    const reason = row.querySelector('[title]');
    expect(reason).not.toBeNull();
    // The full sentence, not the clipped render — both breakages, both intact.
    expect(reason).toHaveAttribute(
      'title',
      expect.stringContaining('OpenCode no longer offers haiku.')
    );
    expect(reason?.getAttribute('title')).toContain(
      'OpenCode has no effort setting. It’s ignored.'
    );
    // Clamped to two lines rather than one, so the pair fits without a tooltip
    // at every width the strip is drawn at.
    expect(reason).toHaveClass('line-clamp-2');
  });
});

describe('ExecutionExceptionsStrip — billing overrides', () => {
  it('names an agent that runs on another account', async () => {
    renderStrip({ '/a': agent('alpha', { account: 'work' }) }, { claudeCode: ACCOUNTS });
    // The registry's label, not the raw id — the strip sits under cards that
    // call the same account "Acme Corp".
    expect(await screen.findByTestId('execution-exception')).toHaveTextContent('runs on Acme Corp');
    expect(screen.queryByTestId('execution-exception-broken')).toBeNull();
  });

  it('calls an account nobody registered broken, and puts it above a plain deviation', async () => {
    renderStrip(
      {
        '/a': agent('alpha', { model: 'opus' }),
        '/b': agent('zeta', { account: 'retired-client' }),
      },
      { claudeCode: ACCOUNTS }
    );
    const broken = await screen.findByTestId('execution-exception-broken');
    expect(broken).toHaveTextContent('isn’t on this computer');
    // Broken first, however the fleet came back and whatever the names sort to:
    // "zeta" would follow "alpha" on name alone.
    const rows = screen.getAllByRole('button');
    expect(rows[0]).toHaveTextContent('zeta');
    expect(rows[1]).toHaveTextContent('alpha');
  });

  it('says nothing about any account until the registry has been read', async () => {
    // No `claudeCode` on the config at all — the same silence a cold model
    // catalog keeps. The override is still named; only the verdict waits.
    renderStrip({ '/a': agent('alpha', { account: 'retired-client' }) });
    expect(await screen.findByTestId('execution-exception')).toHaveTextContent(
      'runs on retired-client'
    );
    expect(screen.queryByTestId('execution-exception-broken')).toBeNull();
  });

  it('leaves an agent that inherits its account out of the strip entirely', async () => {
    // Two agents, so the absence below is waited out on an observable event
    // rather than on a timer: once zeta's row is on screen the whole pipeline
    // has run, and alpha is missing because it was excluded.
    renderStrip(
      { '/a': agent('alpha'), '/b': agent('zeta', { account: 'work' }) },
      { claudeCode: ACCOUNTS }
    );
    await waitFor(() => expect(screen.getAllByRole('button')).toHaveLength(1));
    expect(screen.getByRole('button')).toHaveTextContent('zeta');
  });
});
