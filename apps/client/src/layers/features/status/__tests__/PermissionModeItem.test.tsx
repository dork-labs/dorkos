// @vitest-environment jsdom
import * as React from 'react';
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import type { RuntimeCapabilities } from '@dorkos/shared/agent-runtime';

// ---------------------------------------------------------------------------
// Mock the runtime entity so tests can drive the capabilities the hook reports
// without standing up a full TransportProvider + QueryClient. The component
// resolves capabilities from a `runtime` prop via the static map lookup
// (useCapabilitiesForRuntime); the mock records the requested type so tests
// can assert the prop threads through.
// ---------------------------------------------------------------------------

const mockCapabilitiesForRuntime = vi.fn<
  (runtimeType: string | null | undefined) => RuntimeCapabilities | undefined
>(() => undefined);

vi.mock('@/layers/entities/runtime', () => ({
  useCapabilitiesForRuntime: (runtimeType: string | null | undefined) =>
    mockCapabilitiesForRuntime(runtimeType),
}));

// Which route this browser came in on: the network caps what a turn sent from here
// may do (DOR-3037).
const onNetwork = vi.hoisted(() => ({ value: false }));
vi.mock('@/layers/entities/config', () => ({ useOnNetwork: () => onNetwork.value }));

// ---------------------------------------------------------------------------
// Mock the popover shell only — the dial inside it is the real component, so
// these tests exercise the same stop resolution the app runs.
// ---------------------------------------------------------------------------

vi.mock('@/layers/shared/ui', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    ResponsivePopover: ({ children }: { children: React.ReactNode }) => (
      <div data-testid="popover-root">{children}</div>
    ),
    ResponsivePopoverTrigger: ({
      children,
      asChild: _asChild,
      ...props
    }: {
      children: React.ReactNode;
      asChild?: boolean;
      [key: string]: unknown;
    }) => (
      <div data-testid="popover-trigger" {...props}>
        {children}
      </div>
    ),
    ResponsivePopoverContent: ({ children }: { children: React.ReactNode }) => (
      <div data-testid="popover-content">{children}</div>
    ),
    ResponsivePopoverTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipTrigger: ({
      children,
      asChild: _asChild,
    }: {
      children: React.ReactNode;
      asChild?: boolean;
    }) => <>{children}</>,
    TooltipContent: ({ children }: { children: React.ReactNode }) => (
      <div data-testid="tooltip-content">{children}</div>
    ),
  };
});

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
  mockCapabilitiesForRuntime.mockReturnValue(undefined);
  onNetwork.value = false;
});

// Import after mocks are set up
import { PermissionModeItem } from '../ui/PermissionModeItem';
import { useSessionPermissionPicker } from '../model/permission-picker-store';

// ---------------------------------------------------------------------------
// Capability fixtures — Claude, Codex, OpenCode, and test-mode mirror the REAL
// profiles in the server adapters' runtime-constants: the dial renders what a
// runtime declared, so anything else would prove nothing.
// ---------------------------------------------------------------------------

const CLAUDE_CAPABILITIES: RuntimeCapabilities = {
  type: 'claude-code',
  supportsToolApproval: true,
  supportsCostTracking: true,
  supportsResume: true,
  supportsMcp: true,
  supportsManagedMcpServers: true,
  supportsQuestionPrompt: true,
  supportsPlugins: true,
  supportsAccounts: true,
  supportsPersistentSession: false,
  supportsSteer: false,
  supportsContextStaging: false,
  wakesForLostBackgroundWork: false,
  continuesInterruptedTurn: false,
  mediaOutput: 'none',
  nativeContext: [],
  permissionModes: {
    supported: true,
    values: [
      {
        id: 'default',
        label: 'Default',
        description: 'Prompt for each tool call',
        stop: 'ask',
        asks: 'always',
        reach: 'edit',
        promise: 'Asks before it edits a file or runs a command.',
      },
      {
        id: 'acceptEdits',
        label: 'Accept edits',
        description: 'Auto-approve file edits',
        stop: 'act',
        asks: 'when-risky',
        reach: 'edit',
        promise: 'Edits files on its own. Asks before it runs a command.',
      },
      {
        id: 'plan',
        label: 'Plan',
        description: 'Research only, no edits',
        stop: 'ask',
        axis: 'working',
        asks: 'always',
        reach: 'read',
        promise: 'Reads and plans only. Nothing changes until you approve the plan.',
      },
      {
        id: 'bypassPermissions',
        label: 'Bypass permissions',
        description: 'Auto-approve all',
        stop: 'autonomy',
        asks: 'never',
        reach: 'everything',
        promise: 'Runs everything without asking, including outside this project.',
      },
      {
        id: 'auto',
        label: 'Auto',
        description: 'Classifier approves or denies',
        stop: 'act',
        asks: 'when-risky',
        reach: 'edit',
        promise: 'Edits files on its own and weighs each command, asking you about the risky ones.',
      },
    ],
  },
  commandIntents: { compact: { supported: false } },
  settings: { configSection: null, supportsEffort: false, sections: [] },
  features: {
    claudeSkills: true,
    claudeHooks: true,
    claudeSlashCommands: true,
  },
};

const TEST_MODE_CAPABILITIES: RuntimeCapabilities = {
  type: 'test-mode',
  supportsToolApproval: false,
  supportsCostTracking: false,
  supportsResume: false,
  supportsMcp: false,
  supportsManagedMcpServers: false,
  supportsQuestionPrompt: false,
  supportsPlugins: false,
  supportsAccounts: false,
  supportsPersistentSession: false,
  supportsSteer: false,
  supportsContextStaging: false,
  wakesForLostBackgroundWork: false,
  continuesInterruptedTurn: false,
  mediaOutput: 'none',
  nativeContext: [],
  permissionModes: {
    supported: true,
    values: [
      {
        id: 'always-allow',
        label: 'Always allow',
        stop: 'autonomy',
        asks: 'never',
        reach: 'everything',
        promise: 'Approves every request without asking.',
      },
      {
        id: 'always-deny',
        label: 'Always deny',
        stop: 'ask',
        asks: 'always',
        reach: 'read',
        promise: 'Refuses every request.',
      },
      {
        id: 'scripted',
        label: 'Scripted',
        stop: 'act',
        asks: 'when-risky',
        reach: 'edit',
        promise: 'Answers each request the way the test scenario’s script says.',
      },
    ],
  },
  commandIntents: { compact: { supported: false } },
  settings: { configSection: null, supportsEffort: false, sections: [] },
  features: {
    testModeScenarios: ['simple-text'],
    deterministicLatencyMs: 0,
  },
};

const CODEX_CAPABILITIES: RuntimeCapabilities = {
  type: 'codex',
  supportsToolApproval: false,
  supportsCostTracking: false,
  supportsResume: true,
  supportsMcp: false,
  supportsManagedMcpServers: true,
  supportsQuestionPrompt: false,
  supportsPlugins: false,
  supportsAccounts: false,
  supportsPersistentSession: false,
  supportsSteer: false,
  supportsContextStaging: false,
  wakesForLostBackgroundWork: false,
  continuesInterruptedTurn: false,
  mediaOutput: 'none',
  nativeContext: [],
  permissionModes: {
    supported: true,
    default: 'default',
    values: [
      {
        id: 'default',
        label: 'Read only',
        description: 'Sandboxed reads.',
        stop: 'ask',
        asks: 'never',
        reach: 'read',
        promise: 'Reads files and answers questions. Nothing changes.',
        native: 'read-only',
      },
      {
        id: 'acceptEdits',
        label: 'Workspace write',
        description: 'Edits inside the workspace.',
        stop: 'act',
        asks: 'never',
        reach: 'workspace',
        promise: 'Edits files and runs commands inside the workspace — Codex can’t pause to ask.',
        native: 'workspace-write',
      },
      {
        id: 'bypassPermissions',
        label: 'Full access',
        description: 'No sandbox.',
        stop: 'autonomy',
        asks: 'never',
        reach: 'everything',
        promise: 'Runs everything without asking, network included.',
        native: 'danger-full-access',
      },
    ],
  },
  commandIntents: { compact: { supported: false } },
  settings: { configSection: null, supportsEffort: false, sections: [] },
  features: {},
};

const OPENCODE_CAPABILITIES: RuntimeCapabilities = {
  type: 'opencode',
  supportsToolApproval: true,
  supportsCostTracking: true,
  supportsResume: true,
  supportsMcp: false,
  supportsManagedMcpServers: false,
  supportsQuestionPrompt: false,
  supportsPlugins: false,
  supportsAccounts: false,
  supportsPersistentSession: false,
  supportsSteer: false,
  supportsContextStaging: false,
  wakesForLostBackgroundWork: false,
  continuesInterruptedTurn: false,
  mediaOutput: 'none',
  nativeContext: [],
  permissionModes: {
    supported: true,
    default: 'default',
    values: [
      {
        id: 'default',
        label: 'Default',
        description: 'Ask before edits.',
        stop: 'ask',
        asks: 'always',
        reach: 'edit',
        promise: 'Asks before it edits a file or runs a command.',
      },
      {
        id: 'acceptEdits',
        label: 'Accept edits',
        description: 'Auto-accept file edits.',
        stop: 'act',
        asks: 'when-risky',
        reach: 'edit',
        promise: 'Edits files on its own. Asks before it runs a command.',
      },
      {
        id: 'bypassPermissions',
        label: 'Bypass permissions',
        description: 'Skip all prompts.',
        stop: 'autonomy',
        asks: 'never',
        reach: 'everything',
        promise: 'Runs everything without asking, including outside this project.',
      },
    ],
  },
  commandIntents: { compact: { supported: false } },
  settings: { configSection: null, supportsEffort: false, sections: [] },
  features: {},
};

const UNSUPPORTED_CAPABILITIES: RuntimeCapabilities = {
  type: 'no-modes-runtime',
  supportsToolApproval: false,
  supportsCostTracking: false,
  supportsResume: false,
  supportsMcp: false,
  supportsManagedMcpServers: false,
  supportsQuestionPrompt: false,
  supportsPlugins: false,
  supportsAccounts: false,
  supportsPersistentSession: false,
  supportsSteer: false,
  supportsContextStaging: false,
  wakesForLostBackgroundWork: false,
  continuesInterruptedTurn: false,
  mediaOutput: 'none',
  nativeContext: [],
  permissionModes: { supported: false, values: [] },
  commandIntents: { compact: { supported: false } },
  settings: { configSection: null, supportsEffort: false, sections: [] },
  features: {},
};

/** The three stops, as the dial drew them. */
function stopLabels(): string[] {
  return within(screen.getByRole('radiogroup'))
    .getAllByRole('radio')
    .map((s) => s.textContent ?? '');
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('PermissionModeItem', () => {
  describe('on the network (DOR-3037)', () => {
    const WITH_DEFAULT: RuntimeCapabilities = {
      ...CLAUDE_CAPABILITIES,
      permissionModes: { ...CLAUDE_CAPABILITIES.permissionModes, default: 'default' },
    };

    it('shows the runtime default, marked network, for a chat at Full autonomy', () => {
      mockCapabilitiesForRuntime.mockReturnValue(WITH_DEFAULT);
      onNetwork.value = true;
      render(
        <PermissionModeItem mode="bypassPermissions" onChangeMode={vi.fn()} runtime="claude-code" />
      );
      expect(screen.getByTestId('permission-mode-trigger')).toHaveAccessibleName(
        'Permissions: Default (network)'
      );
      expect(screen.getByTestId('permission-mode-trigger')).toHaveTextContent('Default (network)');
    });

    it('says just the level at phone width, keeping network in its name', () => {
      mockCapabilitiesForRuntime.mockReturnValue(WITH_DEFAULT);
      onNetwork.value = true;
      render(
        <PermissionModeItem
          mode="bypassPermissions"
          onChangeMode={vi.fn()}
          runtime="claude-code"
          compact
        />
      );
      const trigger = screen.getByTestId('permission-mode-trigger');
      expect(trigger).not.toHaveTextContent('(network)');
      expect(trigger).toHaveTextContent('Default');
      expect(trigger).toHaveAccessibleName('Permissions: Default (network)');
    });

    it('shows the default for a chat in Auto too, by the server’s rule', () => {
      mockCapabilitiesForRuntime.mockReturnValue(WITH_DEFAULT);
      onNetwork.value = true;
      render(
        <PermissionModeItem
          mode="auto"
          onChangeMode={vi.fn()}
          runtime="claude-code"
          modelSupportsAutoMode
        />
      );
      expect(screen.getByTestId('permission-mode-trigger')).toHaveAccessibleName(
        'Permissions: Default (network)'
      );
    });

    it('leaves a chat already at or below the default as it is', () => {
      mockCapabilitiesForRuntime.mockReturnValue(WITH_DEFAULT);
      onNetwork.value = true;
      render(<PermissionModeItem mode="plan" onChangeMode={vi.fn()} runtime="claude-code" />);
      expect(screen.getByTestId('permission-mode-trigger')).toHaveAccessibleName(
        'Permissions: Plan'
      );
    });

    it('shows the chat’s own level at this computer', () => {
      mockCapabilitiesForRuntime.mockReturnValue(WITH_DEFAULT);
      render(
        <PermissionModeItem mode="bypassPermissions" onChangeMode={vi.fn()} runtime="claude-code" />
      );
      expect(screen.getByTestId('permission-mode-trigger')).toHaveAccessibleName(
        'Permissions: Bypass permissions'
      );
    });
  });

  // Choosing Ask first drops this item from the status line while its picker
  // is open. Unless it closes the picker as it goes, the caller still thinks the
  // picker is open and the "make it the default" offer has nowhere to appear.
  it('closes its picker when the status line drops it mid-choice', () => {
    mockCapabilitiesForRuntime.mockReturnValue(CLAUDE_CAPABILITIES);
    const onOpenChange = vi.fn();
    const { unmount } = render(
      <PermissionModeItem
        mode="default"
        onChangeMode={vi.fn()}
        runtime={CLAUDE_CAPABILITIES.type}
        onOpenChange={onOpenChange}
      />
    );
    React.act(() => useSessionPermissionPicker.getState().setOpen(true));
    unmount();
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    expect(useSessionPermissionPicker.getState().open).toBe(false);
  });

  describe('the dial the runtime can offer', () => {
    it('gives every runtime the same three words', () => {
      for (const caps of [CLAUDE_CAPABILITIES, CODEX_CAPABILITIES, OPENCODE_CAPABILITIES]) {
        mockCapabilitiesForRuntime.mockReturnValue(caps);
        render(<PermissionModeItem mode="default" onChangeMode={vi.fn()} runtime={caps.type} />);
        expect(stopLabels(), caps.type).toEqual(['Ask first', 'Act', 'Full autonomy']);
        cleanup();
      }
    });

    it('keeps the three words for a runtime whose mode ids nobody has heard of', () => {
      mockCapabilitiesForRuntime.mockReturnValue(TEST_MODE_CAPABILITIES);
      render(
        <PermissionModeItem
          mode={'always-allow' as never}
          onChangeMode={vi.fn()}
          runtime="test-mode"
        />
      );

      expect(stopLabels()).toEqual(['Ask first', 'Act', 'Full autonomy']);
      expect(screen.getByRole('radio', { name: 'Full autonomy' })).toBeChecked();
    });

    it('selects the mode that runtime declared for the stop', async () => {
      mockCapabilitiesForRuntime.mockReturnValue(TEST_MODE_CAPABILITIES);
      const onChangeMode = vi.fn();
      render(
        <PermissionModeItem
          mode={'always-allow' as never}
          onChangeMode={onChangeMode}
          runtime="test-mode"
        />
      );

      await userEvent.click(screen.getByRole('radio', { name: 'Ask first' }));
      expect(onChangeMode).toHaveBeenCalledWith('always-deny');
    });

    it('never offers Plan as a stop — it is a way of working, not a trust level', () => {
      mockCapabilitiesForRuntime.mockReturnValue(CLAUDE_CAPABILITIES);
      render(<PermissionModeItem mode="default" onChangeMode={vi.fn()} runtime="claude-code" />);

      expect(screen.queryByRole('radio', { name: 'Plan' })).not.toBeInTheDocument();
      expect(screen.getByRole('radio', { name: 'Ask first' })).toBeChecked();
    });
  });

  describe('the word in the status line', () => {
    it('shows the runtime’s own label for the current mode', () => {
      mockCapabilitiesForRuntime.mockReturnValue(CODEX_CAPABILITIES);
      render(<PermissionModeItem mode="acceptEdits" onChangeMode={vi.fn()} runtime="codex" />);

      // 'acceptEdits' is 'Workspace write' on Codex — not 'Accept edits'.
      expect(screen.getByTestId('popover-trigger')).toHaveTextContent('Workspace write');
    });

    it('falls back to the mode’s own id when nothing declares or labels it', () => {
      mockCapabilitiesForRuntime.mockReturnValue(CLAUDE_CAPABILITIES);
      // An id nobody labels falls back to itself.
      render(<PermissionModeItem mode={'retired-mode' as never} onChangeMode={vi.fn()} />);

      expect(screen.getByTestId('popover-trigger')).toHaveTextContent('retired-mode');
      // …and the dial admits it has nowhere to point.
      expect(screen.getByTestId('trust-dial-stranded')).toHaveTextContent('retired-mode');
    });
  });

  describe('what the word is tinted', () => {
    /** The trigger's classes, where the current mode's tint lands. */
    function triggerClasses(): string {
      return screen.getByTestId('popover-trigger').querySelector('button')!.className;
    }

    it('reads green at full power — the setting this product is for', () => {
      mockCapabilitiesForRuntime.mockReturnValue(CLAUDE_CAPABILITIES);
      render(
        <PermissionModeItem mode="bypassPermissions" onChangeMode={vi.fn()} runtime="claude-code" />
      );

      expect(triggerClasses()).toContain('text-status-success');
    });

    it('reads green on Codex’s full access too, under its own label', () => {
      // NOT the id-independence case: DorkOS normalizes Codex's
      // `danger-full-access` to the same `bypassPermissions` id Claude uses, so
      // this pair would pass an implementation keyed on that string. What it
      // pins is that the runtime's different LABEL and promise do not change
      // the tone. The id property is the test below.
      mockCapabilitiesForRuntime.mockReturnValue(CODEX_CAPABILITIES);
      render(
        <PermissionModeItem mode="bypassPermissions" onChangeMode={vi.fn()} runtime="codex" />
      );

      expect(triggerClasses()).toContain('text-status-success');
    });

    it('reads green on a top stop whose id no client table knows', () => {
      // `test-mode` declares its autonomy stop as `always-allow`. Nothing in the
      // client has ever heard that name, so the only way the word turns green is
      // by reading the semantics the runtime declared.
      mockCapabilitiesForRuntime.mockReturnValue(TEST_MODE_CAPABILITIES);
      render(
        <PermissionModeItem
          mode={'always-allow' as never}
          onChangeMode={vi.fn()}
          runtime="test-mode"
        />
      );

      expect(triggerClasses()).toContain('text-status-success');
    });

    it('leaves Codex’s workspace-write plain, loud as its caption is', () => {
      mockCapabilitiesForRuntime.mockReturnValue(CODEX_CAPABILITIES);
      render(<PermissionModeItem mode="acceptEdits" onChangeMode={vi.fn()} runtime="codex" />);

      expect(triggerClasses()).not.toContain('text-status-success');
      // The divergence is said instead of shouted — amber, on the caption.
      expect(screen.getByTestId('trust-dial-caption').className).toContain(
        'text-status-warning-fg'
      );
    });

    it('leaves the cautious choice plain — nothing shames it', () => {
      mockCapabilitiesForRuntime.mockReturnValue(CLAUDE_CAPABILITIES);
      render(<PermissionModeItem mode="default" onChangeMode={vi.fn()} runtime="claude-code" />);

      expect(triggerClasses()).not.toContain('text-status-success');
      expect(triggerClasses()).not.toMatch(/red/);
    });

    it('tints nothing while the capability map is still arriving', () => {
      mockCapabilitiesForRuntime.mockReturnValue(undefined);
      render(
        <PermissionModeItem mode="bypassPermissions" onChangeMode={vi.fn()} runtime="claude-code" />
      );

      expect(triggerClasses()).not.toContain('text-status-success');
    });

    it('spends no red on any stop the runtime declares', () => {
      // Red is reserved for genuine alarms — quarantine, unreadable rules,
      // errors. A stop a person deliberately chose is never one of those
      // (spec `full-power-defaults`, D8).
      mockCapabilitiesForRuntime.mockReturnValue(CLAUDE_CAPABILITIES);
      for (const mode of ['default', 'acceptEdits', 'bypassPermissions'] as const) {
        render(<PermissionModeItem mode={mode} onChangeMode={vi.fn()} runtime="claude-code" />);
        expect(triggerClasses()).not.toMatch(/red/);
        cleanup();
      }
    });
  });

  describe('the scope note beside the dial', () => {
    it('appears for a mode that runs everything, under whatever name the runtime gives it', () => {
      mockCapabilitiesForRuntime.mockReturnValue(CODEX_CAPABILITIES);
      render(
        <PermissionModeItem mode="bypassPermissions" onChangeMode={vi.fn()} runtime="codex" />
      );

      expect(screen.getByText(/covers editing files, running commands/i)).toBeInTheDocument();
    });

    it('appears for a bounded mode that never asks, too (DOR-816)', () => {
      // It used to stay away here, on the reasoning that the note is about
      // "runs everything". The note now follows the consent door, which gates
      // this mode: the sentence is true of any session mode, and the dialog
      // this one opens carries the strongest promise on any screen. See the
      // note's own suite for the full reasoning.
      mockCapabilitiesForRuntime.mockReturnValue(CODEX_CAPABILITIES);
      render(<PermissionModeItem mode="acceptEdits" onChangeMode={vi.fn()} runtime="codex" />);

      expect(screen.getByText(/covers editing files, running commands/i)).toBeInTheDocument();
    });

    it('stays away from a mode that still stops to ask', () => {
      mockCapabilitiesForRuntime.mockReturnValue(CLAUDE_CAPABILITIES);
      render(
        <PermissionModeItem mode="acceptEdits" onChangeMode={vi.fn()} runtime="claude-code" />
      );

      expect(screen.queryByText(/covers editing files, running commands/i)).not.toBeInTheDocument();
    });
  });

  describe("'auto' per-model gating", () => {
    it('offers Auto inside the middle stop when the model can run it', () => {
      mockCapabilitiesForRuntime.mockReturnValue(CLAUDE_CAPABILITIES);
      render(
        <PermissionModeItem
          mode="acceptEdits"
          onChangeMode={vi.fn()}
          runtime="claude-code"
          modelSupportsAutoMode
        />
      );

      expect(screen.getByRole('switch', { name: /Auto/ })).toBeInTheDocument();
      expect(screen.getByText('Preview')).toBeInTheDocument();
      expect(screen.queryByTestId('auto-unsupported-hint')).not.toBeInTheDocument();
    });

    it('says why it is missing, where it would have been', () => {
      mockCapabilitiesForRuntime.mockReturnValue(CLAUDE_CAPABILITIES);
      render(
        <PermissionModeItem
          mode="acceptEdits"
          onChangeMode={vi.fn()}
          runtime="claude-code"
          modelSupportsAutoMode={false}
        />
      );

      expect(screen.queryByRole('switch')).not.toBeInTheDocument();
      expect(screen.getByTestId('auto-unsupported-hint')).toBeInTheDocument();
      expect(screen.getByTestId('tooltip-content')).toHaveTextContent(
        'Auto mode needs Opus 4.6+ or Sonnet 4.6'
      );
    });

    it('keeps quiet about it from a stop it has nothing to do with', () => {
      mockCapabilitiesForRuntime.mockReturnValue(CLAUDE_CAPABILITIES);
      render(
        <PermissionModeItem
          mode="default"
          onChangeMode={vi.fn()}
          runtime="claude-code"
          modelSupportsAutoMode={false}
        />
      );

      expect(screen.queryByTestId('auto-unsupported-hint')).not.toBeInTheDocument();
    });

    it('still says where a session already in Auto stands', () => {
      mockCapabilitiesForRuntime.mockReturnValue(CLAUDE_CAPABILITIES);
      render(
        <PermissionModeItem
          mode="auto"
          onChangeMode={vi.fn()}
          runtime="claude-code"
          modelSupportsAutoMode={false}
        />
      );

      expect(screen.getByTestId('popover-trigger')).toHaveTextContent('Auto');
      expect(screen.getByTestId('trust-dial-stranded')).toHaveTextContent('Auto');
      // …and says WHY it is not one of the stops any more. This is the person
      // who most needs the model reason, and the stop-based condition alone hid
      // it from them, because a stranded session has no selected stop.
      expect(screen.getByTestId('auto-unsupported-hint')).toBeInTheDocument();
    });
  });

  describe('while Plan holds the session', () => {
    // The production caller (`status-item-nodes.tsx`) never mounts this item at
    // all while Plan is active — it omits the node so the promotion/budget seam
    // gives the freed slot to the composer's dedicated Plan switch instead of
    // wasting it on a chip with nothing to report (DOR-1236, spec `trust-dial`
    // decision 1). What is left to pin here is this component's OWN contract for
    // whoever else might render it directly: it shows the runtime's own word for
    // the mode it is given, plain, with the dial frozen underneath.
    it('freezes the stops and says what planning means', () => {
      mockCapabilitiesForRuntime.mockReturnValue(CLAUDE_CAPABILITIES);
      render(
        <PermissionModeItem mode="plan" onChangeMode={vi.fn()} runtime="claude-code" planActive />
      );

      expect(screen.getByTestId('popover-trigger')).toHaveTextContent('Plan');
      for (const stop of within(screen.getByRole('radiogroup')).getAllByRole('radio')) {
        expect(stop).toBeDisabled();
      }
      expect(screen.getByTestId('trust-dial-caption')).toHaveTextContent(/until you approve/i);
    });
  });

  describe('permissionModes.supported gating', () => {
    it('hides the item entirely when permissionModes.supported is false', () => {
      mockCapabilitiesForRuntime.mockReturnValue(UNSUPPORTED_CAPABILITIES);
      const { container } = render(
        <PermissionModeItem mode="default" onChangeMode={vi.fn()} runtime="no-modes-runtime" />
      );

      expect(container).toBeEmptyDOMElement();
    });
  });

  describe('Server-default fallback (no runtime)', () => {
    it('resolves the server-default runtime when the runtime prop is omitted', () => {
      mockCapabilitiesForRuntime.mockReturnValue(CLAUDE_CAPABILITIES);
      render(<PermissionModeItem mode="default" onChangeMode={vi.fn()} />);

      expect(mockCapabilitiesForRuntime).toHaveBeenCalledWith(undefined);
      expect(stopLabels()).toEqual(['Ask first', 'Act', 'Full autonomy']);
    });
  });

  describe('Disabled state', () => {
    it('shows disabled trigger with tooltip when disabled=true', () => {
      mockCapabilitiesForRuntime.mockReturnValue(CLAUDE_CAPABILITIES);
      render(
        <PermissionModeItem mode="default" onChangeMode={vi.fn()} disabled runtime="claude-code" />
      );

      expect(screen.getByRole('button')).toBeDisabled();
      expect(screen.getByText('Send a message first')).toBeInTheDocument();
      expect(screen.queryByTestId('popover-root')).not.toBeInTheDocument();
    });
  });

  describe('Compact (below the status line’s widest tier)', () => {
    it('bounds a runtime-supplied label so one verbose mode cannot spend the whole bar', () => {
      mockCapabilitiesForRuntime.mockReturnValue(CLAUDE_CAPABILITIES);
      render(
        <PermissionModeItem
          mode="bypassPermissions"
          onChangeMode={vi.fn()}
          runtime="claude-code"
          modelSupportsAutoMode
          compact
        />
      );

      expect(screen.getByTestId('popover-trigger')).toHaveTextContent('Bypass permi…');
    });

    it('keeps the full label as the accessible name — a shorter drawing, not a different answer', () => {
      mockCapabilitiesForRuntime.mockReturnValue(CLAUDE_CAPABILITIES);
      render(
        <PermissionModeItem
          mode="bypassPermissions"
          onChangeMode={vi.fn()}
          runtime="claude-code"
          modelSupportsAutoMode
          compact
        />
      );

      expect(
        screen.getByRole('button', { name: 'Permissions: Bypass permissions' })
      ).toBeInTheDocument();
    });
  });

  describe('Nothing known yet (DOR-2103)', () => {
    it('paints no mode at all, least of all a default-shaped one', () => {
      // `mode` is a non-optional string, so the frames before any answer has
      // arrived still carry SOMETHING — `resolvePermissionMode`'s `'default'`,
      // which is shaped exactly like a real answer. Painting it is the reported
      // defect in compressed form: the dial reads "Default", then flips to the
      // operator's real stop. So `pending` draws a placeholder instead.
      mockCapabilitiesForRuntime.mockReturnValue(CLAUDE_CAPABILITIES);
      render(
        <PermissionModeItem mode="default" onChangeMode={vi.fn()} runtime="claude-code" pending />
      );

      expect(screen.getByTestId('permission-mode-pending')).toBeInTheDocument();
      // The word the ticket is about is nowhere on the control.
      expect(screen.queryByTestId('popover-trigger')).not.toBeInTheDocument();
      expect(screen.queryByTestId('permission-mode-trigger')).not.toBeInTheDocument();
      expect(screen.queryByText('Default')).not.toBeInTheDocument();
    });

    it('keeps the slot rather than vanishing, and says it is busy', () => {
      // `null` would shuffle the status line's budgeted layout under the
      // person's cursor, and would report "this session has no permissions"
      // rather than "we are still asking".
      mockCapabilitiesForRuntime.mockReturnValue(CLAUDE_CAPABILITIES);
      render(
        <PermissionModeItem mode="default" onChangeMode={vi.fn()} runtime="claude-code" pending />
      );

      const placeholder = screen.getByTestId('permission-mode-pending');
      expect(placeholder).toHaveAttribute('aria-busy', 'true');
      expect(placeholder.getAttribute('aria-label')).not.toMatch(/Default/);
    });

    it('says "Send a message first" when disabled, never the loading placeholder', () => {
      mockCapabilitiesForRuntime.mockReturnValue(CLAUDE_CAPABILITIES);
      render(
        <PermissionModeItem
          mode="default"
          onChangeMode={vi.fn()}
          runtime="claude-code"
          disabled
          pending
        />
      );

      expect(screen.queryByTestId('permission-mode-pending')).not.toBeInTheDocument();
      expect(screen.getByTestId('permission-mode-trigger')).toBeDisabled();
    });

    it('still hides entirely for a runtime with no permission modes', () => {
      // The honesty gate outranks the placeholder: a runtime that declares no
      // modes has no control, pending or not.
      mockCapabilitiesForRuntime.mockReturnValue({
        ...CLAUDE_CAPABILITIES,
        permissionModes: { supported: false, values: [] },
      } as RuntimeCapabilities);
      const { container } = render(
        <PermissionModeItem mode="default" onChangeMode={vi.fn()} runtime="claude-code" pending />
      );

      expect(container).toBeEmptyDOMElement();
    });
  });

  describe('Loading state (capabilities undefined)', () => {
    it('names the current mode and offers no stops it cannot honour', () => {
      mockCapabilitiesForRuntime.mockReturnValue(undefined);
      render(<PermissionModeItem mode="default" onChangeMode={vi.fn()} runtime="claude-code" />);

      expect(screen.getByTestId('popover-trigger')).toHaveTextContent('Default');
      expect(screen.queryByRole('radio')).not.toBeInTheDocument();
      // No capabilities is not the same as a stranded session.
      expect(screen.queryByTestId('trust-dial-stranded')).not.toBeInTheDocument();
    });
  });
});
